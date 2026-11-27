import "reflect-metadata";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Test } from "@nestjs/testing";
import { APP_GUARD } from "@nestjs/core";
import { ExpressAdapter, type NestExpressApplication } from "@nestjs/platform-express";
import request from "supertest";
import { DocsController } from "../src/docs/docs.controller.js";
import { RateLimitGuard } from "../src/auth/rate-limit.guard.js";
import { configureHttp } from "../src/http-setup.js";

describe("IP do cliente atrás de proxy (rate limit)", () => {
  const BURST = process.env.RATE_LIMIT_BURST;
  const RPM = process.env.RATE_LIMIT_RPM;
  let app: NestExpressApplication | undefined;

  beforeEach(() => {
    process.env.RATE_LIMIT_BURST = "1";
    process.env.RATE_LIMIT_RPM = "1";
  });
  afterEach(async () => {
    await app?.close();
    for (const [k, v] of [["RATE_LIMIT_BURST", BURST], ["RATE_LIMIT_RPM", RPM]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  async function start(env: NodeJS.ProcessEnv): Promise<(ip: string) => Promise<number>> {
    const moduleRef = await Test.createTestingModule({
      controllers: [DocsController],
      providers: [{ provide: APP_GUARD, useClass: RateLimitGuard }],
    }).compile();
    const created = moduleRef.createNestApplication<NestExpressApplication>(new ExpressAdapter(), { bodyParser: false });
    app = created;
    configureHttp(created, env);
    await created.listen(0, "127.0.0.1");
    return async (ip) =>
      (await request(created.getHttpServer()).get("/openapi.yaml").set("x-forwarded-for", ip)).status;
  }

  it("com TRIBUTAX_TRUST_PROXY=1, cada cliente tem o próprio limite", async () => {
    const get = await start({ TRIBUTAX_TRUST_PROXY: "1" });
    expect(await get("203.0.113.1")).toBe(200);
    expect(await get("203.0.113.2")).toBe(200);
    expect(await get("203.0.113.1")).toBe(429);
  });

  it("sem o opt-in, o header é ignorado e não escapa do limite", async () => {
    const get = await start({});
    expect(await get("203.0.113.1")).toBe(200);
    expect(await get("203.0.113.2")).toBe(429);
  });
});
