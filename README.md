# Chat Plantão

Chat do plantão (geral + conversas individuais) com envio de arquivos e **cards de solicitação** em processos
(pendente → em andamento → concluída, com responsável, observações e histórico). Visual SIG-SEFIPS.

- Site: https://chatplantao.web.app (o endereço antigo chat-plantao-tjmg.web.app redireciona para cá)
- Firebase: projeto `chat-plantao-tjmg` (conta sefips.folhas), faturamento "Pagamento nuvem", dados em `southamerica-east1`.

## Acesso e cargos
- Login Google. Todo novo usuário entra como **servidor pendente**; a **gerência** aprova na aba Gerência.
- Cargos: **servidor** (atua nas filas do Painel da Secretaria, cria ou encaminha demandas para Assessoria e visualiza o painel da Assessoria em modo somente leitura), **assessor** (atua no Painel da Assessoria apenas nas regionais atribuídas pela gerência, sem concluir tarefas — devolvendo para a Secretaria na mesma regional), **subgerência** (também classifica os "Sem regional" e designa/reatribui tarefas), **gerência** (tudo + usuários, regiões dos assessores e cadastro de Assuntos).
- Na aba Gerência defina a **etiqueta de identificação** (ex.: `Servidor Plantonista`, `Assessor - Dr. Fulano - Região I` — exibida no chat, demandas e modais de designação) e o **marcador do Gmail** de cada pessoa (nome exato do marcador que já existe na caixa; vazio = nome da pessoa).
- `gabriel.souza.biagini@tjmg.jus.br` e `paula.cottini@tjmg.jus.br` (marcador "Paula Cottini") já entram como gerência aprovada (lista em `firestore.rules` e `PRE_APPROVED` em `public/app.js` — altere nos dois).

## Abas (barra do topo)
Visão geral (todas as demandas de Secretaria e Assessoria por painel, status, regional, responsável, assunto e origem, com modo Lista/Cards e distribuição automática equitativa) · Secretaria (filas por regional com **Sem regional / Triagem** no topo e busca integrada por comarca/regional) · Assessoria (painel dedicado para demandas encaminhadas ou criadas para despacho, com retorno direto para a regional da Secretaria) · Minhas Demandas (atribuídas a você, que você pediu ou despachadas por você) · Chat (conversas) · Gerência.

## Pedidos por e-mail
1. O Apps Script `apps-script/Codigo.gs` roda na caixa vepbh.plantao@tjmg.jus.br e, a cada minuto, envia os e-mails novos da caixa de entrada **e do spam** (anexos até 20 MB) para a Cloud Function `receberEmail`. O que vira pedido sai do spam.
2. E-mails recebidos nos períodos de plantão (`functions/plantao.js`) viram tarefas: 18/12/2026 às 18h até 28/12 às 18h (`.1`) e, em seguida, até 06/01/2027 inclusive (`.2`). Fora deles ficam na fila **Gerência → E-mails fora do período**, sem virar tarefa até a importação. O Apps Script aplica o marcador "Fora do período" e tira da pasta Spam. Até o primeiro período, e-mails com assunto "Teste…" também entram diretamente.
3. A função classifica pelo nome da comarca (`functions/filas.json`) e encaminha para a fila do período em que o e-mail foi recebido. As comarcas são as mesmas nos dois períodos; sem comarca clara → **Sem regional**, para classificação. Servidores também podem corrigir a regional/comarca de uma demanda aberta na Secretaria. Na Gerência, atribua assessores às filas `.1` e `.2` conforme o período. Demandas abertas permanecem na fila em que entraram, e a gerência acompanha ambas.
4. Após atualizar o Apps Script, execute `reprocessarEmailsAntigos` para buscar mensagens sem marcador que ainda estejam na caixa de entrada ou no spam. São processadas até 50 mensagens por execução; se o log pedir, execute novamente. Mensagens dentro do período viram tarefas normalmente; as de fora ficam aguardando análise.
5. Marcadores no Gmail: **No sistema** quando vira card; **Fora do período** enquanto aguarda análise; o marcador da pessoa quando alguém pega no site; **Concluído** quando conclui (função `sincronizarMarcadores`, chamada pelo script a cada minuto).
6. Instalar: logado na caixa do plantão, script.google.com → Novo projeto → cole `Codigo.gs` → Configurações do projeto → Propriedades do script → `SEGREDO` = conteúdo de `apps-script/SEGREDO.local.txt` → execute `instalar` e autorize.
   **Não compartilhe `SEGREDO.local.txt`.**
7. Trocar a senha: `printf 'NOVA' | firebase functions:secrets:set EMAIL_SECRET --data-file=-`, `firebase deploy --only functions` e atualize a propriedade `SEGREDO` no script.

## Cards
- Só quem clicou em **Assumir** vê **Concluir** (as regras exigem o mesmo).
- **Fluxo Secretaria ↔ Assessoria e Assuntos**: a gerência cadastra **Assuntos** padronizados em **Gerência → Assuntos** para organizar o trabalho. O **Assunto** é selecionado ao criar demandas, obrigatório (assim como a **regional**, que quem envia pode escolher ou trocar) ao enviar demandas para a **Assessoria** e pode ser mantido ou alterado no **Retorno da assessoria** para a **Secretaria**, ficando tudo registrado no histórico (com indicação de setor `(Secretaria)` ou `(Assessoria)` no histórico e nas observações). Ao ser devolvida, a demanda volta **designada para quem a enviou** (ou a criou direto na Assessoria), que clica em **Assumir** e conclui; se a pessoa não estiver mais disponível na Secretaria, volta para a fila da regional. Servidores também podem alterar a regional/comarca pelo card enquanto a demanda estiver aberta na Secretaria e não atribuída a outra pessoa. Os painéis **Visão geral**, **Secretaria**, **Assessoria** e **Minhas Demandas** filtram por **Assunto** e contam com botão rápido **Limpar filtros**. E-mails chegam com título padrão **Demanda recebida por e-mail** e o assunto original dentro dos detalhes do e-mail. Criadores de demandas de painel e gerência/subgerência podem editar qualquer campo pelo menu `⋯ → Editar demanda`, e servidores podem marcar/remover urgência em demandas abertas.
- **Designar / Reatribuir** (gerência/subgerência): designa manualmente ou via **designação automática equitativa** (individual ou em lote, com prévia por servidor — exclusiva para o Painel Servidores; assessores não participam da distribuição automática), reatribui ou devolve para a fila. Por padrão, a distribuição prioriza quem recebeu menos demandas no histórico, contando cada demanda uma vez por pessoa e considerando designações anteriores registradas. Nos seletores de designação automática, individual e em lote, também é possível escolher a regra atual: menos tarefas em aberto primeiro, com desempate pelo total de tarefas não canceladas atualmente vinculadas, atribuição menos recente e nome. As regras de regional, origem, participação em chat privado e limite de tarefas em aberto continuam valendo. Na aba **Gerência → Distribuição automática** (acessível também pela subgerência), é possível configurar por usuário quem recebe automaticamente, de quais regionais, qual origem (E-mail/Chat/Painel) e o limite máximo de tarefas em aberto. A tarefa permanece **Pendente** até o responsável designado clicar em **Assumir**.
- **Redistribuir demandas** (só gerência): em **Gerência → Redistribuir demandas**, passa as demandas em aberto de uma pessoa aos demais colaboradores, com os mesmos critérios e regras da distribuição automática e prévia antes de confirmar. Demandas na Assessoria só vão para assessores da mesma regional; o que ninguém puder receber continua com a pessoa. As redistribuídas voltam a **Pendente**.
- **Relatórios e arquivo** (gerência): conta demandas recebidas e concluídas de todos os painéis por período/fila. Demandas arquivadas como **Demandas de teste** são excluídas; as arquivadas como **Demandas finalizadas** continuam nas estatísticas. Demandas arquivadas saem dos painéis ativos e podem ser consultadas/restauradas em **Gerência → Arquivadas**. Em **Gerência → Arquivar em massa** é possível filtrar (busca, status, painel, regional), selecionar todas de uma vez e arquivá-las com um único motivo.
- **Atribuir / Alterar regional** (gerência/subgerência): regional, comarca, regime e, opcionalmente, designação já no mesmo passo. Servidores alteram só regional e comarca, e apenas na Secretaria; depois do envio à Assessoria, só gerência/subgerência. Assessores não trocam a regional. Os botões **Alterar regional** e **Adicionar observação** ficam visíveis no card, fora do menu `⋯`.

## Estrutura
- `public/` — site estático (HTML + CSS do SIG-SEFIPS + `app.js` com Firebase SDK via CDN, sem build).
- `firestore.rules`, `storage.rules` — segurança (só aprovados; conversa individual só para os 2 participantes; mensagens imutáveis; pedido original da solicitação imutável).
- `tests/rules.test.js` — testes das regras; `functions/*.test.js` — classificação e janelas do plantão (`cd functions && node --test`).

## Comandos (precisa de Java: `export PATH="/opt/homebrew/opt/openjdk@21/bin:$PATH"`)
```bash
npm test          # testa as regras nos emuladores
npm run dev       # emuladores + site em http://localhost:5055 (usa dados locais, não produção)
npm run deploy    # publica regras, índices, funções, login Google e site
```
