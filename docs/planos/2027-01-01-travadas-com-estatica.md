# Travadas com estática, sem perder o texto

## Problema

Em um vídeo com estática de TV, quem assiste vê a imagem congelar. Os quadros de estática enchem a fila de envio (até 1,8 s), o codificador para até ela esvaziar e a imagem congela por até 1 s. O envio é o mesmo antes e depois do novo visual.

O Max testou o perfil 120 fps, que usa `motion`: travou menos, mas o texto ficou pouco legível. Com `motion`, o texto parado levou de 4 a 8 s para ficar limpo.

A medição mostrou mais dois defeitos:

- A captura nativa borra janelas com largura que não é múltipla de 4, como 1366.
- Depois de uma pausa, o tempo parado entra na conta de quadros por segundo, e o teto cai para 10 a 18 por cerca de 1,5 s.

## Solução

- Na captura nativa, o Automático passa a enviar com `motion`. Nitidez continua em `text`. A captura do Chromium não muda.
- Quando a imagem para, o último quadro é reenviado a cada 100 ms, a partir de 200 ms e até 3 s, para o texto limpar rápido. Depois disso, a cada 500 ms, como antes.
- A conta de quadros recomeça depois de uma pausa, e o movimento é percebido em cerca de 0,25 s.
- A textura da captura nativa passa a ter largura múltipla de 4, repetindo a última coluna.
- Estática que ocupa boa parte da imagem é percebida na captura nativa e suavizada antes de comprimir. O filtro se desliga se levar mais de 8 ms por 60 quadros seguidos.

## Alternativas descartadas

- Alternar entre `motion` e `detail`: cada volta ao movimento parou o codificador por 0,3 a 0,6 s.
- Fila de envio mais curta (`WebRTC-Video-Pacing`) e sem descarte de quadros (`WebRTC-FrameDropper`): não resolveram, e a fila curta perdeu centenas de pacotes com 3 Mb/s.

## Medidas com a estática suavizada

| Situação | Maior travada em 34 s |
|---|---|
| Antes, rede do PC | 0,9 a 1,9 s |
| Com o filtro, rede do PC | 0,15 a 0,27 s |
| Com o filtro, 3 Mb/s | 0,22 e 0,31 s |

Sete cenas sintéticas de mato, chuva, neve, água e partículas não foram borradas. Com a placa de vídeo em cerca de 90%, a carga perdeu de 3 a 5% dos quadros.

## Situação

Implementado. O Max testou no PC dele, com o vídeo real: não trava mais, o som chega junto e a aparência da estática suavizada foi aprovada. Falta testar com um jogo aberto: queda de FPS e borrão sem motivo.
