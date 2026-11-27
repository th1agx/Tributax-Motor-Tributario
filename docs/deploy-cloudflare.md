---
title: "Deploy na Cloudflare"
description: "Hospedar o Tributax no plano gratuito da Cloudflare: Workers, Hyperdrive e Postgres externo."
source_url: /docs/deploy-cloudflare.md
---

# Deploy na Cloudflare (plano gratuito)

```
cliente → Worker (a API NestJS) → Hyperdrive → Postgres externo (ex.: Neon)
```

A API é a mesma do processo Node, montada por `infra/cloudflare/src/worker.ts`;
a documentação vai embutida no pacote. O banco **continua Postgres**: o D1 não
tem `daterange`, constraints de exclusão, `pgvector` nem Row Level Security.

## Leia antes: o que o plano gratuito não garante

| Limite | Efeito |
|---|---|
| **10 ms de CPU por requisição** | A primeira requisição de cada isolate também monta a aplicação e pode passar disso. A documentação fala em tolerância a estouros ocasionais, sem informar o valor. **Só o teste publicado responde**: se o erro `1102` for frequente, esta API não cabe no plano gratuito como está |
| Requisições grandes | Medido em um computador, sem rede nem banco: até 20 itens, cerca de 2 ms de cálculo; 100 itens, 11 ms; 990 itens, 75 ms |
| 100 mil requisições por dia | Acima disso, erro até o dia seguinte |
| 100 mil consultas por dia no Hyperdrive | Cada cálculo faz várias consultas |
| Webhooks | **Indisponíveis** (`501`): dependem de memória compartilhada |
| Rate limit | Conta por isolate: proteção fraca. Use também as regras de rate limiting da Cloudflare |
| Banco sem migrations | O Worker não checa ao iniciar; as chamadas respondem 500 |

Serve para demonstração e primeiros testes, não para a operação fiscal de
clientes.

## 1. Banco

Faça **backup** (no Neon, crie uma branch). As migrations rodam pelo workflow do
passo 4, com o usuário dono do banco.

Para a API, use a role `tributax_app` descrita no
[guia de deploy](/docs/deploy.md). Em um banco que ainda não tem as tabelas,
rode o workflow primeiro e crie a role depois.

> Uma versão antiga da API ligada ao mesmo banco deixa de conseguir gravar após
> a `05_tenant_isolation.sql`. Suspenda o serviço do Render antes.

## 2. Hyperdrive

Painel → Storage & Databases → Hyperdrive → Create. Ou, na pasta
`infra/cloudflare`:

```powershell
npx wrangler hyperdrive create tributax-db --connection-string="COLE_AQUI" --caching-disabled
```

**Desative o cache.** Com cache, uma chave revogada ou um cadastro alterado
continuariam valendo por algum tempo. Anote o ID criado.

## 3. GitHub

Repositório → Settings → Secrets and variables → Actions:

| Nome | Tipo | Para quê |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | Publicar (modelo de token *Edit Cloudflare Workers*) |
| `CLOUDFLARE_ACCOUNT_ID` | secret | Publicar |
| `MIGRATION_DATABASE_URL` | secret | Migrations e seed (usuário **dono** do banco) |
| `HYPERDRIVE_ID` | **variável** | ID do passo 2 |

## 4. Deploy

Actions → **Deploy Cloudflare** → Run workflow, na branch `main`:

- marque **migrate** para aplicar as migrations;
- marque **seed** só em banco novo.

Nada é publicado por push: o deploy é sempre manual.

## 5. Senhas da API

Painel → Workers & Pages → `tributax-api` → Settings → Variables and Secrets,
tipo **Secret**:

| Secret | Obrigatório | Função |
|---|---|---|
| `TRIBUTAX_ADMIN_KEYS` | sim, ou `TRIBUTAX_ADMIN_KEY` | `ana:chave,bruno:chave` |
| `TRIBUTAX_AGENT_KEY` | para o agente | Diferente das chaves de admin |

Gere chaves longas e aleatórias:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 6. Conferência

O teste cria um tenant, cadastra uma empresa, calcula e desativa o tenant. Rode
na pasta `infra/cloudflare`, com o endereço exibido no deploy:

```powershell
node smoke.mjs https://SEU-WORKER SUA_CHAVE_DE_ADMIN
```

Repita algumas vezes, com intervalos, e procure no painel (Workers → Metrics)
por erros `Exceeded CPU Time Limits`.

## 7. Virada

- [ ] Domínio próprio: Settings do Worker → Domains & Routes
- [ ] Secrets `TRIBUTAX_API_URL` e `TRIBUTAX_AGENT_KEY` no GitHub
- [ ] Trocar os endereços `tributax-api.onrender.com` no `README.md` e em `docs/site/pages/`
- [ ] Remover `.github/workflows/keep-alive.yml` e `render.yaml`
- [ ] Apagar o serviço no Render

## Testar no próprio computador

Com um Postgres local migrado, rode `npm run build` na raiz. Depois, na pasta
`infra/cloudflare`:

```powershell
$env:CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = "postgres://tributax:tributax@localhost:5432/tributax"
```

```powershell
npx wrangler dev --var TRIBUTAX_ADMIN_KEY:chave-local
```
