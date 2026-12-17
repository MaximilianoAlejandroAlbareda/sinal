# Transmissão a 120 fps

Data: 2026-12-17
Origem: investigação dos ~38 fps da captura no Windows 11 (WGC → DXGI) e testes com o Sinal real em Electron 43 portátil em 17/12/2026.
Estado: implementado na branch `feat/transmissao-120-fps` (criada a partir da `main` em `6a248e8`); typecheck 0, 267 testes passando; teste manual na Tela 2 com o app empacotado concluído; falta repacotar com as correções de qualidade ao vivo e adaptativo e repetir o teste real no Valorant; nada commitado.

## Diagnóstico

O Sinal pede e envia no máximo 60 fps em três pontos, todos amarrados ao perfil de qualidade:

- `src/lib/settings.ts`: `PROFILES.auto` e `PROFILES.sharp` têm `fps: 60`. `captureVideoFor()` (`src/lib/captureConfig.ts`) usa esse valor em `frameRate: { ideal, max }` do `getDisplayMedia` — é o teto da captura.
- `src/lib/webrtc.ts`: `tuneVideoSender()` usa `qualityProfile(quality).fps` em `encodings[0].maxFramerate` — o mesmo 60 vira teto do envio WebRTC (além do `maxBitrate`).
- `src/lib/adaptive.ts`: `INITIAL_FPS = 60` é o teto do controlador adaptativo (estado inicial do `fpsCap`, limite da subida por folga de 10 em 10, reset na recuperação de escala e de alvo). `src/lib/useRoom.ts` ainda compara `state.fpsCap !== 60` em três pontos para reaplicar o teto.

Além disso, o app está fixado no Electron 45.5.0 (Chromium 156). Nessa versão a captura de tela no Windows 11 usa o WGC (Windows Graphics Capture), e os testes mostraram a captura presa em ~38 fps, sem opção de voltar ao DXGI: o Chromium removeu a opção do WGC a partir da 151. O Electron 43 é a última linha que ainda aceita a flag `AllowWgcScreenCapturer`, que desliga o WGC e usa o DXGI. Com o Electron 43.10.0 portátil e essa flag, a captura rodou a ~108–110 fps. O WGC não é o único limite: mesmo com DXGI, os três tetos de 60 acima seguram o fps. Por isso o plano tem duas partes: trazer o app para o Electron 43.10.0 com a flag do DXGI e oferecer o perfil de 120 fps.

No teste com a cópia temporária do Sinal real (Electron 43.10.0, Chromium 150, `--disable-features=AllowWgcScreenCapturer`, capturando a Tela 2 1366×768, sala local com dois clientes, sem áudio), subir os três pontos para 120 deu:

| Estado | capture.deliveredFps (média; mín–máx) | fps no assistente (média; mín–máx) | Resolução |
| --- | --- | --- | --- |
| Visível, rodada 1 | 109,4 (103–111) | 108,9 (105–110) | 1366×768 |
| Coberta, rodada 1 | 108,2 (105–109) | 108,4 (107–109) | 684×384 |
| Visível, rodada 2 | 109,3 (108–110) | 108,5 (108–109) | 684×384 |
| Coberta, rodada 2 | 108,5 (107–109) | 108,9 (108–110) | 684×384 |

- Track da captura com `frameRate: 120`, envio com `maxFramerate: 120`, log do Chromium com `allow_wgc_screen_capturer: 0`, `requested_frame_rate=120`, `requested_frame_duration=8` e `capture_period=8` (contra 16 ms a 60).
- Na transição para a primeira fase coberta, o assistente teve 1 congelamento e 16 quadros descartados, e o controlador adaptativo cortou a resolução pela metade (684×384, escala 2); o fps não caiu. Bitrate: ~1,5–2,3 Mb/s na primeira visível (1366×768), ~3,8–7 Mb/s nas cobertas (cena colorida) e ~0,48 Mb/s na segunda visível (684×384, cena parada).
- O teto real foi ~108–110 fps, perto do que a tela entrega (100 Hz no teste), e não 120 exatos. Numa tela de 60 Hz a captura deve ficar em ~57–60 fps, como hoje.

## Decisões

- **Base: Electron 43.10.0 fixo e flag do DXGI.** `package.json` passa de `"electron": "45.5.0"` para `"electron": "43.10.0"` (versão exata, sem `^`), e `electron/main.js` desliga o WGC antes do `app.whenReady()`. A captura passa pelo DXGI, que entrega acima de 60 fps no Windows 11. Nas versões 44 e seguintes a opção não existe mais.
- **Novo perfil opcional, padrão intacto.** `Automático` e `Nitidez` continuam com 60 fps. Entra um terceiro perfil em Configurações › Transmissão › Qualidade, com rótulo “120 fps” (chave interna `fluid`), `fps: 120` e `contentHint: 'motion'`. Quem escolher recebe 120; quem não mexer continua como está. Motivo: 120 fps gasta mais CPU e banda e não entrega mais em tela de 60 Hz; não faz sentido forçar para todo mundo.
- **O perfil é a fonte única do teto.** O `fps` do perfil vale para a captura (`captureVideoFor`), para o envio (`tuneVideoSender`) e para o teto do controlador adaptativo. Nada de 60/120 espalhado pelo código.
- **Teto adaptativo por perfil.** `INITIAL_FPS` continua 60 como padrão (chamadas sem argumento e testes atuais não mudam), mas `AdaptiveState` passa a guardar o próprio teto (`fpsCeiling`), iniciado com `qualityProfile(quality).fps`. Subida por folga, descida por CPU e resets usam esse teto. Em `useRoom.ts`, as três comparações `state.fpsCap !== 60` passam a comparar com o fps do perfil.
- **Teto de bitrate fixo de volta, com manter-framerate (decisão de 17/12/2026, após teste real no Valorant).** O teto dinâmico pela banda medida (`screenCapKbps`/`setSenderCap`) saiu: ele subia junto com a banda estimada e com o dobro do alvo, sem máximo, e no teste real chegou a 64,9 Mb/s de teto e 37 Mb/s de saída, congestionando o enlace. Volta o teto fixo por espectador da v0.3.0: 8 Mb/s para 1, 6 Mb/s para 2, 4 Mb/s para 3, 2,5 Mb/s para 4 ou mais; no perfil `120 fps` esses valores dobram (16/12/8/5 Mb/s). A tela volta a usar `degradationPreference: 'maintain-framerate'`: sob congestão cai a resolução, e não o fps. Escala adaptativa e limiares de receptor ficam como estão; em 120 fps o fps só é reduzido pelo limiter `cpu` (de 10 em 10, até 20, como já é a 60).

## Segurança do Electron 43 (downgrade de 45.5.0 para 43.10.0)

- **A 43.10.0 ainda tem suporte hoje.** O Electron mantém as três últimas versões estáveis: 45, 44 e 43. A 43.10.0 é a última da linha 43, lançada em 16/12/2026 (Chromium 150.0.7871.250, Node 24.24.0), no mesmo dia da 45.8.0 e da 44.13.1. Ela recebe correções de segurança por backports (Chromium, ANGLE, Dawn, Skia, V8, WebRTC, libvpx, Node 24.24.0) e é mais nova que a 45.5.0 fixada hoje (24/11/2026, Chromium 156.0.8078.109, Node 24.22.3). No curto prazo, portanto, o downgrade não deixa o app pior de segurança do que está. Mas a linha 43 é a mais antiga das três e recebe só correções de segurança diretas; as outras correções vão só para 44 e 45.
- **Fim do suporte em 5/1/2027.** Quando o Electron 46 (Chromium 160, Node 26) sair, a linha 43 sai de suporte e para de receber qualquer correção, inclusive de segurança. Hoje faltam cerca de 3 semanas para essa data. É o risco principal: depois disso, a 43.10.0 fica congelada. Também não existe versão “43.11” ou superior para atualizar; a 43.10.0 é a última da linha.
- **Avisos de 2026 já corrigidos na 43.10.0.** Os avisos de segurança publicados para a linha 43 têm correção até a versão 43.8.1 (ex.: certificados intermediários eMudhra comprometidos, GHSA-jr5w-w6x2-84p9, 43.8.1; frame subscription, GHSA-3qxv-5xgr-q7w9, 43.7.3; `openExternal` com origem errada, GHSA-997q-gvvc-jwmx, 43.7.0), todos incluídos na 43.10.0.
- **Exposição menor, mas não zero.** O Sinal carrega só conteúdo local (arquivos do app em `file:` e o servidor local em `127.0.0.1`), com `contextIsolation: true` e `nodeIntegration: false`, sem extensões, sem registrar protocolos customizados e sem abrir janelas novas. O `setPermissionRequestHandler` restringe `media` à origem local; as outras permissões são liberadas sem checar origem, como já é hoje. Boa parte dos avisos do Electron exige carregar conteúdo não confiável ou usar APIs que o app não usa. Mesmo assim, um navegador embutido sem atualizações continua exposto a falhas do Chromium/V8.
- **Compatibilidade do downgrade.** As APIs usadas em `electron/main.js` e `electron/preload.js` existem na 43 (`desktopCapturer`, `session.setDisplayMediaRequestHandler` com `useSystemPicker`, `safeStorage`, `Tray`, `app.setLoginItemSettings`, `BrowserWindow`, `ipcMain`), e Node é 24 nas duas versões. `safeStorage` síncrono continua funcionando na 43; na 45 está depreciado e será removido na 46, então quem sair da 43 vai precisar migrar para os métodos assíncronos. Os módulos nativos (`process-audio-capture`, `velopack`) precisam ser conferidos no empacotamento e no teste manual (áudio por aplicativo, bandeja, iniciar com o sistema, links `sinal://`, login Google, checagem de atualização).
- **Plano de saída.** Fixar `43.10.0` e nunca usar versão anterior da linha 43. Antes de 5/1/2027, decidir: ficar na 43.10.0 com risco aceito e registrado, ou ir para Electron 46+ quando houver correção para a captura no WGC (fora deste plano).

Fontes: `releases.electronjs.org/schedule`, `electronjs.org/docs/latest/tutorial/electron-timelines`, `releases.electronjs.org/release/v43.10.0`, `releases.electronjs.org/release/v45.5.0`, `github.com/electron/electron/security/advisories`.

## Mudanças

| Arquivo | O que muda |
| --- | --- |
| `package.json` | `"electron": "43.10.0"` (fixo, sem `^`). |
| `bun.lock` | `bun install` atualiza o lock para a 43.10.0. |
| `electron/main.js` | Antes do `app.whenReady()`, desligar o WGC: `app.commandLine.appendSwitch('disable-features', 'AllowWgcScreenCapturer')`. |
| `src/lib/settings.ts` | `Quality` ganha `'fluid'`; `QUALITY_LABEL.fluid = '120 fps'`; `PROFILES.fluid = { fps: 120, contentHint: 'motion' }`; `parseQuality` aceita `'fluid'` e o resto continua caindo em `auto`. |
| `src/lib/captureConfig.ts` | Sem lógica nova: `captureVideoFor('fluid')` já pede `frameRate: { ideal: 120, max: 120 }` pelo perfil. |
| `src/lib/webrtc.ts` | `viewerProfile(viewers, quality)` com teto fixo por espectador (8/6/4/2,5 Mb/s) e o dobro no perfil `fluid` (16/12/8/5 Mb/s); `tuneVideoSender(..., 'fluid')` aplica `maxFramerate: 120`, o teto fixo e `degradationPreference: 'maintain-framerate'`; removidos o teto dinâmico (`screenCapKbps`) e `setSenderCap`. |
| `src/lib/adaptive.ts` | `AdaptiveState` ganha `fpsCeiling`; `initialAdaptiveState(fpsCeiling = INITIAL_FPS)` inicia `fpsCap` com ele; `clampFps`, a subida por folga e os resets (recuperação de escala e de alvo) usam `state.fpsCeiling` em vez de `INITIAL_FPS`. |
| `src/lib/useRoom.ts` | `initialAdaptiveState(qualityProfile(quality).fps)` na criação do estado adaptativo; trocar os três `state.fpsCap !== 60` por comparação com `qualityProfile(quality).fps`; removidos `screenCapRef` e a reaplicação do teto pela banda medida. `tuneSender` e `planAdaptive` já usam o perfil. |
| `src/pages/Settings.tsx` | Sem mudança de markup: o select de Qualidade itera `QUALITY_LABEL` e passa a mostrar “120 fps” sozinho. |
| `test/settings.test.ts` | `parseQuality('fluid')`; `qualityProfile('fluid')` = `{ fps: 120, contentHint: 'motion' }`; `auto` e `sharp` seguem 60. |
| `test/captureConfig.test.ts` | `captureVideoFor('fluid')` pede 120 (ideal e max); `auto` e `sharp` seguem 60. |
| `test/webrtc.test.ts` | `tuneVideoSender` com `'fluid'` aplica `maxFramerate: 120`, teto fixo de 16 Mb/s (8 Mb/s para 1 espectador nos outros perfis) e `maintain-framerate`; `auto` e `sharp` seguem 60; câmera segue 30; testes do teto dinâmico removidos. |
| `test/adaptive.test.ts` | Estado inicial com teto 120 começa em 120; limiter `cpu` desce de 10 em 10 a partir de 120; folga sobe até 120 e para; recuperação de escala e de alvo resetam para 120; sem teto explícito continua 60. |

## Ordem de trabalho

1. Electron 43: `package.json` para `43.10.0`, `bun install`, flag do DXGI em `electron/main.js`; `bun run build` e `bun run package:dir`; abrir o app empacotado e conferir no log `allow_wgc_screen_capturer: 0`, a captura acima de 60 fps e as funções do desktop (áudio por aplicativo, bandeja, iniciar com o sistema, links `sinal://`, login Google, checagem de atualização).
2. Perfil: `settings.ts` (novo perfil e rótulo) e testes de `settings`, `captureConfig` e `webrtc`.
3. Adaptativo: teto por perfil em `adaptive.ts`, ajustes em `useRoom.ts` e testes de `adaptive`.
4. Conferência: `bun run typecheck` e `bun test`; revisão do diff.
5. Teste manual na Tela 2 com o app no Electron 43, perfil `120 fps`: conferir `capture.deliveredFps`, `viewer.fps`, `maxFramerate`, resolução e bitrate em visível e coberta; repetir com `Automático` para confirmar que ficou igual a hoje. Referência do que já foi medido: ~108–110 fps em visível e coberta.

## Riscos e limites

- **Fim do suporte da linha 43 em 5/1/2027:** depois dessa data, a 43.10.0 não recebe mais correções de segurança. O plano de saída está na seção de segurança.
- **120 fps depende da tela e do encoder:** tela de 60 Hz fica em ~57–60 fps (o ganho aparece em telas acima de 60 Hz, como a de 100 Hz usada no teste, que deu ~108–110 fps); encoder em software pode bater no limiter `cpu` e o adaptativo reduzir o fps de 10 em 10.
- O corte de resolução após um congelamento na troca para coberta, visto no teste, é comportamento atual do adaptativo e fica fora deste plano.
- Preferência local (`sinal:config`), sem migração: quem já tem `auto` ou `sharp` salvo continua igual; “120 fps” só vale para novas escolhas.
- **Cursor aparece na transmissão quando o jogo o esconde:** limitação do Chromium, detalhada na seção própria abaixo.

## Limitação conhecida: cursor na transmissão

No teste real do usuário em 17/12/2026 com o Valorant (Tela 1 1920×1080, jogo em janela sem borda, captura da tela inteira pelo DXGI), o cursor ficava escondido na tela do usuário durante a partida, mas aparecia se movendo no preview e na transmissão vista pelos espectadores.

- **Causa:** o Chromium (motor do Electron) desenha o cursor do Windows por cima de cada quadro capturado pelo `getDisplayMedia`. O Valorant esconde o cursor na tela, mas o ponteiro do Windows continua se movendo; o Sinal só chama `getDisplayMedia` e não tem nenhum código de cursor.
- **A opção de tirar o cursor não existe no Chromium.** A especificação prevê `cursor: 'never'`, mas o Chromium não a implementa (issues 394133543 e 40649204). Teste feito em 17/12/2026 com o Electron 45.5.0 (Chromium 156, mais novo que o Electron 43 do app): `navigator.mediaDevices.getSupportedConstraints().cursor` não aparece; `getDisplayMedia({ video: { cursor: 'never' } })` devolve `settings.cursor: 'always'`; `getCapabilities()` não lista `cursor`; e `applyConstraints({ cursor: 'never' })` não muda o valor. No Electron 43.10.0 (Chromium 150) a opção também não existe. No Chrome Platform Status (feature 5090039641014272) a opção está em prototipagem desde 17/9/2026, sem versão definida.
- **Detectar o cursor escondido pelo `GetCursorInfo` não resolve sozinho.** A ideia analisada: chamar `GetCursorInfo` da Win32 API e, quando `CURSORINFO.flags` ficar sem `CURSOR_SHOWING` (0x00000001), saber que o jogo escondeu o cursor e usar isso para suprimir o cursor na captura. Problemas:
  - O processo principal do Electron é Node e não chama funções do Windows direto. O projeto não tem addon nativo próprio (só o pacote de terceiro `process-audio-capture`); precisaria de addon/FFI novo ou programa auxiliar, e dependência nova precisa de pedido explícito.
  - Não foi confirmado que o Valorant limpa `CURSOR_SHOWING` nesse cenário.
  - Mesmo com o sinal, o Chromium continua desenhando o cursor dentro dos quadros do `getDisplayMedia`. Opções para usar o sinal, todas caras ou arriscadas: assumir a captura com capturador nativo próprio (DXGI) que não desenha o cursor (reescrita grande, risco ao alvo de 120 fps); apagar o cursor quadro a quadro depois da captura (canvas/efeito no vídeo, pesado em 1080p a 120 fps, deixa rastro e provavelmente derruba o fps); compilar Electron/Chromium com patch (inviável no tamanho do projeto e ainda preso ao Electron 43); trocar o cursor do Windows por um transparente enquanto o jogo o esconde (mexe no Windows inteiro, precisa restaurar mesmo se o app fechar às pressas e não é garantido que o Chromium use esse desenho).
- **Decisão (17/12/2026):** registrar como limitação conhecida e não mudar código nesta branch. A correção limpa depende do Chromium implementar a opção de cursor; as alternativas ficam fora do escopo.

Fontes: `issues.chromium.org/issues/394133543`, `issues.chromium.org/issues/40649204`, `chromestatus.com/feature/5090039641014272`, `w3c.github.io/mediacapture-screen-share/#cursorcaptureconstraint`.

## Fora de escopo

- Changelog e versão: a entrada em `src/lib/changelog.ts` e a subida de `package.json`/`RELEASES` entram só no PR de lançamento.
- Mudar o controlador adaptativo (critério de receptor, `RECEIVER_MIN_FPS`, `SCALE_FPS_RATIO`, corte de escala na cobertura).
- Resolver a captura no WGC para poder usar Electron 44+, 45+ ou 46+; trocar a flag por outra solução; migrar o `safeStorage` para os métodos assíncronos.
- Testar encoder em software, telas de 60 Hz ou o Sinal no navegador.
- Esconder o cursor na captura de tela (limitação do Chromium; análise na seção própria).

## Verificação

- `bun run typecheck` (0) e `bun test` (todos passando) antes de qualquer commit.
- `bun run build` e `bun run package:dir` com a 43.10.0; teste manual do app empacotado na Tela 2 (passos 1 e 5 da ordem de trabalho).
- Sem commit neste momento: este plano e a branch `feat/transmissao-120-fps` ficam para revisão.

## Situação

Feito: Electron 43.10.0 fixo em `package.json` (`bun.lock` atualizado) e flag `disable-features=AllowWgcScreenCapturer` em `electron/main.js`; perfil `fluid` (“120 fps”, `contentHint: 'motion'`) em `settings.ts`; teto `fpsCeiling` por perfil em `adaptive.ts` e uso em `useRoom.ts`; testes de `settings`, `captureConfig`, `webrtc` e `adaptive` ajustados. `bun run typecheck` saiu 0 e `bun test` passou (274 testes, 18 arquivos). `bun run build` e `bun run package:dir` geraram `release/win-unpacked/Sinal.exe` com Electron 43.10.0.

Teste manual na Tela 2 (1366×768) com o app empacotado, servidor de contas de teste em 8791, duas instâncias empacotadas com `--user-data-dir` próprio em `%TEMP%` (Ana transmite, Beto assiste), cena animada na Tela 2:

| Fase | capture.deliveredFps | rtc.fps (quem transmite) | viewer.fps (quem assiste) | Captura | Teto do envio |
| --- | --- | --- | --- | --- | --- |
| `120 fps`, visível | 109,3 (107–110) | 109,5 (108–110) | 109,3 (108–110) | 1366×768 @ 120 fps | 120 fps, escala 1 |
| `120 fps`, coberta | 108,5 (107–109) | 108,3 (106–109) | 108,3 (106–110) | 1366×768 @ 120 fps | 120 fps, escala 1 |
| `Automático`, visível | 57,3 (57–58) | 57,5 (57–58) | 57,5 (57–58) | 1366×768 @ 60 fps | 60 fps, escala 1 |

Codec H.264 por hardware nas três fases. Log Chromium do app empacotado: `allow_wgc_screen_capturer: 0`, `requested_frame_rate=120`, `requested_frame_duration=8`, `capture_period=8` no perfil de 120 fps; `requested_frame_rate=60` no Automático. Bitrate ~0,3–1,2 Mb/s no perfil de 120 fps e ~3,0–3,1 Mb/s no Automático. Os temporários em `%TEMP%` foram removidos e o app instalado não foi aberto nem alterado.

Captura de janela específica (repetição do teste na Tela 2 com o app empacotado, perfil `120 fps`, escolhendo a janela animada “scene” na lista de fontes): funcionou; a fonte registrada foi `scene`, tamanho 1368×720 @ 120 fps, teto 120 fps com escala 1, codec H.264 por hardware. `capture.deliveredFps` 50 (49–51), `rtc.fps` 49,9 (48–51) e `viewer.fps` 49,6 (48–51), bitrate ~4,9 Mb/s. Log: `allow_wgc_screen_capturer: 0`, `allow_wgc_window_capturer: 1`, `requested_frame_rate=120`. Ou seja, a captura de janela continua usando WGC e entrega ~50 fps, contra ~109 fps da captura de tela pelo DXGI.

Teste real do usuário em 17/12/2026 (app empacotado, perfil `120 fps`, Tela 1 1920×1080, Valorant em primeiro plano, servidor de produção, espectador no app antigo Electron 45.5.0): a transmissão começou bem (~112–116 fps no máximo; corte para escala 2 e volta para escala 1 às 19:44:59 com fps 53, fonte 54, QP 19,7, RTT 23 ms, sem perda), mas nos ~50 s finais a taxa subiu sem controle — teto do envio de 14,8 Mb/s a 64,9 Mb/s, saída real até 37,0 Mb/s, banda estimada de ~12 Mb/s a ~52 Mb/s — e o espectador viu 13,4% de perda e RTT 173 ms (19:45:28). Última amostra (19:45:47): captura 24 fps, envio 19 fps, 3,1 Mb/s, RTT 95 ms, teto ainda em 25,7 Mb/s. O controlador adaptativo não agiu: métrica `rtc.adaptiveFps` ausente, nenhum evento `frame rate adaptado` ou `escala adaptativa` depois das 19:44:59 e limite do navegador `none` nas 180 amostras; a captura entregue caiu junto (54 → 24 fps). Diagnóstico provável: o aumento de bitrate ao voltar para 1080p a 120 fps congestionou o enlace (BWE subiu atrás da própria taxa de envio; `screenCapKbps` dá 25% de folga sobre a banda estimada e o dobro do alvo, sem teto máximo) e o navegador passou a cortar quadros para manter a resolução; como o teto continuou alto, o enlace seguiu saturado e o fps não voltou. Pendente: decidir se o teto de bitrate e a reação a fps real abaixo do teto entram numa mudança própria (hoje estão fora do escopo deste plano) e repetir o teste no mesmo cenário com o perfil `Automático` para comparar.

Feito em seguida, pela decisão de 17/12/2026: teto de bitrate fixo por espectador (dobrado em `fluid`) e `degradationPreference: 'maintain-framerate'` em `webrtc.ts`; removidos `screenCapKbps`, `setSenderCap`, `screenCapRef` e a reaplicação do teto em `useRoom.ts`; testes de `webrtc` atualizados. `bun run typecheck` saiu 0 e `bun test` passou (266 testes, 18 arquivos). Falta refazer `bun run package:dir` (o app aberto usa o pacote anterior) e repetir o teste real no Valorant.

Teste real do usuário em 17/12/2026 com o pacote de teto fixo (Tela 1 1920×1080, 100 Hz, Valorant e vídeo do Chrome): ficou em 57–58 fps e o log mostrou `maxBitrate: 8000000` e captura a 60 fps, ou seja, rodou no perfil `Automático`. A causa foi o ajuste de qualidade só ser lido ao montar a sala: o usuário trocou para `120 fps` com a sala aberta e a mudança não valeu. O log também mostrou uma parada da captura (fps 1, fonte 1) em que o adaptativo tratou como folga e subiu a escala de 2 para 1, voltando para 2 em seguida.

Feito em seguida, a pedido do usuário: `writeSettings` dispara o evento `sinal:settings`; `useRoom` e `Room` escutam o evento e aplicam a qualidade na hora (teto, `maxFramerate`, `contentHint`, teto do adaptativo e `applyConstraints` de fps na captura ativa), sem sair da sala; `planAdaptive` exige `fps >= MIN_FPS` para devolver a resolução, então fps 1–2 não sobem mais a escala; teste de regressão em `test/adaptive.test.ts`. `bun run typecheck` saiu 0, `bun test` passou (267 testes, 18 arquivos) e `bun run build` passou. Falta refazer `bun run package:dir` (o app aberto usa o pacote anterior) e repetir o teste real no Valorant com o perfil `120 fps` ativo.

Cursor (17/12/2026): analisada a limitação do cursor aparecer na transmissão quando o Valorant o esconde; teste no Electron 45.5.0 (Chromium 156) confirmou que a opção `cursor: 'never'` não é suportada, e a alternativa de detectar o cursor escondido pelo `GetCursorInfo` não esconde o cursor por si só e exigiria captura própria ou patch do Chromium. Nenhum código foi alterado; a limitação e as opções analisadas foram registradas na seção “Limitação conhecida: cursor na transmissão”. Conferência após o registro: `bun run typecheck` saiu 0 e `bun test` passou (267 testes, 18 arquivos).

Falta: revisar e mesclar o PR da branch `feat/transmissao-120-fps` na `main` (o merge depende da aprovação do usuário); depois do merge, publicar a tag `v0.13.0` para o workflow gerar o release; refazer `bun run package:dir` com as correções de qualidade ao vivo e adaptativo e repetir o teste real no Valorant com o perfil `120 fps` ativo; decisão antes de 5/1/2027 sobre o fim de suporte da linha 43.
