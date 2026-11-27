import type pg from "pg";
import { and, eq, sql } from "drizzle-orm";
import { taxDecisions } from "./schema.js";
import { poolFrom, withTenant, type DbSource } from "./database.js";

/**
 * Adapter Postgres do port DecisionStore (aplicação) — ADR-002/007.
 * Decisões são append-only: este adapter só grava e consulta, sempre dentro
 * de um tenant.
 */
export interface StoredDecision {
  readonly decisionId: string;
  readonly correlationId: string;
  readonly engineVersion: string;
  readonly rulesetHash: string;
  readonly asOfDate: Date;
  readonly derivedTier: string;
  readonly response: unknown;
}

export interface StoredIdempotency {
  readonly key: string;
  readonly requestHash: string;
}

export class PostgresDecisionStore {
  private readonly pool: pg.Pool;

  constructor(source: DbSource) {
    this.pool = poolFrom(source);
  }

  /**
   * Grava a decisão. Com chave de idempotência já usada pelo tenant (inclusive
   * por uma requisição concorrente), nada é gravado e a original volta em
   * `replayOf` — a unicidade é garantida pelo índice do banco.
   */
  async save(
    tenantId: string,
    d: StoredDecision,
    idempotency?: StoredIdempotency,
  ): Promise<{ replayOf?: { response: unknown; requestHash: string } }> {
    return withTenant(this.pool, tenantId, async (db) => {
      const insert = db.insert(taxDecisions).values({
        tenantId,
        decisionId: d.decisionId,
        correlationId: d.correlationId,
        engineVersion: d.engineVersion,
        rulesetHash: d.rulesetHash,
        asOfDate: d.asOfDate,
        derivedTier: d.derivedTier,
        response: d.response,
        ...(idempotency ? { idempotencyKey: idempotency.key, requestHash: idempotency.requestHash } : {}),
      });
      if (!idempotency) {
        await insert;
        return {};
      }
      const inserted = await insert
        .onConflictDoNothing({
          target: [taxDecisions.tenantId, taxDecisions.idempotencyKey],
          // predicado do índice único parcial: o ON CONFLICT precisa repeti-lo
          where: sql`idempotency_key IS NOT NULL`,
        })
        .returning({ decisionId: taxDecisions.decisionId });
      if (inserted.length > 0) return {};
      const prior = await db
        .select()
        .from(taxDecisions)
        .where(and(eq(taxDecisions.tenantId, tenantId), eq(taxDecisions.idempotencyKey, idempotency.key)))
        .limit(1);
      const row = prior[0]!;
      return { replayOf: { response: row.response, requestHash: row.requestHash ?? "" } };
    });
  }

  async findById(tenantId: string, decisionId: string): Promise<StoredDecision | undefined> {
    if (!isUuid(decisionId)) return undefined;
    const rows = await withTenant(this.pool, tenantId, (db) =>
      db
        .select()
        .from(taxDecisions)
        .where(and(eq(taxDecisions.tenantId, tenantId), eq(taxDecisions.decisionId, decisionId)))
        .limit(1),
    );
    const row = rows[0];
    if (!row) return undefined;
    return {
      decisionId: row.decisionId,
      correlationId: row.correlationId,
      engineVersion: row.engineVersion,
      rulesetHash: row.rulesetHash,
      asOfDate: row.asOfDate,
      derivedTier: row.derivedTier,
      response: row.response,
    };
  }

  async findByIdempotencyKey(tenantId: string, key: string): Promise<{ response: unknown; requestHash: string } | undefined> {
    const rows = await withTenant(this.pool, tenantId, (db) =>
      db
        .select()
        .from(taxDecisions)
        .where(and(eq(taxDecisions.tenantId, tenantId), eq(taxDecisions.idempotencyKey, key)))
        .limit(1),
    );
    const row = rows[0];
    return row ? { response: row.response, requestHash: row.requestHash ?? "" } : undefined;
  }
}

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}
