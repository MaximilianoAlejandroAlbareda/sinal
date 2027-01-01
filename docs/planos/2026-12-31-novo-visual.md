# Novo visual: escuro com luz, e aviso de ao vivo

Data: 2026-12-31
Estado: em construção na branch `feat/novo-visual-escuro-com-luz`; sem commit, sem merge e sem lançamento.
Telas aprovadas: https://claude.ai/artifact/M2vtKDycZLwiwZe5eQLiGa (página "K: telas completas" e "Avisar quando alguém transmitir").

## Diagnóstico

- O visual atual usa muitas linhas, textos pequenos e um painel que troca de conteúdo conforme o ícone da coluna. Amigos fica escondido atrás de um ícone.
- O Início mostra uma arte fixa, e não quem está transmitindo.
- Sair da sala é a única forma de ver outra tela.

## Decisões

- **Uma barra lateral só.** Buscar, Início, Amigos com o número de pedidos, meio, Grupos e perfil. Só o meio muda: fora da sala, "Ao vivo" e "Online"; na sala, "Na sala" e "Online". A barra recolhe e guarda a escolha.
- **Cada pessoa tem uma cor**, calculada pelo nome. O servidor não muda.
- **Início** com quem está ao vivo em destaque, ondas do logo na cor da pessoa e salas recentes no topo. Sem miniaturas da tela, que exigiriam enviar imagem pelo servidor.
- **A sala continua numa janelinha** ao abrir Início, Amigos, um grupo ou Configurações. O componente da sala não é desmontado, então a transmissão não cai.
- **Luz da tela.** A cor vem de uma amostra de 4 x 4 pixels do vídeo a cada 3 segundos.
- **Desempenho.** Ondas e amostra de cor param quando a janela perde o foco, para não disputar a placa de vídeo com o jogo.
- **Aviso de ao vivo.** Um sino por amigo, guardado neste computador. Sino cheio: ligado; sino riscado: desligado. Quem já estava ao vivo ao abrir o app não gera aviso, e uma queda de até 2 minutos não repete o aviso.
- **Novidades** passa para Configurações. "Restaurar padrões" fica em Sistema.
- **Fonte Onest**, guardada no app como a Inter, com licença aberta (OFL).

## Fora desta versão

Reações, apontar na tela, clipes e miniaturas das transmissões no Início.

## Ordem

1. Fonte, cores, ondas e regra do aviso, com testes.
2. Barra lateral, Início, Amigos, Grupo e Busca.
3. Sala, janelinha e escolha do que transmitir.
4. Entrada e Configurações.
5. Verificação no computador e no celular.

## Situação

- [x] 1
- [x] 2
- [x] 3
- [x] 4
- [x] 5

Testes e tipos passam. As telas foram conferidas no navegador, com servidor local, contas e transmissões falsas, em 1280 x 800, 880 x 600, 393 x 740 e 810 x 270.

## Ajustes depois do teste do Max (2027-01-01)

- Escolha de tela com rolagem. Um clique na tela já transmite, e o som fica no topo.
- Com transmissão na sala, os botões somem quando o mouse sai do Sinal e a transmissão ocupa o espaço. O código da sala foi para a linha dos botões e o nome da sala saiu.
- Luz: amostra de 16 x 9 a cada segundo, com lado esquerdo e direito. Com a janela sem foco, a cada 3 segundos para quem assiste e a cada 6 para quem transmite.
- Barras mais finas, com uma onda que percorre todas no mesmo ritmo.
- Cor única por nome, igual para todos, inclusive para a própria pessoa.
- Convite para a sala só fica marcado quando o servidor confirma. Em sala de grupo, quem está fora do grupo recebe o convite do grupo.
- Lista suspensa de convite do grupo trocada por uma linha de pessoas.
- O servidor informa quem está em cada sala do grupo e quem transmite (campo `inside`), para todos verem o mesmo. Sem esse campo, o app mostra só a contagem.
- Transmissão que não chega aparece como "A imagem de X não chegou", em vez de "Ninguém transmitindo".

Falta conferir no aplicativo do Windows, com jogo aberto: captura real, som, aviso do Windows e consumo da placa de vídeo.
