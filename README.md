# Chat Plantão

Chat do plantão (geral + conversas individuais) com envio de arquivos e **cards de solicitação** em processos
(pendente → em andamento → concluída, com responsável, observações e histórico). Visual SIG-SEFIPS.

- Site: https://chatplantao.web.app (o endereço antigo chat-plantao-tjmg.web.app redireciona para cá)
- Firebase: projeto `chat-plantao-tjmg` (conta sefips.folhas), faturamento "Pagamento nuvem", dados em `southamerica-east1`.

## Acesso e cargos
- Login Google. Todo novo usuário entra como **servidor pendente**; a **gerência** aprova na aba Gerência.
- Cargos: **servidor** (pega e conclui pedidos), **subgerência** (também classifica os "Sem regional"), **gerência** (tudo + usuários).
- Na aba Gerência defina o **marcador do Gmail** de cada pessoa (nome exato do marcador que já existe na caixa; vazio = nome da pessoa).
- `gabriel.souza.biagini@tjmg.jus.br` e `paula.cottini@tjmg.jus.br` (marcador "Paula Cottini") já entram como gerência aprovada (lista em `firestore.rules` e `PRE_APPROVED` em `public/app.js` — altere nos dois).

## Abas (barra do topo)
Regionais (16 filas: x.1 e x.2 de cada núcleo, com a lista de comarcas) · Sem regional · Meus (Pendentes / Concluídos) · Pesquisa (comarca → regional) · Chat (conversas e tarefas) · Gerência.

## Pedidos por e-mail
1. O Apps Script `apps-script/Codigo.gs` roda na caixa vepbh.plantao@tjmg.jus.br e, a cada minuto, envia os e-mails novos da caixa de entrada **e do spam** (anexos até 20 MB) para a Cloud Function `receberEmail`. O que vira pedido sai do spam.
2. Só entram e-mails recebidos nas janelas do plantão (`functions/plantao.js`): 18/12 18h–20/12 23h59, 23/12 18h–27/12 23h59, 30/12 18h–03/01 23h59. Fora delas a função ignora (a caixa já responde sozinha). Até o primeiro plantão, e-mails com assunto "Teste…" também entram.
3. A função classifica pelo nome da comarca (`functions/filas.json`) e cria o card na regional; sem comarca clara → **Sem regional**, e gerência/subgerência classifica.
   Para dividir as comarcas entre x.1 e x.2, mova os nomes em `functions/filas.json` e rode o deploy (o site recebe uma cópia).
4. Marcadores no Gmail: **No sistema** quando vira card; o marcador da pessoa quando alguém pega no site; **Concluído** quando conclui (função `sincronizarMarcadores`, chamada pelo script a cada minuto).
5. Instalar: logado na caixa do plantão, script.google.com → Novo projeto → cole `Codigo.gs` → Configurações do projeto → Propriedades do script → `SEGREDO` = conteúdo de `apps-script/SEGREDO.local.txt` → execute `instalar` e autorize.
   **Não compartilhe `SEGREDO.local.txt`.**
6. Trocar a senha: `printf 'NOVA' | firebase functions:secrets:set EMAIL_SECRET --data-file=-`, `firebase deploy --only functions` e atualize a propriedade `SEGREDO` no script.

## Cards
- Só quem clicou em **Assumir** vê **Concluir** (as regras exigem o mesmo).
- **Atribuir regional** (gerência/subgerência): regional, comarca e regime → o pedido vai para a regional.
- **Abrir no SEEU**: abre a capa do processo já na vara `TJMG - <comarca> - EXECUÇÃO PENAL - REGIME …`. Sem regime definido, pergunta (aberto, fechado/semiaberto ou "não sei" → fechado) e guarda a escolha. Sem comarca, abre só a capa.
  Tokens das varas: `seeu/varas-tjmg.json` → `python3 seeu/gerar.py` gera `public/seeu.json` (ver `seeu/README.md`). Entre Rios de Minas e Coromandel não estão na tabela (abre só a capa); Caldas só tem fechado/semiaberto.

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
