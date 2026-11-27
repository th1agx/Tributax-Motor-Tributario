import { assertKeySeparation } from "./auth/admin-identity.js";
import { EnvTenantStore, type TenantStore } from "./auth/tenant-store.js";
import { defaultAuditLog, type AuditLog } from "./audit/audit-log.js";
import { InMemoryDecisionStore, type DecisionStore } from "./tax-decisions/decision-store.js";
import { GeneratedRuleSource, type RuleSource } from "./tax-decisions/rule-source.js";
import { InMemoryPartyStore, type Party, type PartyStore } from "./parties/parties.controller.js";
import { defaultRuleCatalog, type RuleCatalogStore } from "./rules/rule-admin.controller.js";
import type { TaxCalculationResponse } from "./tax-decisions/tax-decisions.controller.js";
import type { TenantAdminStore } from "./tenants/tenants.controller.js";
import type { PostgresDecisionStore } from "@tributax/infrastructure";

export interface Composition {
  readonly decisions: DecisionStore;
  readonly ruleSource: RuleSource;
  readonly parties: PartyStore;
  readonly ruleCatalog: RuleCatalogStore;
  readonly tenants: TenantStore;
  readonly tenantAdmin?: TenantAdminStore;
  readonly audit: AuditLog;
  close(): Promise<void>;
}

/**
 * Composição (ADR-002): único lugar que conhece adapters concretos.
 *
 * FAIL-CLOSED: com DATABASE_URL, banco inacessível ou sem migrations derruba
 * o boot — nunca há queda silenciosa para memória (que calcularia com outro
 * catálogo e perderia decisões). Sem DATABASE_URL, o modo em memória exige o
 * opt-in explícito TRIBUTAX_ALLOW_IN_MEMORY=1.
 */
export async function compose(env: NodeJS.ProcessEnv = process.env): Promise<Composition> {
  assertKeySeparation();
  const url = env.DATABASE_URL;
  if (!url) {
    if (env.TRIBUTAX_ALLOW_IN_MEMORY !== "1") {
      throw new Error(
        "DATABASE_URL ausente — configure o Postgres ou, apenas em desenvolvimento, " +
          "defina TRIBUTAX_ALLOW_IN_MEMORY=1 (nada é persistido)",
      );
    }
    console.warn("[tributax] modo em memória: nada é persistido (TRIBUTAX_ALLOW_IN_MEMORY=1)");
    return {
      decisions: new InMemoryDecisionStore(),
      ruleSource: new GeneratedRuleSource(),
      parties: new InMemoryPartyStore(),
      ruleCatalog: defaultRuleCatalog,
      tenants: new EnvTenantStore(),
      audit: defaultAuditLog,
      close: async () => {},
    };
  }

  const infra = await import("@tributax/infrastructure");
  const pool = infra.createPool(url); // um único pool para todos os adapters
  try {
    await infra.assertSchema(pool);
    if (await infra.bypassesRowSecurity(pool)) {
      console.warn(
        "[tributax] a role do Postgres ignora Row Level Security — o isolamento depende só do filtro " +
          "da aplicação; use uma role sem SUPERUSER/BYPASSRLS (docs/deploy.md)",
      );
    }
  } catch (e) {
    await pool.end().catch(() => {});
    throw new Error(
      `Postgres inacessível ou sem migrations: ${(e as Error).message} — ` +
        "rode \"npx drizzle-kit migrate\" e \"node scripts/migrate-custom.mjs\"",
    );
  }

  const ruleCatalog = new infra.PostgresRuleAdminStore(pool);
  const tenantStore = new infra.PostgresTenantStore(pool);
  const parties = new infra.PostgresPartyStore(pool);
  return {
    decisions: decisionStore(new infra.PostgresDecisionStore(pool)),
    ruleSource: new infra.PostgresRuleSource(pool),
    parties: {
      save: async (tenantId, party) => ({ ...party, id: (await parties.save(tenantId, party)).id }),
      findByIdOrTaxId: async (tenantId, ref) =>
        (await parties.findByIdOrTaxId(tenantId, ref)) as Party | undefined,
    },
    ruleCatalog,
    tenants: tenantStore,
    tenantAdmin: tenantStore,
    audit: new infra.PostgresAuditLog(pool),
    close: () => pool.end(),
  };
}

/** Concilia o port (resposta com asOfDate string) com o adapter de infra. */
function decisionStore(inner: PostgresDecisionStore): DecisionStore {
  const idempotent = (found: { response: unknown; requestHash: string }) => ({
    response: found.response as TaxCalculationResponse,
    requestHash: found.requestHash,
  });
  return {
    async save(tenantId, response, idempotency) {
      const { replayOf } = await inner.save(
        tenantId,
        {
          decisionId: response.decisionId,
          correlationId: response.correlationId,
          engineVersion: response.engineVersion,
          rulesetHash: response.rulesetHash,
          asOfDate: new Date(`${response.asOfDate}T00:00:00Z`),
          derivedTier: response.derivedTier,
          response,
        },
        idempotency,
      );
      return replayOf ? { replayOf: idempotent(replayOf) } : {};
    },
    async findById(tenantId, decisionId) {
      const row = await inner.findById(tenantId, decisionId);
      return row?.response as TaxCalculationResponse | undefined;
    },
    async findByIdempotencyKey(tenantId, key) {
      const found = await inner.findByIdempotencyKey(tenantId, key);
      return found ? idempotent(found) : undefined;
    },
  };
}
