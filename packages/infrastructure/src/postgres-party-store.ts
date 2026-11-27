import type pg from "pg";
import { and, eq, or } from "drizzle-orm";
import { parties } from "./schema.js";
import { poolFrom, withTenant, type DbSource } from "./database.js";

interface PartyRecord {
  taxId: string;
  legalName: string;
  type: string;
  establishments: readonly unknown[];
}

/** Adapter Postgres do port PartyStore (aplicação) — tabela parties (§13). */
export class PostgresPartyStore {
  private readonly pool: pg.Pool;

  constructor(source: DbSource) {
    this.pool = poolFrom(source);
  }

  /** Cria ou atualiza o perfil do CNPJ dentro do tenant (o id não muda). */
  async save(tenantId: string, party: PartyRecord): Promise<PartyRecord & { id: string }> {
    const profile = { type: party.type, establishments: party.establishments };
    const rows = await withTenant(this.pool, tenantId, (db) =>
      db
        .insert(parties)
        .values({ tenantId, taxId: party.taxId, legalName: party.legalName, profile })
        .onConflictDoUpdate({
          target: [parties.tenantId, parties.taxId],
          set: { legalName: party.legalName, profile },
        })
        .returning({ id: parties.id }),
    );
    return { ...party, id: rows[0]!.id };
  }

  async findByIdOrTaxId(tenantId: string, ref: string): Promise<(PartyRecord & { id: string }) | undefined> {
    const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ref);
    const byRef = uuidLike ? or(eq(parties.id, ref), eq(parties.taxId, ref)) : eq(parties.taxId, ref);
    const rows = await withTenant(this.pool, tenantId, (db) =>
      db.select().from(parties).where(and(eq(parties.tenantId, tenantId), byRef)).limit(1),
    );
    const row = rows[0];
    if (!row) return undefined;
    const profile = row.profile as { type: string; establishments: unknown[] };
    return {
      id: row.id,
      taxId: row.taxId,
      legalName: row.legalName,
      type: profile.type,
      establishments: profile.establishments,
    };
  }
}
