# Descarte na apresentação em 120 fps (fluid)

Data: 2026-12-19
Origem: investigação do descarte de ~5,7–5,9% no `<video>` da Tela 1 a 100 fps, com oscilação de resolução e fps, no pacote com cenas do POC.
Estado: implementado e validado no empacotado (itens 1 e 2), incluindo o reajuste quando o fps da fonte aparece ou muda depois do ajuste inicial; nada commitado.

## Diagnóstico

- O descarte restante é de apresentação no `<video>`: captura POC 100 fps com timestamps de 10 ms, encoder 100/s, decoder 100/s, 0 descarte RTP e 0 congelamentos. O `requestAnimationFrame` fica em 100 Hz, mas o `rVFC` mostra buracos de 20 ms nas rajadas. Track local de 100 fps no mesmo `<video>` e monitor dá 0%.
- Os ~5,7–5,9% são rajadas nos primeiros 15–20 s e a cada troca de resolução/fps do envio. Assentado (24–26 s, 1080p estável), fica em 0,33–0,44% com jitter buffer de 80–100 ms (0 ms fica em ~6%).
- As trocas vêm de duas camadas somadas:
  - WebRTC: a estimativa de banda sobe de ~5–9 para 12–21 Mbit/s; enquanto o alvo fica abaixo de ~12 Mbit/s, o limitador de banda reduz 1080p para 720p e depois restaura, derrubando o fps para 92–98 e gerando rajadas de descarte na volta.
  - Adaptativo do app: com QP ~32,9 (`compressed`), corta pela metade (960×540); como a restauração exige alvo ≥ 0,06 bit/pixel por 5 s, cria uma segunda oscilação.
- Testes que não resolveram: CSS (blur, arredondamento, overflow, esconder overlays, encolher vídeo), vídeo novo mínimo, `maxFramerate=100` isolado, `x-google-start-bitrate=12000` no SDP, jitter buffer em 0/50/200 ms.

## Plano aprovado (itens 1 e 2)

1. `src/lib/adaptive.ts`: no perfil `fluid` (`fpsCeiling` acima de 60), não cortar resolução pelo caminho `compressed` quando `limiter === 'bandwidth'`. O WebRTC já ajusta a resolução sozinho; o app não soma um segundo corte.
2. `src/lib/webrtc.ts` e `src/lib/useRoom.ts`: `tuneVideoSender` usa o fps real da fonte como teto de `maxFramerate` (mínimo entre o fps do perfil e o da fonte) e, no perfil `fluid`, limita o teto de bitrate pelo custo de pixel da fonte (0,08 bit/pixel, arredondado a 100 kb/s, sem passar do teto fixo por espectadores). A fonte vem de `track.getSettings()` (largura, altura, `frameRate`).

## Fora do escopo

- Jitter buffer em 80 ms (opcional, precisa de teste em rede real).
- Relay no receptor com `MediaStreamTrackProcessor` → `VideoTrackGenerator`.

## Verificação

- `bun run typecheck`: 0.
- `bun test test/webrtc.test.ts test/adaptive.test.ts test/stage.test.ts`: 118 passando, 0 falhas.
- `bun run build` e `bun run package:dir`: ok.
- Validação no pacote (cenas do POC, perfil fluid, `jitterBufferTarget=100`):
  - No envio, o app aplicou `maxFramerate = 100` (fps real da fonte: 100,00 nas duas telas) e teto de bitrate de 16 Mb/s na Tela 1 (1920×1080) e 8,4 Mb/s na Tela 2 (1366×768).
  - Resolução: Tela 1 subiu de 720p para 1080p no início (`limiter=bandwidth` durante a subida da banda) e ficou em 1080p; Tela 2 ficou em 1366×768. Nenhum evento `escala adaptativa` nos runs de validação (sem corte para 960×540).
  - Descarte no `<video>` (medida de 10–12 s): Tela 1 com 28 s de assentamento: 0,5% (5/1010); com 12 s: 2,49% (30/1207); runs curtos variaram de 1,4% a 5,75%. Tela 2 (janela do host fora do monitor do visualizador): 5,53% (56/1012) com 28 s e 4,79–6,51% com 12 s; com os parâmetros antigos (16 Mb/s/120 fps) na mesma montagem limpa deu 2,56% e 3,16%, dentro da variação entre rodadas.
  - Quando a janela do host ficava no mesmo monitor do visualizador (dois renderizadores a 100 fps no mesmo display), a Tela 2 deu 11–25% tanto com os parâmetros novos como com os antigos: é efeito da montagem, não da mudança.
  - Observação fora do escopo: em um run curto da Tela 1, uma queda momentânea do encoder para 66 fps (com `limiter=none`) disparou `compressed` por `fpsBelowSource` e cortou para 960×540. O item 1 só cobre `limiter=bandwidth`.
  - Limite: a guarda de bandwidth do item 1 foi coberta pelos testes unitários; nos runs do POC o QP ficou baixo (~20–23) durante `limiter=bandwidth`, então nenhum run exercitou a guarda com QP alto.
  - Conclusão: o descarte restante continua sendo rajada de apresentação no `<video>` ligada à convergência do buffer de jitter e a oscilações da banda estimada, não ao corte de resolução do app. Os itens 1 e 2 mudam o comportamento do envio/adaptativo, mas não reduziram o descarte de forma consistente nestas medições.

## Rodadas longas (60 s de assentamento, 2026-12-19)

- Montagem: 4 rodadas por combinação (Tela 1/2 × parâmetros novos/antigos), 16 no total, alternando a ordem das variantes; 60 s de assentamento e 30 s de medição; `getVideoPlaybackQuality().droppedVideoFrames` e `requestVideoFrameCallback` no `<video>` do visualizador; pedido de tela ativa durante as rodadas para o monitor não entrar em repouso.
- Visualizador sempre no monitor 1 (100 Hz). Tela 1: cópia temporária da cena sem `alwaysOnTop` e captura da janela da cena (1920×1079 ou 1080); visualizador acima da cena. Tela 2: cena no monitor 2 (1366×768) com captura do monitor; host atrás da cena, fora do monitor do visualizador.
- Descarte no `<video>` (%):
  - Tela 1 novos: 3,36 / 18,65 / 10,34 / 6,15 (média 9,63; mediana 8,25). Antigos: 5,90 / 21,21 / 11,43 / 4,23 (média 10,69; mediana 8,66). Diferença pareada mediana -1,81 (faixa -2,56 a +1,92).
  - Tela 2 novos: 2,03 / 2,33 / 1,17 / 2,70 (média 2,06; mediana 2,18). Antigos: 3,87 / 23,40 / 2,17 / 3,30 (média 8,18; mediana 3,58). Sem o outlier de 23,40%, antigos média 3,11 e mediana 3,30; diferença pareada mediana -1,42 (faixa -21,07 a -0,60). Na rodada 4 o “novo” caiu no fallback antigo e deu 2,70% contra 3,30% do antigo.
- Nenhum evento `escala adaptativa` ou `estimativa de banda travada` nas 16 rodadas. Recepção estável em 100 fps (1920×1078/1080 e 1366×768), jitter buffer 76–95 ms, perda 0; o descarte restante é de apresentação no `<video>`, com rajadas de 10–21% em algumas rodadas independentes dos parâmetros.
- Parâmetros aplicados: Tela 1 novo 16 Mb/s/100 fps contra antigo 16 Mb/s/120 fps (fonte ~100 fps; bitrate real 10,8–11,9 Mb/s nos dois). Tela 2 novo aplicou 8,4 Mb/s/100 fps em 3 de 4 rodadas (bitrate real 7,8–8,1 Mb/s, QP 17,1–18,2) contra 8,2–8,3 Mb/s e QP 16,8–17,1 no antigo. Em 1 de 4 rodadas novas, `track.getSettings().frameRate` veio nulo no ajuste inicial (`sourceFps: null`) e o app manteve 16 Mb/s/120 fps.
- Limites: outros aplicativos em uso na máquina geraram variação de apresentação entre rodadas; a Tela 1 usou captura de janela da cena, não de monitor, para manter o visualizador no monitor de 100 Hz sem capturar o próprio visualizador.
- Conclusão: com 4 rodadas longas por combinação não há evidência de melhora consistente do descarte pelos itens 1 e 2; as diferenças ficam dentro da variação entre rodadas. O item 2 muda os parâmetros da Tela 2, mas o bitrate real já ficava perto de 8 Mb/s e o descarte restante é de apresentação; além disso, o fallback para parâmetros antigos ocorreu em 1 de 4 rodadas novas quando o fps da fonte não estava disponível no ajuste inicial.

## Correção do fps nulo no ajuste inicial e validação no pacote (2026-12-19)

- Correção em `src/lib/useRoom.ts`: o `tuneSender` guarda por conexão o fps da fonte usado no ajuste; no laço `monitor`, quando `current.sourceFps > 0` e o valor guardado é 0/ausente, o `tuneSender` é chamado de novo com esse fps, reaplicando teto de bitrate e `maxFramerate` e preservando `scale`/`fpsCap` do adaptativo.
- Pacote: `bun run package:dir` gerou `release/win-unpacked/Sinal.exe` com a correção.
- Montagem: Tela 2 (monitor 2, 1366×768, cena POC ~100 fps), perfil `fluid`, host e visualizador no pacote `win-unpacked`, sala própria; parâmetros lidos dos logs `sender de vídeo ajustado` (`maxBitrate`, `appliedMaxBitrate`, `maxFramerate`, `sourceFps`).
- Rodada natural (sem atraso): único ajuste aplicou 8,4 Mb/s / 100 fps (fonte 99,98 fps, 1366×768); visualizador recebeu vídeo em reprodução.
- Rodadas com fps da fonte indisponível no início (3 de 3, atraso de 5 s injetado via CDP em `getSettings().frameRate` e em `framesPerSecond` do `media-source`): o ajuste inicial aplicou 16 Mb/s / 120 fps com `sourceFps: 0`; aos ~5,4 s, o `monitor` reaplicou 8,4 Mb/s / 100 fps com `sourceFps` ≈ 100,00 e 1366×768 (3 de 3). O visualizador recebeu vídeo em reprodução nas 3 rodadas.
- Limite: o atraso do fps foi injetado em tempo de execução no renderer, sem alterar o código do app; não houve rodada natural com `frameRate` nulo nesta validação (a ocorrência histórica foi de 1 em 4).

## Reajuste por fps estável ou alterado (2026-12-20)

- Ajuste em `src/lib/useRoom.ts`: o laço `monitor` agora só reaplica o `tuneSender` quando o fps da fonte ficou estável por 3 amostras consecutivas (diferença menor que 2 fps entre amostras) e o valor está a 2 fps ou mais do fps usado no último ajuste (ou ainda não houve ajuste com fps). Assim, um fps ruidoso que muda depois do ajuste inicial também dispara novo ajuste quando a fonte assenta.
- Validação no pacote (`release/win-unpacked/Sinal.exe`), Tela 2 (monitor 2, 1366×768, cena POC ~100 fps), perfil `fluid`, host e visualizador, sala própria; `framesPerSecond` do `media-source` sempre visível:
  - 3 rodadas com `getSettings().frameRate` nulo nos primeiros 6 s e `framesPerSecond` do `media-source` oscilando (104–110) nesse período: ajuste inicial 16 Mb/s / 120 fps (`sourceFps: 0`); reajuste intermediário 8,7 Mb/s / 104 fps; depois do assentamento em ~100 fps, reajuste final 8,4 Mb/s / 100 fps nas 3 rodadas.
  - 1 rodada natural (sem injeção): ajuste inicial 16 Mb/s / 120 fps (`sourceFps: 0`, fps nulo no ajuste inicial) e reajuste para 8,4 Mb/s / 100 fps com a fonte em ~100 fps.
  - Visualizador recebeu vídeo em reprodução (1366×768) nas 4 rodadas.
