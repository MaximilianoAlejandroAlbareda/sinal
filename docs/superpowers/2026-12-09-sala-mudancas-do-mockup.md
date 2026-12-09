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
| 1 | Faixa "Na sala" abaixo da topbar, com o nome de cada pessoa e um ponto: verde com microfone aberto, cinza sem áudio. "Você" em cinza. Some na tela cheia. | Não existe. Quem está na sala aparece no dock. | `RoomView`, entre o `header` e o `main`. Dados de `members` (`useRoom`). `.room-people`, `.room-people-label`, `.room-people-who` no `styles.css`. Respeitar `immersive`. |
| 2 | Topbar sem o botão de transmitir e sem "Sair". Fica o logo, a pill com o código (clique copia o link), "Convidar amigo" e os controles da janela. | A topbar tem o menu "Transmitindo" e o botão "Sair". | `header` de `RoomView`. Saem de lá `startSharing`, `stopSharing`, `openSourcePickerForChange` e `leaveRoom`; o `InviteFriendsMenu` fica. |
| 3 | Dock só com botões redondos de 42px. | O dock tem a lista `.dock-people` com avatar e nome de cada pessoa, mais as ações. | `footer` de `RoomView`. Saem `.dock-people`, `.dock-slot`, `.dock-person`, `.dock-avatar` e `.dock-text` do `styles.css`. |
| 4 | Botão de transmitir no dock: ícone de tela com chevron. O chevron abre um menu com "Alterar janela". | O menu de transmissão fica na topbar. | `RoomView` (ações do dock). `startSharing`, `stopSharing`, `openSourcePickerForChange`. `.dock-icon.share` e `.dock-more.is-share`. |
| 5 | "Sair" vermelho no fim do dock. | "Sair" é um botão cinza na topbar. | `RoomView`, ação do dock. `leaveRoom`. `.dock-icon.danger`. |
| 6 | Separadores entre os grupos do dock. | Não existem. | `RoomView`, dentro das ações. `.dock-sep`. |
| 7 | Um só chevron de dispositivos abre câmera e microfone no mesmo menu. | Câmera e microfone têm cada um o seu `.dock-device` e o seu chevron. | `RoomView` (ações do dock). `changeCamera`, `startMyMic`, `stopMyMic`. `.dock-menu-wrap` e `.dock-more`. |
| 8 | Plaquinha no canto inferior do tile: as iniciais num círculo e o nome. | Só o nome, em `.tile-name`. | `StageTile` (`src/components/room/StageTile.tsx`, linha 266). `.tile-name` vira `.tile-plate` no `styles.css`. |
| 9 | Ponto de áudio no tile: verde com áudio, vermelho sem áudio. Parado, o tile mostra só o ponto e a plaquinha. | O áudio só aparece nos controles do hover: volume ou "Sem áudio". | `StageTile`. Já existem `hasAudio` e `voice`; o ponto usa esses dados. `.tile-dot` e `.tile-dot.is-muted`. |
| 10 | Ocultar o próprio preview com um olho na plaquinha, e não com o texto "Ocultar preview". O botão de voltar a mostrar continua no canto do palco. | O botão "Ocultar preview" é texto, dentro de `.stage-tools`. | `StageTile` (`onHideSelf`) e `RoomView` (`toggleSelfPreview`, `.stage-preview-toggle`). `.tile-plate-eye`. |

## Decisão pendente

Com a lista de pessoas fora do dock, o volume do microfone (`.dock-gain`, aberto hoje com o
clique na pessoa) fica sem lugar. O mockup não mostra esse controle. Antes de implementar,
decidir: o ganho vai para o menu de dispositivos, para o clique no nome da faixa, ou sai.

## Como conferir

1. Abrir o mockup no navegador.
2. Rodar `bun run dev` e abrir `#/proto/palco` ao lado.
3. Comparar cada linha da tabela com o `RoomView` e o `styles.css`.
