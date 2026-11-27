import type { NestExpressApplication } from "@nestjs/platform-express";
import { BrandedExceptionFilter } from "./branding.exception.filter.js";

/** Comporta o máximo de itens de uma requisição com folga. */
const BODY_LIMIT = "1mb";

/** Configuração HTTP comum ao boot e aos testes. */
export function configureHttp(app: NestExpressApplication, env: NodeJS.ProcessEnv = process.env): void {
  // Atrás de um proxy (Worker da Cloudflare), o IP do cliente chega em
  // X-Forwarded-For. Opt-in: sem proxy na frente, qualquer um forjaria o
  // header e escaparia do rate limit.
  if (env.TRIBUTAX_TRUST_PROXY === "1") app.set("trust proxy", 1);
  app.useBodyParser("json", { limit: BODY_LIMIT });
  app.useGlobalFilters(new BrandedExceptionFilter());
}
