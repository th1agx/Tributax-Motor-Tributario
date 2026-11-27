import { httpServerHandler } from "cloudflare:node";
import { createApp } from "../../../packages/api/dist/app.js";
import { compose } from "../../../packages/api/dist/composition.js";
import { DOCS } from "../generated/docs.js";

/**
 * Tributax em Cloudflare Workers: a mesma aplicação NestJS do processo Node,
 * atendendo pelo servidor node:http do runtime. O Postgres é alcançado pelo
 * Hyperdrive. Passo a passo em docs/deploy-cloudflare.md.
 */
interface Env {
  readonly HYPERDRIVE?: Hyperdrive;
}

const PORT = 3000;

async function start(hyperdrive: Hyperdrive): Promise<void> {
  // os modos de desenvolvimento (sem autenticação, sem banco) não existem aqui
  delete process.env.TRIBUTAX_DEV_OPEN_AUTH;
  const env: NodeJS.ProcessEnv = { ...process.env, DATABASE_URL: hyperdrive.connectionString };
  delete env.TRIBUTAX_ALLOW_IN_MEMORY;
  const app = await createApp(await compose(env, { serverless: true }), {
    async read(file) {
      const content = Object.hasOwn(DOCS, file) ? DOCS[file] : undefined;
      if (content === undefined) throw new Error(`documento inexistente: ${file}`);
      return content;
    },
    async list() {
      return Object.keys(DOCS).sort();
    },
  });
  await app.listen(PORT);
}

// A aplicação é montada na primeira requisição de cada isolate: o NestJS gera
// valores aleatórios ao iniciar, o que o Workers proíbe no escopo global.
let ready: Promise<void> | undefined;

const handler = httpServerHandler({ port: PORT }) as Required<Pick<ExportedHandler<Env>, "fetch">>;

export default {
  async fetch(request, env, ctx) {
    if (!env.HYPERDRIVE) {
      return Response.json(
        { error: "NOT_CONFIGURED", message: "binding HYPERDRIVE ausente no Worker" },
        { status: 503 },
      );
    }
    if (new URL(request.url).pathname.toLowerCase().startsWith("/v1/webhooks")) {
      // o registro de webhooks vive na memória do processo, e o Workers tem
      // vários isolates sem memória comum: recusar é melhor que perder eventos
      return Response.json(
        { error: "NOT_SUPPORTED", message: "webhooks ainda não funcionam nesta hospedagem" },
        { status: 501 },
      );
    }
    if (!ready) {
      // se a inicialização falhar, a próxima requisição tenta de novo
      ready = start(env.HYPERDRIVE).catch((e: unknown) => {
        ready = undefined;
        throw e;
      });
      ctx.waitUntil(ready);
    }
    await ready;
    // o rate limit usa o IP: quem o informa é a borda; o valor enviado pelo
    // cliente é descartado
    const forwarded = new Request(request);
    forwarded.headers.delete("x-forwarded-for");
    const clientIp = request.headers.get("cf-connecting-ip");
    if (clientIp) forwarded.headers.set("x-forwarded-for", clientIp);
    forwarded.headers.set("x-forwarded-proto", "https");
    return handler.fetch(forwarded as typeof request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
