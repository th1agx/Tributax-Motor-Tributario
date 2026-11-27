import { BadRequestException, Body, Controller, Get, Inject, Module, Optional, Param, Post, Req, UnauthorizedException, UseGuards } from "@nestjs/common";
import { AgentAllowed, CatalogGuard } from "../auth/catalog.guard.js";
import { Public } from "../auth/api-key.guard.js";
import type { Actor, RequestWithActor } from "../auth/admin-identity.js";
import { audit, AUDIT_LOG, defaultAuditLog, type AuditLog } from "../audit/audit-log.js";
import { compile } from "@tributax/domain";
import { icmsRuleCatalog, pisCofinsRuleCatalog, issRetentionRuleCatalog, ipiRuleCatalog, ibsCbsRuleCatalog, issRuleCatalog } from "@tributax/domain";
import type { FiscalContext, SpecJson, TaxRule } from "@tributax/domain";
import { DateRange } from "@tributax/domain";
import { defaultWebhookRegistry } from "../webhooks/webhooks.controller.js";

/**
 * /v1/rules — authoring e workflow do catálogo (ADR-004/012).
 *
 * Invariáveis de domínio aplicadas aqui:
 * 1. Condição precisa compilar contra o vocabulário vigente (falha em carga).
 * 2. Regra APPROVED exige fundamento legal.
 * 3. Agente de IA só cria DRAFT e NUNCA aprova (ADR-012) — garantido pela
 *    credencial própria dele, que não alcança a rota de transições.
 * 4. Transições seguem a máquina de estados; vigência disjunta é garantida
 *    pela constraint EXCLUDE do Postgres quando o catálogo é persistido.
 */
export const RULE_CATALOG = "RULE_CATALOG";

export type RuleStatus = TaxRule["status"];

/** Transições permitidas da máquina de estados. */
const TRANSITIONS: Record<RuleStatus, readonly RuleStatus[]> = {
  DRAFT: ["REVIEW", "DEPRECATED"],
  REVIEW: ["APPROVED", "DRAFT"],
  APPROVED: ["ACTIVE", "DRAFT"],
  ACTIVE: ["DEPRECATED", "REVOKED"],
  DEPRECATED: [],
  REVOKED: [],
};

export interface RuleDraftInput {
  readonly tribute: TaxRule["tribute"];
  readonly name: string;
  readonly jurisdiction: TaxRule["jurisdiction"];
  readonly condition: SpecJson;
  readonly effects: TaxRule["effects"];
  readonly priority?: number;
  readonly validFrom: string;
  readonly validTo?: string;
  readonly legalBasis?: TaxRule["legalBasis"];
  readonly reviewReason?: string;
  readonly origin?: TaxRule["origin"];
  readonly proposedBy?: "AI_AGENT" | "HUMAN";
}

export interface RuleCatalogStore {
  create(input: RuleDraftInput): Promise<TaxRule>;
  list(): Promise<readonly TaxRule[]>;
  transition(id: string, version: number, to: RuleStatus, actor: "AI_AGENT" | "HUMAN"): Promise<TaxRule>;
  loadRules(ctx: FiscalContext): Promise<readonly TaxRule[]>; // também é RuleSource
}

/** Catálogo in-memory compartilhado (authoring + cálculo), pré-semeado. */
export class InMemoryRuleCatalog implements RuleCatalogStore {
  private readonly rules = new Map<string, TaxRule>();
  private seq = 0;

  constructor(seed: readonly TaxRule[] = [...icmsRuleCatalog(), ...pisCofinsRuleCatalog(), ...issRetentionRuleCatalog(), ...ipiRuleCatalog(), ...ibsCbsRuleCatalog(), ...issRuleCatalog()]) {
    for (const r of seed) this.rules.set(`${r.id}@${r.version}`, r);
  }

  async create(input: RuleDraftInput): Promise<TaxRule> {
    const rule: TaxRule = {
      id: `RULE-${++this.seq}-${Date.now().toString(36)}`,
      version: 1,
      tribute: input.tribute,
      name: input.name,
      jurisdiction: input.jurisdiction,
      condition: input.condition,
      effects: input.effects,
      priority: input.priority ?? 0,
      validity: DateRange.from(new Date(input.validFrom), input.validTo ? new Date(input.validTo) : undefined),
      status: "DRAFT",
      origin: input.origin ?? (input.proposedBy === "AI_AGENT" ? "AI_SUGGESTED" : "MANUAL"),
      ...(input.legalBasis ? { legalBasis: input.legalBasis } : {}),
      ...(input.reviewReason ? { reviewReason: input.reviewReason } : {}),
    };
    this.rules.set(`${rule.id}@1`, rule);
    return rule;
  }

  async list(): Promise<readonly TaxRule[]> {
    return [...this.rules.values()];
  }

  async transition(id: string, version: number, to: RuleStatus, actor: "AI_AGENT" | "HUMAN"): Promise<TaxRule> {
    const key = `${id}@${version}`;
    const current = this.rules.get(key);
    if (!current) throw new Error(`regra ${key} não encontrada`);

    if (!TRANSITIONS[current.status].includes(to)) {
      throw new Error(`transição inválida: ${current.status} → ${to}`);
    }
    if (to === "APPROVED" && actor !== "HUMAN") {
      throw new Error("apenas HUMAN pode aprovar regra (ADR-012)");
    }
    if (to === "APPROVED" && !current.legalBasis) {
      throw new Error("regra sem fundamento legal não pode ser APPROVED");
    }
    const updated = { ...current, status: to };
    this.rules.set(key, updated);
    return updated;
  }

  async loadRules(ctx: FiscalContext): Promise<readonly TaxRule[]> {
    return [...this.rules.values()].filter(
      (r) => r.status === "ACTIVE" && r.validity.contains(ctx.asOfDate),
    );
  }
}

export const defaultRuleCatalog = new InMemoryRuleCatalog();

/** Validação de entrada de rascunho — falha em carga, nunca em cálculo. */
export function validateDraft(input: RuleDraftInput): void {
  if (!input?.name || !input?.tribute) {
    throw new BadRequestException({ error: "PAYLOAD_VALIDATION", message: "name e tribute são obrigatórios" });
  }
  try {
    compile(input.condition);
  } catch (e) {
    throw new BadRequestException({
      error: "CONDITION_INVALID",
      message: `condição não compila contra o vocabulário: ${(e as Error).message}`,
    });
  }
  if (!input.effects?.length) {
    throw new BadRequestException({ error: "PAYLOAD_VALIDATION", message: "ao menos 1 efeito é obrigatório" });
  }
  const from = Date.parse(input.validFrom);
  if (Number.isNaN(from) || (input.validTo !== undefined && !(Date.parse(input.validTo) > from))) {
    throw new BadRequestException({
      error: "PAYLOAD_VALIDATION",
      message: "validFrom deve ser uma data válida e validTo, quando informado, posterior a ela",
    });
  }
  if (!input.jurisdiction?.scope) {
    throw new BadRequestException({ error: "PAYLOAD_VALIDATION", message: "jurisdiction.scope é obrigatório" });
  }
  if (input.proposedBy === "AI_AGENT" && input.origin && input.origin !== "AI_SUGGESTED") {
    throw new BadRequestException({
      error: "POLICY",
      message: "agente de IA só propõe regras AI_SUGGESTED (ADR-012)",
    });
  }
}

/**
 * Catálogo de regras é GLOBAL (compartilhado por todos os tenants): exige
 * credencial de catálogo, NÃO a key de tenant (auditoria 3.7). Admin faz tudo;
 * o agente de IA usa a própria chave e só lê e propõe DRAFT.
 */
@Public()
@UseGuards(CatalogGuard)
@Controller("/v1/rules")
export class RulesAdminController {
  private readonly catalog: RuleCatalogStore;
  private readonly auditLog: AuditLog;

  constructor(
    @Optional() @Inject(RULE_CATALOG) catalog?: RuleCatalogStore,
    @Optional() @Inject(AUDIT_LOG) auditLog?: AuditLog,
  ) {
    this.catalog = catalog ?? defaultRuleCatalog;
    this.auditLog = auditLog ?? defaultAuditLog;
  }

  @AgentAllowed()
  @Post()
  async create(
    @Body() body: RuleDraftInput,
    @Req() req: RequestWithActor,
  ): Promise<{ rule: TaxRule; transitionUrl: string }> {
    const actor = actorOf(req);
    const input: RuleDraftInput =
      actor.kind === "AI_AGENT" ? { ...body, proposedBy: "AI_AGENT", origin: "AI_SUGGESTED" } : body;
    validateDraft(input);
    const rule = await this.catalog.create(input);
    await audit(this.auditLog, {
      actor: actor.id,
      action: "rule.create",
      target: `${rule.id}@${rule.version}`,
      details: { origin: rule.origin, tribute: rule.tribute },
    });
    void defaultWebhookRegistry.emit("rule.proposal.created", { ruleId: rule.id, origin: rule.origin });
    return { rule, transitionUrl: `/v1/rules/${rule.id}/transitions` };
  }

  @AgentAllowed()
  @Get()
  async list(): Promise<readonly TaxRule[]> {
    return this.catalog.list();
  }

  /**
   * Fila de triagem humana (ADR-012 §3): propostas pendentes, IA primeiro
   * (origem AI_SUGGESTED + reviewReason é a fila de trabalho do editor).
   * Aprovar/rejeitar continua em POST /v1/rules/:id/transitions.
   */
  @AgentAllowed()
  @Get("review-queue")
  async reviewQueue(): Promise<{
    queue: readonly {
      rule: TaxRule;
      suggestedByAi: boolean;
      nextTransitions: readonly RuleStatus[];
    }[];
  }> {
    const pending = (await this.catalog.list())
      .filter((r) => r.status === "DRAFT" || r.status === "REVIEW")
      .sort((a, b) => Number(b.origin === "AI_SUGGESTED") - Number(a.origin === "AI_SUGGESTED"));
    return {
      queue: pending.map((rule) => ({
        rule,
        suggestedByAi: rule.origin === "AI_SUGGESTED",
        nextTransitions: TRANSITIONS[rule.status],
      })),
    };
  }

  @Post(":id/transitions")
  async transition(
    @Param("id") id: string,
    @Body() body: { version: number; to: RuleStatus },
    @Req() req: RequestWithActor,
  ): Promise<TaxRule> {
    const actor = actorOf(req);
    if (!body?.version || !body?.to) {
      throw new BadRequestException({ error: "PAYLOAD_VALIDATION", message: "version e to são obrigatórios" });
    }
    let updated: TaxRule;
    try {
      updated = await this.catalog.transition(id, body.version, body.to, actor.kind);
    } catch (e) {
      throw new BadRequestException({ error: "TRANSITION_INVALID", message: (e as Error).message });
    }
    await audit(this.auditLog, {
      actor: actor.id,
      action: "rule.transition",
      target: `${id}@${body.version}`,
      details: { to: body.to },
    });
    return updated;
  }
}

function actorOf(req: RequestWithActor): Actor {
  if (!req.tributaxActor) {
    throw new UnauthorizedException({ error: "UNAUTHORIZED", message: "ator não identificado" });
  }
  return req.tributaxActor;
}

@Module({ controllers: [RulesAdminController] })
export class RulesAdminModule {}
