# Regras do projeto Sinal

App Electron + React de compartilhamento P2P de tela. Estas regras valem para qualquer
sessão neste repositório.

## Idioma e estilo

- Responda sempre em português do Brasil.
- Mensagens de commit em português, no imperativo, no estilo do histórico
  ("Troca a janela transmitida...", "Mantém o app na bandeja...").
- O corpo do commit explica **por que** a mudança foi feita, não o que o diff já mostra.
- Sem comentários no código, nem para explicar uma decisão difícil.
- Nada de texto explicativo na interface: rótulo, valor e estado bastam. A maioria das
  coisas é autoexplicativa e não precisa de frase de apoio.
- Não repita a mesma informação em dois lugares (nome, botão de login, código): escolha
  um lugar e deixe os outros mostrarem só o estado.

## Autorização

- Nunca commite, faça push, crie tag ou publique release sem o pedido explícito.
- Nunca instale, desinstale ou sobrescreva o app instalado do usuário sem pedir antes.
- Não adicione dependências novas sem perguntar.
- Ações externas (publicar release, alterar repositório remoto) pedem autorização mesmo
  quando parecem o próximo passo óbvio.
- Nada entra na `main` por commit direto, nem com `git push origin <branch>:main`: a
  `main` só recebe mudança por pull request, e o merge do PR só acontece depois da minha
  aprovação explícita. O trabalho vai numa branch e vira PR.
- Antes de criar uma branch a partir da `main`, faça `git fetch` e atualize a `main`
  local (fetch/pull) para o worktree sair atualizado. Nunca crie a branch de uma `main`
  local desatualizada.

## Planos

- Todo plano criado e aprovado para ser desenvolvido é salvo em `docs/planos/`, num
  arquivo `AAAA-MM-DD-<tema>.md`, antes de o trabalho começar. O chat pode ser
  compactado, e o plano não pode se perder com isso.
- O arquivo guarda o diagnóstico, o plano aprovado e a ordem dos itens. No fim de cada
  sessão, atualize a situação com o que ficou pronto e o que ainda falta.

## Verificação

- Antes de commitar: `bun run typecheck` (deve sair 0) e `bun test` (todos passando).
  Relate o resultado real; se algo falhar, corrija a causa em vez de afrouxar o teste.
- Para mudanças de UI, não basta compilar: diga o que foi verificado e o que não foi.
- Build/empacotamento local: `node scripts/package.mjs` (gera `release/velopack/`).
  `release/` é saída local, não versionar nem editar à mão.
- Instalar localmente: `release/velopack/com.sinal.desktop-win-Setup.exe --silent`.
  Desinstalar: `cd "$LOCALAPPDATA/com.sinal.desktop" && MSYS2_ARG_CONV_EXCL='*' ./Update.exe uninstall --silent`
  (a remoção da pasta continua em segundo plano; espere antes de reinstalar).

## Lançamento de versão

- Ao publicar uma versão: suba a versão em `package.json` **e** adicione a entrada
  correspondente no topo de `RELEASES`, em `src/lib/changelog.ts`.
- As entradas do changelog são a fonte única das "Novidades" dentro do app: agrupe em
  `novidade` / `melhoria` / `correcao` e descreva o efeito para quem usa, não o diff.
- Escreva o changelog pensando em quem usa o app: sem termos internos do projeto (como
  "mockup") nem nomes técnicos que não aparecem na tela. Use palavras comuns, frases
  curtas e diga o que muda para a pessoa; qualquer um deve entender sem conhecer o código.
- Nunca reescreva nem remova entradas antigas do changelog.
- O aviso de "tem novidade" usa a versão da primeira entrada como chave; mudar o
  rótulo dela faz o ponto aparecer uma vez para todo mundo.
- O release usa o padrão já existente: tag `vX.Y.Z`, nome `Sinal X.Y.Z` e publicação
  com `vpk upload github --publish`.

## Escopo

- Faça exatamente o que foi pedido, nem mais nem menos: sem refatorações, renomeações
  ou "melhorias" extras no mesmo commit.
- Uma mudança por sessão quando o pedido lista itens separados.
- Se algo fora do pedido parecer necessário, ofereça ao final em vez de implementar.
