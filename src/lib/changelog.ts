export type ChangeKind = 'novidade' | 'melhoria' | 'correcao'

export type Release = {
  version: string
  date: string
  groups: { kind: ChangeKind; items: string[] }[]
}

export const KIND_LABEL: Record<ChangeKind, string> = {
  novidade: 'Novidades',
  melhoria: 'Melhorias',
  correcao: 'Correções',
}

export const RELEASES: Release[] = [
  {
    version: '0.15.0',
    date: '2026-12-30',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Agora dá para excluir uma sala recente: clique no × ao lado dela, no Início.',
          'O app passa a enviar medidas técnicas da transmissão, como quadros por segundo e travadas, para ajudar a descobrir a causa dos problemas. Um aviso aparece na sala, e dá para desligar em Configurações, na opção "Enviar medidas da transmissão".',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'O Sinal ficou melhor de usar no navegador do celular: os botões da sala cabem na tela e não cobrem mais o vídeo com o aparelho deitado.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Ao transmitir a janela de um jogo, a imagem não deve mais ficar presa em poucos quadros por segundo por causa do tamanho da janela.',
          'Corrigimos duas prováveis causas das mini travadas que apareciam para quem assiste.',
        ],
      },
    ],
  },
  {
    version: '0.14.0',
    date: '2026-12-29',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'A transmissão de tela ganhou um novo jeito de capturar a imagem. Nos testes com um jogo aberto, ele enviou mais quadros por segundo e travou menos. Se não funcionar no seu PC, o app volta sozinho para o jeito anterior.',
          'Depois de uma queda da internet, a imagem pode voltar mais cedo para a resolução cheia.',
          'A base do app foi atualizada para continuar recebendo correções de segurança.',
        ],
      },
    ],
  },
  {
    version: '0.13.1',
    date: '2026-12-28',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'A transmissão de tela ficou mais estável: diminuíram as travadinhas que apareciam a cada poucos segundos, mesmo com a internet boa.',
          'Na qualidade "120 fps", quando a internet aperta, a imagem não cai mais para uma resolução menor do que o necessário.',
        ],
      },
    ],
  },
  {
    version: '0.13.0',
    date: '2026-12-17',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Nova qualidade "120 fps" em Configurações › Transmissão › Qualidade: em monitores acima de 60 Hz, a transmissão de tela pode chegar perto de 120 quadros por segundo. O Automático e o Nitidez continuam como estavam, e a opção só vale para quem escolher.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'A transmissão de tela parou de subir a banda sem controle: cada espectador tem um teto fixo e, se a internet apertar, a imagem perde resolução em vez de travar os quadros. Antes, numa partida, o envio passou de 30 Mb/s e quem assistia viu a imagem travando.',
          'Mudar a qualidade em Configurações durante uma transmissão agora vale na hora, sem precisar parar e compartilhar a tela de novo.',
          'Uma parada curta de um ou dois quadros na captura não faz mais a transmissão voltar para a resolução cheia e cair de novo logo em seguida.',
        ],
      },
    ],
  },
  {
    version: '0.12.3',
    date: '2026-12-17',
    groups: [
      {
        kind: 'correcao',
        items: [
          'Ao começar a transmitir a tela com a câmera ou o áudio já ligados, a tela parou de cair para uma resolução menor e de travar.',
        ],
      },
    ],
  },
  {
    version: '0.12.2',
    date: '2026-12-17',
    groups: [
      {
        kind: 'correcao',
        items: [
          'A transmissão de tela no Windows parou de travar em jogos e vídeos: antes a imagem podia congelar e cair para poucos quadros por segundo, ficando cada vez mais lenta.',
        ],
      },
    ],
  },
  {
    version: '0.12.1',
    date: '2026-12-16',
    groups: [
      {
        kind: 'correcao',
        items: [
          'A lista de versões das Novidades voltou a rolar no app: o painel inteiro ficava preso à área de arrastar a janela, então o mouse não rolava o conteúdo. No navegador já funcionava.',
        ],
      },
    ],
  },
  {
    version: '0.12.0',
    date: '2026-12-16',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Amigos ganhou um lugar próprio na barra lateral, com adicionar por código, pedidos, convites, lista e o seu código. O Início ficou só com criar e entrar em sala, as salas recentes e a prévia de quem está transmitindo.',
          'Busca rápida com Ctrl+K, ou pelo botão na barra do topo: acha ações como criar sala, entrar com código e abrir configurações, além de salas recentes e amigos. Dá para navegar pelas setas e abrir com Enter.',
          'Quando um amigo está transmitindo, o Início mostra a sala dele com o botão "Entrar na sala", a lista de amigos marca "transmitindo em ..." e as salas recentes ganham o aviso "Ao vivo".',
          'Até seis pessoas podem transmitir com vídeo ao mesmo tempo na sala, em vez de três. Quem só assiste ou usa apenas o microfone não ocupa vaga.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'O painel lateral pode ser recolhido em qualquer tamanho de janela pelo botão no topo dele; o palco fica com a largura toda e o trilho continua aparecendo.',
          'No palco, três ou mais transmissões dividem a mesma grade, todas do mesmo tamanho. Antes a terceira ocupava a linha inteira.',
          'A faixa "Na sala" e a placa do seu vídeo mostram "Você" no lugar de "Seu nome (você)".',
          'O dock da sala aparece quando o mouse está sobre a sala ou quando o foco do teclado está nela. Saíram o olho que escondia o dock e o botão de mostrar participantes.',
          'As Configurações agora têm uma folha mais larga, abas em pílula no topo sem rolagem e cartões separados de Microfone, Câmera e Áudio, com prévia da câmera.',
          'A tela de boas-vindas ficou em duas colunas, com a inicial do seu nome aparecendo no campo enquanto você digita.',
          'A barra de rolagem segue o tema escuro do app em todas as áreas que rolam, no lugar da barra padrão do Windows.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'A lista de versões das Novidades voltou a rolar quando passa da altura da janela.',
          'Na busca Ctrl+K, o destaque da linha agora acompanha o mouse; antes ficava sempre na última opção.',
          'Os avisos da sala fecham com um clique no próprio aviso e somem sozinhos depois de alguns segundos, sem o botão redondo de X.',
          'Clicar de novo num vídeo em destaque na sala volta para a grade com todas as transmissões.',
          'Sem conta do Google, o Amigos sai da barra lateral e a busca não lista amigos.',
        ],
      },
    ],
  },
  {
    version: '0.11.0',
    date: '2026-12-15',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'O app ficou mais fácil de usar pelo teclado: o campo em que você está mostra o foco de verdade, o menu "⋯" fecha com Esc ou clicando fora, e as Configurações prendem o foco enquanto estão abertas, com Esc fechando o painel.',
          'Cada transmissão no palco passou a ter um controle só para o teclado e o leitor de tela, sem botões escondidos dentro de outro botão, e o controle de ganho do microfone não é mais lido duas vezes.',
          'Os botões de clicar e tocar ficaram maiores: os ícones da barra lateral, o "⋯", os ícones de ação e os controles da janela agora têm 44×44 pixels (36 no layout compacto), sem mudar o desenho.',
          'O visual ficou igual em todo lugar, com as mesmas cores, espaços e tamanhos de letra nas telas do app.',
          'O código de amigo, o botão de sair e o convite de amigo passaram a ficar num lugar só em cada tela, sem repetir a mesma informação.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          '"Novidades" agora abre pela barra do topo do app, ao lado dos controles da janela. Antes o histórico só existia na tela inicial antiga e quem usava o app não conseguia vê-lo.',
          'Os avisos não ficam mais presos na tela: os erros das Configurações somem ao trocar de seção e ao fechar o painel, o texto do convite de amigo some ao fechar o menu e os avisos da sala têm um X para fechar e são anunciados pelo leitor de tela.',
          'O mesmo erro de grupo não aparece mais duas vezes seguidas no painel.',
          'O aviso de link copiado fica mais tempo na tela e o link pode ser selecionado e copiado à mão, com o mesmo comportamento do aviso da sala.',
          'A bolinha verde ao lado das salas recentes saiu: ela dizia que a sala estava online mesmo com o app desconectado. O ponto verde agora só aparece para quem está online de verdade.',
        ],
      },
    ],
  },
  {
    version: '0.10.0',
    date: '2026-12-14',
    groups: [
      {
        kind: 'novidade',
        items: [
          'O app deixou de ter uma tela inicial separada da sala: agora ele abre numa casca com os seus grupos à esquerda, as salas do grupo no meio e a sala no palco. Escolher uma sala já conecta, com o microfone desligado e nada transmitindo.',
          'Grupos com salas fixas: cada pessoa pode ter até 5 grupos, cada grupo começa com a sala "Geral" e o dono cria e apaga as outras. A sala continua existindo quando todos saem, e só quem está no grupo entra nela — o convite vem de um amigo de dentro do grupo.',
          'A primeira vez que o app abre, uma tela só pede o seu nome e oferece entrar com a conta Google. O nome escolhido continua valendo depois do login, e o nome da conta só entra quando aquele campo ficou vazio.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'A transmissão de tela passou a usar a banda que a conexão tem de verdade, medida durante a transmissão: em rede boa a imagem fica mais nítida e em rede apertada ela cede resolução para não travar. Antes havia um teto fixo, então a tela às vezes ficava abaixo do que a sua internet aguentava.',
          'A imagem volta sozinha para a resolução cheia quando a rede melhora, sem precisar parar e compartilhar de novo. A codificação continua na placa de vídeo.',
          'Cada sala do grupo mostra quantas pessoas estão nela: dá para ver onde tem gente antes de entrar.',
          'Abrir os amigos, outro grupo ou as configurações troca só o painel: a sala continua no palco e a transmissão não cai.',
          'O ponto de quem está online na lista de amigos atualiza sozinho quando alguém entra ou sai da conta, sem depender de um convite.',
          'As configurações passaram a ter um índice por categoria, com aviso de que a mudança foi salva. O nome escolhido na primeira execução pode ser editado na seção Conta, e os títulos repetidos dentro de cada seção saíram — o nome da aba já fica em cima.',
          'O teclado mostra onde está o foco e os campos têm rótulo de verdade no lugar do texto de exemplo, que era fácil de perder de vista.',
          'A fonte Inter vai junto com o app, em vez de depender de estar instalada no computador.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Quando alguém entra na sala e a transmissão é refeita, a tela não tenta mais subir a banda por meio segundo antes de voltar ao que a conexão aguenta. Numa internet limitada isso aparecia como um travamento curto logo depois de alguém entrar.',
          'A bolinha no canto de cada transmissão saiu: ela ficava vermelha para quem transmite e verde para quem assiste, sem dizer nada de útil sobre o áudio.',
          'Quem volta para a sala depois de desligar o PC ou fechar o app não aparece mais duas vezes: a sala reconhece a conexão nova como a mesma pessoa e tira a antiga.',
          'Com a pessoa duplicada fora, a câmera de quem chegava por último deixou de ser recusada por "sala cheia" e de sumir logo depois de ligar.',
          'O ponto ao lado do nome na faixa "Na sala" só fica verde quando chega voz de verdade; com o microfone desligado ele fica cinza.',
          'O menu "Convidar amigo" fecha ao clicar em qualquer outro lugar ou com Esc, sem precisar clicar no botão de novo.',
          'Não dá mais para convidar quem já está na sala: o app avisa que a pessoa já está lá.',
        ],
      },
    ],
  },
  {
    version: '0.9.0',
    date: '2026-12-10',
    groups: [
      {
        kind: 'novidade',
        items: [
          'A tela de configurações abre pelo botão "Configurações" no topo da tela inicial e junta num lugar só o nome, a conta, o microfone, a câmera, a qualidade da transmissão, o som e os avisos.',
          'Ali dá para testar o microfone com um medidor de nível: o teste só mede o que o aparelho capta e não transmite nada.',
          'A qualidade da próxima transmissão tem duas opções: Automático, com 1080p a 60 fps e a banda ajustada a quem assiste, ou Nitidez, com 30 fps e imagem mais firme para texto, planilha e código.',
          'Ao compartilhar, o som pode vir do aplicativo da janela, de todo o sistema ou de nenhum lugar — a escolha fica salva para as próximas transmissões.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'Os avisos ficam ligáveis um por um: som quando alguém entra ou sai da sala, som quando chega um convite e aviso do Windows para o convite. O início com o Windows também passou para essa tela.',
          'O microfone, a câmera e o ganho escolhidos nas configurações viram o padrão com que a sala começa; o menu da sala continua podendo trocar no meio de uma transmissão.',
          'Restaurar padrões volta só o que essa tela controla: nome, conta e sessão ficam como estão. A versão do app aparece no rodapé da tela.',
        ],
      },
    ],
  },
  {
    version: '0.8.0',
    date: '2026-12-10',
    groups: [
      {
        kind: 'novidade',
        items: [
          'O próprio preview pode sair do palco: quem está transmitindo esconde a própria imagem da grade pelo botão no tile, sem interromper o que os outros veem, e a escolha fica salva. Com outras transmissões no palco, "Mostrar meu preview" no canto da imagem traz a sua de volta; se era a única, o palco mostra o aviso com o mesmo botão.',
          'A tecla F coloca a janela em tela cheia e sai dela, o mesmo que o botão do dock — agora também pelo teclado, sem precisar achar o controle no meio da transmissão.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'O palco ganhou movimento: cada transmissão entra com um fade curto em vez de aparecer de uma vez, e os botões do dock afundam de leve no toque. O botão de transmitir dá um pulso de luz quando a captura começa, e câmera e microfone desligados ficam um tom abaixo dos acesos.',
          'A sala ganhou um desenho novo: os botões de transmitir e de sair desceram do topo para a barra de baixo, que agora tem só ícones redondos, com a seta de "Alterar janela" ao lado de transmitir. A pílula da sala mostra só o código, com o ícone de copiar, e os botões de minimizar, maximizar e fechar aparecem quando o ponteiro passa pela barra do topo.',
          'A faixa "Na sala", abaixo do topo, mostra quem está na sala e o microfone de cada um: ponto verde com áudio, cinza sem áudio. Ela continua à vista com a barra de baixo escondida, e o nome virou o controle da voz — clicar abre logo abaixo uma pílula com o volume daquela pessoa, e quem está sem microfone vê o aviso no lugar do controle.',
          'No palco, cada transmissão ganhou a plaquinha com as iniciais e o nome no canto inferior esquerdo e o ponto de áudio, e o olho de ocultar o próprio preview foi para a plaquinha. Com o preview oculto, as duas transmissões que sobram dividem as colunas. Câmera e microfone escolhem o dispositivo num menu só, e os controles do canto do vídeo sobem quando a barra de baixo cobre essa área.',
        ],
      },
    ],
  },
  {
    version: '0.7.0',
    date: '2026-12-07',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Conta Google opcional no app: entrar pelo navegador do sistema mostra seu nome na tela inicial e guarda a sessão por 180 dias no aparelho, criptografada. Sem conta, criar e entrar na sala continuam iguais — a conta é o que sustenta a lista de amigos.',
          'A conta fica numa conexão separada da sala: cair ou reconectar a conta não derruba a transmissão, e sair da sala não apaga quem está online para os amigos.',
          'Amigos na tela inicial: a barra à direita mostra quem está online, os pedidos de amizade e quem está bloqueado, e cada conta tem um código de 8 caracteres para copiar e mandar num chat — quem cola pede amizade, e o outro aceita ou recusa no app.',
          'Convite de sala para um amigo, sem link: na sala, o botão de convidar escolhe alguém da lista, a pessoa recebe o convite no app com som e aviso, e "Entrar" leva direto para a mesma sala. O convite vale por 24 horas.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'O dock ficou só com o nome de cada pessoa: saíram as etiquetas "Criador", "espectador" e as de transmissão. Quem está no ar continua destacado, e tela, câmera e microfone aparecem no palco sem texto repetindo o que já está à vista.',
          'Remover um amigo não bloqueia: a pessoa sai da lista, mas o código dela continua valendo para um pedido novo. O código de amigo saiu do topo da tela inicial e passou para a barra de amigos.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Abrir o convite e mandar abrir no app não deixa mais a mesma pessoa duas vezes na sala. A página do convite só entra na sala depois de "Continuar pelo navegador" — antes ela entrava e ainda chamava o app, e as duas conexões apareciam juntas; o botão "Abrir no Sinal" da sala também tira a página antes.',
          'Compartilhar a tela depois de ligar a câmera deixava quem assiste sem imagem: a tela entrava na transmissão, mas a sala continuava achando que só havia câmera e descartava o vídeo. A tela agora aparece no palco também nessa ordem.',
        ],
      },
    ],
  },
  {
    version: '0.6.9',
    date: '2026-12-04',
    groups: [
      {
        kind: 'novidade',
        items: [
          'O convite da sala virou um link só: quem abre o endereço no navegador e tem o Sinal instalado é levado para o app, e a sala traz o botão "Abrir no Sinal" para quem preferir mandar. Sem o app, a mesma página continua abrindo a sala na web. Com um link só não havia mais o que escolher, então o pill da sala voltou a copiar o link no clique, sem menu.',
          'Microfone na sala: cada pessoa liga o próprio microfone no dock, escolhe o dispositivo e aparece na lista de quem está falando — sem precisar transmitir tela nem câmera.',
          'A voz e o som da transmissão agora são canais separados: cada um tem o próprio volume, e abaixar ou silenciar a transmissão não cala mais quem está falando.',
          'Quem fala baixo pode ampliar o próprio microfone em até 200%, e o ajuste fica salvo no aparelho.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'Cada transmissão perdeu o botão de tela cheia próprio. O maximizar ao lado do olho, no dock, já enche a tela, e clicar no vídeo (quando há mais de uma transmissão no palco) mostra só aquela — o mesmo que o botão fazia.',
          'O painel de diagnóstico passou a medir o lado de quem assiste: por transmissão que chega entram taxa, fps, resolução, jitter, perda, ida e volta, áudio, quadros descartados, congelamentos e por onde o vídeo veio, na seção "Recebendo" e no relatório em JSON. Antes só o lado de quem transmite era medido.',
          'Quem só está no microfone não ocupa mais vaga de transmissão: a sala aceita mais gente falando ao mesmo tempo, e a vaga é liberada quando a tela ou a câmera sai do ar.',
          'O palco passou a trocar para a câmera quando a tela sai do ar com a câmera ligada, em poucos segundos, em vez de manter a tela congelada até a conexão cair.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Quem transmitia só a câmera e depois compartilhava a tela ficava sem imagem no palco: o aviso de uma transmissão anterior continuava valendo. A tela agora aparece e volta a ter os controles de volume e de tela cheia.',
          'Transmissão só de câmera não mostra mais um controle de volume para um som que não existe.',
          'Quem só ligou o microfone não deixa mais um tile preto no palco nem aparece como transmissão para os outros.',
        ],
      },
    ],
  },
  {
    version: '0.6.7',
    date: '2026-12-03',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Fechar a janela não encerra mais o Sinal: ele continua na bandeja, com a transmissão no ar, e o menu do ícone traz a janela de volta, liga o início com o sistema e encerra de verdade.',
          'Convites sinal://: o convite do app abre o Sinal — inclusive com ele já aberto e escondido na bandeja, quando a janela volta e entra na sala — em vez de depender do link no navegador.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'O menu de transmissão troca a janela transmitida na hora, sem encerrar a transmissão e sem pedir para quem assiste entrar de novo na sala.',
          'O pill da sala passou a oferecer os dois convites: o link do navegador, para quem não tem o app, e o sinal://, para quem tem.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'O sinal:// é registrado já na instalação, então quem instala e clica num convite antes de abrir o app uma vez também cai na sala; antes o registro só existia depois da primeira abertura.',
          'Desinstalar o Sinal remove o sinal:// do registro do Windows, em vez de deixar a chave apontando para um executável que já não existe.',
        ],
      },
    ],
  },
  {
    version: '0.6.6',
    date: '2026-12-02',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'A transmissão passou a pedir H.264 ao navegador, que codifica na placa de vídeo (NVENC/Media Foundation) em vez do VP8 em software. Transmitindo um jogo em 1080p com uma pessoa assistindo, o fps entregue saiu de ~16 para 40–50: a codificação deixou de disputar CPU com o jogo.',
        ],
      },
    ],
  },
  {
    version: '0.6.5',
    date: '2026-12-02',
    groups: [
      {
        kind: 'novidade',
        items: [
          'O painel de diagnóstico passou a mostrar em que o navegador está codificando o vídeo: em hardware (NVENC, Media Foundation) ou em software (OpenH264), junto do codificador que está em uso.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Transmitir a janela de um jogo deixou de virar a tela inteira ao alternar de janela. Quando o jogo recriava a própria janela, a recaptura não achava mais o identificador antigo e caía na primeira tela sem aviso; agora ela procura pelo nome e, se não achar, mantém no ar a captura que já está funcionando.',
        ],
      },
    ],
  },
  {
    version: '0.6.4',
    date: '2026-12-02',
    groups: [
      {
        kind: 'correcao',
        items: [
          'O aviso de versão nova voltou a aparecer sempre: a checagem passou a ler o feed do último release direto do GitHub, em vez da lista de releases da API, que às vezes fica desatualizada e escondia a versão recém-publicada.',
          'A checagem também deixou de esbarrar no limite de 60 consultas por hora por IP do GitHub, que podia deixar o app sem aviso de atualização até o limite renovar.',
        ],
      },
    ],
  },
  {
    version: '0.6.3',
    date: '2026-12-02',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'Transmitir para uma pessoa só passou a usar até 12 Mb/s em vez de 8. A medição da conexão de quem transmite mostrou folga de sobra nesse caso — o limite era o teto do app, não a internet.',
          'O relatório de diagnóstico agora mostra o teto de banda que o navegador aceitou de verdade, lido de volta depois do ajuste, e não apenas o que o app pediu.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Duas recapturas ao mesmo tempo não se atropelam mais: uma espera a outra terminar, em vez de trocar a imagem no meio e deixar quem assiste parado por alguns segundos.',
        ],
      },
    ],
  },
  {
    version: '0.6.2',
    date: '2026-12-02',
    groups: [
      {
        kind: 'correcao',
        items: [
          'O relatório de diagnóstico passou a mostrar o que está segurando o envio — máquina ou rede. O motivo era lido com o nome errado e saía sempre em branco. Também entra o fps que chega da captura, que separa "a captura parou" de "o encoder não está dando conta".',
        ],
      },
    ],
  },
  {
    version: '0.6.1',
    date: '2026-12-02',
    groups: [
      {
        kind: 'correcao',
        items: [
          'Entrar na sala pelo navegador sem clicar em nada deixou de dar tela preta: o navegador barrava o autoplay com som, então a transmissão agora começa muda e o som sai no botão "Ativar som".',
        ],
      },
    ],
  },
  {
    version: '0.6.0',
    date: '2026-12-02',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Painel de diagnóstico na sala (Ctrl+Shift+D ou ?debug=1): últimos eventos, métricas da captura e do WebRTC e um relatório em JSON para copiar e colar num relato de problema.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'Trocar de fonte não recaptura mais a toa: a proporção de referência é medida no próprio preview da captura nova.',
          'A transmissão se recupera sozinha: erro ao abrir a fonte libera a seleção anterior e o medidor de áudio volta a funcionar depois de uma pausa.',
          'As regras de sala, captura, volume e WebRTC saíram da tela e agora têm testes automatizados.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Janela que reporta 16:9 na track mas entrega outro formato no preview não entra mais em recaptura contínua.',
          'A prioridade de fluidez do encoder passou a valer de verdade: o navegador ignorava a opção gravada no lugar errado.',
        ],
      },
    ],
  },
  {
    version: '0.5.2',
    date: '2026-12-02',
    groups: [
      {
        kind: 'correcao',
        items: [
          'Transmissão de jogo voltou a priorizar fluidez: a 0.5.1 preservava a resolução e, quando a rede apertava, o vídeo travava em vez de amolecer.',
        ],
      },
    ],
  },
  {
    version: '0.5.1',
    date: '2026-12-01',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'O volume e o botão de tela cheia da transmissão desceram para o canto inferior direito, logo acima do dock.',
        ],
      },
      {
        kind: 'correcao',
        items: [
          'Tela compartilhada com texto e planilhas parou de sair borrada: o encoder não derruba mais a resolução para segurar o framerate.',
        ],
      },
    ],
  },
  {
    version: '0.5.0',
    date: '2026-12-01',
    groups: [
      {
        kind: 'novidade',
        items: [
          'Nova tela de sala, com um cartão por pessoa no dock — dá para ver quem transmite e quem só assiste.',
          'Modo foco: clique no nome ou no vídeo de alguém para ver só a transmissão dela. Esc volta.',
          'Som de entrada e saída da sala, grave e curto, para saber quem chegou sem olhar a tela.',
        ],
      },
      {
        kind: 'melhoria',
        items: [
          'A janela sem moldura agora arrasta pela faixa do topo, na tela inicial e na sala.',
          'Botões de minimizar, maximizar e fechar também na tela inicial.',
          'A pílula da sala copia o link com um clique e confirma na tela.',
          'O aviso de nova versão confere o servidor a cada 30 minutos e ao voltar ao app, em vez de só na abertura.',
        ],
      },
    ],
  },
  {
    version: '0.4.4',
    date: '2026-12-01',
    groups: [
      {
        kind: 'correcao',
        items: ['Reconectar sem entrar em laço de tentativas nem deixar conexões duplicadas na sala.'],
      },
    ],
  },
  {
    version: '0.4.3',
    date: '2026-12-01',
    groups: [
      {
        kind: 'melhoria',
        items: [
          'O volume de cada transmissão passa a seguir a pessoa, não o nome: trocar de nome não zera mais o ajuste.',
        ],
      },
    ],
  },
  {
    version: '0.4.2',
    date: '2026-12-01',
    groups: [
      {
        kind: 'correcao',
        items: ['O mudo de quem assiste continua valendo quando a transmissão cai e volta.'],
      },
    ],
  },
  {
    version: '0.4.1',
    date: '2026-11-30',
    groups: [
      {
        kind: 'correcao',
        items: [
          'O endereço de sinalização vai embutido no build, então a versão instalada encontra o servidor sozinha.',
        ],
      },
    ],
  },
]

export const LATEST = RELEASES[0]?.version ?? ''

const SEEN_KEY = 'sinal:novidades'

export function hasUnseen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) !== LATEST
  } catch {
    return false
  }
}

export function markSeen() {
  try {
    localStorage.setItem(SEEN_KEY, LATEST)
  } catch {
  }
}

export function formatDate(iso: string) {
  const [year, month, day] = iso.split('-')
  return `${day}/${month}/${year}`
}
