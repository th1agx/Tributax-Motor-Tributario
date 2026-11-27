---
title: "Deploy na Cloudflare"
description: "Como sair do Render: API em Cloudflare Containers, Postgres externo, deploy manual pelo GitHub Actions."
source_url: /docs/deploy-cloudflare.md
---

# Deploy na Cloudflare (Containers)

```
cliente → Worker (infra/cloudflare) → Container (Dockerfile da raiz) → Postgres externo
```

O Worker só encaminha a requisição e informa o IP do cliente. A API é a mesma
imagem de sempre. O banco **continua Postgres** (por exemplo, o Neon atual): o
D1 não tem `daterange`, constraints de exclusão, `pgvector` nem Row Level
Security.

## Antes de começar

| Item | Onde |
|---|---|
| Plano **Workers Paid** (US$ 5/mês + uso) | Painel da Cloudflare |
| **Account ID** | Painel → Workers & Pages |
| **API token** | My Profile → API Tokens → modelo *Edit Cloudflare Workers*. A documentação consultada não detalha permissões extras para Containers: se o deploy responder erro de autorização, adicione a permissão de Containers ao token |
| Connection string do Postgres | Provedor do banco, com `sslmode=require` |

Faça **backup do banco** antes da primeira migration (no Neon, crie uma branch).

## 1. Secrets no GitHub

Repositório → Settings → Secrets and variables → Actions:

| Secret | Para quê |
|---|---|
| `CLOUDFLARE_API_TOKEN` | Publicar |
| `CLOUDFLARE_ACCOUNT_ID` | Publicar |
| `MIGRATION_DATABASE_URL` | Migrations e seed (usuário **dono** do banco) |

## 2. Primeiro deploy

Actions → **Deploy Cloudflare** → Run workflow, na branch `main`:

- marque **migrate** para aplicar as migrations;
- marque **seed** só em banco novo.

O workflow roda build e testes, aplica as migrations, constrói a imagem e
publica. O primeiro deploy pode levar vários minutos para responder.

> Depois da `05_tenant_isolation.sql`, uma versão **antiga** da API ligada ao
> mesmo banco deixa de conseguir gravar. Suspenda o serviço do Render antes.
> Registros anteriores ficam com `tenant_id = 'legacy'`
> ([como devolvê-los](/docs/deploy.md)).

## 3. Secrets da API (no Worker)

Painel → Workers & Pages → `tributax-api` → Settings → Variables and Secrets,
sempre do tipo **Secret**. Até o `DATABASE_URL` existir, a API responde 503.

| Secret | Obrigatório | Função |
|---|---|---|
| `DATABASE_URL` | sim | Conexão da API; prefira a role `tributax_app` ([guia](/docs/deploy.md)) |
| `TRIBUTAX_ADMIN_KEYS` | sim, ou `TRIBUTAX_ADMIN_KEY` | `ana:chave,bruno:chave` |
| `TRIBUTAX_AGENT_KEY` | para o agente | Diferente das chaves de admin |
| `TRIBUTAX_WEBHOOK_SECRET` | para webhooks | Assinatura HMAC |

Gere chaves longas e aleatórias:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Um secret alterado só vale quando o container reinicia.

## 4. Conferência

Troque `SEU-WORKER` pelo endereço exibido no fim do deploy
(`tributax-api.<subdomínio>.workers.dev`).

```powershell
curl.exe -s -o NUL -w "%{http_code}" https://SEU-WORKER/openapi.yaml
```

Deve responder `200`. Em seguida, crie um tenant (a key aparece uma única vez):

```powershell
Invoke-RestMethod -Method Post -Uri "https://SEU-WORKER/v1/tenants" -Headers @{ "x-admin-key" = "SUA_CHAVE" } -ContentType "application/json" -Body '{"name":"Empresa Demo","rpmQuota":60}'
```

Faça um cálculo com essa key e confirme que, sem ela, a resposta é `401`. Se
algo falhar, veja os logs no painel do Worker e do Container; banco sem
migrations aparece como `boot abortado`.

## 5. Virada

- [ ] Domínio próprio: Settings do Worker → Domains & Routes
- [ ] Secrets `TRIBUTAX_API_URL` (novo endereço) e `TRIBUTAX_AGENT_KEY` no GitHub
- [ ] Trocar os endereços `tributax-api.onrender.com` no `README.md` e em `docs/site/pages/`
- [ ] Remover `.github/workflows/keep-alive.yml` e `render.yaml`
- [ ] Apagar o serviço no Render

Para voltar ao Render, é preciso publicar lá a versão atual do código: a antiga
não funciona com o banco migrado.

## Limites desta etapa

- **Uma instância** (`max_instances: 1`): webhooks e rate limit vivem em
  memória. Webhooks registrados **somem** quando o container dorme ou reinicia.
- O container dorme após 30 minutos sem requisições; a primeira chamada depois
  disso espera ele subir. Meça antes de prometer latência.
- Mantenha container e banco na mesma região (`constraints.regions` em
  `wrangler.jsonc`): o motor consulta as regras a cada item.
- Mais instâncias, filas, R2 e Hyperdrive pelo Worker ficam
  para as próximas etapas do roadmap.

## Custo estimado

Preços consultados na documentação em novembro de 2026; confirme antes de
contratar. Com a instância `basic` **ligada o mês inteiro**: cerca de US$ 7 de
memória e disco, mais o uso de CPU que passar da franquia, somados aos US$ 5 do
plano. Dormindo quando ociosa, o valor cai. Workers, Durable Objects, logs e o
banco são cobrados à parte.
