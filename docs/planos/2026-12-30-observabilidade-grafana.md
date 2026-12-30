# Observabilidade das transmissões no Grafana Cloud

Data: 2026-12-30
Estado: implementado na branch `feat/observabilidade-grafana`; sem merge, sem lançamento e sem conta no Grafana configurada.

## Diagnóstico

- O relatório do painel de diagnóstico é copiado à mão, guarda só último valor, mínimo e máximo de cada medida e não tem o lado de quem assiste.
- `useRoom` já calcula, a cada segundo, as medidas de envio (`stats`) e de recepção (`viewerStats`). Falta guardá-las em um lugar consultável.

## Decisões

- **Usar o servidor de salas (Render) como intermediário**, em vez de um serviço novo no Cloudflare. Todos na sala já estão conectados a ele, o token do Grafana fica fora do app e só quem está em uma sala consegue enviar.
- **Guardar em logs (Loki), uma linha por segundo e por conexão.** Preserva cada segundo e permite cruzar envio e recepção pelo horário, sem criar uma série por sala.
- **Horário do servidor.** O app manda a idade de cada medida, e o servidor calcula o horário; o relógio errado de um PC não desalinha os lados.
- **Privacidade.** O servidor só aceita uma lista fixa de campos. Vão números técnicos, codificador, decodificador, codec, tipo de rota, versão e qualidade. Não vão nome, conta, código da sala, IP, título de janela, imagem ou som. O código de sala é aleatório e muda quando a sala esvazia; o de pessoa muda a cada conexão.
- **Aviso e opção.** O aviso aparece uma vez na sala, e a opção fica em Configurações → Transmissão. O envio começa com o aviso na tela. O servidor descarta também o que os outros mediriam sobre quem desligou ou usa uma versão sem o aviso. "Restaurar padrões" não religa.
- **Desligado por padrão no servidor.** Sem as três variáveis `GRAFANA_LOKI_*`, o servidor não anuncia a coleta, o app não envia e o aviso não aparece.

## Limites

| Serviço | Plano gratuito | Estimativa: 3 h por dia, 5 pessoas assistindo |
| --- | --- | --- |
| Grafana Cloud Logs | 50 GB por mês, 14 dias | cerca de 1,6 GB por mês |
| Render (saída) | 5 GB por mês, somados à sinalização | cerca de 0,2 GB por mês |

A estimativa usa cerca de 500 bytes por linha antes de comprimir e 56 depois, medidos em um teste local curto. O servidor para em 30 MB comprimidos por dia; a contagem zera se ele reiniciar.

## Passos manuais

1. No Grafana Cloud, abrir os detalhes do Loki e copiar o endereço e o usuário (número).
2. Criar um token com o escopo `logs:write`.
3. No Render, em Environment do serviço `sinal`, criar `GRAFANA_LOKI_URL` (só `https://logs-prod-….grafana.net`), `GRAFANA_LOKI_USER` e `GRAFANA_LOKI_TOKEN`.
4. Ligar o conector do Grafana Cloud no Claude.

## Consultas

Travadas de quem assiste:

```logql
{app="sinal", tipo="recepcao"} | json | freezes > 0
```

Quadros por segundo da captura, por sala:

```logql
min_over_time({app="sinal", tipo="envio"} | json | papel="tela" | unwrap captureFps [10s]) by (sala)
```

`pessoa` é quem mediu e `outro` é a outra ponta: a linha de envio de A para B e a de recepção de B vinda de A têm os dois códigos trocados.

## Situação

- Pronto: servidor, app, aviso, opção e testes automáticos.
- Verificado em Chromium no Linux, com duas pessoas e um Loki falso.
- Falta: Loki real, app no Windows com a captura nativa e travada real em rede ruim.
- Fora deste trabalho: painel no Grafana, botão "Travou agora" e histórico em arquivo no PC.
