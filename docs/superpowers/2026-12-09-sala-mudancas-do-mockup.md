# Sala: o que o mockup muda

Nota para quem for levar o desenho do mockup para o app. Cada item diz o que muda, onde fica
e qual função ou seletor entra.

- Mockup: `docs/superpowers/mockups/2026-12-09-palco-atual-edit.html` (PR #9). As quatro notas
  do rodapé do próprio mockup resumem as medidas.
- Protótipo com os componentes reais: rota `#/proto/palco`, em `src/dev/PrototypeRoom.tsx` (PR #8).
- Sala de hoje: `src/pages/Room.tsx`, no componente `RoomView` (linha 228).
- Estilos: `src/styles.css`. O mockup usa os mesmos nomes de classe, então dá para comparar lado a lado.

## O que muda

| # | Mudança | Hoje | Onde |
| --- | --- | --- | --- |
| 1 | Faixa "Na sala" abaixo da topbar, com o nome de cada pessoa e um ponto: verde com microfone aberto, cinza sem áudio. "Você" em cinza. Some na tela cheia. Com o dock oculto ela continua visível: o olho do dock esconde só o dock. | Não existe. Quem está na sala aparece no dock. | `RoomView`, entre o `header` e o `main`. Dados de `members` (`useRoom`). `.room-people`, `.room-people-label`, `.room-people-who` no `styles.css`. Respeitar `immersive` e `.dock.is-hidden`. |
| 2 | Topbar sem o botão de transmitir e sem "Sair". Fica o logo, a pill com o código (clique copia o link), "Convidar amigo" e os controles da janela. | A topbar tem o menu "Transmitindo" e o botão "Sair". | `header` de `RoomView`. Saem de lá `startSharing`, `stopSharing`, `openSourcePickerForChange` e `leaveRoom`; o `InviteFriendsMenu` fica. |
| 3 | Dock só com botões redondos. | O dock tem a lista `.dock-people` com avatar e nome de cada pessoa, mais as ações. | `footer` de `RoomView`. Saem `.dock-people`, `.dock-slot`, `.dock-person`, `.dock-avatar` e `.dock-text` do `styles.css`. |
| 4 | Botão de transmitir no dock: ícone de tela com chevron. O chevron abre um menu com "Alterar janela". | O menu de transmissão fica na topbar. | `RoomView` (ações do dock). `startSharing`, `stopSharing`, `openSourcePickerForChange`. `.dock-icon.share` e `.dock-more.is-share`. |
| 5 | "Sair" vermelho no fim do dock. | "Sair" é um botão cinza na topbar. | `RoomView`, ação do dock. `leaveRoom`. `.dock-icon.danger`. |
| 6 | Separadores entre os grupos do dock. | Não existem. | `RoomView`, dentro das ações. `.dock-sep`. |
| 7 | Um só chevron de dispositivos abre câmera e microfone no mesmo menu, com os títulos "Câmera" e "Microfone". | Câmera e microfone têm cada um o seu `.dock-device` e o seu chevron. | `RoomView` (ações do dock). `changeCamera`, `startMyMic`, `stopMyMic`. `.dock-menu-wrap`, `.dock-more` e `.dock-menu-heading`. |
| 8 | Plaquinha no canto inferior esquerdo do tile: as iniciais num círculo e o nome. | O nome fica no topo esquerdo, em `.tile-name`. | `StageTile` (`src/components/room/StageTile.tsx`, linha 266). `.tile-name` vira `.tile-plate` no `styles.css`; as iniciais são `.tile-plate b`. |
| 9 | Ponto de áudio no tile: verde com áudio, vermelho sem áudio. Parado, o tile mostra só o ponto e a plaquinha. | O áudio só aparece nos controles do hover: volume ou "Sem áudio". | `StageTile`. Já existem `hasAudio` e `voice`; o ponto usa esses dados. `.tile-dot` e `.tile-dot.is-muted`. |
| 10 | Ocultar o próprio preview com um olho na plaquinha, e não com o texto "Ocultar preview". O botão de voltar a mostrar continua no canto do palco. | O botão "Ocultar preview" é texto, dentro de `.stage-tools`. | `StageTile` (`onHideSelf`) e `RoomView` (`toggleSelfPreview`, `.stage-preview-toggle`). `.tile-plate-eye`. |
| 11 | Pill da sala só com o código e um ícone de copiar. O rótulo "SALA" sai. | A pill mostra "SALA" e o código. | `RoomView` (topbar, linha 1254). Sai `.room-pill-label`; entra `.room-pill-copy`, que fica na cor de destaque no hover. |
| 12 | Controles da janela escondidos até o ponteiro entrar na topbar. | Ficam sempre visíveis. | `.window-controls` no `styles.css` (perto da linha 806): `opacity: 0`, `transition` e `.topbar:hover`/`:focus-within` com `opacity: 1`. O foco do teclado também mostra, senão some do alcance. |
| 13 | Controles do tile (volume e "Sem áudio") e o PiP da câmera ficam a 10px do canto. Sobem só o necessário (`--lift`) quando o dock cobre essa área, com 8px de folga. | `.stage-tools` fica sempre acima do dock, por cálculo fixo: `bottom: calc(var(--dock-height) + var(--dock-gap) - var(--stage-pad) + 12px)`. | `StageTile` e `RoomView`. `--lift` em `.stage-tools` e `.tile-pip`. No mockup quem mede é `liftOverlays`: roda ao abrir e fechar o dock, ao ocultá-lo e depois da animação de entrada do tile (700ms). Sem isso, os controles ficam altos no meio do palco quando o dock está oculto. |
| 14 | Com o próprio preview oculto, as duas transmissões que sobram dividem as colunas. | A terceira transmissão ocupa a linha de baixo inteira: `.stage-grid.multi:not(.focused) > :nth-child(3):last-child { grid-column: span 2 }`. | `RoomView` (linha 1369) põe a classe `no-self` no `stage-grid` quando o preview do dono está oculto. `.stage-grid.no-self` e `.stage-grid.no-self > :nth-child(3):last-child { grid-column: auto }`. |

## Decisão pendente

Com a lista de pessoas fora do dock, o volume do microfone (`.dock-gain`, aberto hoje com o
clique na pessoa) fica sem lugar. O mockup não mostra esse controle. Antes de implementar,
decidir: o ganho vai para o menu de dispositivos, para o clique no nome da faixa, ou sai.

## Como conferir

1. Abrir o mockup no navegador.
2. Rodar `bun run dev` e abrir `#/proto/palco` ao lado.
3. Comparar cada linha da tabela com o `RoomView` e o `styles.css`.
4. Clicar no olho do dock: a faixa "Na sala" tem de continuar, e a alça traz o dock de volta.
5. Ocultar o próprio preview na plaquinha e ver as duas transmissões restantes lado a lado.
6. Estreitar a janela até a barra de volume passar por baixo do dock: ela sobe só o necessário.
