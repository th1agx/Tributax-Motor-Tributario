import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { ExpressAdapter, type NestExpressApplication } from "@nestjs/platform-express";
import { TaxDecisionsModule, DECISION_STORE, RULE_SOURCE } from "./tax-decisions/tax-decisions.controller.js";
import { PartiesController, PARTY_STORE } from "./parties/parties.controller.js";
import { RulesAdminController, RULE_CATALOG } from "./rules/rule-admin.controller.js";
import { DocsController } from "./docs/docs.controller.js";
import { DOCS_FILES, type DocsFiles } from "./docs/docs-files.js";
import { setTenantStore } from "./auth/tenant-store.js";
import { TenantsController, TENANT_ADMIN_STORE } from "./tenants/tenants.controller.js";
import { WebhooksController } from "./webhooks/webhooks.controller.js";
import { AUDIT_LOG } from "./audit/audit-log.js";
import type { Composition } from "./composition.js";
import { configureHttp } from "./http-setup.js";

/** Monta a aplicação HTTP — comum ao processo Node e ao Worker. */
export async function createApp(
  deps: Composition,
  /** Ausente, a documentação é lida da pasta docs/. */
  docs?: DocsFiles,
): Promise<NestExpressApplication> {
  setTenantStore(deps.tenants);
  const app = await NestFactory.create<NestExpressApplication>(
    {
      module: TaxDecisionsModule,
      controllers: [PartiesController, RulesAdminController, DocsController, TenantsController, WebhooksController],
      providers: [
        { provide: DECISION_STORE, useValue: deps.decisions },
        { provide: RULE_SOURCE, useValue: deps.ruleSource },
        { provide: PARTY_STORE, useValue: deps.parties },
        { provide: RULE_CATALOG, useValue: deps.ruleCatalog },
        { provide: AUDIT_LOG, useValue: deps.audit },
        ...(deps.tenantAdmin ? [{ provide: TENANT_ADMIN_STORE, useValue: deps.tenantAdmin }] : []),
        ...(docs ? [{ provide: DOCS_FILES, useValue: docs }] : []),
      ],
    },
    // adapter explícito: o carregamento automático usa require dinâmico, que
    // um empacotador não consegue seguir
    new ExpressAdapter(),
    // erro de inicialização é lançado para quem chamou, em vez de encerrar o processo
    { abortOnError: false },
  );
  configureHttp(app);
  return app;
}
