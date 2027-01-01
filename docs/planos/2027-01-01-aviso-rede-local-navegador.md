# Aviso de rede local bloqueada no navegador

## Problema

Assistindo pelo site no celular, no mesmo Wi-Fi de quem transmite, a imagem não chegava e a sala ficava em "Aguardando transmissão". Pelo 5G e pelo link local funcionava. A causa, confirmada no celular do Max, era a permissão do navegador para descobrir aparelhos na rede local, que estava negada.

## Solução

- Quando alguém transmite e nenhuma imagem chega em 10 segundos, a sala mostra "A imagem não chegou" e o botão "Tentar de novo".
- O pedido para permitir a rede local só aparece em site https, fora da rede celular, quando a permissão não está liberada ou quando o navegador não informa o estado e a tela é de toque.
- O site não consegue liberar a permissão sozinho.
- O aviso não aparece no app do Windows.

## Situação

Implementado. Testado no Chromium em tela de celular, com a conexão impedida e a permissão simulada como negada, liberada e sem suporte, e com a transmissão chegando normalmente. Falta testar no celular real.

O PR 75 muda o mesmo trecho de `Room.tsx`. Quem entrar depois precisa juntar os dois avisos.
