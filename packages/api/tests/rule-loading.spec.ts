import { describe, expect, it } from "vitest";
import { TaxDecisionsController } from "../src/tax-decisions/tax-decisions.controller.js";
import { InMemoryPartyStore } from "../src/parties/parties.controller.js";
import { GeneratedRuleSource, type RuleSource } from "../src/tax-decisions/rule-source.js";
import { DEV_TENANT_ID } from "../src/auth/tenant-store.js";

describe("carga do catálogo", () => {
  it("consulta as regras uma única vez por requisição, qualquer que seja o nº de itens", async () => {
    const parties = new InMemoryPartyStore();
    await parties.save(DEV_TENANT_ID, {
      taxId: "11111111000111",
      legalName: "x",
      type: "COMPANY",
      establishments: [{ address: { state: "MG" }, taxRegimes: [{ regime: "NORMAL", validFrom: "2020-01-01" }] }],
    });
    const inner = new GeneratedRuleSource();
    let loads = 0;
    const counting: RuleSource = {
      loadRules: (ctx) => {
        loads += 1;
        return inner.loadRules(ctx);
      },
    };
    const controller = new TaxDecisionsController(undefined, counting, parties);
    const request = { headers: {}, tributaxTenant: { id: DEV_TENANT_ID, name: "dev", rpmQuota: 0 } };

    const response = await controller.simulate(
      {
        correlationId: "carga",
        context: { issuer: { partyRef: "11111111000111" } },
        items: Array.from({ length: 25 }, () => ({ unitPrice: { amount: 1000 } })),
      },
      request,
    );

    expect(response.items).toHaveLength(25);
    expect(loads).toBe(1);
  });
});
