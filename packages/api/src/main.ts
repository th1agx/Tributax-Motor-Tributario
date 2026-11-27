import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { TaxDecisionsModule, DECISION_STORE, RULE_SOURCE } from "./tax-decisions/tax-decisions.controller.js";
import { PartiesController, PARTY_STORE } from "./parties/parties.controller.js";
import { RulesAdminController, RULE_CATALOG } from "./rules/rule-admin.controller.js";
import { DocsController } from "./docs/docs.controller.js";
import { setTenantStore } from "./auth/tenant-store.js";
import { TenantsController, TENANT_ADMIN_STORE } from "./tenants/tenants.controller.js";
import { WebhooksController } from "./webhooks/webhooks.controller.js";
import { BrandedExceptionFilter } from "./branding.exception.filter.js";
import { AUDIT_LOG } from "./audit/audit-log.js";
import { compose } from "./composition.js";

/** Comporta o máximo de itens de uma requisição com folga. */
const BODY_LIMIT = "1mb";

async function bootstrap(): Promise<void> {
  const deps = await compose();
  setTenantStore(deps.tenants);

  const app = await NestFactory.create<NestExpressApplication>({
    module: TaxDecisionsModule,
    controllers: [PartiesController, RulesAdminController, DocsController, TenantsController, WebhooksController],
    providers: [
      { provide: DECISION_STORE, useValue: deps.decisions },
      { provide: RULE_SOURCE, useValue: deps.ruleSource },
      { provide: PARTY_STORE, useValue: deps.parties },
      { provide: RULE_CATALOG, useValue: deps.ruleCatalog },
      { provide: AUDIT_LOG, useValue: deps.audit },
      ...(deps.tenantAdmin ? [{ provide: TENANT_ADMIN_STORE, useValue: deps.tenantAdmin }] : []),
    ],
  });
  app.useBodyParser("json", { limit: BODY_LIMIT });
  app.useGlobalFilters(new BrandedExceptionFilter());
  app.enableShutdownHooks();
  await app.listen(Number(process.env.PORT ?? 3000));
}

bootstrap().catch((e: unknown) => {
  console.error(`[tributax] boot abortado: ${(e as Error).message}`);
  process.exit(1);
});
