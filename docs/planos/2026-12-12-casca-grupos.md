# Casca de três colunas e grupos

Data: 2026-12-12
Origem: incômodo com a Home separada da Sala e a referência de uso do Discord.
Estado: fases 1 a 4 mergeadas em `integracao/casca-grupos`; integração para a `main` em PR, sem merge.

## Diagnóstico

Hoje o app tem duas telas inteiras: a Home (criar ou entrar numa sala) e a Sala. Cada
troca de uma para a outra parece que a pessoa saiu do lugar, e quem só quer reabrir a
última sala repete o caminho inteiro: nome, código, entrar.

No Discord, a sala de voz é um lugar: a casca fica parada (rail de servidores, lista de
canais, palco) e só o palco muda. A Home não existe como tela. O print de referência
mostra a sala vazia com "Ninguém está em voz aqui" e um botão para entrar.

O que já está pronto e serve: o palco com tiles, o dock flutuante, o código de amigo, a
lista de amigos, os convites e o link `sinal://sala/CODE`. O que não existe: grupo,
membro de grupo e sala permanente (o servidor guarda amigos, convites e salas por
código).

## Decisões fechadas

1. O rail da esquerda é de **grupos**, com "Amigos" no topo. Máximo de **5 grupos**.
2. A sala é **fixa**: tem código que não expira e continua existindo quando todos saem.
3. **Não há chat de texto** nesta evolução. Só voz e tela.
4. **Painel recolhível**: abaixo de 1024 px o painel do meio some e abre por um botão. A
   janela mínima continua em 880 px.
5. **Grupo pede conta**; entrar pelo código do link continua **sem conta**.
6. **Sala avulsa:** qualquer pessoa com o código entra. **Sala de grupo:** só quem está
   no grupo entra; sem grupo, a sala recusa a entrada e não vai para as recentes. Só o
   grupo vê a sala na lista.
7. Abrir a sala **conecta direto**, com microfone mudo e nada transmitindo.
8. **Grupo entra só por convite** de um amigo, enviado pelo dono.
9. **Nome e login ficam num só lugar**: a tela de configurações iniciais, na primeira
   execução. O painel e Configurações deixam de repetir o campo e o botão do Google.

## A casca

```
┌────┬────────────────┬──────────────────────────────┐
│ ◉  │ Grupo Tal  ⋯   │  palco: tiles dos participantes│
│ G1 │  ▸ Voz         │                              │
│ G2 │    Geral       │                              │
│ ＋ │    Jogatina    │                              │
│    │  ▸ Amigos      │                              │
│    │                ├──────────────────────────────┤
│    │ [seu nome] ⚙   │  dock: mic · câmera · tela · sair│
└────┴────────────────┴──────────────────────────────┘
```

- **Rail (56 px):** "Amigos" no topo, os grupos abaixo, "＋" no fim. Grupo é uma letra
  com cor; nada de emoji como ícone.
- **Painel (240 px):** cabeçalho do grupo, salas, depois amigos. No pé, o seu nome, o
  código de amigo e o atalho de Configurações.
- **Palco:** os tiles atuais, com o dock fixo na base.
- **Configurações:** painel sobre o palco, em vez de tela inteira.

O painel de 240 px é mais estreito que a barra atual de 340 px. As linhas de amigo com
"Remover" e "Bloquear" não cabem lado a lado: as ações passam para um menu "⋯" na linha,
e o nome e o estado ficam à vista.

## Estados da tela

1. **Sem conta e sem sala:** painel com nome, "Entrar por código" e salas recentes;
   palco com o cartão de entrada; rail só com "Amigos".
2. **Sem conta, na sala:** palco com a sala; painel com "Convidar" e o código.
3. **Com conta, sem grupo:** rail com "Amigos" e "＋"; painel com a lista de amigos,
   "Entrar por código" e salas recentes.
4. **Grupo aberto:** painel com as salas do grupo e a ocupação de cada uma.
5. **Sala vazia:** palco com "Ninguém nesta sala ainda", "Copiar link" e "Convidar amigo".
6. **Sala com gente:** tiles e dock.

## O que falta no servidor

- **Grupo:** id, nome, cor, dono, membros, convites pendentes. Teto de 5 por pessoa.
- **Sala fixa:** código que pertence a um grupo e não expira; o dono pode criar e apagar.
- **Presença por sala:** quem está em cada sala, para o painel mostrar a ocupação.
- **Convite de grupo:** aceitar entrando; o pedido usa o mesmo canal de presença.
- **Compatibilidade:** código que não pertence a grupo se comporta como hoje, e
  `sinal://sala/CODE` continua abrindo a sala.

## Fases

| Fase | Escopo | O que muda para quem usa |
| --- | --- | --- |
| 1 | Casca de três colunas, sem grupo: rail com Amigos, painel com nome, entrar por código e salas recentes, palco com a sala, Configurações como painel | A Home deixa de existir; abrir a sala conecta direto, microfone mudo |
| 2 | Grupos e salas fixas no servidor: criar grupo, sala "Geral", lista de salas, convite de grupo | Salas duram; o app abre no último grupo |
| 3 | Presença por sala, ocupação no painel, convite de amigo de dentro do grupo | Dá para ver quem está em cada sala antes de entrar |
| 4 | Configurações iniciais na primeira execução: nome e conta Google num só lugar | Quem abre o app pela primeira vez escolhe o nome e, se quiser, entra na conta |
| 5 | Chat de texto (avaliar depois) | Fora do escopo agora |

A fase 1 resolve o incômodo do vai e vem. As fases 2 e 3 são o que aproxima do Discord.
A fase 4 tira a repetição do nome e do login. O chat fica de fora, para depois.

## Riscos

- **Largura:** em 880 px, rail (56) + painel (240) deixam 584 px para o palco. Testar a
  grade de tiles nessa largura antes de fechar a fase 1.
- **Perda da Home como cartão de venda:** a frase "Compartilhe sua tela. Jogue junto."
  sai da tela inicial e passa a viver no estado vazio, para não virar app sem porta.
- **Mudança de comportamento:** abrir a sala passa a conectar na hora. Quem abre uma
  sala sem querer precisa de "Sair" óbvio e sem som de entrada.
- **Migração:** contas e amigos continuam iguais; só entram tabelas novas. Nada de
  reescrever o que existe.
- **Um clique a menos nem sempre é melhor:** conectar direto precisa deixar claro o
  estado (mudo, não transmitindo) sem texto comprido.

## Ordem de trabalho da fase 1

1. Componente de casca (rail, painel, conteúdo) e tokens de largura das colunas.
2. Painel com nome, entrar por código, salas recentes (local) e amigos.
3. Palco reaproveitado da sala atual; sala vazia só com a arte e as ações no painel.
4. Configurações como painel sobre o palco.
5. Protótipo em `#/proto` para revisão antes de trocar a rota de produção.

## Verificação

- `bun run typecheck` 0 e `bun test` verde antes de cada commit.
- Conferir em 880, 1024 e 1280 px, com e sem conta, com e sem janela transmitida.
- Teclado: rail, painel e dock alcançáveis por Tab, com foco visível.
- O link `sinal://sala/CODE` continua abrindo a sala.

## Situação

| Fase | Estado |
| --- | --- |
| Plano | Aprovado; branch `integracao/casca-grupos` a partir da `main` |
| 1. Casca | Mergeada na `integracao/casca-grupos` pelo PR #28. Antes: `pages/Shell.tsx` com rail, painel, palco e Configurações em painel sobre o palco; a Home não é mais rota. Protótipo `#/proto/casca` removido. Esc e clique fora fecham Configurações e a gaveta do painel. Revisão de textos: sem conta o cabeçalho do painel fica vazio, o rodapé mostra só o nome, o texto de Padrões diz o que volta, e o ícone da engrenagem foi corrigido. O cartão de entrada saiu do palco: nome e "Criar uma sala" ficam no painel, e o palco vazio mostra a arte da transmissão em movimento, Abaixo de 1024 px o painel é gaveta e só o ícone do rail a abre e fecha (o botão "Painel" da topbar e o "Abrir painel" do palco saíram). Os textos explicativos marcados saíram do painel, do palco e de Configurações (Conta, Voz e vídeo, Transmissão, Sistema). Comentários removidos do código fora de `Shell.tsx`, `Settings.tsx` e `shell.css`. Tela cheia (F) conferida no app em dev: rail, painel e topbar somem e voltam no Esc. |
| 2. Grupos e salas fixas | Na branch `feat/casca-fase-2`: `server/groups.js` com criar grupo (teto de 5), sala "Geral", criar e apagar salas (teto de 10, só o dono), convite de grupo de 24 horas, aceitar e recusar. Tabelas `groups`, `group_members`, `group_rooms` e `group_invites` no Postgres e o mesmo no depósito de memória. Sala de grupo é fixa: o código fica no banco e a sala não some quando todos saem; `sinal://sala/CODE` e convite de sala continuam valendo. No app: rail com os grupos, painel do grupo com as salas, "Criar sala" para o dono, "Convidar para o grupo" no menu do amigo e convites recebidos na lista de amigos. O app reabre no último grupo. Entrar numa sala de grupo exige ser membro: o servidor confere a sessão e o grupo, e sem isso a entrada é recusada. Convite de sala para uma sala de grupo só vale para quem já está no grupo, e convite antigo de quem saiu não abre a sala. As recentes guardam a sala só depois de a entrada dar certo. Quando a entrada falha, o aviso cobre o palco inteiro. Testes do depósito Postgres para os grupos e teste de reinício do servidor com sala fixa em `test/grupos-sala.test.ts`. |
| 3. Presença por sala | Na branch `feat/casca-fase-3`: cada sala do grupo mostra quantas pessoas estão nela. O servidor conta as pessoas pelo canal da conta (`Presence.occupants`) e manda o número em `people` no snapshot do grupo; quem entra ou sai da sala avisa o canal, e o snapshot é reenviado aos membros do grupo. O painel traz o ponto aceso e o número quando há gente na sala; sair da sala agora avisa o servidor (antes o aviso ficava pendurado até fechar o app). O convite de amigo de dentro do grupo já tinha entrado na fase 2. Testes: `test/groups.test.ts` confere a contagem e `test/grupos-sala.test.ts` sobe o servidor e vê o número chegar a um membro pelo canal da conta. Conferido no app em dev com duas contas: com Ana dona e Beto membro, a sala aparece sem número e com o ponto apagado; quando Beto entra, a Ana vê o ponto aceso e "1"; quando Beto sai, o número some. Depois disso, a sala passou a durar enquanto o app estiver aberto: abrir Amigos, outro grupo ou Configurações troca só o painel, e a sala continua no palco, com a presença; só "Sair da sala" no dock, entrar noutra sala ou fechar o app tira. O online/offline da lista de amigos também passou a atualizar sozinho: quando alguém entra ou sai da conta, o servidor reenvia a lista a quem é amigo dessa pessoa (`pushToFriends` em `server/friends.js`), sem depender de um convite. |
| 4. Configurações iniciais | Mergeada na `integracao/casca-grupos` pelo PR #31. `pages/Welcome.tsx` é a tela de primeira execução, aberta quando não há nome salvo. Tem o campo do nome e "Continuar", e "Entrar com Google" para quem quer conta (entra com o nome digitado ou, se o campo estiver vazio, com o nome da conta). O painel perdeu o campo do nome e o botão "Entrar com Google"; a seção Conta das Configurações tem o campo "Seu nome", que edita o nome escolhido na primeira execução, e mostra o código e "Sair da conta"; sem conta, a mesma seção mostra "Entrar com Google", para quem pulou o login na primeira execução. O nome escolhido continua valendo depois do login; o nome da conta Google só entra quando o campo da primeira execução ficou vazio. Conferido no app em dev com um perfil novo e token de desenvolvimento: o login não troca o nome, a edição em Configurações vale no rodapé, e campo vazio volta ao nome salvo. Os títulos repetidos dentro de cada seção saíram: o nome da aba já fica em cima. |
