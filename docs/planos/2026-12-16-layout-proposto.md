# Layout proposto: revisão da casca e das telas

Data: 2026-12-16
Origem: revisão do mockup `docs/superpowers/mockups/2026-12-16-layout-proposto.html` (abas Início, Amigos, Sala, Boas-vindas, Configurações e Busca).
Estado: fases 1 a 4 feitas na branch `feat/layout-proposto-fase-1`, commit `aeb6d4b` e PR #44.

## Diagnóstico

A casca de três colunas já está de pé (trilho, painel, palco). O que incomoda hoje:

1. **Início mistura assuntos.** O painel junta criar/entrar, salas recentes, lista de amigos, convites e o código de amigo. Amigos não tem destino próprio no trilho.
2. **Palco com regra escondida.** A partir de três transmissões, a terceira ocupa a linha inteira. O dono não tem prioridade, então a grade fica desigual sem motivo.
3. **Dock sempre à vista.** O dock fica fixo na base e tem um olho para escondê-lo; a faixa "Na sala" usa "Nome (você)".
4. **Boas-vindas e Configurações simples demais para o que pedem.** Boas-vindas é uma coluna só; Configurações usa folha estreita (520 px) com abas roláveis e um cartão por seção.
5. **Sem busca rápida.** Não existe Ctrl+K para achar sala, amigo ou ação.

## Decisões fechadas

- O mockup fechado é a referência visual. As notas de cada aba listam só o que muda em relação ao app atual.
- **Sem protagonista fixo no palco.** 1 transmissão ocupa tudo, 2 dividem em duas colunas iguais, 3 ou mais entram na mesma grade, todas com a mesma largura. Dono não tem prioridade.
- **Amigos e código de amigo saem do Início** e vão para um destino próprio no trilho (ícone de Amigos). O painel de Amigos tem adicionar por código, lista e "Seu código".
- **Painel recolhível** em qualquer largura: o botão no topo do painel recolhe a coluna lateral e deixa o palco com a largura toda; o trilho fica. Clicar no ícone atual do trilho reabre o painel. Não há botão extra no trilho.
- **Self na faixa "Na sala" aparece como "Você"**, não como "Nome (você)".
- **Dock só no hover:** some quando o mouse não está sobre a sala e aparece ao passar o mouse no palco. O olho que escondia o dock e o botão de mostrar participantes saem.
- **Sem emojis/reactions no dock** (o app atual já não tem).
- **Status de amigo sem repetir:** o ponto verde/cinza já indica presença; texto só quando há algo diferente, como "transmitindo em 7K2Q".
- **Configurações** vira folha de 620 px com abas em pílula no topo (sem rolagem horizontal) e cartões separados de Microfone, Câmera e Áudio, com prévia da câmera ao lado do aparelho.
- **Busca Ctrl+K** abre em qualquer tela: ações primeiro (criar sala, entrar com código, abrir configurações), depois salas recentes e amigos. Setas navegam, Enter abre, Esc fecha.

## Mudanças por tela

| Tela | O que muda em relação ao app atual | Onde mexe |
| --- | --- | --- |
| Início | Quando há sala ao vivo, o palco mostra a prévia com quem está transmitindo e o botão "Entrar na sala". Amigos e código saem do painel. Painel recolhível. | `src/pages/Shell.tsx`, `src/pages/shell.css` |
| Amigos | Destino próprio no trilho. Painel com adicionar por código, lista (ponto de presença; texto só com "transmitindo em CODE") e "Seu código". | `src/pages/Shell.tsx`, `src/pages/shell.css` |
| Sala | Grade igual a partir de três (sem `span 2`). Faixa "Na sala" com "Você" no lugar de "Nome (você)". Dock some fora do hover; saem o olho do dock e o botão de mostrar participantes. | `src/pages/Room.tsx`, `src/components/room/StageTile.tsx`, `src/lib/stage.ts`, `src/styles.css` |
| Boas-vindas | Duas colunas: texto e arte do Início à esquerda, cartão do nome à direita. O campo mostra a inicial enquanto o nome é digitado; o cartão lembra que o nome pode mudar em Configurações. | `src/pages/Welcome.tsx`, `src/styles.css` |
| Configurações | Folha de 620 px, abas em pílula no topo sem rolagem horizontal, cartões de Microfone, Câmera e Áudio com prévia da câmera. | `src/pages/Settings.tsx`, `src/styles.css` |
| Busca | Nova paleta Ctrl+K: ações, salas recentes e amigos; teclado (setas, Enter, Esc); item atual destacado. | novo componente em `src/components/`, atalho em `src/pages/Shell.tsx`, estilos em `src/pages/shell.css` |

## Dependência de dados

O mockup mostra "Sala 7K2Q ao vivo" no Início e "transmitindo em 7K2Q" na lista de amigos. Hoje a presença (`server/presence.js`, `src/lib/presence.ts`) guarda a sala e o cliente de cada conta, mas não se a pessoa está transmitindo. Para esses dois itens:

- Expor na presença se a conta está transmitindo (o cliente avisa quando começa e para de transmitir).
- Reenviar a lista de amigos e o estado de "sala ao vivo" aos amigos quando isso muda.
- No Início, usar essa informação só para salas recentes ou de amigos; sem dado ao vivo, o Início continua com a arte e as ações no painel.

Se isso for maior do que o desejado agora, a fase 1 entrega o resto do layout e deixa a prévia "ao vivo" do Início e o texto "transmitindo em CODE" para a fase 4.

## Ordem de trabalho

1. **Casca e Amigos**: estado de visualização do painel no Início e em Amigos (Início | Amigos | grupo | configurações), ícone de Amigos no trilho já existente, painel de Amigos com adicionar por código, lista e "Seu código"; remover Amigos e "Seu código" do Início; botão de recolher/reabrir o painel em todas as larguras, preservando a gaveta abaixo de 1024 px; status de amigo sem repetir "online".
2. **Sala**: tire `.stage-grid.multi:not(.focused) > :nth-child(3):last-child { grid-column: span 2 }` e ajustes equivalentes em `no-self`; faixa "Na sala" com "Você"; dock visível só com o mouse sobre a sala (e com foco de teclado dentro dela), sem olho e sem `dock-handle`; remover estado `dockHidden` e CSS morto.
3. **Boas-vindas e Configurações**: layout de duas colunas com arte à esquerda e prévia de inicial no campo; folha de configurações em 620 px, abas em pílula e cartões por assunto com prévia de câmera.
4. **Presença ao vivo e Busca Ctrl+K**: campo de transmissão na presença e textos "transmitindo em CODE"; prévia "ao vivo" no Início; paleta de busca com ações, recentes e amigos, navegável por teclado, disponível em qualquer rota (inclusive dentro da sala).

Cada fase pode virar um PR próprio, saindo de uma branch criada a partir da `main` atualizada.

## Fora de escopo

- Mudar tokens visuais, paleta, tipografia ou componentes que o mockup repete do app atual.
- Chat de texto, reações ou emojis.
- Novas dependências.
- O mockup não é alterado neste trabalho; ele fica como referência fechada.

## Riscos

- **Dock só no hover** precisa de uma pista de descoberta: o mouse precisa entrar no palco para o dock aparecer, e o teclado precisa alcançá-lo. Testar com o foco em Tab e com o mouse parado fora da janela.
- **Painel recolhível** em janela estreita não pode quebrar a gaveta atual (abaixo de 1024 px): o botão de recolher e o comportamento por toque/scroll precisam continuar coerentes.
- **Amigos fora do Início** muda o fluxo de quem adiciona amigo: o ícone de Amigos no trilho precisa ficar claro como destino, não só como filtro.
- **Presença "transmitindo"** exige mudança no servidor e no cliente; se o servidor antigo não mandar o campo, o texto simplesmente não aparece (compatibilidade).
- **Ctrl+K** dentro da sala disputa com o foco do palco e do dock; Esc deve fechar só a busca, sem sair da sala ou da tela cheia.

## Verificação

- `bun run typecheck` sai 0 e `bun test` passa antes de cada commit.
- Conferir no app em dev (não só no mockup): Início com e sem sala ao vivo, Amigos com e sem conta, Sala com 1, 2, 3 e 4 transmissões, dock com o mouse fora e dentro, painel recolhido/reaberto em 880, 1024 e 1280 px.
- Boas-vindas num perfil novo, digitando o nome; Configurações em 620 px com todas as abas visíveis sem rolagem horizontal.
- Busca Ctrl+K aberta e fechada por teclado em Início, Amigos e Sala; Enter abre o item destacado.
- Teclado: trilho, painel, palco e dock alcançáveis por Tab, com foco visível.
- Relatar o que foi visto e o que não foi verificado.

## Situação

| Item | Estado |
| --- | --- |
| Mockup | Fechado em `docs/superpowers/mockups/2026-12-16-layout-proposto.html` |
| 1. Casca e Amigos | Feito na branch `feat/layout-proposto-fase-1`, a partir da `main` em `abf3f8f`. O trilho ganhou Início (casa) e Amigos (pessoas); o painel tem estado de visualização para Início, Amigos e grupo. Amigos e "Seu código" saíram do Início; o painel de Amigos tem adicionar por código, convites, pedidos, lista, enviados, bloqueados e "Seu código". A lista de amigos mostra só o ponto de presença; texto só nas confirmações de remover/bloquear. O botão no topo do painel recolhe a coluna em qualquer largura e clicar no ícone atual do trilho reabre; abaixo de 1024 px a gaveta e o Esc continuam. Conferido no navegador em dev: trilho com Início e Amigos, Início sem amigos/código, Amigos com título e cabeçalho de 244 px, toggle de 28 px, colapso em 1280 px (painel some, palco vai a 1225 px), reabertura pelo ícone atual, troca de seção, e em 880/1024 px a gaveta abre pelo ícone, fecha no Esc, no scrim e no toggle; sem erro no console. Não conferido: lista de amigos, convites, pedidos e código com conta real (o navegador não tem conta), e o clique de mouse real pelo Preview, que não entregou eventos (usei clique no DOM). `bun run typecheck` 0 e `bun test` 264 passando. |
| 2. Sala | Feito na branch `feat/layout-proposto-fase-1`. Saíram as regras de `span 2` da terceira transmissão (base e `no-self`) e a regra equivalente em `@media (max-width: 760px)`; a grade fica com duas colunas iguais. A faixa "Na sala" mostra "Você" no lugar do nome com "(você)"; a placa do próprio tile mostra "Você" e `planStageTiles` não anexa mais "(você)" ao nome (teste de palco atualizado). O estado `dockHidden`, o olho do dock e o botão `.dock-handle` saíram; o dock fica oculto por opacidade e aparece com `.room:hover .dock` e `.room:focus-within .dock`. CSS morto removido (`.dock.is-hidden`, `.dock-handle`, `.room-people-who em`). O protótipo `src/dev/PrototypeRoom.tsx` foi ajustado às mesmas classes. Conferido no navegador em dev (`#/proto/palco` e `#/sala/ABCD`): faixa com "Você", placa do tile próprio com "Você", 3 tiles em duas colunas de 620 px (o terceiro com 620 px, sem ocupar duas colunas), 4 tiles em 2×2 de 620 px, nenhum olho nem `.dock-handle`, dock com opacidade 0 sem foco, 1 com foco em um botão e 0 ao tirar o foco; sem erro no console. Não conferido: o hover real do mouse (os cliques/eventos de mouse do Preview não chegaram à página; a regra `.room:hover .dock` foi conferida no CSS) e a sala com peers/transmissões reais. `bun run typecheck` 0 e `bun test` 264 passando. |
| 3. Boas-vindas e Configurações | Feito na branch `feat/layout-proposto-fase-1`. Boas-vindas ganhou duas colunas: título, texto e arte à esquerda, cartão do nome à direita; o campo mostra a inicial digitada e o cartão tem o aviso de que o nome muda em Configurações. Configurações virou folha de 620 px com cabeçalho próprio (título, status "Salvo" e botão de fechar redondo), abas em pílula com quebra de linha e sem rolagem horizontal, e a aba Voz e vídeo com cartões de Microfone, Câmera (com prévia da inicial) e Áudio (ganho do microfone e áudio da transmissão); a aba Transmissão ficou só com Qualidade. Conferido no navegador em dev: Boas-vindas em 1280 px com duas colunas (texto/arte de 600 px, cartão de 384 px, arte de 440 px), letra "A" ao digitar "Ana" e botão Continuar habilitado; Configurações com painel de 620 px, título "Configurações" uma vez, abas de 30 px em pílula na mesma linha sem rolagem, cartões Microfone/Câmera/Áudio visíveis, prévia da câmera com "A", Áudio com Ganho do microfone e Áudio da transmissão, Transmissão só com Qualidade, e "Salvo" aparecendo no cabeçalho ao mudar um ajuste; sem erro novo no console. Não conferido: o botão Entrar com Google (só existe no app Electron), o teste de microfone e a lista real de aparelhos. Revisão depois: saiu o modo isolado de Configurações (sem rota no app), as abas ficaram fixas acima da rolagem e o corpo rola sozinho; CSS e marcação duplicados ou sem uso saíram (`.home-copy`, `.settings-main`, `.settings-head`, `.settings-title`, `.settings-nav` base, `.settings .audio-pick`, `.welcome-main`, `.welcome-google`, `.welcome-field input:focus`); os rótulos de Configurações cabem em uma linha (12 px); abaixo de 900 px Boas-vindas empilha com cartão de até 440 px; abaixo de 520 px os campos de Configurações ficam em uma coluna. Conferido em dev: Boas-vindas em 1280×720, 960×520, 960×400, 880×560 e 420×700 (sem rolagem horizontal; rola na vertical quando a altura não cabe, sem cortar o topo); Configurações em 1280×720, 1280×420, 480×640 e 360×640 (painel de 620 px ou largura da janela, abas em até 3 linhas sem rolagem horizontal e sempre visíveis ao rolar o corpo, cartões em uma coluna abaixo de 520 px, rótulos em uma linha em 1280 px); sem erro novo no console. Ainda não conferido: em 360 px o texto do seletor de câmera fica cortado ("Padrão do sistem"); não abri o seletor nativo. `bun run typecheck` 0 e `bun test` 264 passando. |
| 4. Presença ao vivo e Busca Ctrl+K | Feito na branch `feat/layout-proposto-fase-1`. Presença: `setRoom` aceita `streaming`, guarda a sala em que a conta transmite, `streamingRoom` devolve essa sala e o servidor avisa os amigos (`onLiveChange` → `notifyFriends`) quando começa, para ou troca de sala transmitindo; `friendsSnapshot` traz `streaming` (código da sala ou `null`, compatível com servidor antigo sem o campo). Cliente: `Presence.setStreaming` envia `room` com `streaming`; `Room` informa `sharing` (tela ou câmera) por `onShareChange` e `App` só marca transmissão quando a sala atual é a mesma; fechar Configurações sobre a sala não zera mais a transmissão. Início: com amigo transmitindo, o palco mostra a prévia (arte, nome, `Sala CODE`, "Nome está transmitindo") e o botão "Entrar na sala"; sem dado ao vivo continua a arte atual; salas recentes ganham ponto verde e "Ao vivo" quando um amigo está transmitindo nela. Amigos: a linha mostra "transmitindo em CODE" quando há transmissão (ponto continua indicando presença). Busca: novo `src/components/CommandPalette.tsx` com grupos Ações (Criar uma sala, Entrar com código, Abrir configurações), Salas recentes (meta "Ao vivo" quando for o caso) e Amigos (meta "transmitindo em CODE", "online" ou nada), filtro sem acento, setas, Enter, Esc e clique no fundo; atalho Ctrl/Cmd+K e botão "Buscar Ctrl K" na barra do topo, disponível em Início, Amigos, Configurações e Sala. Conferido no navegador em dev: botão na barra no Início e na sala; paleta abre por clique e por Ctrl+K (evento de teclado despachado), foco no campo, setas mudam a seleção, filtro "config" deixa só "Abrir configurações" e Enter abre `#/config`; Esc fecha só a paleta e mantém Configurações aberta; "Entrar com código" leva ao Início com o campo de código focado; dentro de `#/sala/ABCD` a paleta abre e Esc fecha sem sair da sala; clique no fundo fecha; em 1280×720 a paleta fica com 600 px em y=104 e em 1280×420 fica com 300 px, lista rola e o rodapé continua visível. Com amigos e conta simulados no estado inicial do app (depois restaurado): Início mostrou a prévia com Beto, "Sala 7K2Q" e "Beto está transmitindo"; recentes com 7K2Q em verde e "Ao vivo"; Amigos mostrou Beto com "transmitindo em 7K2Q", Carla sem texto e Duda sem texto; a paleta mostrou os três grupos com as metas, e clicar em Beto abriu `#/sala/7K2Q`. Sem erro no console. Não conferido: presença real com WebSocket e duas contas no app Electron (o cliente `setStreaming`, o aviso aos amigos e o estado de compartilhamento da sala só foram cobertos por tipo e pelo teste de servidor), clique no botão "Entrar na sala" da prévia (o mesmo `joinRoom` foi conferido pela paleta), e a tecla Ctrl+K física no Electron (usei eventos de teclado despachados). `bun run typecheck` 0 e `bun test` 265 passando (novo teste de presença ao vivo em `test/friends.test.ts`). |
| Ajustes após o PR #44 | Avisos da sala: saiu o botão redondo de X; cada aviso virou botão que fecha ao ser clicado e some sozinho depois de 8 s (`frozen` some até a condição acabar e volta se ela voltar a acontecer). Aba Amigos: o ícone do trilho só aparece com conta, a seção volta ao Início ao sair da conta e a busca não lista amigos sem conta. Tile: clicar no tile em destaque volta para a grade (o botão de foco continua por cima e vira "Voltar à grade" quando destacado). Conferido em dev: em Início sem conta o trilho tem só Início e Criar grupo; no protótipo do palco, clicar num tile deixa 1 em destaque e clicar de novo volta aos 3; na sala, um erro de câmera apareceu como botão sem X, fechou no clique e, ao repetir com a câmera simulada falhando, sumiu sozinho após 8 s; sem erro novo no console. `bun run typecheck` 0 e `bun test` 265 passando. Sem commit. |
| Correção do destaque na busca | O destaque da linha na paleta Ctrl+K ia sempre para a última opção ao passar o mouse, porque todos os itens usavam a mesma variável de índice depois do render; cada item passou a guardar o próprio índice. Não conferido no navegador: o hover real do mouse não chega pelo Preview. `bun run typecheck` 0 e `bun test` 265 passando. |
