# Revisão do app: acessibilidade, coerência e mensagens

Data: 2026-12-14
Origem: revisão de código da `main` em `0322563`, depois do `git pull` da `origin`.
Escopo: acessibilidade, coerência visual, coerência estrutural, duplicatas e mensagens
que aparecem e não somem.

## Diagnóstico

O que já está bom: a casca de três colunas está de pé, o palco e o dock funcionam, o
changelog tem fonte única em `src/lib/changelog.ts` e os erros de campo já usam
`role="alert"` (Home, Settings, Welcome, Shell). A base é boa. O que incomoda está em
três grupos: texto que aparece e não some, peça repetida em dois lugares e acessibilidade
ponta solta.

### P0 — o que quebra ou engana quem usa

1. **"Novidades" não abre em produção.** O único `Changelog` está em `Home.tsx:239`, e a
   Home só é usada pelo protótipo DEV (`src/dev/PrototypeHome.tsx`). Na casca, quem
   instalou o app não tem caminho para o changelog. A versão só aparece em Configurações,
   sem o histórico.
2. **Erro de grupo repetido na tela.** `groupError` é renderizado em `Shell.tsx:567`,
   `:597` e `:761`. Com `creatingGroup` ligado e sem grupo ativo, o mesmo erro aparece
   duas vezes no mesmo painel.
3. **O aviso de "copiado" some e leva o link junto.** Em `Shell.tsx` o `notice` some em
   3,2 s e mostra um link de fallback que não pode ser clicado nem selecionado, porque
   `.p-notice` tem `pointer-events: none` (`shell.css:723`). Na sala, o mesmo caso usa
   toast de 8 s (`Room.tsx`). O texto muda de tempo e de lugar sem motivo.

### P1 — mensagens que nunca somem e acessibilidade

4. **Erros que ficam para sempre.** `Settings.tsx:67` (`micError`), `:69`
   (`autoStartError`), o `message` da seção de conta e o `authError` só saem quando a
   pessoa tenta de novo e dá certo. Saem da tela da mesma forma que entraram: não.
5. **`note` do convite nunca limpa.** Em `InviteFriendsMenu` (`Room.tsx`), o texto de
   retorno do convite fica no menu depois de fechar e reabrir.
6. **Alertas da sala sem anúncio.** `stage-alerts` (`Room.tsx:1326`) mostra erro de tela,
   câmera, microfone e áudio, mas não tem `role="alert"` nem `aria-live`. Quem usa leitor
   de tela não fica sabendo. E o bloco não fecha sozinho nem tem botão de fechar.
7. **Botão dentro de botão.** `StageTile.tsx:203` usa `div role="button" tabIndex={0}`
   em volta de botões e de um `input[type=range]`. O teclado e o leitor de tela não sabem
   qual ação é qual.
8. **Menu "⋯" sem saída pelo teclado.** `menuFor` (`Shell.tsx:137`) abre com clique e não
   fecha com Esc nem com clique fora. `role="menu"` sem setas para andar entre itens.
9. **Configurações em painel sem foco preso.** O sheet (`Settings.tsx:481`) tem
   `role="dialog"` mas não tem `aria-modal`, foco inicial nem armadilha de foco, mesmo com
   `useDialogFocus` já pronto no projeto.
10. **Alvos pequenos.** `.p-rail-item` 40×40 (`shell.css:31`), `.p-more` 26×26 (`:310`),
    `.p-icon-btn` 30×30 (`:410`), controles de janela 34×28 (`styles.css:827`). Abaixo do
    mínimo de 44×44, com mouse e com toque.
11. **Foco apagado no campo.** `styles.css:87` faz `input:focus-visible { outline: none }`
    e deixa só `box-shadow` em `:focus`. Quem anda por teclado perde a pista de onde está.
12. **Rótulo repetido no ganho do microfone.** `aria-label` e `<label>` dizem a mesma
    coisa; o leitor de tela lê duas vezes.

### P2 — duplicatas e coerência

13. **`Home.tsx` inteira é código morto em produção** (580 linhas), incluindo o cartão de
    entrada e o `Logo` que Shell, Room, Settings e Welcome importam. `Logo` precisa de
    casa própria antes de a Home sair.
14. **Controles de janela escritos duas vezes.** `Room.tsx` reescreve à mão
    (~`:1268-1320`) o que já existe em `components/WindowControls.tsx`.
15. **Código de amigo em dois lugares** (`Shell.tsx:940` e `Settings.tsx:390`), e "Sair"
    também (`Shell` e `Settings`). O AGENTS.md pede um lugar só.
16. **Convidar amigo aparece no painel e na sala**, com `friendInvite` copiado
    (`Home.tsx:71` e `Shell.tsx:325`).
17. **Dois sistemas de CSS.** `.p-*` novo (`shell.css`) e `.home`/`.card`/`.friends`
    legado (`styles.css`) convivem; o legado só serve à Home morta.
18. **Cores fixas no lugar de tokens.** `#0f1112`, `#141618`, `#8f8f9a`, `#8a8a93`,
    `#16181a` aparecem direto em `shell.css` (`:213`, `:262`, `:336`); o `:root` de
    `styles.css:9` já tem os tokens.
19. **Espaço no estilo em linha.** `style={{ marginTop: 8/12/6 }}` no `Shell.tsx` em vez
    de classe.
20. **Três estilos de aviso:** `.p-notice`, `.toast` e `.stage-alert`. Cada um some (ou
    não some) de um jeito.
21. **Ponto verde "online" em salas recentes** mesmo com o app offline: diz o que não é
    verdade.
22. **Fontes fora da escala:** 10,5 px e 11 px em `shell.css` (`:145`, `:235`, `:399`).

### O que não foi verificado

A revisão é de leitura de código e CSS. O app não foi executado, nenhuma tela foi aberta
e nenhum leitor de tela foi usado. Contraste foi estimado por conta: `--muted` sobre
`--surface` dá ~5,8:1 e `--danger` sobre `#0d0d0d` ~6,9:1, os dois passam; os `rgba` de
alfa baixo não foram medidos.

## Fases

Cada fase é um PR pequeno, com uma mudança de cada vez. A ordem põe primeiro o que
engana quem usa, depois a acessibilidade, depois a limpeza.

| Fase | Escopo | O que muda para quem usa |
| --- | --- | --- |
| 0 | Plano aprovado neste arquivo | Nada na tela |
| 1 | P0: changelog alcançável na casca (entrada em Configurações ou no rail); `groupError` num lugar só; aviso de cópia com um tempo e um comportamento só, clicável e selecionável | "Novidades" abre; o erro de grupo aparece uma vez; o link copiado dá tempo de ser usado |
| 2 | Mensagens que somem: erros de Configurações com saída (some ao editar ou ao fechar), `note` do convite limpo ao fechar, `stage-alerts` com `aria-live` e botão de fechar | Nenhum aviso fica pendurado na tela |
| 3 | Acessibilidade: `StageTile` sem botão dentro de botão, menu "⋯" com Esc e clique fora, foco preso no sheet de Configurações, foco visível em `input`, `aria-label` do ganho sem repetir o rótulo | Teclado e leitor de tela dão conta do app |
| 4 | Alvos de toque: rail, "⋯", ícone e controles de janela em 44×44 (ou 36 no compacto), sem mudar o desenho | Clicar e tocar acerta de primeira |
| 5 | Duplicatas: `Logo` sai da Home para `components/`, controles de janela só em `WindowControls.tsx`, um lugar para o código de amigo, um para "Sair", um para convidar amigo | Menos código para manter; nada muda na tela |
| 6 | `Home.tsx` e o legado de CSS removidos; `friendInvite` num só lugar | Nada muda na tela; o bundle fica menor |
| 7 | Coerência visual: cores fixas viram tokens, `marginTop` vira classe, avisos em dois estilos (toast e faixa), ponto de online só quando online, fontes na escala | A tela fica igual em todo lugar |

A fase 7 é a única que mexe em cor e espaço; por isso vem no fim, para não misturar
mudança de aparência com mudança de comportamento.

## Ordem de trabalho

1. Fase 1, em branch `fix/mensagens-e-changelog`: `git fetch`, `main` atualizada, branch
   a partir dela.
2. `bun run typecheck` e `bun test` antes de cada commit; conferir a tela no app em dev
   para cada item de UI.
3. PR por fase. O merge só depois de aprovação explícita.
4. Atualizar a tabela "Situação" no fim de cada sessão.

## Riscos

- **Aviso de cópia:** se o link ficar parado na tela, tem de haver como fechar. Sem isso
  a correção do P0 nº 3 vira o defeito da fase 2.
- **Foco preso no sheet:** Configurações abre sobre o palco, e a sala continua atrás.
  Presos o foco, o Esc precisa continuar fechando, senão a pessoa não sai.
- **Fase 6:** `Home.tsx` exporta `Logo`. Mover antes de apagar, senão o app não compila.
- **Fase 4:** alvos maiores no rail de 56 px pedem ajuste de espaçamento, não de largura.
  Conferir em 880 px, a janela mínima.

## Verificação

- `bun run typecheck` 0 e `bun test` verde antes de cada commit.
- Cada item de UI conferido no app em dev, em 880, 1024 e 1280 px.
- Fases 2 e 3: conferir com Teclado (Tab, Esc, setas) e dizer o que não foi conferido.
- Nenhuma fase roda `node scripts/package.mjs` sem pedido.

## Situação

| Fase | Estado |
| --- | --- |
| Plano | Aprovado; branch `fix/mensagens-e-changelog` a partir da `main` em `0322563` |
| 1. P0 | Feito na branch `fix/mensagens-e-changelog`, no PR #35, já na `main` em `b4804b6`. O `Changelog` entrou na barra do topo da casca, ao lado dos controles de janela, e não em Configurações: fica à vista em toda tela e o ponto de novidade aparece sem abrir o painel. `groupError` e `groupMessage` passaram a ser renderizados uma vez só, entre a lista de amigos e o seu código. O link copiado à mão agora usa o mesmo aviso da sala: 8 s, com o link em `code` selecionável e `pointer-events: auto` em `.p-notice.is-copy`. Conferido no navegador em dev: "Novidades" abre o histórico pela barra do topo e o aviso do link aparece com o texto selecionável. Não conferido: o erro de grupo na tela (precisa de conta e grupo). `bun run typecheck` 0 e `bun test` 264 passando. |
| 2. Mensagens | Feito na branch `fix/mensagens-somem-sala-e-ajustes`, no PR #36, já na `main` em `721e7cc`. Configurações: trocar de seção limpa os erros (microfone, início com o Windows, conta) e o aviso de padrões restaurados; o painel já desmontava no Fechar, que limpava o resto. Sala: o bloco `stage-alerts` virou `role="alert"` e ganhou um X no canto direito de cima (`aria-label="Fechar avisos"`), que limpa erro de tela, câmera, microfone e o aviso de áudio; o aviso de imagem parada continua, porque descreve o que ainda está acontecendo e some quando a imagem volta. Convite de amigo: fechar o menu (clicar fora, Esc ou o próprio botão) limpa o texto do convite. Conferido no navegador em dev: o erro de microfone aparece na tela de Configurações e some ao trocar de seção; na sala, o erro de microfone aparece com `role="alert"` e o X remove o bloco, e a nova tentativa mostra de novo. Não conferido: o convite de amigo (precisa de conta e amigos) e os cliques reais do painel do navegador, que não chegaram aos botões nos testes; a conferência usou clique direto no elemento. `bun run typecheck` 0 e `bun test` 264 passando. |
| 3. Acessibilidade | Feito na branch `fix/acessibilidade-fase-3`, a partir da `main` em `721e7cc`. `StageTile`: a moldura perdeu o `role="button"`; quando o tile é focável e ainda não está em foco, um botão `.tile-focus` cobre o tile e leva ao foco, e os controles (voltar, olho, volume) ficam acima dele, sem botão dentro de botão. Menu "⋯": Esc e clique fora fecham; o botão "⋯" continua alternando. Configurações: o painel é `aria-modal="true"` com `useDialogFocus`, foco inicial no Fechar, Tab preso no painel e Esc fecha. `input`: voltou o contorno de foco visível (`:focus-visible` global, sem o `outline: none`). Ganho do microfone: só o rótulo do `<label>`, sem `aria-label` repetido, com o valor em `aria-valuetext` ("100%") e o `%` da tela fora do nome acessível. Conferido no navegador em dev: na sala do protótipo (`#/proto/palco`) os tiles não têm `role="button"` na moldura nem interativos aninhados, o botão de foco alterna o foco e o `aria-label` vira "Voltar à grade"; no painel, Tab fica preso (último→primeiro e primeiro→último), o foco inicial cai no Fechar e Esc fecha; no menu "⋯" (com amigos e conta simulados temporariamente no `App.tsx`, já revertido), ele abre, Esc fecha, clique fora fecha, clique dentro fica e o item "Remover" fecha o menu; o ganho não tem mais `aria-label`. Não conferido com leitor de tela nem o contorno de foco em `input` e `.tile-focus` por teclado real (o painel do navegador não marcou `:focus-visible` nos Tab; a regra foi conferida na folha de estilo). Os cliques reais do painel não chegaram aos handlers; a conferência usou clique direto no elemento. `bun run typecheck` 0 e `bun test` 264 passando. Revisão da fase 3 antes do merge, em outra sessão: saíram o segundo botão "Voltar à grade" (em foco o tile tinha dois controles com o mesmo nome, um deles invisível) e o `stopPropagation` morto da moldura e de `.stage-tools`; o botão de voltar ficou sempre visível no tile em foco, que antes só aparecia com o ponteiro em cima; o menu "⋯" deixou de se declarar `role="menu"` sem setas (são botões comuns, com `aria-expanded` no gatilho) e o Esc devolve o foco ao "⋯". Conferido de novo em dev: `#/proto/palco` tem 3 `.tile-focus` e nenhum `.tile-back` na grade; ao focar, 1 tile, 0 `.tile-focus` e 1 `.tile-back` com opacidade 1 e nome "Voltar à grade"; o voltar restaura os 3 tiles. `#/config`: slider com nome "Ganho do microfone" e `aria-valuetext="100%"`, Esc fecha (hash vazio, painel desmontado). Não conferido: o menu "⋯" e o retorno de foco nele (precisa de conta e amigos, sem mock nesta sessão) e as teclas reais do painel do navegador, que não chegam à página; a conferência usou evento sintético. |
| 4. Alvos de toque | Feito na branch `fix/acessibilidade-fase-4`, a partir da `main` em `37c9d5a` (com o PR #37 já mergeado), no PR #38, já na `main` em `d84ee06`. `.p-rail-item` passou de 40×40 para 44×44 e `.p-more` de 26×26 e `.p-icon-btn` de 30×30 e os botões de `.window-controls` de 34×28 para 44×44 no tamanho cheio; abaixo de 1024 px os quatro ficam em 36×36. O desenho não mudou: o ícone, o raio e a cor são os mesmos, e o rail continua com 56 px de largura, com o item de 6 px de margem de cada lado. O menu "⋯" desceu de `top: 34px` para 52 px (44 px no compacto) para não cobrir o botão maior, e o marcador do item ativo foi de `left: -8px` para -6 px (-10 px no compacto) para continuar encostado na borda do rail. A linha de amigo fica 56 px de altura (48 px no compacto) e o rodapé do painel 65 px. Conferido no navegador em dev, medindo os elementos: 880 px, `.p-rail-item`, `.p-more`, `.p-icon-btn` e um botão de `.window-controls` de amostra em 36×36, rail com 56 px, sem rolagem horizontal (`scrollWidth` 880); 1024 px, os quatro em 36×36; 1280 px, os quatro em 44×44, com a barra do topo em 52 px de altura e o rodapé do painel sem estouro. Numa linha de amigo montada para a medição, o botão de 44 px termina em 50 px e o menu começa em 52 px, sem sobreposição. Não conferido: os controles de janela de verdade, que só aparecem no app Electron (a medida veio de um botão de amostra com a mesma classe), a lista de amigos e o menu "⋯" com dados reais, e o toque em tela de verdade. `bun run typecheck` 0 e `bun test` 264 passando. |
| 5. Duplicatas | Feito na branch `refactor/acessibilidade-fase-5`, a partir da `main` em `d84ee06`. `Logo` saiu da Home para `components/Logo.tsx`; Home, Room, Settings, Shell, Welcome e o protótipo da sala importam de lá. Os controles de janela ficaram só em `components/WindowControls.tsx`: `Room.tsx` e `dev/PrototypeRoom.tsx` deixaram de reescrever os três botões à mão, e a `Room` perdeu o estado `maximized` e a função `toggleMaximize`, que só serviam à cópia. O código de amigo virou `components/FriendCode.tsx`, com a variante `card` (Configurações e Home) e a `panel` (painel da casca, com o mesmo `p-code` e o `marginTop` de antes); ele copia sozinho e devolve o erro de cópia por `onError`. "Sair" virou `components/SignOutButton.tsx`, usado pela Home, pela casca e pelas Configurações (com o rótulo "Sair da conta"): cada lugar deixou de repetir o estado de ocupado. "Convidar amigo" virou `components/InviteFriends.tsx`, com a variante `panel` (lista do painel do grupo) e a `menu` (menu da sala), que trata o botão ocupado e o aviso do convite; a `Room` ficou só com o abre e fecha do menu. Conferido no navegador em dev: numa página temporária, já removida, com os componentes montados, o Logo, os dois botões de sair, o código nas duas variantes (card 720×50; panel 720×44, com o `code` em 12 px e `letter-spacing` de 2,4 px), as duas linhas de convidar e os dois itens do menu `role="menu"` aparecem; o clique em "Convidar" mostra "Convite enviado.". A casca (`#/`), o sheet de Configurações (`#/config`) e o palco do protótipo (`#/proto/palco`) abrem sem erro no console, com o Logo no topo (o topo da casca continua com 52 px). Não conferido: os controles de janela de verdade, que só existem no app Electron (no navegador `WindowControls` devolve `null`), a cópia do código (o navegador negou `navigator.clipboard` com `NotAllowedError`; o caminho de erro rodou sem quebrar), o código e o convidar com conta e amigos de verdade, e o menu e a lista dentro da casca. `bun run typecheck` 0 e `bun test` 264 passando. |
| 6. Remoção | Feito na branch `refactor/acessibilidade-fase-6`, a partir da `main` em `d6e70f3`. Saíram `src/pages/Home.tsx` e `src/dev/PrototypeHome.tsx`, e com eles a rota de protótipo `#/proto`: só sobrou `#/proto/palco`. O `App.tsx` perdeu o carregamento do protótipo da Home. Do `styles.css` saiu o CSS que só a Home usava: título e subtítulo da Home, cartão de entrada e seus campos (`.divider`, `.join-row`, `.code-input`), lista de recursos, chip da conta e todo o painel de amigos (`.friends`, `.friends-head`, `.friend-list`, `.friend-who`, `.friend-name`, `.friend-dot`). Ficaram `.home`/`.home-bg`/`.home-drag`/`.home-stage`/`.home-top`/`.home-main`, `.home-copy`, `.home-controls`, `.card`, `.field`, `.gate` e `.friend-note`, porque `Welcome`, `Settings`, a sala e o menu de convite ainda usam. O `friendInvite` ficou num lugar só: o efeito que aplica o convite agora está apenas em `Shell.tsx` (o `App.tsx` só passa a prop). Conferido no navegador em dev: `Welcome` sem nome (`.home`, `.card` de 380 px e `.field` com o estilo de antes), a casca (`#/`), o painel de Configurações (`#/config`, 5 seções `.card`) e o palco do protótipo (`#/proto/palco`); `#/proto` agora cai na casca, sem a Home antiga; sem erro no console. Não conferido: o caminho real do `friendInvite`, que depende de conta e do app Electron, e o restante das telas com dados reais. `bun run typecheck` 0 e `bun test` 264 passando. |
| 7. Coerência visual | Feito na branch `refactor/acessibilidade-fase-7`, a partir da `main` em `74815d7`. As cores fixas do diagnóstico (`#0f1112`, `#141618`, `#8f8f9a`, `#8a8a93`, `#16181a`) viraram tokens no `:root` de `styles.css`: `--field`, `--menu`, `--muted-strong` e `--surface-hover` (`#8a8a93` já era o valor de `--muted`); o `shell.css` passou a usar `var(--field)`, `var(--menu)` e `var(--muted-strong)`, e o `:hover` do `.button` usa `--surface-hover`. Os `marginTop` em linha do `Shell.tsx` viraram as classes `.p-mt-6`, `.p-mt-8` e `.p-mt-12` no `shell.css`; o `FriendCode` na variante `panel` trocou a prop `style` por `className`. Os avisos ficaram em dois estilos: `.p-notice` saiu, a casca agora usa `.toast`, o mesmo da sala e do protótipo, com `.toast` em `position: fixed` no topo-centro; `.stage-alert` continua como a faixa de erro da sala. O ponto verde de "online" das salas recentes saiu: o ponto fica neutro, porque a sala não diz se está online. As fontes `10.5px` e `11px` do `shell.css` (`.p-label`, `.p-room-count`, `.p-me-text span`) passaram para `var(--text-11)`. Conferido no navegador em dev: na casca `#/`, `.p-label` em 11 px e cor `rgb(143,143,154)`, `.p-join input` com fundo `rgb(15,17,18)`, a sala recente com `.p-dot` neutro (`rgb(90,90,99)`), o aviso de "Entre na sua conta para criar grupos." em `.toast` com `position: fixed`, topo 72 px e 13 px; `#/proto/palco` e `#/config` (5 seções) abrem sem erro no console. Não conferido: o menu "⋯", o `.p-code` e o `.p-me-text` (precisam de conta), o `.p-room-count` (precisa de grupo com gente na sala) e o aviso do link copiado da sala. `bun run typecheck` 0 e `bun test` 264 passando. |
