import { BadRequestException, Body, Controller, Get, Module, Optional, Inject, Param, Post, Req } from "@nestjs/common";
import { randomUUID } from "node:crypto";
import type { TaxRegime, Uf } from "@tributax/domain";
import { tenantIdOf, type RequestWithTenant } from "../auth/tenant-store.js";
import { parseParty } from "../validation/schemas.js";

/**
 * /v1/parties — perfil de partes (payload-spec §13). Regimes são intervalos
 * temporais disjuntos; a decisão datada usa o regime vigente NA DATA da
 * operação, não o atual. Port PartyStore: in-memory default, Postgres em
 * produção (composição no main.ts).
 */
export const PARTY_STORE = "PARTY_STORE";

export interface PartyRegimeInterval {
  readonly regime: TaxRegime;
  readonly validFrom: string; // ISO date
  readonly validTo?: string;
}

export interface PartyEstablishment {
  readonly address: { readonly state: Uf; readonly city?: string };
  readonly taxRegimes: readonly PartyRegimeInterval[];
  readonly municipalRegistration?: string;
}

export interface Party {
  readonly id?: string;
  readonly taxId: string;
  readonly legalName: string;
  readonly type: "COMPANY" | "INDIVIDUAL_ENTREPRENEUR" | "INDIVIDUAL" | "MEI";
  readonly establishments: readonly PartyEstablishment[];
}

/**
 * Perfis pertencem a um tenant: o mesmo CNPJ pode existir em clientes
 * diferentes, cada um com o seu cadastro. Dentro do tenant o CNPJ é único e
 * recadastrar atualiza o perfil mantendo o id.
 */
export interface PartyStore {
  save(tenantId: string, party: Party): Promise<Party>;
  findByIdOrTaxId(tenantId: string, ref: string): Promise<Party | undefined>;
}

export class InMemoryPartyStore implements PartyStore {
  private readonly tenants = new Map<string, Map<string, Party>>();

  async save(tenantId: string, party: Party): Promise<Party> {
    const parties = this.tenants.get(tenantId) ?? new Map<string, Party>();
    this.tenants.set(tenantId, parties);
    const saved = { ...party, id: parties.get(party.taxId)?.id ?? randomUUID() };
    parties.set(saved.taxId, saved);
    return saved;
  }

  async findByIdOrTaxId(tenantId: string, ref: string): Promise<Party | undefined> {
    const parties = this.tenants.get(tenantId);
    return parties?.get(ref) ?? [...(parties?.values() ?? [])].find((p) => p.id === ref);
  }
}

/**
 * Instância default COMPARTILHADA: sem DI explícito, PartiesController e
 * TaxDecisionsController precisam enxergar os mesmos perfis.
 */
export const defaultPartyStore = new InMemoryPartyStore();

/** Regime vigente do estabelecimento na data — ou undefined se lacuna. */
export function regimeAt(establishment: PartyEstablishment, asOf: Date): TaxRegime | undefined {
  const day = asOf.toISOString().slice(0, 10);
  return establishment.taxRegimes.find(
    (r) => r.validFrom <= day && (r.validTo === undefined || day < r.validTo),
  )?.regime;
}

/** Emissor resolvido de um party para uma data de operação. */
export interface IssuerProfile {
  readonly state: Uf;
  readonly regime: TaxRegime;
}

export function issuerProfileAt(party: Party, asOf: Date): IssuerProfile | undefined {
  const est = party.establishments[0];
  if (!est) return undefined;
  const regime = regimeAt(est, asOf);
  if (!regime) return undefined;
  return { state: est.address.state, regime };
}

@Controller("/v1/parties")
export class PartiesController {
  private readonly store: PartyStore;

  constructor(@Optional() @Inject(PARTY_STORE) store?: PartyStore) {
    this.store = store ?? defaultPartyStore;
  }

  @Post()
  async create(@Body() body: unknown, @Req() request: RequestWithTenant): Promise<Party> {
    return this.store.save(tenantIdOf(request), parseParty(body));
  }

  @Get(":ref")
  async find(@Param("ref") ref: string, @Req() request: RequestWithTenant): Promise<Party> {
    const found = await this.store.findByIdOrTaxId(tenantIdOf(request), ref);
    if (!found) throw new BadRequestException({ error: "NOT_FOUND", message: `parte ${ref} não encontrada` });
    return found;
  }
}

@Module({ controllers: [PartiesController] })
export class PartiesModule {}
