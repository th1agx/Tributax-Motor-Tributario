import type pg from "pg";
import { poolFrom, type DbSource } from "./database.js";

/** Adapter Postgres do port AuditLog (aplicação) — tabela audit_log, só insere. */
export class PostgresAuditLog {
  private readonly pool: pg.Pool;

  constructor(source: DbSource) {
    this.pool = poolFrom(source);
  }

  async record(entry: {
    actor: string;
    action: string;
    target: string;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await this.pool.query(
      "INSERT INTO audit_log (actor, action, target, details) VALUES ($1, $2, $3, $4)",
      [entry.actor, entry.action, entry.target, entry.details ? JSON.stringify(entry.details) : null],
    );
  }
}
