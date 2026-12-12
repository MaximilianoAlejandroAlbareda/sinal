# Plano de UI/UX do Sinal

Data: 2026-12-12
Origem: revisão visual do app 0.9.0 (telas Início, Configurações, Sala, Novidades).

## Diagnóstico

O que já está bom: linguagem visual coerente (preto + lavanda), o dock flutuante, a
entrada animada dos tiles, os estados de câmera/microfone, o changelog dentro do app e a
faixa "Na sala". A base é boa; os problemas são de hierarquia, acessibilidade e
descoberta.

### Prioridade alta (acessibilidade e confiança)

1. Foco de teclado sem padrão próprio. Só `.tile-back` e `.tile-plate-eye` tinham
   `:focus-visible`. Botões, dock, pill da sala, "Configurações"/"Novidades" e `.source`
   dependiam do anel do Chromium, que some no preto. `.volume-slider:focus` removia o
   foco. → token único: `outline: 2px solid var(--accent-soft); outline-offset: 2px`.
2. Placeholder usado como rótulo. No cartão da Home, "Código ou link da sala" é
   placeholder sem `<label>`; na entrada da sala, "Seu nome" também. Contraste do
   placeholder: 2,65:1 (mínimo 4,5). → rótulo visível ou aria-label, e placeholder em
   #8f8f9a.
3. Estado de microfone só por cor. O ponto verde/cinza da faixa "Na sala" (6 px) é o
   único sinal. → ícone de mic com corte, ou "mudo" em texto.
4. Modais sem foco preso. O painel de Novidades tem `role="dialog"` e Esc, mas o foco
   continua atrás; o seletor de janelas (`.overlay` do picker) não tem role, Esc nem
   foco inicial.
5. Texto abaixo do contraste mínimo. Rótulos de divisória e de seção (#5b5b63) dão
   2,89:1; usados em texto de 10–11 px.
6. Mensagens não anunciadas. Erros são `<p class="field-error">` sem `role="alert"`; só
   o toast é `role="status"`.
7. Conteúdo contraditório. As Configurações dizem que "Nitidez" não corta fps
   (`QUALITY_HINT`), mas o changelog 0.9.0 diz 30 fps.

### Prioridade média (fluxo principal)

1. Sala vazia é o momento mais importante e o mais fraco. O texto manda "Toque no
   código" (verbo de celular, e no desktop é clique), não há botão de convite e o palco é
   um vazio preto. → CTA grande "Copiar link para convidar", secundário "Convidar
   amigo", e uma frase curta do que vai acontecer.
2. Dock só com ícones. Transmitir, câmera, microfone, tela cheia e sair só têm `title`.
   O botão de transmitir e o chevron "Alterar janela" são alvos vizinhos de 42 px e
   30 px. → manter a pill, mas com um botão primário rotulado "Transmitir" e os
   secundários como ícones.
3. Controles escondidos no hover. `.stage-tools` e os controles da janela só aparecem
   com o ponteiro em cima. → mostrar por alguns segundos na entrada e no focus-within, ou
   fixar os da janela.
4. Cópia do link sem retorno local. O toast aparece no topo-centro, longe da pill
   clicada. → feedback na própria pill ("Copiado") ou toast ancorado.
5. Configurações longas e sem navegação. Seis cartões numa coluna, sem índice, sem
   confirmação de que a mudança foi salva. → nav lateral/anchor com seções, e um "Salvo"
   discreto. "Restaurar padrões" está colado na versão.

### Prioridade menor (sistema visual)

1. Fonte Inter não é empacotada. `font-family: 'Inter', ...` cai em Segoe UI para quem
   não tem Inter. → empacotar Inter variable (ou assumir Segoe UI Variable).
2. Escalas informais. Alturas 28/30/32/34/38/42/44/46, raios 8/9/10/11/12/16/18/26/999,
   fontes 10/10.5/11/11.5/12/12.5/13/13.5/14/15. → tokens de espaço (4/8/12/16/24/32),
   três alturas (28 compacto, 36 secundário, 44 primário) e quatro raios.
3. Movimento parcial. `prefers-reduced-motion` desliga só a entrada do tile e o
   `:active`; menus, toast, banner e o pulso infinito da espera continuam.
4. Tela inicial desequilibrada sem conta. Sem login some a barra de 340 px, mas o herói
   continua em 640 px à esquerda. "Configurações" e "Novidades" são texto puro
   competindo com o chip da conta.

## Direção visual

- Estilo: continuar no "estúdio de transmissão" escuro. Nada de tema novo.
- Cor: manter a paleta; formalizar papéis bg / surface / surface-raised / line /
  line-strong / text / text-muted / accent / live / danger. Corrigir só text-subtle
  (≥4,5:1) e placeholder. Verde só para "ao vivo/online"; vermelho só para sair/erro.
- Tipografia: Inter empacotada; escala 11/12/13/14/16/20/32/44; corpo 14/1.5.
- Espaço e forma: grid de 4 px; raios 10 (controle), 14 (cartão), 999 (pill); sombra só
  no que flutua (dock, modal, toast).
- Interação: alvo mínimo 36 px, 44 px no primário; anel de foco único; toda ação
  destrutiva com confirmação em linha.
- Movimento: 120 ms (toque), 180 ms (menu), 260 ms (entrada); só transform/opacity;
  respeitar `prefers-reduced-motion` em tudo.

## Ordem de trabalho

1. Acessibilidade base (foco, rótulos/contraste, ponto de mic, foco nos modais).
2. Sala vazia + botão de transmitir rotulado + feedback de cópia.
3. Consistência de Configurações (navegação, confirmação de salvamento, texto da
   qualidade).
4. Tokens de tipografia/espaço e fonte empacotada.
5. Repensar a Home sem conta.

## Situação

| Item | Estado |
| --- | --- |
| 1. Acessibilidade base | Feito; integrado no PR #25 (`integracao/ui-ux`), a partir do PR #20 |
| 2. Sala vazia, transmitir, cópia | Feito; integrado no PR #25, a partir do PR #21 |
| 3. Configurações | Feito; integrado no PR #25, a partir do PR #23 |
| 4. Tokens e fonte | Feito; integrado no PR #25, a partir do PR #24 |
| 5. Home sem conta | PR aberto (`feat/home-sem-conta`); correção da barra de amigos abaixo de 1024 px e do texto de exemplo do campo do amigo, ainda sem commit |
