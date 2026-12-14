/**
 * Chat Plantão — envia os e-mails para o site e mantém os marcadores do Gmail:
 *   "No sistema"      → o e-mail já virou card no site;
 *   "Fora do período" → aguarda análise da gerência antes de virar demanda;
 *   <marcador da pessoa> → quem pegou o pedido no site (definido na aba Gerência; padrão: o nome);
 *   "Concluído"       → o pedido foi concluído no site.
 *
 * Instalação (uma vez, logado na conta @tjmg.jus.br que recebe os pedidos):
 *   1. https://script.google.com → Novo projeto → cole este arquivo inteiro.
 *   2. Configurações do projeto (engrenagem) → Propriedades do script → adicione SEGREDO com o valor
 *      de apps-script/SEGREDO.local.txt (é a senha que as Cloud Functions exigem; não compartilhe).
 *   3. Selecione a função "instalar" e clique em Executar. Autorize o acesso ao Gmail.
 *   Pronto: a cada minuto os e-mails novos são processados e os marcadores atualizados.
 *   Para importar mensagens antigas, execute "reprocessarEmailsAntigos". Para parar: "desinstalar".
 */
const URL_BASE = 'https://southamerica-east1-chat-plantao-tjmg.cloudfunctions.net/';
const MARCADOR_SISTEMA = 'No sistema';
const MARCADOR_REVISAO = 'Fora do período';
const MARCADOR_CONCLUIDO = 'Concluído';
const MAX_ANEXOS = 20 * 1024 * 1024; // por e-mail; o que passar disso fica só no e-mail

function segredo() {
  const s = PropertiesService.getScriptProperties().getProperty('SEGREDO');
  if (!s) throw new Error('Falta a propriedade SEGREDO (Configurações do projeto → Propriedades do script).');
  return s;
}

const rotulos = {};
function rotulo(nome) {
  return rotulos[nome] || (rotulos[nome] = GmailApp.getUserLabelByName(nome) || GmailApp.createLabel(nome));
}

function instalar() {
  segredo(); // falha já aqui se a propriedade não foi definida
  desinstalar();
  const props = PropertiesService.getScriptProperties();
  // Começa a partir de agora. Para importar também as últimas horas, troque Date.now() por Date.now() - horas * 3600000.
  props.setProperty('ULTIMO', String(Date.now()));
  props.setProperty('SYNC_DESDE', '0'); // a primeira sincronização confere os marcadores de todos os pedidos
  rotulo(MARCADOR_SISTEMA);
  rotulo(MARCADOR_REVISAO);
  rotulo(MARCADOR_CONCLUIDO);
  ScriptApp.newTrigger('processarEmails').timeBased().everyMinutes(1).create();
  console.log('Instalado. E-mails novos serão enviados a cada minuto.');
}

function desinstalar() {
  ScriptApp.getProjectTriggers().forEach(t => ScriptApp.deleteTrigger(t));
}

function processarEmails() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return; // a execução anterior ainda está rodando
  try {
    const props = PropertiesService.getScriptProperties();
    const desde = Number(props.getProperty('ULTIMO') || Date.now());
    const eu = Session.getEffectiveUser().getEmail().toLowerCase();
    const msgs = [];
    // caixa de entrada e spam (pedidos às vezes caem no spam)
    GmailApp.search('{in:inbox in:spam} after:' + Math.floor(desde / 1000 - 300), 0, 50)
      .forEach(t => t.getMessages().forEach(m => { if (m.getDate().getTime() > desde) msgs.push(m); }));
    msgs.sort((a, b) => a.getDate() - b.getDate());

    // shortcut: dois e-mails no mesmo segundo em que um falha podem pular o segundo; improvável com envio a cada minuto.
    let ultimo = desde;
    for (const m of msgs) {
      const propria = m.getFrom().toLowerCase().indexOf(eu) !== -1; // respostas enviadas pela própria caixa
      if (!propria && !enviar(m)) break; // para no primeiro erro; tenta de novo no próximo minuto
      ultimo = m.getDate().getTime();
    }
    props.setProperty('ULTIMO', String(ultimo));

    try { sincronizarMarcadores(); } catch (e) { console.error('Falha ao sincronizar marcadores: ' + e); }
  } finally {
    lock.releaseLock();
  }
}

function enviar(m) {
  let total = 0;
  let ficaramFora = 0;
  const anexos = [];
  m.getAttachments({ includeInlineImages: false }).forEach(a => {
    if (total + a.getSize() > MAX_ANEXOS) { ficaramFora++; return; }
    total += a.getSize();
    anexos.push({ nome: a.getName(), tipo: a.getContentType(), base64: Utilities.base64Encode(a.getBytes()) });
  });
  const aviso = ficaramFora ? '\n\n[' + ficaramFora + ' anexo(s) grande(s) demais ficaram só no e-mail]' : '';
  const resp = UrlFetchApp.fetch(URL_BASE + 'receberEmail', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-plantao-secret': segredo() },
    muteHttpExceptions: true,
    payload: JSON.stringify({
      id: m.getId(), de: m.getFrom(), assunto: m.getSubject(),
      corpo: m.getPlainBody() + aviso, data: m.getDate().toISOString(), anexos: anexos
    })
  });
  if (resp.getResponseCode() === 200) {
    const resultado = JSON.parse(resp.getContentText());
    const thread = m.getThread();
    if (resultado.emRevisao || resultado.descartado) {
      if (thread.isInSpam()) thread.moveToInbox();
      thread.addLabel(rotulo(MARCADOR_REVISAO));
    } else if (!resultado.ignorado) { // inclui mensagens que já viraram tarefa
      if (thread.isInSpam()) thread.moveToInbox();
      thread.addLabel(rotulo(MARCADOR_SISTEMA));
      const revisao = GmailApp.getUserLabelByName(MARCADOR_REVISAO);
      if (revisao && thread.getLabels().some(l => l.getName() === MARCADOR_REVISAO)) thread.removeLabel(revisao);
    }
    return true;
  }
  console.error('Falha ao enviar "' + m.getSubject() + '": ' + resp.getResponseCode() + ' ' + resp.getContentText().slice(0, 300));
  return false;
}

function reprocessarEmailsAntigos() {
  const eu = Session.getEffectiveUser().getEmail().toLowerCase();
  const busca = '{in:inbox in:spam} -from:me -label:"No sistema" -label:"Fora do período"';
  const maxPorExecucao = 50;
  let total = 0;
  while (true) {
    const threads = GmailApp.search(busca, 0, 50);
    if (!threads.length) break;
    let enviados = 0;
    for (const thread of threads) {
      for (const m of thread.getMessages()) {
        if (m.getFrom().toLowerCase().indexOf(eu) !== -1) continue;
        if (!enviar(m)) {
          console.error('Reprocessamento interrompido para tentar novamente na próxima execução.');
          console.log(`${total} mensagem(ns) reprocessada(s).`);
          return;
        }
        enviados++;
      }
      if (total + enviados >= maxPorExecucao) break;
    }
    if (!enviados) break;
    total += enviados;
    if (total >= maxPorExecucao) break;
  }
  console.log(`${total} mensagem(ns) reprocessada(s).${total >= maxPorExecucao ? ' Execute novamente para continuar.' : ''}`);
}

/**
 * Pergunta ao site quais pedidos mudaram e acerta os marcadores: põe o da pessoa que pegou,
 * tira o de outras pessoas (pedido passado adiante) e põe/tira "Concluído".
 * shortcut: marcadores ficam na conversa inteira do Gmail; duas mensagens da mesma conversa com responsáveis
 * diferentes ficam com o marcador da última sincronizada.
 */
function sincronizarMarcadores() {
  const props = PropertiesService.getScriptProperties();
  const resp = UrlFetchApp.fetch(URL_BASE + 'sincronizarMarcadores', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-plantao-secret': segredo() },
    muteHttpExceptions: true,
    payload: JSON.stringify({ desde: Number(props.getProperty('SYNC_DESDE') || 0) })
  });
  if (resp.getResponseCode() !== 200) {
    console.error('Falha ao buscar marcadores: ' + resp.getResponseCode() + ' ' + resp.getContentText().slice(0, 300));
    return;
  }
  const r = JSON.parse(resp.getContentText());
  r.itens.forEach(item => {
    let thread;
    try { thread = GmailApp.getMessageById(item.gmailId).getThread(); } catch (e) { return; } // e-mail apagado
    const atuais = thread.getLabels().map(l => l.getName());
    const sistema = GmailApp.getUserLabelByName(MARCADOR_SISTEMA);
    if (!atuais.includes(MARCADOR_SISTEMA)) thread.addLabel(sistema || rotulo(MARCADOR_SISTEMA));
    const revisao = GmailApp.getUserLabelByName(MARCADOR_REVISAO);
    if (revisao && atuais.includes(MARCADOR_REVISAO)) thread.removeLabel(revisao);
    r.marcadores.forEach(nome => {
      if (nome !== item.marcador && atuais.indexOf(nome) !== -1) thread.removeLabel(rotulo(nome));
    });
    if (item.marcador && atuais.indexOf(item.marcador) === -1) thread.addLabel(rotulo(item.marcador));
    const temConcluido = atuais.indexOf(MARCADOR_CONCLUIDO) !== -1;
    if (item.concluido && !temConcluido) thread.addLabel(rotulo(MARCADOR_CONCLUIDO));
    if (!item.concluido && temConcluido) thread.removeLabel(rotulo(MARCADOR_CONCLUIDO));
  });
  // volta 2 min para não perder pedidos alterados enquanto a consulta rodava
  props.setProperty('SYNC_DESDE', String(r.agora - 120000));
}
