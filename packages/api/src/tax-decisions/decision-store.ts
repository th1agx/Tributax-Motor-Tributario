import type { TaxCalculationResponse } from "./tax-decisions.controller.js";

/**
 * Port — persistência de decisões (ADR-002: domínio/aplicação não conhecem
 * infra). Adapters: InMemoryDecisionStore (dev, testes) e o Postgres do
 * @tributax/infrastructure em produção.
 *
 * Toda operação é escopada por tenant: decisão e chave de idempotência de um
 * cliente não existem para os demais.
 */
export interface IdempotencyRef {
  readonly key: string;
  /** Hash do corpo: a mesma chave com outro corpo é erro, não replay. */
  readonly requestHash: string;
}

export interface IdempotentDecision {
  readonly response: TaxCalculationResponse;
  readonly requestHash: string;
}

export interface DecisionStore {
  /**
   * Persiste a decisão. Se outra requisição já gravou a mesma chave de
   * idempotência, nada é gravado e a decisão original volta em `replayOf`.
   */
  save(
    tenantId: string,
    response: TaxCalculationResponse,
    idempotency?: IdempotencyRef,
  ): Promise<{ readonly replayOf?: IdempotentDecision }>;
  findById(tenantId: string, decisionId: string): Promise<TaxCalculationResponse | undefined>;
  findByIdempotencyKey(tenantId: string, key: string): Promise<IdempotentDecision | undefined>;
}

export class InMemoryDecisionStore implements DecisionStore {
  private readonly byId = new Map<string, TaxCalculationResponse>();
  private readonly byKey = new Map<string, IdempotentDecision>();

  async save(
    tenantId: string,
    response: TaxCalculationResponse,
    idempotency?: IdempotencyRef,
  ): Promise<{ replayOf?: IdempotentDecision }> {
    if (idempotency) {
      const slot = scoped(tenantId, idempotency.key);
      const prior = this.byKey.get(slot);
      if (prior) return { replayOf: prior };
      this.byKey.set(slot, { response, requestHash: idempotency.requestHash });
    }
    this.byId.set(scoped(tenantId, response.decisionId), response);
    return {};
  }

  async findById(tenantId: string, decisionId: string): Promise<TaxCalculationResponse | undefined> {
    return this.byId.get(scoped(tenantId, decisionId));
  }

  async findByIdempotencyKey(tenantId: string, key: string): Promise<IdempotentDecision | undefined> {
    return this.byKey.get(scoped(tenantId, key));
  }
}

function scoped(tenantId: string, ref: string): string {
  return JSON.stringify([tenantId, ref]);
}
