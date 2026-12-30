# Troca da captura do Chromium pelo windows-capture

Data: 2026-12-20
Origem: prova de conceito da branch `poc/windows-capture` (commit `67b830f`) e investigação do descarte em 120 fps (`docs/planos/2026-12-19-descarte-apresentacao-fluid.md`).
Estado: em implementação na branch `feat/captura-windows-capture` (2026-12-20). O núcleo nativo já funciona atrás de `SINAL_CAPTURE_NATIVE=on`; a captura do Chromium era a padrão até 2026-12-29, quando a nativa passou a ser (seção "Electron 45 com a captura nativa como padrão"). Correções dos defeitos 1–4 retestadas no app real em 2026-12-21. Mudanças commitadas na branch em 2026-12-21 (cursor em janela inclusive), sem push. Testes de pacote, janela e ciclo de vida feitos em 2026-12-21 (seção no fim, sem commit).

## Por que trocar

- A captura do Chromium (`desktopCapturer` + `getDisplayMedia`) limita o fps, não entrega largura, altura e fps confiáveis da fonte (o `frameRate` veio nulo ou ruidoso no ajuste inicial) e cuida do cursor do jeito dela. O ajuste de envio precisou compensar isso no plano de 2026-12-19.
- A captura nativa com `windows-capture` (WGC) entrega quadros na taxa da tela com timestamp do próprio Windows. A POC mostrou 100 fps estáveis com timestamp de 10 ms, envio e recepção em 100 fps, 0 descarte RTP e 0 congelamentos.

## O que a POC mostrou

- Módulo nativo em Rust (`poc/bridge/native`) com `windows-capture` 2.0.1 e `napi`. Captura monitor ou janela por WGC, sem borda, sem cursor, intervalo mínimo de 8 ms.
- Pool de 3 texturas D3D11 compartilhadas (NT handle + keyed mutex). O Electron importa cada uma com `sharedTexture.importSharedTexture` e envia a textura por IPC para a janela.
- No renderer, `imported.getVideoFrame()` vira um `VideoFrame` com timestamp e duração da captura, escrito num `VideoTrackGenerator`. A track gerada é a fonte de vídeo do `MediaStream`.
- O gancho no app (`SINAL_POC_CAPTURE=monitor|window`) troca só a track de vídeo. O áudio do sistema e por aplicativo continua pelo caminho atual (`getDisplayMedia` para loopback e `process-audio-capture` para aplicativo). Para o áudio do sistema, a POC ainda chama `getDisplayMedia` e descarta a track de vídeo do Chromium.
- O `.node` vai no pacote por `extraResources`.
- Os ganchos da POC só ligam com a variável `SINAL_POC_CAPTURE`; o app normal não muda.

## O que a POC não resolve

- A POC desliga `contextIsolation` e `sandbox` e expõe a API direto em `window`. O app precisa manter `contextIsolation: true`, `nodeIntegration: false` e o `sandbox` como estão hoje.
- A POC escolhe a fonte por índice de monitor e por título de janela. A lista do app vem do Chromium (`screen:...` e `window:<handle>:...`). A captura nativa precisa usar o mesmo handle da janela e o monitor certo, inclusive na troca de fonte.
- A POC captura uma fonte só, sempre ligada, e não tem pausa, troca de fonte, parada e nova transmissão.
- A POC usa intervalo fixo de 8 ms e cursor sempre desligado.
- Não há fallback se o módulo não carregar, o Windows recusar a captura ou a captura parar no meio.
- A track do `VideoTrackGenerator` não informa sozinha largura, altura e fps em `track.getSettings()` como a track do Chromium. O ajuste de envio (`tuneVideoSender`), o adaptativo e os diagnósticos dependem desses dados.
- O `.node` só foi compilado nesta máquina e só para x64. Não há build repetível.

## Plano proposto (na ordem)

1. Decidir os itens da seção "Decisões" e registrar as escolhas neste arquivo (feito em 2026-12-20).
2. Abrir branch a partir da `main` atualizada e trazer da POC só o que serve: o crate Rust, a ponte de texturas, o trecho de `VideoTrackGenerator` com timestamps e o gancho no renderer. A branch `poc/windows-capture` continua como referência.
3. Módulo nativo definitivo:
   - capturar monitor e janela pelo handle (`HWND`) e pelo monitor escolhido, sem busca por título;
   - cursor e intervalo mínimo de quadros conforme decisão;
   - pool de texturas com tratamento de redimensionamento (janela redimensionada, troca de resolução ou escala) e política de descarte quando o renderer atrasa;
   - parada limpa, com liberação de threads, texturas e handles;
   - erros com mensagem legível para aparecer no diagnóstico.
4. Processo principal (`electron/main.js`):
   - serviço de captura com ciclo de vida: iniciar, pausar, retomar, trocar fonte, parar;
   - importar e enviar as texturas à janela; ignorar avisos de uma captura que já foi trocada ou parada;
   - fallback para a captura do Chromium quando o módulo não carregar, a captura falhar ou terminar sozinha;
   - manter `disable-features=AllowWgcScreenCapturer` para o caminho do Chromium.
5. Preload e página:
   - manter `contextIsolation` e `sandbox`; expor só o necessário por `contextBridge`;
   - definir onde a track é criada (preload ou página);
   - ajustar timestamps (monotônicos, duração plausível) e publicar largura, altura e fps reais para o renderer.
6. Renderer (`src/hooks/useAudioCapture.ts`, `src/lib/useRoom.ts`, `src/lib/webrtc.ts`):
   - usar a track nativa no lugar da track de vídeo do Chromium quando a captura nativa estiver ativa;
   - manter os caminhos de áudio atuais;
   - passar a fonte real (largura, altura, fps) para o ajuste de envio e para o adaptativo, sem depender do `frameRate` instável;
   - pausar e retomar junto com a transmissão e trocar de fonte sem reiniciar o app.
7. Áudio: manter sistema por loopback e aplicativo por `process-audio-capture`, com a captura nativa só para vídeo. Evitar duas capturas de vídeo ao mesmo tempo, conforme a decisão sobre o áudio do sistema.
8. Empacotamento:
   - etapa de build do `.node` (Rust + napi) para a arquitetura escolhida, executada antes do `package.mjs`;
   - cópia do `.node` para `resources` no pacote;
   - binário fora do repositório;
   - conferir no `win-unpacked` e no instalador Velopack.
9. Ligar primeiro por chave própria (`SINAL_CAPTURE_NATIVE=on`). Só vira padrão depois de cumprir as decisões e a lista de testes abaixo, com aprovação explícita.
10. Changelog e Configurações só se houver algo visível para quem usa. Nada de texto novo na interface sem necessidade.

## Decisões (fechadas em 2026-12-20)

Cada item traz a recomendação curta e a escolha registrada.

1. Versão mínima do Windows. Recomendação: usar o WGC onde existir e cair no Chromium no resto. Escolha: sem versão mínima própria; testar em Windows 10 e Windows 11 atualizados. Módulo ausente ou erro vira fallback.
2. Segurança da janela. Recomendação: manter `contextIsolation: true`, `nodeIntegration: false` e `sandbox` ligado. Escolha: testar `sharedTexture` no preload com essas opções; se não funcionar, a track nasce numa janela oculta do próprio app, com preload mínimo e sem navegação, e a janela principal não muda.
3. Identificação da fonte. Recomendação: usar o handle da janela que já vem no `id` e o `display_id` para achar o monitor. Escolha: usar a mesma fonte escolhida na lista atual; se a janela sumir entre listar e capturar, cair para o Chromium e, se falhar também, mostrar o erro atual.
4. Cursor. Recomendação: manter o que a captura do Chromium faz hoje. Escolha: conferir primeiro; capturar com cursor se ele aparece hoje, sem cursor se não aparece. Sem opção nova na interface. Ajustada em 2026-12-21: cursor ligado também na captura de janela (o teste no The Bazaar mostrou o cursor personalizado do jogo pelo WGC).
5. Taxa de captura. Recomendação: capturar até 120 fps e deixar o WebRTC limitar por perfil (30/60/120). Escolha: intervalo mínimo fixo de 8 ms para todos os perfis; telas de 100, 144 e 165 Hz entregam até 120 fps. Largura e altura vêm do quadro; o fps real é medido por segundo e publicado para o app. Sem limite por perfil no módulo nativo.
6. Áudio do sistema. Recomendação: manter o caminho atual na primeira versão. Escolha: `getDisplayMedia` só para o loopback, com a track de vídeo do Chromium encerrada logo depois; medir o custo e o indicador do sistema. Loopback próprio no módulo fica fora da primeira versão.
7. Formatos de tela. Recomendação: primeira versão só com SDR 8 bits BGRA. Escolha: SDR 8 bits BGRA; HDR e 10 bits caem para o Chromium; tela rotacionada e escalas de DPI diferentes entram na primeira versão se o WGC entregar BGRA, com fallback se der erro.
8. Janelas protegidas. Recomendação: registrar como limitação, sem tela nova. Escolha: conteúdo protegido aparece preto como hoje, sem aviso e sem tentativas repetidas; janela elevada que o WGC não capturar cai para o Chromium uma vez e, se falhar também, mostra o erro atual. Registrar no diagnóstico.
9. Borda e indicador do WGC. Recomendação: borda sempre desligada onde o Windows deixar. Escolha: `DrawBorderSettings::WithoutBorder`; se a versão do Windows exigir borda ou mostrar indicador próprio, aceitar e registrar como limitação. Sem contorno no código.
10. Tela parada. Recomendação: tratar período sem quadros novos como tela parada, não como fonte fraca. Escolha: o último quadro continua na tela; o adaptativo e o diagnóstico ignoram o tempo parado, sem baixar bitrate nem trocar de perfil por causa disso.
11. Arquitetura e build. Recomendação: x64 apenas, como hoje; build por script na máquina de desenvolvimento. Escolha: x64 apenas; um script no repositório compila o `.node` com Rust MSVC antes de `package.mjs` e falha com mensagem clara se faltar Rust; o binário fica fora do repositório e entra no pacote por `extraResources`. Conferir as licenças de `windows-capture`, `napi` e `windows` e registrar no changelog do projeto. Sem assinatura se o instalador atual também não tiver.
12. Critério de fallback. Recomendação: cair para o Chromium sozinho, sem aviso novo na interface. Escolha: fallback quando o módulo falta ou não carrega, a captura falha ao iniciar, não vem o primeiro quadro em 5 segundos, a captura termina sozinha ou a fonte sumiu. Em UAC e bloqueio de tela, tentar religar a captura nativa quando a área de trabalho voltar; se falhar, fallback. Registrar no diagnóstico.
13. Escolha de fonte. Recomendação: manter a lista e as miniaturas como hoje. Escolha: mesma tela de escolha, mesma lista e miniaturas; a captura nativa só usa o id escolhido e não muda a experiência.
14. Remoção da chave temporária. Recomendação: chave de teste só até os testes e a aprovação. Escolha: usar `SINAL_CAPTURE_NATIVE=on` nos testes; quando a lista de testes passar e houver aprovação explícita, um único commit liga a captura nativa por padrão, remove a chave e deixa o Chromium só como fallback.

## Situação da implementação (2026-12-20)

Feito na branch `feat/captura-windows-capture` (commits na branch, sem push):

- Crate `native/capture` com `windows-capture` 2.0.1: WGC por handle de janela (`hwnd`) ou por monitor (ponto físico dentro da tela escolhida), intervalo mínimo fixo de 8 ms, pool de 3 texturas com redimensionamento (nova geração de texturas), parada limpa e erros legíveis. Cursor ligado em tela e em janela.
- Cursor em janela (2026-12-21): `WINDOW_CURSOR = true` em `electron/capture-source.js`. Testado no The Bazaar com o app real: a janela do jogo na transmissão mostrou o desenho correto do mouse do jogo, e não o cursor padrão. O desenho próprio do cursor no módulo nativo fica descartado por enquanto. `createCapture` não bloqueia; avisa texturas, quadros e fim por callbacks.
- `scripts/build-native.mjs` compila com Rust MSVC x64 para `build/native/sinal_capture_native.node` (fora do repositório) e falha com mensagem clara se faltar Rust. `scripts/package.mjs` chama esse script antes do build; `package.json` copia o `.node` por `extraResources`.
- `electron/capture-source.js`: escolha da fonte pelo `id` do Chromium (`window:<hwnd>` e `screen:<índice>`, com o monitor achado em `screen.getAllDisplays()` pelo `display_id` que vem na lista de fontes).
- `electron/native-capture.js`: serviço do processo principal com iniciar, parar, trocar fonte, importar e enviar texturas, confirmar texturas só depois do aviso do renderer, ignorar avisos de captura antiga, timeout de 5 s para o primeiro quadro, fallback quando o módulo falta ou a captura termina sozinha, liberação de texturas e religação depois do bloqueio de tela (`unlock-screen`).
- Decisão 2 verificada sem janela oculta: com `contextIsolation: true`, `sandbox: true` e `nodeIntegration: false`, o preload ainda acessa `sharedTexture` e `VideoTrackGenerator`, e um `VideoFrame` transferido por `postMessage` do preload chega inteiro à página. A janela principal mantém essas opções, agora com `sandbox: true` explícito.
- `electron/preload.js`: só com a chave expõe `startNativeCapture` e `stopNativeCapture`; importa as texturas, recebe os quadros e os entrega à página por `postMessage`; limpa e libera texturas ao parar, falhar ou trocar de fonte.
- `src/lib/nativeCapture.ts`: track com `VideoTrackGenerator`, timestamps monotônicos e duração plausível, descarte de quadro fora de ordem, limite de fila, medição de fps por segundo e fallback automático quando a captura nativa falha ou termina. `src/lib/captureConfig.ts` guarda largura, altura e fps reais da track gerada; `useRoom.ts` e `webrtc.ts` usam esses dados no ajuste de envio, no adaptativo (fps da fonte limitado ao teto do perfil), no diagnóstico e na escala adaptativa.
- `src/hooks/useAudioCapture.ts`: usa o vídeo nativo quando ativo; áudio do sistema continua por `getDisplayMedia` só para loopback, com a track de vídeo do Chromium encerrada logo depois; áudio por aplicativo continua por `process-audio-capture`; se a nativa falhar ou terminar, a mesma fonte volta para a captura do Chromium sem aviso novo na interface, uma vez por fonte.
- `src/pages/Room.tsx`: ao perder a captura nativa, restaura a fonte pelo caminho do Chromium; a recaptura por refit é ignorada enquanto a nativa estiver ativa (ela cuida do redimensionamento).
- Decisão 7 (SDR 8 bits BGRA): o crate `native/capture` consulta o monitor da fonte (pelo handle da janela ou pelo monitor escolhido) com `IDXGIOutput6::GetDesc1` antes de iniciar: espaço de cor fora de sRGB (HDR PQ ou linear) ou `BitsPerColor` acima de 8 devolve `HDR ou 10 bits não suportado pela captura nativa`; o mesmo vale para quadro com formato diferente de `B8G8R8A8_UNORM`. O processo principal encerra a sessão com esse motivo e o renderer cai para o Chromium na mesma fonte, sem aviso novo.
- Licenças conferidas: `windows-capture` MIT; `napi` e `napi-derive` MIT; `windows` MIT OR Apache-2.0. O empacotamento segue sem assinatura, igual ao instalador atual.

- Teste no app real com `SINAL_CAPTURE_NATIVE=on` (2026-12-20): monitor Tela 1 gerou vídeo nativo 1920×1080 a ~100 fps no diagnóstico, com troca de fonte ao vivo; janela estática mostrou o primeiro quadro; janela que sumiu entre listar e capturar caiu para o Chromium na mesma fonte; áudio do sistema por loopback conviveu com vídeo nativo (1 faixa de áudio, aviso de nível mudo como antes); parada limpa levou o diagnóstico a "CAPTURA PARADA".
- Correções do teste real: `sourceInfoFor` ignora `frameRate` não finito (a track gerada informava `Infinity` no diagnóstico); o crate guarda o último quadro recebido antes de armar e o entrega ao armar a captura, para fonte parada não ficar preta; `confirmTextures` marca a sessão armada antes de chamar `armCapture`.

### Teste real das demais fontes, áudio, microfone e perfis (2026-12-20)

Broadcaster `teste` e espectador `espectador` na sala `N2L5`, os dois com o app de desenvolvimento (Electron) e o broadcaster com `SINAL_CAPTURE_NATIVE=on`. Monitor Tela 1 (1920×1080) e Tela 2 (LG HD, 1366×768).

- Janela em outro monitor: Bloco de notas (`message.txt`, HWND 3409494) movido para a Tela 2, 707×526. Captura nativa iniciada, preview com o Notepad, troca de fonte sem parar a transmissão. Por ser janela parada, o envio ficou em 0 kb/s, o diagnóstico mostrou 1–2 fps, `capture.frozenSamples` subiu, apareceu "Quem está assistindo parou de receber imagem", o "vigia da tela" refez a conexão 2× e desistiu, e `rtc.adaptiveScale` caiu para 1,995 (escala 2). Ver defeito 1.
- Janela elevada: Gerenciador de Tarefas (pid 19028, HWND 37882122, x=1975 y=88, na Tela 2, integridade alta). Captura nativa iniciada (sessão 3), 1192×605, preview e envio ok a 30 fps; o WGC capturou a janela elevada, sem fallback. Ao escolher a fonte o preview pisca "Aguardando transmissão" e volta em cerca de 1 s. O diagnóstico mostrou `tamanho 1192×605` e `capture.videoHeight 685` (depois, nas outras fontes, os dois bateram; não reproduzido).
- Aplicativo da Store: Calculadora (pid 19380, HWND 7867426, empacotado, 402×534). Captura nativa iniciada (sessão 2), preview ok, cliques UIA na calculadora geraram quadros (frases 10→14; visor 7,777→8 com 3+5). Minimizada com Win+Down: a captura nativa não terminou nem caiu para fallback; transmissão seguiu "CAPTURA NO AR", track live, sem quadros novos. Restaurada com `bring_to_front`: os quadros voltaram.
- Janela minimizada e restaurada (Notepad na Tela 2): minimizada com Win+Down, sessão nativa viva com o último quadro no preview; restaurada, os quadros voltaram (frames 1→7, 2 fps).
- Janela fechada durante a transmissão: Notepad fechado com `taskkill` no meio da transmissão. Log: `captura nativa terminou; trocando para a captura do Chromium` (motivo "captura encerrada pelo Windows"); a tentativa do Chromium falhou (`AbortError: Invalid capture constraints`), `não foi possível restaurar a captura anterior`, transmissão despublicada e diagnóstico "CAPTURA PARADA". Nenhum erro na interface (só log). No processo principal apareceu `UnhandledPromiseRejectionWarning: TypeError: One-time callback was called more than once` em `main.js:430` (`setDisplayMediaRequestHandler`). Ver defeito 4.
- Áudio por aplicativo: transmissão da janela "Windows PowerShell 5.1" (Windows Terminal, HWND 724154) com "Incluir áudio na transmissão" e "Áudio de: Automático" usando um tom tocado via SoundPlayer num PowerShell. Log `fonte de áudio escolhida` mode app pid 14812 (`paused: true`) e diagnóstico com "áudio 1 track(s), live": o áudio do aplicativo convive com o vídeo nativo. Transmissão da janela do Chrome (YouTube) com "Automático": mode app pid 3016 (processo de áudio do Chrome, diferente do pid da janela 17012), `paused: false`, 1 faixa de áudio live, transmissão publicada com áudio + vídeo nativo. A lista "Áudio de" mostra "Google Chrome" e duas entradas "Sistema Operacional Microsoft® Windows®" (nomes de sessão do `process-audio-capture`). Com a Tela 1 em "Automático" o resultado foi "sem áudio", como esperado.
- Microfone: botão do microfone abriu o aparelho padrão "Default - SteelSeries Sonar - Microphone (SteelSeries Sonar Virtual Audio Device)", 48000 Hz, mono; logs `microfone aberto`, `microfone iniciado` e `rtc microfone publicado`; ponto verde em "Você" no broadcaster e em "Teste" no espectador (voz detectada). `capture.micAttempts` chegou a 2 quando o microfone foi reaberto numa retomada da transmissão.
- Perfis (Configurações › Transmissão › Qualidade): há três opções — Automático (60 fps), Nitidez (60 fps) e 120 fps; não existe perfil de 30 fps na interface (o 30 só aparece pelo teto do envio ou pelo ajuste adaptativo). 120 fps em transmissão nova da Tela 1 (1920×1080, captura nativa a 78–97 fps): o envio travou em `maxFramerate 30`, 5.000.000 kb/s (`sourceFps 30` no momento do ajuste) e entregou 30 fps; 120 fps numa janela 1366×768 que media 54 fps deu teto 4.500.000 kb/s · 54 fps; ao trocar para "Automático" na mesma transmissão, o novo ajuste leu `sourceFps 78` e pôs `maxFramerate 60`, 8.000.000 kb/s. `rtc.maxBitrateKbps` chegou a 12.900 (teto de pixels do perfil 120 calculado com o fps medido). Ver defeito 2.

Defeitos observados no teste real (corrigidos e retestados no app real em 2026-12-21):

1. Tela parada (janela estática ou minimizada) não é tratada como pausa: a captura nativa não entrega quadros novos, o envio fica em 0 kb/s, o adaptativo baixa a escala para 2, o "vigia da tela" refaz a conexão 2× e desiste, aparece o aviso de imagem parada e o diagnóstico mostra 1–2 fps. Contra a decisão 10. Correção: `startNativeVideo` repete o último quadro depois de 1 s parado e a cada 500 ms, mantendo o fps real guardado e marcando a track como parada; `useRoom` ignora amostras do adaptativo e o fps da fonte enquanto a track está parada, e o diagnóstico mantém o último fps real.
2. O teto de fps do envio fica preso à medição da fonte no instante do ajuste (30/32/54 na primeira leitura, mesmo com a fonte a 78–97 fps depois); não há reajuste quando o fps medido sobe. Com isso os perfis de 60 e 120 fps podem sair a 30 fps. Correção: `stepFpsCeiling` acompanha o fps medido, sobe o teto depois de duas medições acima e só desce depois de quatro abaixo; `useRoom` reajusta o envio quando o teto muda.
3. Trocar a qualidade durante a transmissão ativa (120 fps → Automático) deixou o envio em 0 kb/s com frames parados, escala 2, `rtc.fps 0`, o espectador em "Aguardando transmissão" e o diagnóstico ainda em "CAPTURA NO AR"/track live; so parar e transmitir de novo voltou a enviar. Correção: a troca de qualidade não chama `applyConstraints` na track nativa (`needsTrackConstraints`); o limite de fps fica com o envio.
4. Janela fechada na transmissão: o fallback foi tentado uma vez e falhou, a transmissão foi despublicada sem mostrar erro na interface, e o processo principal registrou `UnhandledPromiseRejectionWarning` em `main.js:430`. Correção: o handler de `getDisplayMedia` responde uma única vez e não deixa o erro escapar (`createDisplayMediaResponder`); quando a captura anterior não pode ser restaurada, a interface mostra `A janela transmitida foi fechada: <nome>` e encerra a tela.

### Reteste das correções dos defeitos 1–4 no app real (2026-12-21)

Broadcaster `teste` com `SINAL_CAPTURE_NATIVE=on` e `ELECTRON_ENABLE_LOGGING=1`, espectador `espectador` na sala `N2L5`, janela do Bloco de notas (`sinal-teste-tela.txt`, 707×526) e Tela 1 (1920×1080).

- Correções extras encontradas no reteste:
  - Abrir Configurações (`#/config`) encerrava a captura nativa sem avisar o renderer, porque `did-start-loading` dispara em qualquer navegação; trocado por `did-start-navigation` filtrado (`isMainFrame && !isSameDocument`, `isDocumentNavigation`) em `electron/main.js`.
  - Trocar de fonte pelo "Alterar janela" deixava a janela preta: entre parar a track antiga e começar a nova, `planStageTiles` gerava um tile local com `stream` nulo (tela sem track viva e sem câmera) e o efeito de `StageTile` estourava `TypeError: Cannot read properties of null (reading 'getAudioTracks')`, desmontando o React. Corrigido: `planStageTiles` só gera o tile local quando há track viva (teste em `test/stage.test.ts`).
  - No primeiro reteste da tela minimizada, um quadro real da animação de minimizar/restaurar limpava a parada e amostras de 2–3 fps contra fonte de 49 fps disparavam `escala adaptativa` (motivo `compressed`). Corrigido com histerese: `idleAfterMeasurement` (`IDLE_WAKE_FPS = 5`) só tira a track da parada com fps medido ≥ 5; o ramo de track parada no monitor de `useRoom` zera os confirmadores adaptativos e os confirmadores do teto de fps; o fps guardado da fonte só é atualizado fora da parada, e o diagnóstico mantém o último fps real.
- Defeito 2 (teto de fps) passou: 120 fps em transmissão nova da Tela 1 deu `maxFramerate 120, sourceFps 0` → `58, sourceFps 58` → `100, sourceFps 100`; diagnóstico `teto 16000 kb/s (fixo) · 100 fps · escala 1`, `rtc.fps 101`, `capture.deliveredFps 100`, peer 101/cap 100, `refazimentos 0`. Perfil Automático (60 fps) em transmissão nova: `maxFramerate 60, sourceFps 0` → `60, sourceFps 96–100`; diagnóstico `teto 8000 kb/s (fixo) · 60 fps · escala 1`, `rtc.fps 61`, peer 61/cap 60.
- Defeito 3 (troca de qualidade em transmissão ativa) passou, já com a correção do `did-start-navigation`: 120 fps → Automático (`maxFramerate 60, sourceFps 100, scale 1`) ficou estável em `teto 8000 kb/s (fixo) · 60 fps · escala 1`, `rtc.fps 61`, `capture.deliveredFps 60`, peer 61/cap 60, ~283 kb/s, sem parada nem reinício da captura; volta Automático → 120 fps (`maxFramerate 99, sourceFps 99`, `deliveredFps 100`, peer 99/100) igualmente sem parada.
- Defeito 4 (janela fechada) passou no build final: Bloco de notas encerrado com `Stop-Process` durante a transmissão; alerta `A janela transmitida foi fechada: * sinal-teste-tela.txt - Bloco de notas`, tile `Aguardando transmissão`, diagnóstico `CAPTURA PARADA`/`Nada sendo capturado.`, botão `Transmitir minha tela`; eventos `captura nativa terminou; trocando para a captura do Chromium` (`captura encerrada pelo Windows`) → `getDisplayMedia falhou (AbortError: Invalid capture constraints)` → `não foi possível restaurar a captura anterior`, transmissão despublicada. Log principal só com `A fonte escolhida não está mais na lista de capturas` e `Falha ao responder ao pedido de captura: Video was requested, but no video stream was provided`; sem `UnhandledPromiseRejectionWarning` nem `One-time callback was called more than once`.
- Defeito 1 (tela parada e minimizada) passou no build final: Bloco de notas com atividade (707×526, 47–56 fps), depois parado: `CAPTURA NO AR`, track `live`, diagnóstico manteve `707×526 @ 47–56 fps` e `teto 8000 kb/s (fixo) · 47–56 fps`, `rtc.fps 1–2` (quadros repetidos), `saída 0 kb/s`, sem nova `escala adaptativa` e vigia só com `ok`; minimizado com Win+Down por mais de 12 s: igual, fps guardado mantido, sem evento adaptativo novo nem refazimento; restaurado e digitando: fps voltou (56 → 47 → 32 conforme a digitação) e o preview acompanhou. No build anterior (sem o ajuste do fps guardado) a tela parada manteve `escala 1` do início ao fim, também sem escala adaptativa nem vigia.
- Observação: no último teste a Tela 1 baixou para escala 2 logo ao iniciar (`escala adaptativa` com motivo `compressed`, `qp 30.2`, `fps 17`, `bandaKbps 1763`) e a troca para o Bloco de notas herdou a escala 2; não veio da parada e é o comportamento do adaptativo em banda baixa.
- Trocar de fonte pelo "Alterar janela" com o build final passou: o picker fechou, a sessão nativa 2 do Bloco de notas iniciou, `fonte da transmissão alterada` foi registrada e não houve exceção no renderer.

### Testes de pacote, janela e ciclo de vida (2026-12-21)

App de desenvolvimento com `SINAL_CAPTURE_NATIVE=on` (conta `teste`, sala `N2L5`) e janela do Bloco de notas (`sinal-janela.txt`) como fonte.

- Pacote: `node scripts/package.mjs` concluiu em 16 s com o `.node` novo em `release/win-unpacked/resources/sinal_capture_native.node` (mesmo sha256 de `build/native/sinal_capture_native.node`). A primeira execução falhou com `EBUSY` ao copiar o `.node` porque o app de desenvolvimento aberto mantém o arquivo carregado; com o app fechado passou. O `.node` do pacote foi testado direto no Node no monitor principal: 3 texturas 1920×1080, cursor `with_cursor`, 147 quadros em 1,5 s (~98 fps); o `stopCapture` informou 25 erros de estatística (a causa não foi separada; o teste direto anterior tinha 0). O app empacotado não foi aberto porque o app instalado aberto segura a instância única e o pacote não aceita `SINAL_DEV_ACCOUNT`; fica para quando o instalado puder ser fechado.
- Janela redimensionada, maximizada e movida: a janela do Bloco de notas passou de 707×526 para 1000×1100, foi maximizada (1920×1080), movida para a Tela 2 e voltou para a Tela 1. A captura nativa redimensionou as texturas sem reiniciar (só apareceu `formato da fonte mudou; recapturando`, e o `refit` é ignorado enquanto a captura é nativa); o preview acompanhou cada formato e o cursor apareceu. No diagnóstico: `CAPTURA NO AR`, 697×1095 @ 0 fps (janela parada), track `live`.
- Ciclo pausar/retomar/encerrar 10×: 11 capturas nativas iniciadas (1 inicial + 10), 10 encerradas pelo usuário, 0 términos por queda, 0 falhas, 0 `Uncaught` no renderer. `capture.startAttempts 11` e `capture.videoHeight 1095` no diagnóstico. Do clique na fonte até `captura por aplicativo pronta` foram cerca de 0,5–0,7 s nos logs. O picker só lista a janela quando ela está visível: com o jogo em primeiro plano cobrindo-a, a janela do Bloco de notas saiu da lista até ser trazida para a frente.
- Desempenho básico: com a janela do Bloco de notas parada transmitida, os 6 processos do Electron somaram 0,8% de CPU (12 núcleos) e 620,6 MB de memória de trabalho em 10 s. Sem comparação com a captura do Chromium nem com cena animada.

### Correções da revisão do PR 55 (2026-12-27)

A revisão achou cinco problemas, todos corrigidos na branch, um commit para cada:

1. Handles de textura: cada troca de tamanho deixava 3 handles abertos (medido no módulo: 328 handles sem redimensionar, 412 a 418 com cerca de 30 redimensionamentos). O módulo passou a fechá-los depois da importação pelo Electron, que trabalha com uma cópia, e fecha os restantes ao parar.
2. Monitor: a escolha usava o número do id como posição na lista e o nome da tela, o que podia pegar a tela errada, e com nomes iguais pegava sempre a primeira. Agora usa o `display_id`.
3. Redimensionamento: o quadro que chegava antes da confirmação das texturas novas era descartado; numa janela parada ele é o único. Agora fica guardado e é entregue na confirmação.
4. Versões do Windows: captura sem borda, intervalo mínimo e janelas secundárias só são pedidos quando o sistema oferece. No Windows 10 a borda do sistema pode aparecer, como previsto na decisão 9.
5. Troca rápida de fonte: os avisos levam o número do pedido, e uma captura interrompida não desliga a nativa para aquela fonte.

Testado no Windows 11 26H2 com o Electron 43.10.0, o preload e o serviço reais em janela oculta, sem abrir o app: Tela 1 em 1920×1080 e Tela 2 em 1366×768; 30 redimensionamentos na Tela 2 com 1088 handles antes e depois no processo principal, e último quadro no tamanho final (786×393); na troca rápida só chegaram quadros da segunda fonte. `bun run typecheck`: 0 erros. `bun test`: 318 passando.

Os erros de estatística do `stopCapture` (25 no teste do pacote) têm uma causa conhecida: na Tela 1 o Windows repete timestamps, o módulo soma 1 µs e entrega o quadro normalmente.

### Testes no Sinal depois do merge do PR 55 (2026-12-27)

App de desenvolvimento no commit `61b1307`, com `SINAL_CAPTURE_NATIVE=on`, contas de teste locais e um espectador, transmitindo a Tela 2 inteira com uma animação simples, sem áudio.

- 30 minutos: cerca de 59,4 fps enviados e recebidos, mesma conexão do começo ao fim, sem troca para o Chromium. Foram 5 congelamentos (1,15 s no total), 1 quadro descartado depois do aquecimento e nenhum pacote perdido. Handles e memória estáveis no processo principal e no de GPU.
- Bandeja: cerca de 2 minutos com a janela escondida, a 58,7–59,1 fps.
- Resolução (1366×768 → 1280×720 → 1366×768): imagem parada por 1,4 s em cada mudança e fps de volta a 58–60, na mesma sessão.
- Bloqueio de cerca de 10 s: a captura religou sozinha, com quadros 1,3 s depois do desbloqueio. O processo principal ficou com 36 handles a mais.

### Vazamento a cada início da captura (2026-12-27)

Cada início ou religação deixava 5 handles abertos (`ALPC Port`): 4 das consultas de suporte do Windows, repetidas a cada início desde a correção 4 da revisão, e 1 da própria captura. As medidas indicam que o Windows abre um canal novo quando não há nenhum objeto de captura vivo no processo e não o fecha depois.

- Correção: as consultas rodam uma vez por processo, e o módulo guarda um `GraphicsCaptureItem` do monitor principal, trocado só quando o monitor principal muda.
- Guardar o último item capturado não serve: com a janela transmitida já fechada, vazava 10 handles e 1 thread por início.
- Trocar a thread ou a fila de captura não muda nada: continuou 1 por ciclo.
- Resultado: 0 por ciclo depois do primeiro em 20 ciclos com a mesma janela, com a janela fechada antes de cada início e alternando duas janelas; e no Electron, em 20 religações e 20 ciclos de parar e iniciar, com os quadros voltando 40 de 40 vezes.
- Ao medir, não rodar outra captura ao mesmo tempo: ela esconde o vazamento.

### Bloqueio longo e conferência visual (2026-12-28)

Na `2d781ac`, com a correção do vazamento:

- Com a transmissão parada, o usuário não viu borda amarela nem ícone de captura.
- Bloqueio de 2 min 48 s: a conexão se manteve e a imagem voltou em cerca de 1 s, a ~59 fps. Sobraram 28 handles a mais durante a transmissão e de 10 a 23 depois de parar. Com um só bloqueio, não dá para dizer se crescem a cada vez.

### Comparação com o Valorant (2026-12-28)

Na `2d781ac`, perfil `120 fps`, Tela 1 (1920×1080, 100 Hz), quem transmite e quem assiste no mesmo PC, duas fases de cada captura:

| | Captura nova | Chromium |
| --- | --- | --- |
| fps recebido | 85,9 e 80,6 | 29,5 e 29,6 |
| Congelado em 130 s | 6,7 s e 6,8 s | 1,6 s e 2,5 s |
| Resolução mais comum | 960×540 e 640×360 | 1280×720 e 1920×1080 |
| GPU 3D dos dois apps | 15,6% e 14,2% | 8,9% e 9,0% |

A comparação não vale para o Chromium, por causa do primeiro defeito abaixo. O FPS do jogo não foi medido.

Defeitos encontrados:

- Chromium: o PR 55 passou a calcular o limite de envio pelo fps medido no WebRTC, que já vem reduzido por esse limite. Uma leitura baixa no início prendia a transmissão. A versão 0.13.0 não tem esse defeito.
- Captura nova: cada ajuste de fps voltava à resolução cheia e reduzia de novo. Uma parada de envio de cerca de 5 s, com a memória da GPU indo a 2,5 GB, começou em uma dessas trocas. A causa é provável, não provada.

Correção: no Chromium, o limite vem do fps pedido à captura; na nova, do fps medido pelo módulo. Fps, bitrate e escala vão em uma única chamada, e o monitor de envio não sobrepõe rodadas.

Teste no app, na Tela 2 (60 Hz) e sem jogo, uma rodada por caso:

| | Antes (`2d781ac`) | Depois (`a721d1d`) |
| --- | --- | --- |
| Chromium: `maxFramerate` | 120 → 46, preso | 120 |
| Chromium: fps enviado e recebido | ~46 | ~63 |
| Chromium: `maxFramerate` em 120 → Automático → 120 | 52 → 32 → 32 | 120 → 60 → 120 |
| Nova: voltas à resolução cheia por ajuste | 16 | 0 |
| Nova: chamadas a `setParameters` | 36 | 21 |
| Nova: quadros descartados por quem assiste | 0 | 74 de 3.449 |

A parada de 5 s não apareceu em nenhuma das duas versões, então falta confirmar com o jogo. Os 74 descartes ocorreram com a imagem reduzida; a versão antiga teve 31 em outra cena.

### Banda, travadas e resolução (2026-12-28)

Segundo teste com o Valorant, na `e9cf03b`: o limite do Chromium ficou em 120, e não houve parada de 1 s ou mais. As duas capturas ficaram com ~6 Mb/s de banda estimada, mesmo no mesmo PC e sem perda, com travadas a cada 5 s. A nova ficou em 640×360 na maior parte do tempo.

Causas:

- Travadas e banda baixa: a sondagem de banda do WebRTC, que repete a cada 5 s. Mudar o intervalo mudou o ritmo das quedas.
- Resolução baixa na captura nova: primeiro o WebRTC reduzia por QP alto e não voltava. Com `maintain-resolution`, quem reduzia era o adaptativo do app, aos 5 s, com a banda ainda subindo; a volta exigia 95% do fps da fonte por 5 s, o que quase nunca acontecia.

Terceiro teste com o Valorant, versão temporária com sondagem de 30 s e `maintain-resolution` na captura nova (valores do segundo teste entre parênteses):

| | Captura nova | Chromium |
| --- | --- | --- |
| FPS do jogo, lido na tela | 109 e 122 | 108 e 107 |
| fps enviado | 82 e 83 (67 e 66) | 56 e 55 (57 e 56) |
| Tempo travado por fase | 0 s (7,5 e 6,7 s) | 3,4 e 2,3 s (5,6 e 5,1 s) |
| Banda estimada | 24 Mb/s (6) | 25 Mb/s (6 a 7) |
| Bitrate enviado | 13,5 e 13,3 Mb/s (3,9 e 3,7) | 13,5 e 13,1 Mb/s (4,6 e 3,8) |

A captura nova não pesou mais no jogo que o Chromium. No segundo teste, o usuário anotou 200 fps sem transmissão, 180–200 na nova, 100–120 e 90–110 no Chromium e 90–110 na nova de novo; essa diferença continua sem explicação. A GPU não limitou por calor, e a CPU do PC ficou entre 87% e 92% com transmissão, então ela é a suspeita, sem prova.

Mudanças:

- `electron/main.js`: `WebRTC-Bwe-ProbingConfiguration/alr_interval:30s/` em `force-fieldtrials`, para todas as capturas. É uma opção interna do Chromium: conferir a cada troca de versão do Electron.
- Captura nova: `maintain-resolution`; o adaptativo não reduz a escala enquanto o alvo do encoder ainda bate picos novos (até 6 s depois do último) e volta com 85% do fps da fonte. O Chromium segue com as regras anteriores.

Teste no app, sem jogo, na Tela 2, `b0ff193` contra `e9cf03b`; a internet limitada foi simulada com um retransmissor local (20 ms por sentido, fila de até 200 ms):

| | Antes | Depois |
| --- | --- | --- |
| Nova: tempo em largura cheia, sem limite | 0% e 23% | 100% e 81% |
| Nova: travadas, sem limite | 5 e 7 | 5 e 4 |
| Chromium: travadas, sem limite | 1 e 6 | 0 e 0 |
| Nova com 3 / 6 / 12 Mb/s: travadas | 4 / 6 / 2 | 0 / 0 / 3 |
| Chromium com 3 / 6 / 12 Mb/s: travadas | 5 / 8 / 4 | 5 / 4 / 2 |
| Banda volta a 6 Mb/s após queda para 3: nova | 21 e 9 s | 21 e 21 s |
| Banda volta a 6 Mb/s após queda para 3: Chromium | 7 e 7 s | 16 e 3 s |

Pioras conhecidas:

- Com 3 Mb/s, a captura nova segura a resolução cheia com a imagem muito comprimida (QP 48) entre 6 e 12 s do início.
- Em parte das vezes, o envio demora de 9 a 12 s a mais para notar que a banda voltou.
- Com 6 Mb/s, a captura nova usou resolução menor, com QP melhor e sem travadas.

Ainda falta:

- Testar a versão final com o Valorant em 1920×1080 e com alguém assistindo pela internet real, inclusive Wi-Fi com perda e TURN. O envio subiu de ~4 para ~13 Mb/s, o que pode pesar com pouco upload ou vários espectadores.
- Explicar a queda do FPS do jogo com transmissão.
- Entender as travadas que sobram na captura nova sem limite de internet.
- A parada de 5 s do primeiro teste não voltou, mas a causa não foi provada.
- No `Automático`, o Chromium enviou ~32 fps com limite de 60 na Tela 2, antes e depois da correção. Causa desconhecida.
- Repetir o bloqueio algumas vezes para ver se os handles restantes crescem.
- Trocar ou desconectar o monitor principal com a captura parada e ligada.

- Testar a correção 4 num Windows 10 e a correção 2 com escala diferente de 100% e com monitores de mesmo nome.

- Testar no app real: UAC, troca de escala/DPI, desconectar monitor, desempenho comparado ao Chromium (CPU, GPU, memória, tempo até o primeiro quadro), Windows 10, app `win-unpacked` e instalado, monitor HDR/10 bits real.
- Revisar os canais IPC novos e o `.node` no antivírus/SmartScreen.

## Electron 44 ou mais novo (2026-12-29)

Comparação na Tela 2 (1366×768, 100 Hz), sem jogo, com uma cena animada e duas cópias do app 0.13.1 no mesmo PC. Rodadas de 16 a 22 s, de uma a três por caso. Quadros enviados por segundo, antes da correção abaixo:

| Captura e perfil | 43.10.1 | 44.13.3 | 45.8.2 | 46.0.0-beta.8 |
| --- | --- | --- | --- | --- |
| Chromium, `Automático` | 58 | 50 | 48 | 49 |
| Chromium, `120 fps` | 108 | 50 | 49 | 49 |
| Nativa, `120 fps` | 68 a 89 | 66 a 97 | 68 a 82 | 75 |

- **Chromium:** a partir do 152 (Electron 44), a captura de tela usa sempre o WGC no Windows 11 24H2 ou mais novo, sem opção para voltar ao DXGI. O Chromium também limita a captura a 50% de um núcleo. A opção `WebRtcAllowWgcUsingTexture` reduziu a CPU do app em cerca de um terço, mas manteve os 50 fps.
- **Nativa:** passa desse limite, mas travava cerca de 2 vezes por segundo, por ~250 ms, na maioria das rodadas do 44 em diante. No 43, quase não travava.

Causa das travadas: `new VideoFrame(quadro, { timestamp })` deixou de gravar o tempo no quadro interno a partir do Chromium 152. O `VideoTrackGenerator` envia esse quadro interno, que ficava sempre com o tempo 0 usado na importação da textura. O WebRTC então atrasava o relógio do vídeo e o corrigia com um salto de ~300 ms. No visualizador do 45, o tempo entre quadros vinha com 7 ms em vez de 10 ms, seguido de saltos de 308 ms.

Correção: o preload cria, para cada quadro, uma referência à mesma textura com o tempo certo (`startTransferSharedTexture` e `finishTransferSharedTexture`), sem copiar a imagem. Se a referência falhar, usa o quadro como antes.

| Depois da correção | Enviados/s | Travadas |
| --- | --- | --- |
| 45.8.2, `120 fps` (3 rodadas) | 75, 79 e 92 | 0 |
| 45.8.2, `Automático` | 60 | 0 |
| 45.8.2, `120 fps`, 150 s | 87 | 0 |
| 44.13.3, `120 fps` | 73 | 0 |
| 46.0.0-beta.8, `120 fps` | 65 | 0 |
| 43.10.1, `120 fps` (2 rodadas) | 75 e 80 | 0 |
| 43.10.1, `Automático` | 60 | 0 |

A memória ficou estável nos 150 s. Com a tela parada por cerca de 12 s, o 43 e o 45 voltaram a transmitir do mesmo jeito.

## Electron 45 com a captura nativa como padrão (2026-12-29)

O app passa para o Electron 45.8.2, com a captura nativa ligada por padrão. `SINAL_CAPTURE_NATIVE=off` volta à do Chromium, para comparar as duas. A do Chromium também continua como alternativa quando a nativa falha.

Teste com o Valorant, no campo de treino: 45.8.2, captura nativa, Tela 1 (1920×1080, 100 Hz), perfil `120 fps`, 7,5 min, um espectador em outra rede.

| Medida | Resultado |
| --- | --- |
| Enviados por segundo, média | 91 (94 capturados) |
| Resolução | 1080p em 62% do tempo, 960×540 em 38% |
| Pacotes perdidos | 56 de 562 mil |
| FPS do jogo, lido na tela | ~220 sem transmitir, ~160 transmitindo |
| Quem assistiu | sem travadas, mas com a imagem "arrastada" às vezes |

- **Começo lento:** aos 48 s, a banda estimada caiu de ~14 para ~7 Mb/s e a imagem foi a 960×540. A estimativa subiu cerca de 1 Mb/s a cada 30 s e só voltou a dar um salto aos ~213 s. Causa provável, não provada: com `alr_interval:30s`, a sondagem só acontece quando sobra banda, e o encoder usava todo o alvo.
- **Imagem arrastada:** em 14 segundos, todos até 229 s, os pacotes esperaram de 115 a 320 ms em média para sair, mais que os 100 ms de buffer de quem assiste. É a causa provável; o lado de quem assistiu não foi gravado.
- **Erros da captura:** o módulo contou 5.291 na sessão. Sem o jogo, foram 0 em 30 s, no 45.8.2 e no 43.10.1. O contador agora separa textura ocupada (`busy`) de horário repetido (`repeated`), para o próximo teste com jogo.

O app empacotado no 45.8.2 abriu, leu a sessão salva pelo 43, abriu links `sinal://` e capturou o som do sistema e de um aplicativo.

Conferência do padrão, na Tela 2, sem jogo, 20 s por caso: sem a variável, 92 fps enviados e recebidos; com `off`, 48 fps. Nenhuma travada nos dois.

Em 2026-12-29, o usuário decidiu lançar a 0.14.0 sem estes testes, que continuam pendentes:

- Testar o instalador e a atualização da 0.13.1 pelo Velopack.
- Cumprir ou dispensar o que resta da lista de testes abaixo, como Windows 10 e HDR.
- Testar com o Valorant a volta mais cedo à resolução cheia (seção abaixo). A demora da estimativa de banda continua.
- Repetir o teste com o jogo e ler os contadores novos.
- Trocar os métodos síncronos do `safeStorage`, que o 45 já avisa que serão removidos.

## Volta mais cedo à resolução cheia (2026-12-29)

No teste com o Valorant, a imagem ficou quase 3 minutos em 960×540. O adaptativo só voltava à resolução cheia com 0,06 bit por pixel, ~12 Mb/s em 1080p a 95 fps, e a estimativa de banda sobe devagar depois de uma queda.

Só na captura nativa, o adaptativo passa a:

- voltar com 0,035 bit por pixel, se o QP na metade for até 30 no H.264 (38 no H.265);
- reduzir por compressão só com QP 40 ou mais no H.264 (50 no H.265), em vez de 32 e 42. Sem isso, a volta mais cedo seria desfeita em seguida.

Comparação na Tela 2 (1366×768), no 45.8.2, com internet simulada e uma rodada por caso na versão final. PSNR do vídeo recebido contra a cena original:

| Cena e internet | Regra nova | Cheia | Metade |
| --- | --- | --- | --- |
| Movimento moderado, 40 Mb/s com queda a 6 por 4 s | voltou 7 s depois da queda e ficou | 39,6 dB | 33,1 dB |
| Movimento moderado, 5,5 Mb/s fixos após 25 s | voltou aos 63 s e ficou | 37,5 dB | 32,4 dB |
| Extrema, 5,5 Mb/s fixos após 25 s | ficou na metade | 19 a 22 dB | 25,5 dB |

Na primeira linha, o alvo que a regra antiga exige só apareceu cerca de 40 s depois da queda. Nas rodadas com a regra antiga, a volta levou de ~10 s a mais de 50 s, conforme a estimativa de banda.

Descartado: baixar e subir `maxBitrate` a cada 10 s para forçar uma sondagem de banda. A imagem voltou rápido em 3 de 9 rodadas, e nas 2 com pacotes gravados não apareceu sinal da sondagem.

## Mini travadas na 0.14.0 (2026-12-29)

Um espectador viu mini travadas na 0.14.0. O relatório de quem transmitia, com 10 minutos de eventos, mostra três falhas. A ligação delas com as travadas vistas é provável, não provada, porque o lado de quem assistiu não foi gravado.

- **Altura entre 1080 e 1079:** pelo menos 9 trocas. Cada uma recriava as texturas e forçava um quadro-chave. O módulo passa a manter as texturas quando a diferença é de até 2 pixels.
- **Quedas curtas da fonte:** 6 quedas, para 24 a 57 fps. O limite de fps e o de banda do envio desciam junto por 1 a 1,5 s. Agora só descem depois de cerca de 10 s, para a maior medição do período. O adaptativo passa a comparar o envio com o fps atual da fonte.
- **Metade da resolução com imagem boa:** aconteceu com QP 16 e durou cerca de 70 s. Com imagem boa, a captura nativa só reduz se o fps seguir baixo por 8 s.

Verificado: testes automáticos, `typecheck` e `cargo check` para Windows. Falta testar no Windows, com a janela do jogo e alguém assistindo. A causa das quedas da fonte continua desconhecida. Aumentar a reserva de 100 ms de quem assiste ficou para depois.

## Altura ímpar e codificador por software (2026-12-30)

Teste da main `9a3ddd3` com a janela do Valorant e um celular no 5G, 5,5 min, medidas no Grafana. O envio caiu para 20 fps em cerca de 1,5 min e ficou assim até o fim.

- **Altura ímpar:** a janela começou com 1079 pixels. O Chromium recusa altura ou largura ímpar no codificador H.264 da placa de vídeo e passa para o do processador. Manter as texturas com diferença de até 2 pixels, correção da seção anterior, fixou o 1079 até o fim. Em 1920×1079, foram 28 fps com 30 ms por quadro. Em 960×539, a limitação virou `cpu`. As medidas não dizem qual codificador foi usado, então a troca é provável, não provada.
- **Limite preso em 20 fps:** com a limitação `cpu`, o app baixava o limite de 10 em 10 até 20, mesmo com o envio acompanhando o limite.
- **Captura:** 0 erros, 0 texturas ocupadas e 3.502 horários repetidos.

O módulo passa a criar texturas de tamanho par e repete a última linha ou coluna. O adaptativo para de baixar o limite por `cpu` quando ele já está na metade do teto do perfil e o envio o acompanha.

Confirmado no Electron 45.8.2, no mesmo PC e sem o jogo: 1920×1079 usa o OpenH264, no processador, e 1920×1080 usa o codificador da NVIDIA. Janelas de 1000×601 e 1001×600 passaram a sair com 1000×602 e 1002×600, sem erros.

| Janela do Valorant, celular no 5G | Antes | Com a correção |
| --- | --- | --- |
| Fps recebido, mediana | 20 | 87 |
| Tempo em 1080p | 5% | 76% |
| Limitação `cpu` | 88% do tempo | nenhuma |
| Congelamentos | 4 em 5,5 min | 20 em 4 min |
| FPS do jogo, visto pelo usuário | ~160 | ~110, contra ~200 sem transmitir |

Dos 20 congelamentos, 14 ficaram no primeiro minuto e pouco, com troca de janela e a banda ainda subindo. Os outros coincidem com quedas da captura, de causa desconhecida.

Falta entender a queda do FPS do jogo e testar uma reserva maior em quem assiste.

## Testes obrigatórios antes de ligar por padrão

- Unitários (`bun test`): escolha da fonte pelo id/handle, metadados da fonte, timestamps e duração, descarte de avisos de captura antiga, troca de fonte, fallback quando o módulo falha, ciclo de vida e efeito no ajuste de envio e no adaptativo.
- `bun run typecheck` com saída 0 e `node scripts/package.mjs` concluindo, com o `.node` em `release/win-unpacked/resources`.
- Pacote `win-unpacked` e instalado (instalação só com pedido), em Windows 10 e Windows 11 atualizados.
- Fontes: cada monitor (incluindo 1366×768, 1920×1080, 4K e monitores com Hz diferentes), janela comum, janela em outro monitor, janela elevada, aplicativo da Store, janela redimensionada, movida, minimizada, restaurada e fechada durante a transmissão. Trocar de fonte várias vezes pelo "Alterar janela".
- Cursor: conferir posição, formato e ausência de rastro na imagem recebida.
- Ciclo de vida: transmitir, pausar, retomar e encerrar 10 vezes; trocar resolução, escala ou DPI no meio da transmissão; conectar ou desconectar monitor; minimizar o app para a bandeja; transmitir por 30 minutos ou mais sem crescimento de memória nem handles acumulados.
- Bloqueio de tela e UAC: conferir o que acontece quando a área segura do Windows abre (a captura do WGC para) e se a retomada ou o fallback funcionam.
- Perfis e envio: 30, 60 e 120 fps; comparar com a captura do Chromium nas Telas 1 e 2, com a mesma montagem do plano de 2026-12-19: fps entregue, fps e resolução informados, bitrate aplicado, 0 descarte RTP e descarte de apresentação no `<video>` do visualizador. Critério: sem piora.
- Áudio: sem áudio, todo o som do sistema, áudio por aplicativo e microfone; conferir níveis, avisos e ausência de eco ou atraso novo.
- Desempenho: CPU e GPU com tela parada e com cena a 60, 100 e 120 fps, comparados à captura atual; tempo até o primeiro quadro; uso de memória.
- Robustez: remover ou corromper o `.node`, negar permissão de captura, desconectar o monitor durante a captura, reiniciar o driver de vídeo, forçar timeout sem primeiro quadro. Conferir fallback e registro no diagnóstico.
- Instalação e atualização: atualizar o app instalado pelo Velopack e confirmar que o `.node` novo entra e funciona; desinstalar e conferir que não sobram arquivos; testar com antivírus ativo e SmartScreen.
- Segurança: revisar os canais IPC novos e confirmar `contextIsolation`, `nodeIntegration` e `sandbox` iguais à `main`, sem API nova exposta sem necessidade.
- Regressão: câmera, microfone, entrada e saída de sala, bandeja, links `sinal://`, login e aviso de atualização.

## Fora do escopo

- Suporte a macOS e Linux.
- Arquitetura arm64, se a decisão for manter x64.
- Mudar perfis, tetos de bitrate ou regras do adaptativo além do necessário para usar a fonte real.
- Mudar a tela de escolha de fonte e o texto da interface.
- Loopback de áudio próprio no módulo nativo, se a decisão for manter o caminho atual.

## Verificação

- `bun run typecheck`: saída 0.
- `bun test`: 312 testes passando em 20 arquivos (inclui `test/nativeCapture.test.ts`, `test/nativeCaptureMain.test.ts` e `test/stage.test.ts`, com o caso de HDR/10 bits caindo para o Chromium, o `frameRate` infinito ignorado, o quadro guardado entregue ao armar a captura, os casos de tela parada, teto de fps, track nativa sem `applyConstraints`, resposta única do handler de captura, erro de janela fechada, navegação de documento e o tile local sem track viva).
- Teste do módulo nativo no monitor SDR local depois da detecção: continua entregando texturas 1920×1080 (sem falso HDR).
- `node scripts/package.mjs`: concluiu com o `.node` em `release/win-unpacked/resources/sinal_capture_native.node`. O `vpk` avisou que os arquivos não estão assinados, como antes.
- Teste direto do módulo nativo no monitor principal (1920×1080, cursor ligado): 3 texturas, 207 quadros, 0 erros, parada limpa.
- Teste ponta a ponta em janela oculta com o preload real (`contextIsolation` e `sandbox` ligados): texturas importadas e enviadas, `VideoFrame` escrito no `VideoTrackGenerator`: 220 quadros em cerca de 2,2 s, 1920×1080, timestamps monotônicos, parada limpa.
- Teste real das fontes restantes, áudio por aplicativo, microfone e perfis: feito em 2026-12-20 (ver seção acima), com os defeitos 1–4 anotados, corrigidos e retestados em 2026-12-21 (ver seção "Reteste das correções dos defeitos 1–4 no app real").
- Testes de pacote, janela redimensionada/maximizada/movida, ciclo de 10 transmissões e medição básica de CPU/memória: feitos em 2026-12-21 (ver seção acima).
- Não testado ainda: UAC, troca de escala/DPI, desconectar monitor, desempenho comparado ao Chromium depois da correção de 2026-12-28, Windows 10, app empacotado/instalado e monitor HDR/10 bits real.
