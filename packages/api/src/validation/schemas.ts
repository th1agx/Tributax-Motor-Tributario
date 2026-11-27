import { BadRequestException } from "@nestjs/common";
import { z } from "zod";
import { lineGrossCents } from "@tributax/domain";
import type { TaxCalculationRequest } from "../tax-decisions/tax-decision.request.js";
import type { Party } from "../parties/parties.controller.js";

/**
 * Validação de contrato na borda: entrada inválida vira 400 com o campo
 * apontado — nunca erro 500 nem imposto calculado sobre lixo.
 */

/** Máximo de itens por requisição (limite de itens de uma NF-e). */
export const MAX_ITEMS = 990;
/**
 * Teto por valor/linha (R$ 1 bilhão): mantém base × alíquota dentro dos
 * inteiros seguros do JavaScript.
 */
export const MAX_CENTS = 100_000_000_000;
const MAX_IDEMPOTENCY_KEY = 200;

const UF = z.enum(["AC","AL","AM","AP","BA","CE","DF","ES","GO","MA","MG","MS","MT","PA","PB","PE","PI","PR","RJ","RN","RO","RR","RS","SC","SE","SP","TO"]);
const REGIME = z.enum(["NORMAL", "SIMPLES_NACIONAL", "MEI", "LUCRO_PRESUMIDO", "LUCRO_REAL"]);

const text = (max: number) => z.string().min(1).max(max);
const cents = z.number().int().min(0).max(MAX_CENTS);

function isCalendarDate(day: string): boolean {
  const parsed = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === day;
}

const INVALID_DATE = "data inválida (use AAAA-MM-DD)";
const dateOnly = z.string().refine((v) => /^\d{4}-\d{2}-\d{2}$/.test(v) && isCalendarDate(v), INVALID_DATE);
const dateOrDateTime = z.string().refine(
  (v) => /^\d{4}-\d{2}-\d{2}($|T)/.test(v) && isCalendarDate(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)),
  INVALID_DATE,
);

const sum = (list: readonly { amount?: number | undefined }[] | undefined): number =>
  (list ?? []).reduce((acc, d) => acc + (d.amount ?? 0), 0);

const item = z
  .object({
    id: z.union([text(64), z.number()]).optional(),
    description: z.string().max(2000).optional(),
    quantity: z
      .number()
      .positive()
      .max(1_000_000_000)
      .refine((q) => Number(q.toFixed(4)) === q, "quantity aceita no máximo 4 casas decimais")
      .optional(),
    unit: z.string().max(16).optional(),
    unitPrice: z.object({ amount: cents, currency: z.literal("BRL").optional() }),
    classification: z
      .object({
        ncm: text(10).optional(),
        cest: text(10).optional(),
        serviceCode: text(20).optional(),
        origin: z.enum(["DOMESTIC", "IMPORTED", "FOREIGN_SIMILAR", "AUTO"]).optional(),
      })
      .optional(),
    deductions: z.array(z.object({ amount: cents.optional(), description: z.string().max(500).optional() })).max(50).optional(),
    discounts: z.array(z.object({ amount: cents.optional(), kind: z.enum(["UNCONDITIONAL", "CONDITIONAL"]).optional() })).max(50).optional(),
    freight: cents.optional(),
    insurance: cents.optional(),
    otherCharges: cents.optional(),
    importation: z.record(z.unknown()).optional(),
  })
  .superRefine((i, ctx) => {
    const quantity = i.quantity ?? 1;
    const fail = (message: string) => ctx.addIssue({ code: z.ZodIssueCode.custom, message });
    if (quantity * i.unitPrice.amount > MAX_CENTS) {
      fail(`valor da linha excede o limite de ${MAX_CENTS} centavos`);
      return;
    }
    const gross = lineGrossCents({ quantity, unitPriceCents: i.unitPrice.amount });
    const discounts = sum(i.discounts);
    if (discounts > gross) fail("descontos maiores que o valor da linha");
    else if (sum(i.deductions) > gross - discounts) fail("deduções maiores que o valor líquido da linha");
  });

const taxRequest = z.object({
  correlationId: text(128),
  asOfDate: dateOrDateTime.optional(),
  context: z
    .object({
      issuer: z
        .object({
          partyRef: text(64).optional(),
          establishmentRef: text(64).optional(),
          address: z
            .object({
              cityIbgeCode: z.string().regex(/^\d{7}$/, "cityIbgeCode deve ter 7 dígitos").optional(),
              city: z.string().max(200).optional(),
            })
            .optional(),
          rbt12Cents: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
        })
        .optional(),
      recipient: z
        .object({
          partyRef: text(64).optional(),
          role: z.enum(["CONTRIBUTOR", "NON_CONTRIBUTOR", "FINAL_CONSUMER", "AUTO"]).optional(),
          address: z
            .object({ country: z.string().max(64).optional(), state: z.string().max(2).optional(), city: z.string().max(200).optional() })
            .optional(),
        })
        .optional(),
    })
    .optional(),
  operation: z
    .object({
      kind: z.enum(["SALE_GOODS", "SERVICE_PROVISION", "TRANSFER", "REMITTANCE", "RENTAL", "IMPORT", "EXPORT", "CONSUMPTION_ASSET", "AUTO"]).optional(),
      purpose: z.enum(["SAMPLE", "GIFT", "REPAIR", "TOLL_MANUFACTURING", "OTHER"]).optional(),
      fiscalDocumentType: z.enum(["NFE", "NFCE", "NFSE", "NONE", "AUTO"]).optional(),
      cfop: z.string().regex(/^\d{4}$/, "operation.cfop deve ter 4 dígitos").optional(),
    })
    .optional(),
  items: z.array(item).min(1, "ao menos 1 item é obrigatório").max(MAX_ITEMS, `máximo de ${MAX_ITEMS} itens por requisição`),
  overrides: z.record(z.unknown()).optional(),
  options: z
    .object({
      detailLevel: z.enum(["SUMMARY", "FULL_TRACE", "EXPLANATION"]).optional(),
      explanationAudience: z.enum(["DEVELOPER", "ACCOUNTANT", "END_USER"]).optional(),
    })
    .optional(),
});

/** Campos extras do perfil (IE, CNAE…) são preservados nos estabelecimentos. */
const party = z.object({
  taxId: text(20),
  legalName: text(300),
  type: z.enum(["COMPANY", "INDIVIDUAL_ENTREPRENEUR", "INDIVIDUAL", "MEI"]).default("COMPANY"),
  establishments: z
    .array(
      z
        .object({
          address: z.object({ state: UF, city: z.string().max(200).optional() }).passthrough(),
          taxRegimes: z
            .array(
              z
                .object({ regime: REGIME, validFrom: dateOnly, validTo: dateOnly.optional() })
                .passthrough()
                .refine(
                  (r) => r.validTo === undefined || r.validTo > r.validFrom,
                  "intervalo de regime inválido: validTo deve ser posterior a validFrom",
                ),
            )
            .min(1, "estabelecimento exige ao menos 1 intervalo de regime"),
          municipalRegistration: z.string().max(40).optional(),
        })
        .passthrough(),
    )
    .min(1, "ao menos 1 estabelecimento é obrigatório")
    .max(500),
});

function invalid(message: string): BadRequestException {
  return new BadRequestException({ error: "PAYLOAD_VALIDATION", message });
}

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T {
  const result = schema.safeParse(body);
  if (result.success) return result.data;
  const detail = result.error.issues
    .slice(0, 10)
    .map((i) => `${i.path.join(".") || "body"}: ${i.message}`)
    .join("; ");
  throw invalid(detail);
}

export function parseTaxRequest(body: unknown): TaxCalculationRequest {
  return parse(taxRequest, body) as unknown as TaxCalculationRequest;
}

/** O id enviado pelo cliente é descartado: quem identifica o registro é o servidor. */
export function parseParty(body: unknown): Party {
  return parse(party, body) as unknown as Party;
}

export function parseIdempotencyKey(key: string): string {
  if (key.length > MAX_IDEMPOTENCY_KEY) {
    throw invalid(`x-idempotency-key deve ter no máximo ${MAX_IDEMPOTENCY_KEY} caracteres`);
  }
  return key;
}
