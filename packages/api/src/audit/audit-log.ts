/** Trilha de auditoria das ações administrativas (quem fez o quê, e quando). */
export interface AuditEntry {
  readonly actor: string;
  readonly action: string;
  readonly target: string;
  readonly details?: Record<string, unknown>;
}

export interface AuditLog {
  record(entry: AuditEntry): Promise<void>;
}

export class InMemoryAuditLog implements AuditLog {
  readonly entries: AuditEntry[] = [];

  async record(entry: AuditEntry): Promise<void> {
    this.entries.push(entry);
  }
}

export const AUDIT_LOG = "AUDIT_LOG";
export const defaultAuditLog = new InMemoryAuditLog();

/**
 * Registra depois da ação já efetivada: se a persistência falhar, a entrada
 * vai para o log do servidor em vez de transformar a ação concluída em erro.
 */
export async function audit(log: AuditLog, entry: AuditEntry): Promise<void> {
  try {
    await log.record(entry);
  } catch (e) {
    console.error("[audit] falha ao persistir a trilha:", JSON.stringify(entry), e);
  }
}
