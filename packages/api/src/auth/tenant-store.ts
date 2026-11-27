import { HttpException } from "@nestjs/common";
import { safeEqual, sha256Hex } from "./secrets.js";

/**
 * Port TenantStore (ADR-009): resolve API key → tenant (empresa cliente).
 * Adapters: EnvTenantStore (chaves estáticas via env, dev) e
 * PostgresTenantStore (@tributax/infrastructure, com quota por tenant).
 * main.ts instala o adapter concreto aqui — guards leem pelo getter.
 */
export interface Tenant {
  readonly id: string;
  readonly name: string;
  /** 0 = usar o limite global (RATE_LIMIT_RPM). */
  readonly rpmQuota: number;
}

export interface TenantStore {
  findByApiKey(apiKey: string): Promise<Tenant | undefined>;
}

/**
 * Chaves estáticas da env TRIBUTAX_API_KEYS — um tenant por chave. Lê a env a
 * cada consulta (testes mudam env). O id deriva da própria chave, e não da
 * posição na lista: remover uma chave nunca entrega os dados de um tenant a
 * outro.
 */
export class EnvTenantStore implements TenantStore {
  private keys(): readonly string[] {
    return (process.env.TRIBUTAX_API_KEYS ?? "")
      .split(",").map((k) => k.trim()).filter((k) => k !== "");
  }

  get configured(): boolean {
    return this.keys().length > 0;
  }

  async findByApiKey(apiKey: string): Promise<Tenant | undefined> {
    const key = this.keys().find((k) => safeEqual(k, apiKey));
    if (key === undefined) return undefined;
    const id = `env-${sha256Hex(key).slice(0, 16)}`;
    return { id, name: id, rpmQuota: 0 };
  }
}

// singleton de composição (main.ts é o único escritor)
let store: TenantStore = new EnvTenantStore();

export function setTenantStore(s: TenantStore): void {
  store = s;
}

export function getTenantStore(): TenantStore {
  return store;
}

export interface RequestWithTenant {
  headers: Record<string, string | undefined>;
  ip?: string;
  socket?: { remoteAddress?: string };
  tributaxTenant?: Tenant;
}

/** Tenant único do modo aberto de desenvolvimento (TRIBUTAX_DEV_OPEN_AUTH=1). */
export const DEV_TENANT_ID = "dev-open";

/**
 * Dono dos dados de uma request. Todo acesso a store passa por aqui —
 * FAIL-CLOSED: sem tenant autenticado (e fora do modo dev explícito) não há
 * "dono padrão" onde clientes diferentes se misturem.
 */
export function tenantIdOf(req: RequestWithTenant): string {
  if (req.tributaxTenant) return req.tributaxTenant.id;
  if (process.env.TRIBUTAX_DEV_OPEN_AUTH === "1") return DEV_TENANT_ID;
  throw new HttpException({ error: "UNAUTHORIZED", message: "request sem tenant autenticado" }, 401);
}
