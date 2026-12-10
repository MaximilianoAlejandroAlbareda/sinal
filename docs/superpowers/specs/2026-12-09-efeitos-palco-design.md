# Efeitos visuais do palco

Data: 2026-12-09
Estado: aprovado — escopo reduzido a entrada do tile e micro-interações

## Intenção

O palco do Sinal é quase estático: só o menu de transmissão abre com animação e a tela de
espera pulsa. Com até três vídeos no ar, o app parece uma grade de imagens paradas. Dois
efeitos discretos mostram o que mudou: uma transmissão chegou, o botão respondeu.

O mockup aprovado está guardado em
`docs/superpowers/mockups/2026-12-09-efeitos-palco.html`: é um arquivo só, com CSS e JS
embutidos, e abre com duplo clique no navegador, sem servidor. Os chips ligam e desligam
cada efeito para comparar.

O desenho do palco e do dock no mockup é de teste, não o do app: ele tem botões redondos e
não tem a barra do topo. Só os números do movimento saíram dele.

## O que entra

1. **Entrada do tile**: fade + subida de 6px + desfoque de 7px, 450ms, escalonado por tile.
2. **Micro-interações**: resposta ao toque nos botões do dock, cor por estado de câmera e
   microfone, e pulso no botão de transmitir.

## Como cada uma é feita

### 1. Entrada do tile

`@keyframes tile-in` aplicado em `.stage-grid > .video-frame`, com atraso de 70ms por
posição até a terceira. Sem estado novo no React: a animação toca quando o elemento monta,
e por isso cobre também a troca de grade para foco — o foco remonta um tile só.

O desfoque é do quadro inteiro (7px por 450ms). É curto e acontece na montagem, não durante
a transmissão inteira.

### 2. Micro-interações

Só CSS em `styles.css`:

- `.dock-person`, `.dock-icon` e `.dock-device`: `:active` encolhe (0,97 / 0,94 / 0,96) e
  volta em 120ms.
- câmera e microfone desligados: ícone um tom abaixo (`#8c8c96`), aceso em branco.
- botão de transmitir: `@keyframes share-flash` de 550ms ao passar de "Transmitir" para
  "Transmitindo". O botão é outro elemento quando a captura começa, então a animação de
  montagem basta.

## O que não entra

- **Luz de fundo** e **anel de voz**: ficaram fora desta entrega. A luz custa um `<video>`
  extra por tile; o anel precisa ler o nível de voz de outra pessoa, o que hoje o app não
  expõe (seria trabalho no `RemoteAudio`).
- `View Transitions`: a entrada do tile já cobre a troca de foco.
- Efeitos na Home, na tela de espera e nos avisos.

## Acessibilidade

Bloco `@media (prefers-reduced-motion: reduce)` desliga a entrada do tile, o pulso do botão
e o afundar do toque. As transições curtas de cor continuam.

## Verificação

- `bun run typecheck` e `bun test`.
- Abrir o app, entrar numa sala com duas ou três transmissões e olhar a entrada dos tiles,
  o dock apertado e o pulso ao começar a transmitir.
- Dizer o que não foi verificado.

## Entrega

Branch `feat/efeitos-palco` a partir da `main`; nada de commit sem pedido.
