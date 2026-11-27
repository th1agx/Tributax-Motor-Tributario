import { afterEach, describe, expect, it } from "vitest";
import { compose } from "../src/composition.js";

describe("composição — boot fail-closed", () => {
  const ENV = process.env.TRIBUTAX_AGENT_KEY;
  const ADMIN = process.env.TRIBUTAX_ADMIN_KEY;
  afterEach(() => {
    for (const [k, v] of [["TRIBUTAX_AGENT_KEY", ENV], ["TRIBUTAX_ADMIN_KEY", ADMIN]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("sem DATABASE_URL e sem opt-in, não sobe", async () => {
    await expect(compose({})).rejects.toThrow(/TRIBUTAX_ALLOW_IN_MEMORY/);
  });

  it("modo em memória só com opt-in explícito", async () => {
    const deps = await compose({ TRIBUTAX_ALLOW_IN_MEMORY: "1" });
    expect(deps.tenantAdmin).toBeUndefined();
    await deps.close();
  });

  it("Postgres inacessível derruba o boot — mesmo com o opt-in de memória", async () => {
    await expect(
      compose({ DATABASE_URL: "postgres://u:p@127.0.0.1:1/x", TRIBUTAX_ALLOW_IN_MEMORY: "1" }),
    ).rejects.toThrow(/Postgres inacessível/);
  });

  it("chave do agente igual à de admin derruba o boot", async () => {
    process.env.TRIBUTAX_ADMIN_KEY = "mesma";
    process.env.TRIBUTAX_AGENT_KEY = "mesma";
    await expect(compose({ TRIBUTAX_ALLOW_IN_MEMORY: "1" })).rejects.toThrow(/TRIBUTAX_AGENT_KEY/);
  });
});
