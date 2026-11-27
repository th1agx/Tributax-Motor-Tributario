import { Container, getContainer } from "@cloudflare/containers";

/**
 * Borda do Tributax na Cloudflare: o Worker recebe a requisição e a encaminha
 * à API (a mesma imagem do Dockerfile da raiz) rodando em um Container.
 * Nenhuma regra de negócio mora aqui.
 */
interface Env {
  readonly API: DurableObjectNamespace<TributaxApi>;
  // secrets (wrangler secret put) — nunca em "vars" nem na imagem
  readonly DATABASE_URL?: string;
  readonly TRIBUTAX_ADMIN_KEY?: string;
  readonly TRIBUTAX_ADMIN_KEYS?: string;
  readonly TRIBUTAX_AGENT_KEY?: string;
  readonly TRIBUTAX_WEBHOOK_SECRET?: string;
  // vars (wrangler.jsonc)
  readonly RATE_LIMIT_RPM?: string;
  readonly RATE_LIMIT_BURST?: string;
}

const PORT = 3000;

/**
 * Lista fechada do que entra no container: os modos de desenvolvimento
 * (TRIBUTAX_DEV_OPEN_AUTH, TRIBUTAX_ALLOW_IN_MEMORY) não têm como chegar lá.
 */
const FORWARDED = [
  "DATABASE_URL",
  "TRIBUTAX_ADMIN_KEY",
  "TRIBUTAX_ADMIN_KEYS",
  "TRIBUTAX_AGENT_KEY",
  "TRIBUTAX_WEBHOOK_SECRET",
  "RATE_LIMIT_RPM",
  "RATE_LIMIT_BURST",
] as const;

function containerEnv(env: Env): Record<string, string> {
  const vars: Record<string, string> = { PORT: String(PORT), TRIBUTAX_TRUST_PROXY: "1" };
  for (const name of FORWARDED) {
    const value = env[name];
    if (value) vars[name] = value;
  }
  return vars;
}

export class TributaxApi extends Container<Env> {
  override defaultPort = PORT;
  // webhooks e rate limit vivem na memória do processo: dormir os reinicia
  override sleepAfter = "30m";
  // o Postgres é externo (conexão TCP de saída)
  override enableInternet = true;
  override pingEndpoint = "container/openapi.yaml";
  // lido no start do container: um secret alterado vale a partir do próximo start
  override envVars = containerEnv(this.env);
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    if (!env.DATABASE_URL) {
      return Response.json(
        { error: "NOT_CONFIGURED", message: "secret DATABASE_URL ausente no Worker" },
        { status: 503 },
      );
    }
    // O rate limit da API usa o IP: quem o informa é a borda. O valor enviado
    // pelo cliente é descartado.
    const forwarded = new Request(request);
    forwarded.headers.delete("x-forwarded-for");
    const clientIp = request.headers.get("cf-connecting-ip");
    if (clientIp) forwarded.headers.set("x-forwarded-for", clientIp);
    forwarded.headers.set("x-forwarded-proto", "https");
    // instância única: há estado em memória que não é compartilhado entre réplicas
    return getContainer(env.API, "primary").fetch(forwarded);
  },
} satisfies ExportedHandler<Env>;
