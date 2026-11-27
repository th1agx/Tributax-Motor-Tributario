-- 05_tenant_isolation.sql (ADR-009): todo dado de cliente tem dono.
--
-- Idempotente. Nada é apagado: registros anteriores a esta migration não têm
-- como ter dono inferido e recebem tenant_id = 'legacy' (invisíveis para
-- todos os clientes). Para devolvê-los a um cliente:
--   UPDATE parties       SET tenant_id = '<uuid do tenant>' WHERE tenant_id = 'legacy';
--   UPDATE tax_decisions SET tenant_id = '<uuid do tenant>' WHERE tenant_id = 'legacy';
-- (rode com um usuário que ignore RLS, ou com set_config('app.tenant_id', ...)).

-- perfis de partes
ALTER TABLE parties ADD COLUMN IF NOT EXISTS tenant_id varchar(64);
UPDATE parties SET tenant_id = 'legacy' WHERE tenant_id IS NULL;
-- a versão anterior inseria uma linha nova a cada cadastro do mesmo CNPJ:
-- a mais recente fica; as demais são preservadas sob um dono próprio
UPDATE parties p SET tenant_id = 'legacy-dup:' || p.id::text
 WHERE EXISTS (
   SELECT 1 FROM parties q
    WHERE q.tenant_id = p.tenant_id AND q.tax_id = p.tax_id
      AND (q.created_at, q.id) > (p.created_at, p.id)
 );
ALTER TABLE parties ALTER COLUMN tenant_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS parties_tenant_tax_id ON parties (tenant_id, tax_id);

-- decisões (append-only) + idempotência por tenant
ALTER TABLE tax_decisions ADD COLUMN IF NOT EXISTS tenant_id varchar(64);
ALTER TABLE tax_decisions ADD COLUMN IF NOT EXISTS idempotency_key varchar(200);
ALTER TABLE tax_decisions ADD COLUMN IF NOT EXISTS request_hash varchar(64);
UPDATE tax_decisions SET tenant_id = 'legacy' WHERE tenant_id IS NULL;
ALTER TABLE tax_decisions ALTER COLUMN tenant_id SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS tax_decisions_tenant_idempotency
  ON tax_decisions (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;

-- trilha de auditoria administrativa
CREATE TABLE IF NOT EXISTS audit_log (
  id       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  at       timestamptz NOT NULL DEFAULT now(),
  actor    varchar(64) NOT NULL,
  action   varchar(64) NOT NULL,
  target   text NOT NULL,
  details  jsonb
);
CREATE INDEX IF NOT EXISTS audit_log_at ON audit_log (at DESC);

-- segunda barreira: Row Level Security. A aplicação já filtra por tenant_id;
-- a política protege contra uma query futura que esqueça o filtro.
-- ATENÇÃO: superusuários e roles com BYPASSRLS ignoram a política — em
-- produção a API deve conectar com uma role comum (ver docs/deploy.md).
ALTER TABLE parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE parties FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON parties;
CREATE POLICY tenant_isolation ON parties
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));

ALTER TABLE tax_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_decisions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON tax_decisions;
CREATE POLICY tenant_isolation ON tax_decisions
  USING (tenant_id = current_setting('app.tenant_id', true))
  WITH CHECK (tenant_id = current_setting('app.tenant_id', true));
