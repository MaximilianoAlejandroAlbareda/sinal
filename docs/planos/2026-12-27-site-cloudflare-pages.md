# Migração do site para o Cloudflare Pages

Data: 2026-12-27
Estado: concluído. PR #57 mergeado na `main` em `1950c4f`; workflow "Site (Cloudflare Pages)" rodou com sucesso (run 52168810551) e publicou o site em `https://sinal-site.pages.dev`.

## Diagnóstico

- O site estático em `site/` foi publicado no GitHub Pages pelo workflow `.github/workflows/site.yml` (PR #56, mergeado em `34c203f`).
- O endereço do GitHub Pages é `https://maximilianoalejandroalbareda.github.io/sinal/`: ele sempre usa o nome da conta do GitHub, e o dono do repositório não quer o próprio nome no endereço do site.
- `sinal.pages.dev` e `sinal-app.pages.dev` já respondem (200) no Cloudflare, ou seja, os nomes de projeto já estão em uso por outra conta. `sinal-site.pages.dev` não resolvia (NXDOMAIN) antes do deploy, então o projeto `sinal-site` ficou com esse subdomínio.
- O site usa só arquivos estáticos (`index.html`, `site.css`, `site.js`, fonte e `OFL.txt`) e não depende de nenhum recurso do GitHub Pages. Os links de download apontam para o GitHub Releases e não mudam.
- O workflow `release.yml` e o servidor do Render (`sinal-hvsn.onrender.com`, `render.yaml`) não têm relação com o site e não são tocados.

## Decisões

- **Publicar no Cloudflare Pages por upload direto no GitHub Actions**, mantendo o mesmo arquivo `.github/workflows/site.yml` (agora "Site (Cloudflare Pages)"):
  - gatilhos iguais: push na `main` e `workflow_dispatch`;
  - `permissions: contents: read`, `concurrency` no grupo `site-pages`;
  - passos: checkout, Bun, `bun scripts/site-data.mjs` e `cloudflare/wrangler-action@v4` com `command: pages deploy site --project-name=sinal-site`;
  - credenciais em dois secrets do repositório: `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`. O token é um API Token do Cloudflare com a permissão de conta `Cloudflare Pages: Edit`.
- **Sair do GitHub Pages**: os passos `actions/configure-pages`, `actions/upload-pages-artifact`, `actions/deploy-pages`, as permissões `pages`/`id-token` e o environment `github-pages` saem do workflow. O Pages do GitHub continua como está até o usuário desativar em Settings → Pages e apagar o environment `github-pages` (ações externas, feitas por ele).
- **Projeto `sinal-site` criado no painel do Cloudflare**, com o nome `sinal-site`, o que dá o endereço `https://sinal-site.pages.dev`. É ação externa e depende do usuário; o workflow não cria o projeto.
- **Endereço final**: `https://sinal-site.pages.dev`. Se o nome escolhido não estiver disponível na hora de criar o projeto, troque `sinal-site` no workflow e neste plano.
- **Teste**: novo caso em `test/site.test.ts` que confere o workflow apontando para o Cloudflare Pages (`wrangler-action@v4`, `pages deploy site --project-name=sinal-site`, os dois secrets), sem ações do GitHub Pages, e que o HTML do site não cita `github.io`.
- **Fora do escopo**: domínio próprio, previews por PR, Funções/Workers no Cloudflare, mudar o site ou os links de download.

## Ordem de trabalho

1. Branch `feat/site-cloudflare-pages` a partir da `main` atualizada (`34c203f`).
2. Trocar o conteúdo de `.github/workflows/site.yml` pelo deploy no Cloudflare Pages.
3. Adicionar o teste do workflow e do `github.io` em `test/site.test.ts`; registrar a migração no plano de 2026-12-17 e neste plano.
4. Rodar `bun run site:check`, `bun run typecheck` e `bun test`.
5. Abrir o PR para a `main`, sem merge e sem publicar.

## Passos manuais do usuário (fora do repositório)

1. Criar o projeto `sinal-site` no Cloudflare Pages (Direct Upload).
2. Criar um API Token com `Cloudflare Pages: Edit` e copiar o Account ID.
3. No GitHub, em Settings → Secrets and variables → Actions, criar `CLOUDFLARE_API_TOKEN` e `CLOUDFLARE_ACCOUNT_ID`.
4. Aprovar e fazer o merge do PR #57; o push na `main` dispara o workflow e publica. Para testar antes, rode o workflow manualmente na `main` (Actions → Site (Cloudflare Pages) → Run workflow).
5. Desligar o GitHub Pages em Settings → Pages e remover o environment `github-pages`, se quiser encerrar o endereço antigo (`https://maximilianoalejandroalbareda.github.io/sinal/`).

Caminhos do painel em 2026-12-27:

- O painel agora mostra o Workers primeiro; o Pages fica no link "Continue to Pages" (fluxo legado do Pages): Workers & Pages → Create application → Continue to Pages → Get started → Drag and drop your files. O Pages continua funcionando e não tem data de encerramento; só não recebe funções novas.
- A permissão do Pages é de conta. No seletor de escopo do token, sair de "All Domains" (só permissões de domínio) e usar "Entire Account"; buscar `pages` e marcar `Edit` em **Cloudflare Pages** (grupo Developer Platform). Em **Account API tokens**, a permissão aparece como **Pages Write**.
- O **Account ID** aparece em Workers & Pages, seção Account Details.

## Armadilhas e riscos

- Sem os dois secrets, o workflow falha no passo do Cloudflare.
- Sem o projeto `sinal-site` criado no Cloudflare, o `pages deploy` falha.
- O subdomínio `sinal.pages.dev` já está em uso; por isso o projeto é `sinal-site`.
- O deploy no Cloudflare só roda no GitHub (e precisa das credenciais); não é possível verificá-lo localmente.
- Ao desligar o GitHub Pages, o endereço antigo deixa de responder. Quem já tiver o link antigo precisa do novo.

## Verificação

- `bun run site:check` (0), `bun run typecheck` (0) e `bun test` (todos passando, incluindo o teste novo do workflow).
- Workflow "Site (Cloudflare Pages)" na `main` (run 52168810551): concluído com sucesso em 15s; upload de 5 arquivos e deploy em `sinal-site.pages.dev`.
- `https://sinal-site.pages.dev/` responde 200 (`text/html`), `site.css` 200 (`text/css`) e `site.js` 200 (`application/javascript`); o HTML tem o texto das novidades atual, não cita `github.io` e os dois links de download (Setup e Portable) respondem 200.
- Não verificado: visual do site no navegador e animações em movimento.

## Situação

| Item | Estado |
| --- | --- |
| Plano | Salvo em 2026-12-27; complementado com os caminhos do painel e o resultado do deploy |
| 1. Branch e base | Feito: `feat/site-cloudflare-pages` a partir da `main` em `34c203f` |
| 2. Workflow do Cloudflare Pages | Feito: `.github/workflows/site.yml` com `cloudflare/wrangler-action@v4` e projeto `sinal-site` |
| 3. Teste e planos | Feito: caso novo em `test/site.test.ts`; plano de 2026-12-17 e este plano atualizados |
| 4. Verificações | Feito: `bun run site:check` 0, `bun run typecheck` 0, `bun test` passando; workflow real concluído com sucesso |
| 5. PR | Feito: PR #57 mergeado na `main` em `1950c4f` |
| 6. Publicação | Feito: site no ar em `https://sinal-site.pages.dev`, conferido por HTTP (200 em HTML, CSS, JS e links de download) |
| Pendente (usuário) | Desligar o GitHub Pages em Settings → Pages e remover o environment `github-pages` |
