import pg from "pg";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";

/** Um adapter recebe o pool compartilhado da aplicação ou, em CLIs/testes, a URL. */
export type DbSource = pg.Pool | string;

export function createPool(databaseUrl: string, options: pg.PoolConfig = {}): pg.Pool {
  const pool = new pg.Pool({ ...options, connectionString: databaseUrl });
  // conexão ociosa derrubada pelo servidor não pode derrubar o processo
  pool.on("error", (e) => console.error("[postgres] erro em conexão ociosa:", e.message));
  return pool;
}

export function poolFrom(source: DbSource): pg.Pool {
  return typeof source === "string" ? createPool(source) : source;
}

/**
 * Executa `fn` numa transação com app.tenant_id definido — o que as políticas
 * de Row Level Security (05_tenant_isolation.sql) exigem para enxergar linhas.
 */
export async function withTenant<T>(
  pool: pg.Pool,
  tenantId: string,
  fn: (db: NodePgDatabase) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
    const result = await fn(drizzle(client));
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch((rollbackError: Error) => {
      broken = rollbackError; // conexão inutilizável: descartada no release
    });
    throw e;
  } finally {
    client.release(broken);
  }
}

/** Boot: falha se o banco não responde ou se faltam migrations. */
export async function assertSchema(pool: pg.Pool): Promise<void> {
  for (const query of [
    "SELECT id FROM tax_rules LIMIT 0",
    "SELECT tenant_id FROM parties LIMIT 0",
    "SELECT tenant_id, idempotency_key, request_hash FROM tax_decisions LIMIT 0",
    "SELECT id, key_hash, active FROM tenants LIMIT 0",
    "SELECT actor, action, target FROM audit_log LIMIT 0",
  ]) {
    await pool.query(query);
  }
}

/** true quando a role conectada ignora Row Level Security. */
export async function bypassesRowSecurity(pool: pg.Pool): Promise<boolean> {
  const res = await pool.query(
    "SELECT rolsuper OR rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user",
  );
  return Boolean((res.rows[0] as { bypass?: boolean } | undefined)?.bypass);
}
