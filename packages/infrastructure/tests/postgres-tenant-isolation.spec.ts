import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPool } from "../src/database.js";
import { PostgresDecisionStore } from "../src/postgres-decision-store.js";
import { PostgresPartyStore } from "../src/postgres-party-store.js";

/**
 * Isolamento no Postgres (05_tenant_isolation.sql): filtro da aplicação,
 * unicidade por tenant, idempotência e Row Level Security. Pula sem
 * DATABASE_URL.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const d = describe.skipIf(!DATABASE_URL);

d("isolamento multi-tenant — integração", () => {
  const A = `it-a-${randomUUID()}`;
  const B = `it-b-${randomUUID()}`;
  let pool: ReturnType<typeof createPool>;
  let parties: PostgresPartyStore;
  let decisions: PostgresDecisionStore;

  beforeAll(() => {
    pool = createPool(DATABASE_URL!);
    parties = new PostgresPartyStore(pool);
    decisions = new PostgresDecisionStore(pool);
  });
  afterAll(async () => {
    await pool.end();
  });

  const party = (legalName: string) => ({ taxId: "11111111000111", legalName, type: "COMPANY", establishments: [] });
  const decision = () => ({
    decisionId: randomUUID(),
    correlationId: "it-iso",
    engineVersion: "0.1.0-phase0",
    rulesetHash: "deadbeef",
    asOfDate: new Date(),
    derivedTier: "MINIMAL",
    response: { ok: true },
  });

  it("mesmo CNPJ em tenants diferentes não colide; recadastro mantém o id", async () => {
    const ofA = await parties.save(A, party("A"));
    expect(await parties.findByIdOrTaxId(B, "11111111000111")).toBeUndefined();
    const ofB = await parties.save(B, party("B"));
    expect(ofB.id).not.toBe(ofA.id);
    expect((await parties.save(A, party("A2"))).id).toBe(ofA.id);
    expect((await parties.findByIdOrTaxId(A, ofA.id))?.legalName).toBe("A2");
    expect(await parties.findByIdOrTaxId(B, ofA.id)).toBeUndefined();
  });

  it("decisão e chave de idempotência são do tenant", async () => {
    const first = decision();
    expect(await decisions.save(A, first, { key: "k1", requestHash: "h1" })).toEqual({});
    expect(await decisions.findById(B, first.decisionId)).toBeUndefined();
    expect(await decisions.findByIdempotencyKey(B, "k1")).toBeUndefined();

    const again = await decisions.save(A, decision(), { key: "k1", requestHash: "h2" });
    expect(again.replayOf?.requestHash).toBe("h1");
    expect(await decisions.save(B, decision(), { key: "k1", requestHash: "h1" })).toEqual({});
  });

  it("gravações concorrentes com a mesma chave persistem uma única decisão", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => decisions.save(A, decision(), { key: "k-race", requestHash: "h" })),
    );
    expect(results.filter((r) => r.replayOf === undefined)).toHaveLength(1);
  });

  it("RLS: uma role comum só enxerga o tenant definido na transação", async () => {
    await parties.save(A, party("A"));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("CREATE ROLE tributax_rls_probe NOLOGIN");
      await client.query("GRANT SELECT ON parties TO tributax_rls_probe");
      await client.query("SET LOCAL ROLE tributax_rls_probe");
      const without = await client.query("SELECT tenant_id FROM parties");
      expect(without.rows).toHaveLength(0);
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [A]);
      const scoped = await client.query("SELECT DISTINCT tenant_id FROM parties");
      expect(scoped.rows).toEqual([{ tenant_id: A }]);
    } finally {
      await client.query("ROLLBACK"); // desfaz a role de teste
      client.release();
    }
  });
});
