import { safeEqual } from "./secrets.js";

/**
 * Identidades administrativas. TRIBUTAX_ADMIN_KEYS ("ana:chave1,bruno:chave2")
 * dá uma chave por pessoa, o que torna a trilha de auditoria útil;
 * TRIBUTAX_ADMIN_KEY segue aceita com a identidade "admin". O agente
 * legislativo usa TRIBUTAX_AGENT_KEY, que só lê o catálogo e cria DRAFT.
 */
export interface Actor {
  readonly id: string;
  readonly kind: "HUMAN" | "AI_AGENT";
}

export interface RequestWithActor {
  headers: Record<string, string | undefined>;
  tributaxActor?: Actor;
}

export function adminIdentities(): readonly { id: string; key: string }[] {
  const named = (process.env.TRIBUTAX_ADMIN_KEYS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "")
    .map((entry) => {
      const sep = entry.indexOf(":");
      const id = entry.slice(0, sep).trim();
      const key = entry.slice(sep + 1).trim();
      if (sep < 1 || id === "" || id.length > 64 || key === "") {
        throw new Error('TRIBUTAX_ADMIN_KEYS inválida — use o formato "nome:chave,nome2:chave2"');
      }
      return { id, key };
    });
  const single = process.env.TRIBUTAX_ADMIN_KEY ?? "";
  return single === "" ? named : [...named, { id: "admin", key: single }];
}

export function findAdmin(presented: string): Actor | undefined {
  const match = adminIdentities().find((a) => safeEqual(a.key, presented));
  return match ? { id: match.id, kind: "HUMAN" } : undefined;
}

export function isAgentKey(presented: string): boolean {
  const key = process.env.TRIBUTAX_AGENT_KEY ?? "";
  return key !== "" && safeEqual(key, presented);
}

/** Boot: a chave do agente nunca pode ser também uma chave de administração. */
export function assertKeySeparation(): void {
  const agent = process.env.TRIBUTAX_AGENT_KEY ?? "";
  const admins = adminIdentities(); // também valida o formato no boot
  if (agent !== "" && admins.some((a) => a.key === agent)) {
    throw new Error("TRIBUTAX_AGENT_KEY não pode ser igual a uma chave de administração");
  }
}
