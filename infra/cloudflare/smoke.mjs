// Teste de fumaça do Worker contra um banco migrado e com seed.
// Uso: node smoke.mjs <url> <admin-key>
import assert from "node:assert/strict";

const [base = "http://127.0.0.1:8787", adminKey = ""] = process.argv.slice(2);

async function call(method, path, headers = {}, body) {
  const response = await fetch(base + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, headers: response.headers, json, text };
}

async function expect(status, method, path, headers, body) {
  const result = await call(method, path, headers, body);
  assert.equal(result.status, status, `${method} ${path} → ${result.status}: ${result.text.slice(0, 300)}`);
  console.log(`ok ${status} ${method} ${path}`);
  return result;
}

for (const path of ["/openapi.yaml", "/docs", "/llms.txt", "/docs/contracts/payload-spec.md"]) {
  await expect(200, "GET", path);
}
await expect(501, "GET", "/v1/webhooks", { "x-admin-key": adminKey });

const created = await expect(201, "POST", "/v1/tenants", { "x-admin-key": adminKey }, { name: `smoke-${Date.now()}` });
const key = { "x-api-key": created.json.apiKey };
const taxId = "11111111000111";
await expect(201, "POST", "/v1/parties", key, {
  taxId,
  legalName: "Smoke",
  establishments: [{ address: { state: "MG" }, taxRegimes: [{ regime: "NORMAL", validFrom: "2020-01-01" }] }],
});
const payload = {
  correlationId: "smoke",
  asOfDate: "2026-06-01",
  context: { issuer: { partyRef: taxId }, recipient: { address: { state: "SP" } } },
  items: [{ unitPrice: { amount: 100000 } }],
};
const idempotency = { ...key, "x-idempotency-key": "smoke-1" };
const first = await expect(201, "POST", "/v1/tax-decisions", idempotency, payload);
assert.equal(first.json.items[0].taxes.find((t) => t.tax === "ICMS").amountCents, 12000);
const replay = await expect(201, "POST", "/v1/tax-decisions", idempotency, payload);
assert.equal(replay.json.decisionId, first.json.decisionId);
await expect(200, "GET", `/v1/tax-decisions/${first.json.decisionId}`, key);
await expect(401, "POST", "/v1/tax-simulations", {}, payload);
await expect(400, "POST", "/v1/tax-simulations", key, { correlationId: "x" });
// desativa o tenant criado pelo teste
await expect(200, "PATCH", `/v1/tenants/${created.json.tenant.id}`, { "x-admin-key": adminKey }, { active: false });
console.log("Worker: todas as verificações passaram");
