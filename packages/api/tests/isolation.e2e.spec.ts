import "reflect-metadata";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { APP_GUARD } from "@nestjs/core";
import { ExpressAdapter } from "@nestjs/platform-express";
import request from "supertest";
import { TaxDecisionsController } from "../src/tax-decisions/tax-decisions.controller.js";
import { PartiesController } from "../src/parties/parties.controller.js";
import { RulesAdminController } from "../src/rules/rule-admin.controller.js";
import { TenantsController } from "../src/tenants/tenants.controller.js";
import { WebhooksController } from "../src/webhooks/webhooks.controller.js";
import { ApiKeyGuard } from "../src/auth/api-key.guard.js";
import { RateLimitGuard } from "../src/auth/rate-limit.guard.js";
import { defaultAuditLog } from "../src/audit/audit-log.js";
import { MAX_ITEMS } from "../src/validation/schemas.js";

/**
 * Isolamento entre clientes e validação de entrada, com os guards reais.
 */
const ENV = {
  TRIBUTAX_API_KEYS: "key-tenant-a,key-tenant-b",
  TRIBUTAX_ADMIN_KEY: "root-key",
  TRIBUTAX_ADMIN_KEYS: "ana:ana-key",
  TRIBUTAX_AGENT_KEY: "agent-key",
  RATE_LIMIT_BURST: "10000",
};

const A = { "x-api-key": "key-tenant-a" };
const B = { "x-api-key": "key-tenant-b" };
const CNPJ = "11111111000111";

const party = (state: string, regime: string) => ({
  taxId: CNPJ,
  legalName: "Empresa",
  type: "COMPANY",
  establishments: [{ address: { state }, taxRegimes: [{ regime, validFrom: "2020-01-01" }] }],
});

const calc = (extra: Record<string, unknown> = {}) => ({
  correlationId: "iso",
  asOfDate: "2026-11-26",
  context: { issuer: { partyRef: CNPJ } },
  items: [{ description: "Produto", unitPrice: { amount: 100000 } }],
  ...extra,
});

const draft = {
  tribute: "ICMS",
  name: "Proposta",
  jurisdiction: { scope: "STATE", code: "SE" },
  condition: { kind: "predicate", predicate: "isInternal" },
  effects: [{ type: "applyRate", rateBp: 1800 }],
  validFrom: "2026-01-01",
};

describe("isolamento multi-tenant e validação (e2e)", () => {
  let app: INestApplication;
  const previous = new Map<string, string | undefined>();
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    for (const [k, v] of Object.entries(ENV)) {
      previous.set(k, process.env[k]);
      process.env[k] = v;
    }
    const moduleRef = await Test.createTestingModule({
      controllers: [TaxDecisionsController, PartiesController, RulesAdminController, TenantsController, WebhooksController],
      providers: [
        { provide: APP_GUARD, useClass: ApiKeyGuard },
        { provide: APP_GUARD, useClass: RateLimitGuard },
      ],
    }).compile();
    app = moduleRef.createNestApplication(new ExpressAdapter());
    // porta aberta uma vez: sem isso o supertest abre e fecha o servidor a cada
    // request e as requisições concorrentes se derrubam (ECONNRESET)
    await app.listen(0, "127.0.0.1");
    await http().post("/v1/parties").set(A).send(party("MG", "NORMAL")).expect(201);
  });

  afterAll(async () => {
    await app.close();
    for (const [k, v] of previous) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("B não lê nem sobrescreve o cadastro de A pelo CNPJ", async () => {
    await http().get(`/v1/parties/${CNPJ}`).set(B).expect(400);

    const ofB = await http().post("/v1/parties").set(B).send(party("SP", "SIMPLES_NACIONAL")).expect(201);
    const ofA = await http().get(`/v1/parties/${CNPJ}`).set(A).expect(200);
    expect(ofA.body.id).not.toBe(ofB.body.id);
    await http().get(`/v1/parties/${ofA.body.id}`).set(B).expect(400);

    const result = await http().post("/v1/tax-simulations").set(A).send(calc()).expect(201);
    expect(result.body.inferences[0].value).toBe("MG/NORMAL");
  });

  it("id enviado pelo cliente é ignorado e recadastro mantém o id do servidor", async () => {
    const original = await http().get(`/v1/parties/${CNPJ}`).set(A).expect(200);
    const again = await http().post("/v1/parties").set(A).send({ ...party("MG", "NORMAL"), id: "escolhido" }).expect(201);
    expect(again.body.id).toBe(original.body.id);
  });

  it("B não lê a decisão de A", async () => {
    const dec = await http().post("/v1/tax-decisions").set(A).send(calc()).expect(201);
    await http().get(`/v1/tax-decisions/${dec.body.decisionId}`).set(A).expect(200);
    await http().get(`/v1/tax-decisions/${dec.body.decisionId}`).set(B).expect(400);
  });

  it("a mesma x-idempotency-key é independente por tenant", async () => {
    await http().post("/v1/parties").set(B).send(party("SP", "NORMAL")).expect(201);
    const first = await http().post("/v1/tax-decisions").set(A).set("x-idempotency-key", "pedido-1").send(calc()).expect(201);
    const other = await http().post("/v1/tax-decisions").set(B).set("x-idempotency-key", "pedido-1").send(calc()).expect(201);
    expect(other.body.decisionId).not.toBe(first.body.decisionId);
    expect(other.headers["x-idempotent-replay"]).toBeUndefined();

    const replay = await http().post("/v1/tax-decisions").set(A).set("x-idempotency-key", "pedido-1").send(calc()).expect(201);
    expect(replay.body.decisionId).toBe(first.body.decisionId);
    expect(replay.headers["x-idempotent-replay"]).toBe("true");
  });

  it("mesma chave de idempotência com outro corpo → 409", async () => {
    await http().post("/v1/tax-decisions").set(A).set("x-idempotency-key", "pedido-2").send(calc()).expect(201);
    const conflict = await http()
      .post("/v1/tax-decisions")
      .set(A)
      .set("x-idempotency-key", "pedido-2")
      .send(calc({ correlationId: "outro" }))
      .expect(409);
    expect(conflict.body.error).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("requisições concorrentes com a mesma chave geram uma única decisão", async () => {
    const send = () => http().post("/v1/tax-decisions").set(A).set("x-idempotency-key", "pedido-3").send(calc());
    const results = await Promise.all([send(), send(), send(), send()]);
    expect(new Set(results.map((r) => r.body.decisionId)).size).toBe(1);
  });

  it("quantidade fracionária calcula, arredondando por linha", async () => {
    const res = await http()
      .post("/v1/tax-simulations")
      .set(A)
      .send(calc({ items: [{ description: "Queijo", quantity: 1.5, unitPrice: { amount: 3333 } }] }))
      .expect(201);
    const icms = res.body.items[0].taxes[0];
    expect(icms.basisCents).toBe(5000); // 4999,5 → 5000
    expect(icms.amountCents).toBe(900); // 18%
  });

  it.each([
    ["asOfDate inválido", { asOfDate: "xx" }],
    ["data inexistente", { asOfDate: "2026-02-30" }],
    ["preço negativo", { items: [{ unitPrice: { amount: -100000 } }] }],
    ["sem items", { items: undefined }],
    ["items vazio", { items: [] }],
    ["items não-array", { items: "x" }],
    ["item nulo", { items: [null] }],
    ["sem unitPrice", { items: [{ description: "x" }] }],
    ["preço fracionário em centavos", { items: [{ unitPrice: { amount: 10.5 } }] }],
    ["quantidade zero", { items: [{ quantity: 0, unitPrice: { amount: 1 } }] }],
    ["quantidade com 5 casas", { items: [{ quantity: 1.00001, unitPrice: { amount: 1 } }] }],
    ["valor de linha acima do limite", { items: [{ quantity: 1000, unitPrice: { amount: 100_000_000_000 } }] }],
    ["desconto maior que a linha", { items: [{ unitPrice: { amount: 100 }, discounts: [{ amount: 101 }] }] }],
    ["moeda diferente de BRL", { items: [{ unitPrice: { amount: 100, currency: "USD" } }] }],
    ["itens demais", { items: Array.from({ length: MAX_ITEMS + 1 }, () => ({ unitPrice: { amount: 1 } })) }],
    ["correlationId longo", { correlationId: "x".repeat(129) }],
    ["operation.kind desconhecido", { operation: { kind: "BARTER" } }],
  ])("%s → 400", async (_name, override) => {
    const res = await http().post("/v1/tax-simulations").set(A).send(calc(override)).expect(400);
    expect(res.body.error).toBe("PAYLOAD_VALIDATION");
  });

  it("corpo que não é objeto → 400", async () => {
    await http().post("/v1/tax-simulations").set(A).send([1, 2]).expect(400);
    await http().post("/v1/tax-decisions").set(A).expect(400);
  });

  it("idempotency key longa demais → 400", async () => {
    await http().post("/v1/tax-decisions").set(A).set("x-idempotency-key", "k".repeat(201)).send(calc()).expect(400);
  });

  it("parte malformada → 400", async () => {
    await http().post("/v1/parties").set(A).send({ ...party("XX", "NORMAL") }).expect(400);
    await http().post("/v1/parties").set(A).send({ taxId: "1", legalName: "x", establishments: [null] }).expect(400);
  });

  it("webhooks: decision.created exige tenantId", async () => {
    await http()
      .post("/v1/webhooks")
      .set("x-admin-key", "root-key")
      .send({ url: "https://cliente.example/hook", events: ["decision.created"] })
      .expect(400);
  });

  it("agente de IA lê e propõe DRAFT, mas não transiciona nem administra", async () => {
    const agent = { "x-agent-key": "agent-key" };
    const created = await http()
      .post("/v1/rules")
      .set(agent)
      .send({ ...draft, origin: "LEGISLATION", proposedBy: "HUMAN" })
      .expect(201);
    expect(created.body.rule.origin).toBe("AI_SUGGESTED");
    expect(created.body.rule.status).toBe("DRAFT");
    await http().get("/v1/rules").set(agent).expect(200);
    await http().get("/v1/rules/review-queue").set(agent).expect(200);

    await http()
      .post(`/v1/rules/${created.body.rule.id}/transitions`)
      .set(agent)
      .send({ version: 1, to: "REVIEW", actor: "HUMAN" })
      .expect(403);
    await http().get("/v1/tenants").set(agent).expect(401);
    await http().get("/v1/rules").set("x-admin-key", "agent-key").expect(401);
    await http().get("/v1/rules").set("x-agent-key", "errada").expect(401);
  });

  it("key de tenant não acessa o catálogo", async () => {
    await http().get("/v1/rules").set(A).expect(401);
  });

  it("trilha de auditoria registra a identidade do admin", async () => {
    const ana = { "x-admin-key": "ana-key" };
    const created = await http().post("/v1/rules").set(ana).send(draft).expect(201);
    const id = created.body.rule.id;
    await http().post(`/v1/rules/${id}/transitions`).set(ana).send({ version: 1, to: "REVIEW" }).expect(201);
    await http().post("/v1/tenants").set("x-admin-key", "root-key").send({ name: "ACME" }).expect(201);

    const entries = defaultAuditLog.entries;
    expect(entries).toContainEqual(expect.objectContaining({ actor: "ana", action: "rule.transition", target: `${id}@1` }));
    expect(entries).toContainEqual(expect.objectContaining({ actor: "admin", action: "tenant.create" }));
    expect(JSON.stringify(entries)).not.toContain("apiKey");
  });
});
