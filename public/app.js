import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut, connectAuthEmulator
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, collection, query, where,
  orderBy, limitToLast, onSnapshot, writeBatch, serverTimestamp, Timestamp, arrayUnion
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js';
import {
  getStorage, connectStorageEmulator, ref as storageRef, uploadBytesResumable, getBlob
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-storage.js';

const firebaseConfig = {
  apiKey: 'AIzaSyDji_q6DKGowr9lxfj1_OsSOES3vP2Pclk',
  authDomain: 'chat-plantao-tjmg.firebaseapp.com',
  projectId: 'chat-plantao-tjmg',
  storageBucket: 'chat-plantao-tjmg.firebasestorage.app',
  messagingSenderId: '676211804269',
  appId: '1:676211804269:web:b5b0430fd55c8699e51764'
};

// Gerência pré-aprovada: e-mail → marcador no Gmail (mantenha os e-mails iguais a isBootstrap() em firestore.rules).
const PRE_APPROVED = { 'gabriel.souza.biagini@tjmg.jus.br': '', 'paula.cottini@tjmg.jus.br': 'Paula Cottini' };
const MAX_FILE = 25 * 1024 * 1024;

// Núcleos e varas plantonistas da escala SEEU 2026/2027 (ids iguais a functions/nucleos.js e firestore.rules).
const NUCLEOS = {
  I: ['Bom Despacho - 2ª Vara Cível, Criminal e de Execuções Penais', 'Divinópolis - Vara de Execuções Penais e de Precatórias Criminais'],
  II: ['Andradas - 2ª Vara Cível, Criminal e de Execuções Penais', 'Boa Esperança - 1ª Vara Cível, Criminal e de Execuções Penais'],
  III: ['Timóteo - Vara Criminal e da Infância e da Juventude', 'Três Corações - 2ª Vara Criminal e de Execuções Penais'],
  IV: ['São João Nepomuceno - 2ª Vara Cível, Criminal e de Execuções Penais', 'Ubá - Vara Criminal e de Precatórias Criminais'],
  V: ['Araguari - 2ª Vara Criminal e de Execuções Penais', 'Araxá - 1ª Vara Criminal e de Execuções Penais'],
  VI: ['São Francisco - 2ª Vara Cível, Criminal e de Execuções Penais', 'Unaí - Vara de Execuções Penais, Precatórias Criminais e de Violência Doméstica e Familiar contra a Mulher'],
  VII: ['Governador Valadares - Vara de Execuções Criminais', 'Guanhães - 1ª Vara Cível, Criminal e de Execuções Penais'],
  VIII: ['Ribeirão das Neves - Vara de Execuções Criminais', 'Sabará - Vara Criminal']
};
const ESCALA = [['18/12', '28/12'], ['28/12', '08/01']]; // período de cada uma das duas varas acima
// Cada núcleo tem duas filas (regionais x.1 e x.2); ids iguais a validFila() em firestore.rules.
const FILA_IDS = Object.keys(NUCLEOS).flatMap(n => [`${n}.1`, `${n}.2`]);
// Comarcas de cada fila: cópia de functions/filas.json publicada no deploy.
const COMARCAS = await fetch('filas.json').then(r => r.json()).catch(() => ({}));
// Comarca → token _tj das varas do SEEU (a = regime aberto, f = fechado/semiaberto); gerado por seeu/gerar.py.
const SEEU = await fetch('seeu.json').then(r => r.json()).catch(() => ({}));
const numero = id => `${Object.keys(NUCLEOS).indexOf(id.split('.')[0]) + 1}.${id.split('.')[1]}`;
const filaNome = id => (id === 'triagem' ? 'Sem classificação' : FILA_IDS.includes(id) ? `Regional ${numero(id)}` : `Regional ${id || '?'}`);
function varaPlantonista(id) {
  const vara = NUCLEOS[String(id).split('.')[0]];
  if (!vara) return '';
  const i = new Date() < new Date('2026-12-28T00:00:00-03:00') ? 0 : 1;
  return `${vara[i]} (${ESCALA[i][0]} a ${ESCALA[i][1]})`;
}
const ROLES = { servidor: 'Servidor', subgerencia: 'Subgerência', gerencia: 'Gerência' };
const roleNome = r => ROLES[r] || 'Servidor';
const classifica = () => ['gerencia', 'subgerencia'].includes(state.me?.role);
const normSeeu = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
const REGIMES = { aberto: 'Regime aberto', fechado: 'Fechado / semiaberto' };
// Abre a capa do processo no SEEU já trocando para a vara da comarca/regime (sem vara conhecida, só a capa).
function seeuUrl(processo, comarca, regime) {
  const vara = SEEU[normSeeu(comarca)];
  const tj = vara && (regime === 'aberto' ? vara.a || vara.f : vara.f || vara.a);
  const p = new URLSearchParams();
  if (tj) p.set('mainFrame', `/seeu/usuario/areaAtuacao.do?_tj=${tj}`);
  p.set('userMainFrame', `/seeu/visualizacaoProcesso.do?actionType=visualizar&numeroUnico=${String(processo).replace(/\D/g, '')}`);
  return `https://seeu.pje.jus.br/seeu/?${p}`;
}
// Comarcas oferecidas ao classificar: as da regional ou, enquanto a x.2 estiver vazia, as do núcleo inteiro.
const comarcasDaFila = id => (COMARCAS[id]?.length ? COMARCAS[id]
  : [...(COMARCAS[`${id.split('.')[0]}.1`] || []), ...(COMARCAS[`${id.split('.')[0]}.2`] || [])]);
const semAcento = v => String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const storage = getStorage(app);

if (['localhost', '127.0.0.1'].includes(location.hostname)) {
  connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', 8080);
  connectStorageEmulator(storage, '127.0.0.1', 9199);
}

const state = {
  uid: null,
  me: null,
  users: new Map(),
  chats: new Map(),
  tasks: new Map(),
  messages: [],
  tab: 'regionais',
  view: 'thread',
  fila: null,
  filaDone: false,
  busca: '',
  chatId: 'geral',
  taskFilter: 'abertas',
  adminFilter: 'pendente',
  query: '',
  taskQuery: '',
  dialogTask: null,
  noteMode: null,
  unsubMessages: null,
  booted: false
};

const $ = (selector, root = document) => root.querySelector(selector);
const esc = value => String(value ?? '')
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#039;');

function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return `${parts[0][0]}${parts.length > 1 ? parts.at(-1)[0] : ''}`.toUpperCase();
}

function toDate(ts) { return ts?.toDate ? ts.toDate() : (ts instanceof Date ? ts : null); }
function fmt(ts) {
  const d = toDate(ts);
  if (!d) return '';
  const time = d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' })} ${time}`;
}
const fmtFull = ts => toDate(ts)?.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }) || '';
function fmtSize(bytes) {
  return bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}
function snapData(snap) { return { id: snap.id, ...snap.data({ serverTimestamps: 'estimate' }) }; }

function toast(text, ms = 2400) {
  const el = $('#toast');
  el.textContent = text;
  el.hidden = false;
  clearTimeout(toast.timer);
  if (ms) toast.timer = setTimeout(() => { el.hidden = true; }, ms);
}
function fail(error, what) {
  console.error(what, error);
  toast(`Não foi possível ${what}. ${error?.code === 'permission-denied' ? 'Sem permissão.' : 'Tente novamente.'}`, 5000);
}

/* ---------- Conversas ---------- */

function directId(otherUid) { return [state.uid, otherUid].sort().join('_'); }
function otherUid(chatId) { return chatId.split('_').find(id => id !== state.uid); }
function chatTitle(chatId) {
  if (chatId === 'geral') return 'Geral do plantão';
  return state.users.get(otherUid(chatId))?.name || 'Usuário';
}
function chatMembers(chatId) { return chatId === 'geral' ? [] : chatId.split('_'); }

function isUnread(chatId) {
  const chat = state.chats.get(chatId);
  if (!chat?.lastAt || chat.lastAuthorId === state.uid) return false;
  const read = toDate(state.me?.lastRead?.[chatId]);
  return !read || toDate(chat.lastAt) > read;
}

function chatList() {
  const ids = new Set(['geral', ...state.chats.keys()]);
  if (state.chatId) ids.add(state.chatId);
  const q = state.query.trim().toLocaleLowerCase('pt-BR');
  return [...ids]
    .filter(id => !q || chatTitle(id).toLocaleLowerCase('pt-BR').includes(q))
    .sort((a, b) => (a === 'geral' ? -1 : b === 'geral' ? 1 : (toDate(state.chats.get(b)?.lastAt) || 0) - (toDate(state.chats.get(a)?.lastAt) || 0)));
}

function avatar(chatId) {
  if (chatId === 'geral') return '<span class="avatar group" aria-hidden="true"><span class="material-icons-outlined">groups</span></span>';
  const user = state.users.get(otherUid(chatId));
  return `<span class="avatar" aria-hidden="true">${esc(initials(user?.name))}</span>`;
}

async function sendMessage(chatId, payload, batch = writeBatch(db)) {
  const preview = payload.kind === 'file' ? `📎 ${payload.file.name}` : payload.text;
  batch.set(doc(collection(db, 'chats', chatId, 'messages')), {
    authorId: state.uid, authorName: state.me.name, createdAt: serverTimestamp(), text: '', ...payload
  });
  batch.set(doc(db, 'chats', chatId), {
    type: chatId === 'geral' ? 'geral' : 'direct',
    ...(chatId === 'geral' ? {} : { members: chatMembers(chatId) }),
    lastAt: serverTimestamp(), lastText: String(preview).slice(0, 140),
    lastAuthorId: state.uid, lastAuthorName: state.me.name
  }, { merge: true });
  await batch.commit();
}

const marked = new Map();
function markRead(chatId) {
  const lastAt = toDate(state.chats.get(chatId)?.lastAt)?.getTime();
  if (!isUnread(chatId) || document.hidden || marked.get(chatId) === lastAt) return;
  marked.set(chatId, lastAt);
  updateDoc(doc(db, 'users', state.uid), { [`lastRead.${chatId}`]: serverTimestamp() }).catch(e => console.warn(e));
}

function openChat(chatId) {
  state.tab = 'chats';
  state.view = 'thread';
  if (state.chatId !== chatId || !state.unsubMessages) {
    state.chatId = chatId;
    state.messages = [];
    state.unsubMessages?.();
    state.unsubMessages = onSnapshot(
      query(collection(db, 'chats', chatId, 'messages'), orderBy('createdAt'), limitToLast(300)),
      snap => {
        state.messages = snap.docs.map(snapData);
        if (state.tab === 'chats' && state.view === 'thread') renderMain();
        markRead(chatId);
      },
      e => fail(e, 'carregar as mensagens')
    );
  }
  renderAll();
  markRead(chatId);
}

/* ---------- Solicitações (tasks) ---------- */

const STATUS = {
  pendente: { label: 'Pendente', icon: 'schedule' },
  andamento: { label: 'Em andamento', icon: 'autorenew' },
  concluida: { label: 'Concluída', icon: 'task_alt' },
  cancelada: { label: 'Cancelada', icon: 'block' }
};
const ACTION_VERB = {
  criou: 'abriu', assumir: 'assumiu', concluir: 'concluiu', reabrir: 'reabriu', cancelar: 'cancelou', nota: 'comentou',
  recebido: 'recebido', mover: 'atribuiu a', regime: 'informou o regime:'
};

const chatTasks = () => [...state.tasks.values()].filter(t => t.origem !== 'email');
const emailTasks = () => [...state.tasks.values()].filter(t => t.origem === 'email');
function filaList(fila, done = false) {
  return emailTasks().filter(t => (done ? !isOpen(t) : isOpen(t)) && (fila === 'meus' ? t.assigneeId === state.uid : t.nucleo === fila));
}

function notify(title, body, tag) {
  if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag });
}

const isOpen = t => t.status === 'pendente' || t.status === 'andamento';
const forMe = t => isOpen(t) && (t.assigneeId === state.uid || (!t.assigneeId && t.requesterId !== state.uid));

async function createTask(form) {
  const chatId = state.chatId;
  const data = Object.fromEntries(new FormData(form));
  const assignee = data.assignee ? state.users.get(data.assignee) : null;
  const tipo = data.tipo.trim();
  const processo = data.processo.trim();
  const batch = writeBatch(db);
  const taskRef = doc(collection(db, 'tasks'));
  batch.set(taskRef, {
    chatId, members: chatMembers(chatId), processo, tipo,
    descricao: data.descricao.trim(), prioridade: data.prioridade,
    requesterId: state.uid, requesterName: state.me.name,
    assigneeId: assignee ? data.assignee : null, assigneeName: assignee?.name || null,
    status: 'pendente', notes: [],
    history: [{ uid: state.uid, name: state.me.name, action: 'criou', at: Timestamp.now() }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  await sendMessage(chatId, { kind: 'task', taskId: taskRef.id, text: `Solicitação: ${tipo} · Proc. ${processo}` }, batch);
}

async function taskAction(taskId, action, note = '', nucleo = null) {
  const task = state.tasks.get(taskId);
  if (!task) return;
  const at = Timestamp.now();
  const entry = { uid: state.uid, name: state.me.name, action, at, ...(note ? { note } : {}), ...(nucleo ? { para: nucleo } : {}) };
  const update = { history: arrayUnion(entry), updatedAt: serverTimestamp(), ...(nucleo ? { nucleo } : {}) };
  if (note) update.notes = arrayUnion({ uid: state.uid, name: state.me.name, text: note, at });
  if (action === 'assumir') {
    update.assigneeId = state.uid;
    update.assigneeName = state.me.name;
  }
  if (action === 'assumir') update.status = 'andamento';
  if (action === 'concluir') update.status = 'concluida';
  if (action === 'reabrir') update.status = 'pendente';
  if (action === 'cancelar') update.status = 'cancelada';

  const batch = writeBatch(db);
  batch.update(doc(db, 'tasks', taskId), update);
  const text = `${state.me.name} ${ACTION_VERB[action]} “${task.tipo}” · Proc. ${task.processo}${note ? ` — ${note}` : ''}`;
  try {
    // Pedido de e-mail não tem conversa: só atualiza o card.
    if (task.chatId) await sendMessage(task.chatId, { kind: 'system', taskId, action, text: text.slice(0, 4000) }, batch);
    else await batch.commit();
  } catch (e) { fail(e, 'atualizar o pedido'); }
}

function stepper(status) {
  const steps = ['pendente', 'andamento', 'concluida'];
  const current = steps.indexOf(status);
  return `<ol class="task-steps" aria-label="Andamento">${steps.map((step, i) => `
    <li class="${status === 'cancelada' ? '' : i < current ? 'done' : i === current ? 'current' : ''}">
      <span class="dot">${i < current || (i === current && status === 'concluida') ? '<span class="material-icons-outlined">check</span>' : i + 1}</span>
      <span>${STATUS[step].label}</span></li>`).join('')}</ol>`;
}

function seeuMarkup(task) {
  const vara = SEEU[normSeeu(task.comarca)];
  const link = (regime, label, extra = '') => `<a href="${esc(seeuUrl(task.processo, task.comarca, regime))}" target="_blank" rel="noopener" ${extra}>${label}</a>`;
  if (!vara || task.regime) {
    const title = vara ? `Troca a vara do SEEU para ${task.comarca} · ${REGIMES[task.regime]} e abre o processo` : 'Abre a capa do processo no SEEU (sem trocar a vara)';
    return link(task.regime, '<span class="material-icons-outlined">open_in_new</span>Abrir no SEEU', `class="btn-seeu" title="${esc(title)}"`);
  }
  const opcao = (regime, label, salva) => link(regime, label, `data-action="seeu-regime" data-task-id="${esc(task.id)}" data-regime="${salva || ''}"`);
  return `<details class="seeu-menu"><summary class="btn-seeu" title="Troca a vara do SEEU para a vara deste processo"><span class="material-icons-outlined">open_in_new</span>Abrir no SEEU<span class="material-icons-outlined">expand_more</span></summary>
    <div class="seeu-pop"><span>Regime do processo em ${esc(task.comarca)}:</span>
      ${opcao('aberto', 'Aberto', 'aberto')}${opcao('fechado', 'Fechado / semiaberto', 'fechado')}${opcao('fechado', 'Não sei (abre no fechado)')}</div></details>`;
}

function taskCard(task, { showChat = false } = {}) {
  if (!task) return '<div class="task-card loading">Carregando solicitação…</div>';
  const s = STATUS[task.status] || STATUS.pendente;
  const mineReq = task.requesterId === state.uid;
  const actions = [];
  if (task.status === 'pendente') actions.push(['assumir', 'front_hand', 'Assumir', 'btn-primary']);
  // Só quem assumiu conclui (firestore.rules exige o mesmo).
  if (task.status === 'andamento' && task.assigneeId === state.uid) actions.push(['concluir', 'task_alt', task.origem === 'email' ? 'Concluir' : 'Marcar como feito', 'btn-success']);
  actions.push(['nota', 'add_comment', 'Observação', 'btn-secondary']);
  if (!isOpen(task)) actions.push(['reabrir', 'replay', 'Reabrir', 'btn-secondary']);
  if (isOpen(task) && mineReq) actions.push(['cancelar', 'block', 'Cancelar', 'btn-danger-soft']);
  const email = task.origem === 'email';
  const mail = task.email || {};
  const notes = task.notes || [];
  const history = task.history || [];
  return `
    <article class="task-card st-${esc(task.status)}" id="task-${esc(task.id)}">
      <header class="task-head">
        <span class="task-icon material-icons-outlined">assignment</span>
        <span class="task-heading">
          <span class="task-kicker">${email ? `Pedido por e-mail <span class="nucleo-tag">${esc(filaNome(task.nucleo))}</span>${task.comarca ? `<span class="comarca-tag">${esc(task.comarca)}</span>` : ''}${task.regime ? `<span class="regime-tag">${REGIMES[task.regime] || ''}</span>` : ''}` : 'Solicitação'}${task.prioridade === 'urgente' ? ' <span class="urgent-tag">Urgente</span>' : ''}</span>
          <strong>${esc(task.tipo)}</strong>
        </span>
        <span class="status-pill st-${esc(task.status)}"><span class="material-icons-outlined">${s.icon}</span>${s.label}</span>
      </header>
      ${task.processo ? `<div class="proc-row"><button type="button" class="task-proc" data-action="copy" data-copy="${esc(task.processo)}" title="Copiar número do processo">
        <span class="material-icons-outlined">content_copy</span>${esc(task.processo)}
      </button>${seeuMarkup(task)}</div>` : ''}
      ${task.descricao ? `<p class="task-desc">${esc(task.descricao)}</p>` : ''}
      ${email ? `
        <div class="email-from"><span class="material-icons-outlined">mail</span><span>${esc(mail.de)}</span><time>${esc(fmt(mail.recebidoEm))}</time></div>
        ${task.nucleo !== 'triagem' ? '' : `<p class="task-hint"><span class="material-icons-outlined">help</span>${task.candidatos?.length
          ? `Mais de uma comarca citada: ${esc(task.candidatos.join(', '))}.` : 'Comarca não identificada.'} A gerência ou subgerência classifica na regional certa.</p>`}
        <details class="email-body"><summary>${esc((mail.corpo || '(sem texto)').replace(/\s+/g, ' ').slice(0, 220))}…</summary><pre>${esc(mail.corpo)}</pre></details>
        ${(mail.anexos || []).map(f => `<button type="button" class="file-chip" data-action="open-file" data-path="${esc(f.path)}" data-name="${esc(f.name)}" data-type="${esc(f.contentType)}">
          <span class="material-icons-outlined">${f.contentType === 'application/pdf' ? 'picture_as_pdf' : 'attach_file'}</span>
          <span><strong>${esc(f.name)}</strong><small>${fmtSize(f.size)}</small></span><span class="material-icons-outlined">open_in_new</span></button>`).join('')}` : ''}
      ${stepper(task.status)}
      <dl class="task-meta">
        <div><dt>${email ? 'Remetente' : 'Solicitante'}</dt><dd>${esc(task.requesterName)}</dd></div>
        ${email ? `<div><dt>E-mail</dt><dd>${esc((mail.de || '').match(/<(.+)>/)?.[1] || mail.de || '')}</dd></div>
        <div><dt>Recebido em</dt><dd>${esc(fmtFull(mail.recebidoEm || task.createdAt))}</dd></div>` : ''}
        <div><dt>Responsável</dt><dd>${esc(task.assigneeName || (email ? 'Ninguém ainda' : 'Qualquer pessoa'))}</dd></div>
        <div><dt>Atualizada</dt><dd>${esc(fmt(task.updatedAt || task.createdAt))}</dd></div>
      </dl>
      ${notes.length ? `<ul class="task-notes">${notes.map(n => `<li><strong>${esc(n.name)}</strong> <time>${esc(fmt(n.at))}</time><p>${esc(n.text)}</p></li>`).join('')}</ul>` : ''}
      <details class="task-history"><summary>Histórico (${history.length})</summary>
        <ul>${history.map(h => `<li><time>${esc(fmt(h.at))}</time> ${esc(h.name)} ${esc(ACTION_VERB[h.action] || h.action)}${h.para ? ` ${esc(filaNome(h.para))}` : ''}${h.comarca ? ` · ${esc(h.comarca)}` : ''}${h.action === 'regime' ? ` ${esc(h.note || '')}` : ''}</li>`).join('')}</ul>
      </details>
      <footer class="task-actions">
        ${actions.map(([act, icon, label, cls]) => `<button type="button" class="${cls}" data-action="task" data-act="${act}" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">${icon}</span>${label}</button>`).join('')}
        ${email && classifica() ? `<button type="button" class="btn-secondary btn-classify" data-action="classificar" data-task-id="${esc(task.id)}">
          <span class="material-icons-outlined">place</span>${task.nucleo === 'triagem' ? 'Atribuir regional' : 'Mudar regional'}</button>` : ''}
        ${showChat ? `<button type="button" class="btn-link" data-action="goto-task" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">forum</span>${esc(chatTitle(task.chatId))}</button>` : ''}
      </footer>
    </article>`;
}

/* ---------- Arquivos ---------- */

const blobCache = new Map();
async function fileBlob(path) {
  if (!blobCache.has(path)) blobCache.set(path, getBlob(storageRef(storage, path)).catch(e => { blobCache.delete(path); throw e; }));
  return blobCache.get(path);
}

async function uploadFiles(files) {
  const chatId = state.chatId;
  for (const file of files) {
    if (file.size >= MAX_FILE) { toast(`“${file.name}” passa de 25 MB.`, 4000); continue; }
    const safe = file.name.replace(/[^\w.\- ]+/g, '_').slice(-120) || 'arquivo';
    const path = `chats/${chatId}/${Date.now()}_${safe}`;
    try {
      const task = uploadBytesResumable(storageRef(storage, path), file, { contentType: file.type || 'application/octet-stream' });
      task.on('state_changed', s => toast(`Enviando ${file.name}… ${Math.round((s.bytesTransferred / s.totalBytes) * 100)}%`, 0));
      await task;
      await sendMessage(chatId, { kind: 'file', file: { name: file.name, path, contentType: file.type || '', size: file.size } });
      toast('Arquivo enviado');
    } catch (e) { fail(e, `enviar “${file.name}”`); }
  }
}

// Só estes tipos abrem no navegador; o resto (SVG, HTML…) baixa, para não rodar script na origem do app.
const VIEWABLE = ['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'];

async function openFile(path, name, type) {
  const viewable = VIEWABLE.includes(type);
  const win = viewable ? window.open('', '_blank') : null; // aberto já no clique para não ser bloqueado
  try {
    const blob = await fileBlob(path);
    const url = URL.createObjectURL(viewable ? new Blob([blob], { type }) : blob);
    if (win) { win.location = url; return; }
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    a.click();
  } catch (e) { win?.close(); fail(e, 'abrir o arquivo'); }
}

function hydrateImages(root) {
  root.querySelectorAll('img[data-path]:not([src])').forEach(async img => {
    try { img.src = URL.createObjectURL(await fileBlob(img.dataset.path)); } catch { img.alt = 'Imagem indisponível'; }
  });
}

/* ---------- Render ---------- */

function messageMarkup(m) {
  if (m.kind === 'system') {
    return `<button type="button" class="system-note" data-action="focus-task" data-task-id="${esc(m.taskId)}">
      <span class="material-icons-outlined">${m.action === 'concluir' ? 'task_alt' : 'info'}</span>${esc(m.text)} <time>${esc(fmt(m.createdAt))}</time></button>`;
  }
  const mine = m.authorId === state.uid;
  const head = `<div class="message-author">${esc(state.users.get(m.authorId)?.name || m.authorName)}</div>`;
  const foot = `<footer class="message-footer"><span>${esc(fmt(m.createdAt))}</span></footer>`;
  if (m.kind === 'task') {
    return `<div class="message task-message ${mine ? 'mine-task' : ''}">${head}${taskCard(state.tasks.get(m.taskId))}${foot}</div>`;
  }
  let body = `<div class="message-text">${esc(m.text)}</div>`;
  if (m.kind === 'file' && m.file) {
    const f = m.file;
    const isImg = VIEWABLE.includes(f.contentType) && f.contentType !== 'application/pdf';
    body = `${isImg ? `<button type="button" class="file-thumb" data-action="open-file" data-path="${esc(f.path)}" data-name="${esc(f.name)}" data-type="${esc(f.contentType)}"><img data-path="${esc(f.path)}" alt="${esc(f.name)}"></button>` : ''}
      <button type="button" class="file-chip" data-action="open-file" data-path="${esc(f.path)}" data-name="${esc(f.name)}" data-type="${esc(f.contentType)}">
        <span class="material-icons-outlined">${f.contentType === 'application/pdf' ? 'picture_as_pdf' : isImg ? 'image' : 'description'}</span>
        <span><strong>${esc(f.name)}</strong><small>${fmtSize(f.size)}</small></span>
        <span class="material-icons-outlined">open_in_new</span>
      </button>`;
  }
  return `<article class="message ${mine ? 'mine' : ''}">${head}${body}${foot}</article>`;
}

function threadMarkup() {
  const chatId = state.chatId;
  const sub = chatId === 'geral' ? 'Todos os participantes aprovados' : 'Conversa individual';
  const openTasks = [...state.tasks.values()].filter(t => t.chatId === chatId && isOpen(t)).length;
  return `
    <header class="thread-header">
      ${avatar(chatId)}
      <span class="thread-title"><strong>${esc(chatTitle(chatId))}</strong><small>${sub}${openTasks ? ` · ${openTasks} solicitação(ões) em aberto` : ''}</small></span>
      <button type="button" class="btn-primary" data-action="new-task"><span class="material-icons-outlined">post_add</span><span>Nova solicitação</span></button>
    </header>
    <div class="messages">${state.messages.length ? state.messages.map(messageMarkup).join('')
      : '<div class="empty-list"><div><span class="material-icons-outlined">waving_hand</span><strong>Comece a conversa</strong><p>Envie uma mensagem, um arquivo ou uma solicitação.</p></div></div>'}</div>
    <form id="message-form" class="composer-shell">
      <div class="composer">
        <button type="button" class="composer-tool" data-action="attach" aria-label="Anexar arquivo" title="Anexar arquivo (PDF, imagem, documento)"><span class="material-icons-outlined">attach_file</span></button>
        <button type="button" class="composer-tool" data-action="new-task" aria-label="Nova solicitação" title="Nova solicitação em processo"><span class="material-icons-outlined">post_add</span></button>
        <textarea class="message-input" rows="1" maxlength="4000" placeholder="Escreva uma mensagem…" aria-label="Mensagem"></textarea>
        <button class="send-button" type="submit" aria-label="Enviar mensagem" title="Enviar" disabled><span class="material-icons-outlined">arrow_upward</span></button>
      </div>
      <input type="file" id="file-input" multiple hidden>
      <div class="composer-meta">
        <span class="composer-hint"><span class="material-icons-outlined">keyboard_return</span> Enter envia · Shift + Enter quebra a linha · arraste ou cole arquivos</span>
        <span class="char-count">0 / 4000</span>
      </div>
    </form>`;
}

function newConversationMarkup() {
  const people = [...state.users.values()].filter(u => u.status === 'aprovado' && u.id !== state.uid)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  return `
    <div class="new-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">add_comment</span></span>
        <div><span class="section-label">Conversa individual</span><h2>Nova conversa</h2><p>Escolha um participante aprovado.</p></div>
      </header>
      <div class="user-grid">${people.map(u => `
        <button type="button" class="user-card" data-action="start-dm" data-uid="${esc(u.id)}">
          <span class="avatar">${esc(initials(u.name))}</span>
          <span><strong>${esc(u.name)}</strong><small>${roleNome(u.role)}</small></span>
        </button>`).join('') || '<div class="empty-list"><div><span class="material-icons-outlined">person_search</span><strong>Ninguém aprovado ainda</strong><p>A gerência aprova novos acessos na aba Gerência.</p></div></div>'}
      </div>
    </div>`;
}

const TASK_FILTERS = {
  abertas: { label: 'Em aberto', icon: 'pending_actions', fn: isOpen },
  paramim: { label: 'Para mim', icon: 'inbox', fn: forMe },
  minhas: { label: 'Que eu pedi', icon: 'outbox', fn: t => t.requesterId === state.uid },
  concluidas: { label: 'Concluídas', icon: 'task_alt', fn: t => t.status === 'concluida' },
  todas: { label: 'Todas', icon: 'list_alt', fn: () => true }
};

function tasksMarkup() {
  const f = TASK_FILTERS[state.taskFilter];
  const q = state.taskQuery.trim().toLocaleLowerCase('pt-BR');
  const list = chatTasks().filter(f.fn)
    .filter(t => !q || `${t.processo} ${t.tipo} ${t.descricao} ${t.requesterName} ${t.assigneeName}`.toLocaleLowerCase('pt-BR').includes(q))
    .sort((a, b) => (b.prioridade === 'urgente' && isOpen(b)) - (a.prioridade === 'urgente' && isOpen(a))
      || (toDate(b.updatedAt) || 0) - (toDate(a.updatedAt) || 0));
  return `
    <div class="new-view tasks-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">${f.icon}</span></span>
        <div><span class="section-label">Acompanhamento</span><h2>Tarefas · ${f.label}</h2><p>${list.length} solicitação(ões). Urgentes em aberto aparecem primeiro.</p></div>
      </header>
      <label class="search-control task-search"><span class="material-icons-outlined">search</span>
        <input id="task-search" type="search" placeholder="Buscar por processo, tipo ou pessoa" value="${esc(state.taskQuery)}" autocomplete="off"></label>
      <div class="task-grid">${list.map(t => taskCard(t, { showChat: true })).join('')
        || '<div class="empty-list"><div><span class="material-icons-outlined">inventory_2</span><strong>Nada por aqui</strong><p>Crie solicitações pelo botão “Nova solicitação” numa conversa.</p></div></div>'}</div>
    </div>`;
}

function filasMarkup(k) {
  const q = state.taskQuery.trim().toLocaleLowerCase('pt-BR');
  const open = filaList(k);
  const done = filaList(k, true);
  const recebido = t => toDate(t.email?.recebidoEm || t.createdAt) || 0;
  const list = (state.filaDone ? done : open)
    .filter(t => !q || `${t.processo} ${t.tipo} ${t.comarca} ${t.requesterName} ${t.assigneeName} ${t.email?.corpo}`.toLocaleLowerCase('pt-BR').includes(q))
    .sort(state.filaDone ? (a, b) => (toDate(b.updatedAt) || 0) - (toDate(a.updatedAt) || 0)
      : (a, b) => (a.status === 'pendente' ? 0 : 1) - (b.status === 'pendente' ? 0 : 1) || recebido(a) - recebido(b));
  const comarcas = COMARCAS[k] || [];
  const sub = k === 'meus' ? 'Pedidos que você pegou. Ao concluir, dá para deixar uma observação.'
    : k === 'triagem' ? 'E-mails sem comarca identificada. A gerência ou a subgerência classifica cada um na regional certa.'
    : `Núcleo ${k.split('.')[0]} · Vara plantonista: ${varaPlantonista(k)}`;
  return `
    <div class="new-view tasks-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">${k === 'meus' ? 'assignment_ind' : k === 'triagem' ? 'help_center' : 'inbox'}</span></span>
        <div><span class="section-label">${k === 'meus' ? 'Meus' : k === 'triagem' ? 'Fila de pedidos' : 'Regional'}</span><h2>${k === 'meus' ? (state.filaDone ? 'Pedidos que concluí' : 'Meus pedidos pendentes') : k === 'triagem' ? 'Sem regional' : esc(filaNome(k))}</h2><p>${esc(sub)}</p></div>
      </header>
      ${FILA_IDS.includes(k) ? `<details class="comarca-list" open><summary>Comarcas desta regional (${comarcas.length})</summary>
        <p>${comarcas.length ? comarcas.map(esc).join(' · ') : 'Nenhuma comarca definida ainda.'}</p></details>` : ''}
      <div class="fila-toolbar">
        <div class="chat-tabs fila-toggle">
          <button type="button" class="${state.filaDone ? '' : 'active'}" data-action="fila-done" data-done="0">${k === 'meus' ? 'Pendentes' : 'Abertos'} (${open.length})</button>
          <button type="button" class="${state.filaDone ? 'active' : ''}" data-action="fila-done" data-done="1">Concluídos (${done.length})</button>
        </div>
        <label class="search-control task-search"><span class="material-icons-outlined">search</span>
          <input id="task-search" type="search" placeholder="Buscar por processo, comarca, remetente ou texto" value="${esc(state.taskQuery)}" autocomplete="off"></label>
      </div>
      <div class="task-grid">${list.map(t => taskCard(t)).join('')
        || `<div class="empty-list"><div><span class="material-icons-outlined">inbox</span><strong>${state.filaDone ? 'Nada concluído ainda' : 'Fila vazia'}</strong><p>Pedidos novos chegam por e-mail automaticamente.</p></div></div>`}</div>
    </div>`;
}

// Regional por número ("5", "5.1", "regional 5"), romano ("V", "V.1", "núcleo V") ou comarca, sem acento.
function buscarRegional(texto) {
  const q = semAcento(texto).replace(/\s+/g, ' ');
  if (!q) return { regionais: [], comarcas: [] };
  const regionais = FILA_IDS.filter(id => {
    const [rom, s] = id.split('.');
    const num = numero(id).split('.')[0];
    const chaves = [num, rom, `${num}.${s}`, `${rom}.${s}`, `regional ${num}`, `regional ${num}.${s}`, `nucleo ${rom}`, `nucleo ${num}`].map(semAcento);
    return chaves.includes(q) || (q.length >= 3 && `regional ${num}.${s}`.startsWith(q));
  });
  const comarcas = q.length < 2 ? [] : Object.entries(COMARCAS)
    .flatMap(([id, lista]) => lista.filter(c => semAcento(c).includes(q)).map(c => ({ comarca: c, id })))
    .sort((a, b) => Number(semAcento(b.comarca).startsWith(q)) - Number(semAcento(a.comarca).startsWith(q)) || a.comarca.localeCompare(b.comarca, 'pt-BR'))
    .slice(0, 60);
  return { regionais, comarcas };
}

function pesquisaMarkup() {
  const { regionais, comarcas } = buscarRegional(state.busca);
  const item = (id, titulo, detalhe) => `<button type="button" class="member-row search-hit" data-action="fila" data-fila="${id}">
    <span class="avatar group"><span class="roman">${numero(id)}</span></span>
    <span class="admin-who"><strong>${titulo}</strong><small>${detalhe}</small></span>
    <span class="material-icons-outlined">chevron_right</span></button>`;
  const vazio = state.busca.trim() && !regionais.length && !comarcas.length;
  return `
    <div class="new-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">travel_explore</span></span>
        <div><span class="section-label">Pesquisa</span><h2>Em qual regional está?</h2><p>Digite o nome da comarca ou a regional (ex.: 5.1, V ou núcleo V).</p></div>
      </header>
      <label class="search-control task-search"><span class="material-icons-outlined">search</span>
        <input id="busca-regional" type="search" placeholder="Comarca ou regional" value="${esc(state.busca)}" autocomplete="off"></label>
      <div class="member-list">
        ${regionais.map(id => item(id, esc(filaNome(id)), `Núcleo ${id.split('.')[0]} · ${(COMARCAS[id] || []).length} comarca(s)`)).join('')}
        ${comarcas.map(r => item(r.id, esc(r.comarca), `${esc(filaNome(r.id))} · Núcleo ${r.id.split('.')[0]}`)).join('')}
        ${vazio ? '<div class="empty-list"><div><span class="material-icons-outlined">search_off</span><strong>Nada encontrado</strong></div></div>' : ''}
      </div>
    </div>`;
}

function adminMarkup() {
  const list = [...state.users.values()].filter(u => u.status === state.adminFilter)
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const titles = { pendente: 'Aguardando aprovação', aprovado: 'Usuários aprovados', recusado: 'Acessos recusados' };
  return `
    <div class="new-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">admin_panel_settings</span></span>
        <div><span class="section-label">Gerência</span><h2>${titles[state.adminFilter]}</h2><p>Novos acessos entram pelo login Google. Escolha o cargo e o marcador do Gmail (igual ao marcador que já existe na caixa do plantão) de cada pessoa.</p></div>
      </header>
      <div class="member-list">${list.map(u => {
        const self = u.id === state.uid;
        const btn = (status, icon, label, cls = 'btn-secondary') =>
          `<button type="button" class="${cls}" data-action="set-user" data-uid="${esc(u.id)}" data-status="${status}" ${self ? 'disabled' : ''}><span class="material-icons-outlined">${icon}</span>${label}</button>`;
        return `<div class="member-row admin-row">
          <span class="avatar">${esc(initials(u.name))}</span>
          <span class="admin-who"><strong>${esc(u.name)}${self ? ' (você)' : ''}</strong><small>${esc(u.email)}</small></span>
          <select class="admin-nucleo" data-change="user-role" data-uid="${esc(u.id)}" aria-label="Cargo de ${esc(u.name)}" ${self ? 'disabled' : ''}>
            ${Object.entries(ROLES).map(([r, nome]) => `<option value="${r}" ${r === (u.role || 'servidor') ? 'selected' : ''}>${nome}</option>`).join('')}
          </select>
          <label class="admin-marcador" title="Marcador desta pessoa no Gmail do plantão"><span class="material-icons-outlined">label</span>
            <input data-change="marcador" data-uid="${esc(u.id)}" maxlength="60" value="${esc(u.marcador || '')}" placeholder="${esc(u.name)}" aria-label="Marcador no Gmail de ${esc(u.name)}"></label>
          <span class="admin-actions">
            ${u.status !== 'aprovado' ? btn('aprovado', 'how_to_reg', 'Aprovar', 'btn-primary') : ''}
            ${u.status !== 'recusado' ? btn('recusado', 'person_off', u.status === 'aprovado' ? 'Bloquear' : 'Recusar', 'btn-danger-soft') : ''}
          </span></div>`;
      }).join('') || '<div class="empty-list"><div><span class="material-icons-outlined">done_all</span><strong>Nenhum usuário nesta lista</strong></div></div>'}</div>
    </div>`;
}

function sideItem({ action, attrs, icon, iconClass = '', title, preview, meta = '', badge = 0, active = false, unread = false }) {
  return `<button type="button" class="conversation-item ${unread ? 'unread' : ''} ${active ? 'active' : ''}" data-action="${action}" ${attrs}>
    <span class="avatar ${iconClass}" aria-hidden="true">${icon}</span>
    <span class="conversation-copy"><span class="conversation-name">${title}</span><span class="conversation-preview">${preview}</span></span>
    <span class="conversation-meta"><span class="conversation-time">${meta}</span>${badge ? `<span class="unread-badge">${badge > 99 ? '99+' : badge}</span>` : ''}</span>
  </button>`;
}

function renderSidebar() {
  const list = $('#conversation-list');
  const chat = ['chats', 'tasks'].includes(state.tab);
  $('.search-control').hidden = state.tab !== 'chats';
  $('#sidebar-tabs').hidden = !chat;
  $('#new-conv-btn').hidden = !chat;
  $('.chat-layout').classList.toggle('solo', ['triagem', 'meus', 'pesquisa'].includes(state.tab));
  const [titulo, sub] = { regionais: ['Regionais', 'Escolha a regional'], admin: ['Gerência', 'Controle de usuários'] }[state.tab] || ['Mensagens', 'Plantão judicial'];
  $('#sidebar-title').textContent = titulo;
  $('#sidebar-sub').textContent = sub;
  document.querySelectorAll('#topnav [data-tab], #sidebar-tabs [data-tab]').forEach(b => {
    const on = b.dataset.tab === state.tab || (b.closest('#topnav') && b.dataset.tab === 'chats' && chat);
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });

  if (state.tab === 'regionais') {
    const keys = FILA_IDS;
    list.innerHTML = keys.map(k => {
      const open = filaList(k);
      const pend = open.filter(t => t.status === 'pendente').length;
      return sideItem({
        action: 'fila', attrs: `data-fila="${k}"`, active: state.fila === k,
        icon: k === 'meus' ? '<span class="material-icons-outlined">assignment_ind</span>'
          : k === 'triagem' ? '<span class="material-icons-outlined">help_center</span>' : `<span class="roman">${numero(k)}</span>`,
        iconClass: k === 'triagem' ? 'supervision' : k === 'meus' ? '' : 'group',
        title: k === 'meus' ? 'Meus pedidos' : k === 'triagem' ? 'Sem classificação' : `${esc(filaNome(k))}<span class="kind-tag">Núcleo ${k.split('.')[0]}</span>`,
        preview: k === 'meus' ? `${open.length} em andamento com você` : `${pend} na fila · ${open.length - pend} em andamento`,
        badge: k === 'meus' ? open.length : pend, unread: k === 'triagem' && classifica() && pend > 0
      });
    }).join('');
    return;
  }
  if (state.tab === 'tasks') {
    const all = chatTasks();
    list.innerHTML = Object.entries(TASK_FILTERS).map(([key, f]) => sideItem({
      action: 'task-filter', attrs: `data-filter="${key}"`, icon: `<span class="material-icons-outlined">${f.icon}</span>`,
      iconClass: 'supervision', title: esc(f.label), preview: `${all.filter(f.fn).length} solicitação(ões)`,
      badge: key === 'paramim' ? all.filter(forMe).length : 0, active: state.taskFilter === key
    })).join('');
    return;
  }
  if (state.tab === 'admin') {
    const labels = { pendente: ['Aguardando aprovação', 'hourglass_top'], aprovado: ['Aprovados', 'verified_user'], recusado: ['Recusados', 'person_off'] };
    list.innerHTML = Object.entries(labels).map(([key, [label, icon]]) => {
      const n = [...state.users.values()].filter(u => u.status === key).length;
      return sideItem({ action: 'admin-filter', attrs: `data-filter="${key}"`, icon: `<span class="material-icons-outlined">${icon}</span>`,
        iconClass: 'group', title: label, preview: `${n} usuário(s)`, badge: key === 'pendente' ? n : 0, active: state.adminFilter === key });
    }).join('');
    return;
  }
  list.innerHTML = chatList().map(id => {
    const chat = state.chats.get(id);
    const prefix = chat?.lastAuthorId === state.uid ? 'Você' : chat?.lastAuthorName?.split(' ')[0];
    return sideItem({
      action: 'open-chat', attrs: `data-chat-id="${esc(id)}"`,
      icon: id === 'geral' ? '<span class="material-icons-outlined">groups</span>' : esc(initials(state.users.get(otherUid(id))?.name)),
      iconClass: id === 'geral' ? 'group' : '', title: `${esc(chatTitle(id))}${id === 'geral' ? '<span class="kind-tag">Geral</span>' : ''}`,
      preview: chat?.lastText ? `${esc(prefix)}: ${esc(chat.lastText)}` : 'Sem mensagens', meta: esc(fmt(chat?.lastAt)),
      badge: isUnread(id) ? 1 : 0, unread: isUnread(id), active: state.view === 'thread' && state.chatId === id
    });
  }).join('') || '<div class="empty-list"><div><span class="material-icons-outlined">search_off</span><strong>Nenhum resultado</strong></div></div>';
}

function renderMain() {
  const main = $('#chat-main');
  const keep = main.querySelector('.message-input');
  const draft = keep?.value || '';
  const hadFocus = document.activeElement === keep;
  const scroller = main.querySelector('.messages');
  const nearBottom = !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  const prevScroll = scroller?.scrollTop;

  if (state.tab === 'regionais') main.innerHTML = filasMarkup(state.fila);
  else if (state.tab === 'triagem' || state.tab === 'meus') main.innerHTML = filasMarkup(state.tab);
  else if (state.tab === 'pesquisa') main.innerHTML = pesquisaMarkup();
  else if (state.tab === 'tasks') main.innerHTML = tasksMarkup();
  else if (state.tab === 'admin') main.innerHTML = adminMarkup();
  else if (state.view === 'new') main.innerHTML = newConversationMarkup();
  else main.innerHTML = threadMarkup();

  const input = main.querySelector('.message-input');
  if (input) {
    input.value = draft;
    updateComposer(input);
    if (hadFocus) input.focus();
  }
  const list = main.querySelector('.messages');
  if (list) list.scrollTop = nearBottom ? list.scrollHeight : prevScroll;
  hydrateImages(main);
}

function renderStats() {
  const unread = chatList().filter(isUnread).length;
  $('#stat-unread').textContent = unread;
  const triagem = filaList('triagem').filter(t => t.status === 'pendente').length;
  const meus = filaList('meus').length;
  $('#stat-open').textContent = classifica() ? triagem : meus;
  $('#stat-open-label').textContent = classifica() ? 'sem classificação' : 'com você';
  $('#stat-open-btn').dataset.tab = classifica() ? 'triagem' : 'meus';
  const badge = (id, n) => { const b = $(id); b.hidden = !n; b.textContent = n > 99 ? '99+' : n; };
  badge('#badge-triagem', triagem);
  badge('#badge-meus', filaList('meus').length);
  badge('#badge-chat', unread);
  $('#tab-admin').hidden = state.me?.role !== 'gerencia';
  const pending = [...state.users.values()].filter(u => u.status === 'pendente').length;
  badge('#badge-admin', pending);
  const total = unread + (classifica() ? triagem : 0) + (state.me?.role === 'gerencia' ? pending : 0);
  document.title = total ? `(${total}) Chat Plantão` : 'Chat Plantão';
}

function renderAll() {
  if (!state.booted) return;
  renderStats();
  renderSidebar();
  renderMain();
  if (state.tab === 'chats' && state.view === 'thread') markRead(state.chatId);
}

function updateComposer(textarea) {
  const form = textarea.closest('form');
  textarea.style.height = 'auto';
  textarea.style.height = `${Math.min(textarea.scrollHeight, 112)}px`;
  $('.send-button', form).disabled = !textarea.value.trim();
  $('.char-count', form).textContent = `${textarea.value.length} / 4000`;
}

/* ---------- Telas de acesso ---------- */

function gate(html) {
  $('#gate').hidden = false;
  $('#chat-app').hidden = true;
  $('#gate-card').innerHTML = html;
}

const LOGIN_HTML = `
  <span class="brand-mark"><span class="material-icons-outlined">forum</span></span>
  <span class="section-label">Acesso restrito</span>
  <h1>Chat do Plantão</h1>
  <p>Comunicação da equipe e acompanhamento de solicitações nos processos.</p>
  <button type="button" class="btn-primary btn-google" data-action="login">
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
    Entrar com Google
  </button>
  <span class="empty-note"><span class="material-icons-outlined">verified_user</span> Novos acessos precisam ser aprovados pela gerência</span>`;

function boot() {
  if (state.booted) return;
  state.booted = true;
  $('#gate').hidden = true;
  $('#chat-app').hidden = false;

  onSnapshot(collection(db, 'users'), snap => {
    state.users = new Map(snap.docs.map(d => [d.id, snapData(d)]));
    renderAll();
  }, e => fail(e, 'carregar os usuários'));

  let firstChats = true;
  const onChats = snap => {
    snap.docChanges().forEach(change => {
      const chat = snapData(change.doc);
      if (change.type === 'removed') state.chats.delete(chat.id);
      else state.chats.set(chat.id, chat);
      const fresh = !firstChats && change.type !== 'removed' && chat.lastAuthorId && chat.lastAuthorId !== state.uid;
      if (fresh && (document.hidden || state.chatId !== chat.id) && 'Notification' in window && Notification.permission === 'granted') {
        new Notification(chat.lastAuthorName || 'Nova mensagem', { body: chat.lastText, tag: chat.id });
      }
    });
    renderAll();
  };
  onSnapshot(query(collection(db, 'chats'), where('members', 'array-contains', state.uid)), s => { onChats(s); firstChats = false; }, e => fail(e, 'carregar conversas'));
  onSnapshot(doc(db, 'chats', 'geral'), snap => {
    if (snap.exists()) {
      const chat = snapData(snap);
      const prev = state.chats.get('geral');
      state.chats.set('geral', chat);
      if (prev && toDate(prev.lastAt)?.getTime() !== toDate(chat.lastAt)?.getTime() && chat.lastAuthorId !== state.uid
        && (document.hidden || state.chatId !== 'geral') && 'Notification' in window && Notification.permission === 'granted') {
        new Notification(`${chat.lastAuthorName} · Geral`, { body: chat.lastText, tag: 'geral' });
      }
    }
    renderAll();
  }, e => fail(e, 'carregar o chat geral'));

  // shortcut: carrega todas as solicitações visíveis, sem paginação; paginar se passar de alguns milhares.
  const onTasks = snap => {
    snap.docChanges().forEach(c => c.type === 'removed' ? state.tasks.delete(c.doc.id) : state.tasks.set(c.doc.id, snapData(c.doc)));
    renderAll();
  };
  onSnapshot(query(collection(db, 'tasks'), where('chatId', '==', 'geral')), onTasks, e => fail(e, 'carregar solicitações'));
  onSnapshot(query(collection(db, 'tasks'), where('members', 'array-contains', state.uid)), onTasks, e => fail(e, 'carregar solicitações'));
  let firstEmail = true;
  onSnapshot(query(collection(db, 'tasks'), where('origem', '==', 'email')), snap => {
    if (!firstEmail) {
      snap.docChanges().filter(c => c.type === 'added').map(c => snapData(c.doc)).forEach(t => {
        if ((t.nucleo === 'triagem' && classifica()) || (state.tab === 'regionais' && t.nucleo === state.fila)) {
          notify(`Novo pedido · ${filaNome(t.nucleo)}`, t.tipo, t.id);
        }
      });
    }
    firstEmail = false;
    onTasks(snap);
  }, e => fail(e, 'carregar as filas'));

  state.fila = FILA_IDS[0];
  $('#topnav').hidden = false;
  openChat('geral');
  state.tab = classifica() ? 'triagem' : 'meus';
  renderAll();
}

onAuthStateChanged(auth, async user => {
  // Troca de conta: recarrega para não deixar listeners do usuário anterior ativos.
  if (state.uid && state.uid !== user?.uid) { location.reload(); return; }
  if (!user) {
    $('#user-pill').hidden = true;
    $('#logout-btn').hidden = true;
    gate(LOGIN_HTML);
    return;
  }
  state.uid = user.uid;
  $('#logout-btn').hidden = false;
  const userRef = doc(db, 'users', user.uid);
  try {
    const snap = await getDoc(userRef);
    if (!snap.exists()) {
      const boss = Object.hasOwn(PRE_APPROVED, user.email) && user.emailVerified;
      await setDoc(userRef, {
        name: user.displayName || user.email, email: user.email, photo: user.photoURL || '',
        role: boss ? 'gerencia' : 'servidor', status: boss ? 'aprovado' : 'pendente', createdAt: serverTimestamp(),
        ...(boss && PRE_APPROVED[user.email] ? { marcador: PRE_APPROVED[user.email] } : {})
      });
    }
  } catch (e) {
    gate(`<span class="brand-mark"><span class="material-icons-outlined">error</span></span><h1>Erro no cadastro</h1><p>${esc(e.message)}</p>`);
    return;
  }
  onSnapshot(userRef, snap => {
    state.me = snapData(snap);
    const pill = $('#user-pill');
    pill.hidden = false;
    pill.innerHTML = `<span class="material-icons-outlined">${state.me.role === 'servidor' ? 'person' : 'admin_panel_settings'}</span> ${esc(state.me.name.split(' ')[0])} · ${roleNome(state.me.role)}`;
    if (state.me.status === 'aprovado') { boot(); renderAll(); return; }
    if (state.booted) { location.reload(); return; }
    gate(state.me.status === 'recusado'
      ? `<span class="brand-mark"><span class="material-icons-outlined">block</span></span><h1>Acesso não autorizado</h1><p>A gerência não liberou o acesso para <strong>${esc(state.me.email)}</strong>.</p>`
      : `<span class="brand-mark"><span class="material-icons-outlined">hourglass_top</span></span><span class="section-label">Cadastro recebido</span><h1>Aguardando aprovação</h1><p>Seu acesso (<strong>${esc(state.me.email)}</strong>) foi registrado. Assim que a gerência aprovar, o sistema abre automaticamente nesta tela.</p>`);
  }, e => fail(e, 'carregar seu perfil'));
});

/* ---------- Eventos ---------- */

function openNoteDialog(taskId, mode) {
  const task = state.tasks.get(taskId);
  state.dialogTask = taskId;
  state.noteMode = mode;
  const conclude = mode === 'concluir';
  $('#note-icon').textContent = conclude ? 'task_alt' : 'sticky_note_2';
  $('#note-title').textContent = conclude ? 'Marcar como feito' : 'Adicionar observação';
  $('#note-sub').textContent = `${task.tipo} · Proc. ${task.processo}`;
  $('#note-field-label').textContent = conclude ? 'Observação (opcional) — ex.: juntado em fls. 120' : 'Observação';
  $('#note-form').text.required = !conclude;
  $('#note-form').text.value = '';
  $('#note-submit').innerHTML = conclude ? '<span class="material-icons-outlined">task_alt</span> Confirmar conclusão' : '<span class="material-icons-outlined">save</span> Salvar observação';
  $('#note-dialog').showModal();
}

function fillComarcas(fila, selected) {
  $('#classify-comarca').innerHTML = '<option value="" disabled selected>Escolha a comarca…</option>'
    + comarcasDaFila(fila).map(c => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

function openClassifyDialog(taskId) {
  const task = state.tasks.get(taskId);
  if (!task) return;
  state.dialogTask = taskId;
  const form = $('#classify-form');
  form.reset();
  const atual = FILA_IDS.includes(task.nucleo) ? task.nucleo : '';
  $('#classify-sub').textContent = `${task.tipo}${task.processo ? ` · Proc. ${task.processo}` : ''}`;
  $('#classify-fila').innerHTML = `<option value="" disabled ${atual ? '' : 'selected'}>Escolha a regional…</option>`
    + FILA_IDS.map(id => `<option value="${id}" ${id === atual ? 'selected' : ''}>${filaNome(id)} · Núcleo ${id.split('.')[0]}</option>`).join('');
  if (atual) fillComarcas(atual, task.comarca); else $('#classify-comarca').innerHTML = '<option value="" disabled selected>Escolha a regional primeiro</option>';
  form.regime.value = task.regime || '';
  $('#classify-dialog').showModal();
}

async function classificarTask(form) {
  const task = state.tasks.get(state.dialogTask);
  const { fila, comarca, regime } = Object.fromEntries(new FormData(form));
  await updateDoc(doc(db, 'tasks', task.id), {
    nucleo: fila, comarca, regime: regime === 'nao-sei' ? null : regime, updatedAt: serverTimestamp(),
    history: arrayUnion({ uid: state.uid, name: state.me.name, action: 'mover', at: Timestamp.now(), para: fila, comarca })
  });
}

function openTaskDialog() {
  const form = $('#task-form');
  form.reset();
  const select = $('#task-assignee');
  if (state.chatId === 'geral') {
    const people = [...state.users.values()].filter(u => u.status === 'aprovado' && u.id !== state.uid)
      .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    select.innerHTML = '<option value="">Qualquer pessoa do plantão</option>' + people.map(u => `<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('');
  } else {
    const other = state.users.get(otherUid(state.chatId));
    select.innerHTML = `<option value="${esc(otherUid(state.chatId))}">${esc(other?.name || 'Participante')}</option>`;
  }
  $('#task-dialog').showModal();
}

document.addEventListener('click', async event => {
  if ('Notification' in window && Notification.permission === 'default' && state.booted) Notification.requestPermission();
  const t = event.target.closest('[data-action]');
  if (!t) return;
  const { action } = t.dataset;

  if (action === 'toggle-theme') {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('[data-theme-icon]').textContent = dark ? 'light_mode' : 'dark_mode';
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* sem storage */ }
  }
  if (action === 'login') signInWithPopup(auth, new GoogleAuthProvider()).catch(e => e.code !== 'auth/popup-closed-by-user' && fail(e, 'entrar'));
  if (action === 'logout') signOut(auth);
  if (action === 'tab') { state.tab = t.dataset.tab; state.filaDone = false; if (state.tab === 'chats') state.view = 'thread'; renderAll(); }
  if (action === 'open-chat') openChat(t.dataset.chatId);
  if (action === 'new-conversation') { state.tab = 'chats'; state.view = 'new'; renderAll(); }
  if (action === 'start-dm') openChat(directId(t.dataset.uid));
  if (action === 'task-filter') { state.taskFilter = t.dataset.filter; renderAll(); }
  if (action === 'fila') { state.fila = t.dataset.fila; state.filaDone = false; state.tab = 'regionais'; renderAll(); }
  if (action === 'fila-done') { state.filaDone = t.dataset.done === '1'; renderAll(); }
  if (action === 'admin-filter') { state.adminFilter = t.dataset.filter; renderAll(); }
  if (action === 'new-task') openTaskDialog();
  if (action === 'close-dialog') t.closest('dialog').close();
  if (action === 'attach') $('#file-input').click();
  if (action === 'open-file') openFile(t.dataset.path, t.dataset.name, t.dataset.type);
  if (action === 'copy') { navigator.clipboard?.writeText(t.dataset.copy); toast('Número do processo copiado'); }
  if (action === 'set-user') {
    updateDoc(doc(db, 'users', t.dataset.uid), { status: t.dataset.status })
      .then(() => toast('Usuário atualizado')).catch(e => fail(e, 'atualizar o usuário'));
  }
  if (action === 'task') {
    const { act, taskId } = t.dataset;
    if (act === 'nota' || act === 'concluir') openNoteDialog(taskId, act);
    else if (act !== 'cancelar' || confirm('Cancelar esta solicitação?')) taskAction(taskId, act);
  }
  if (action === 'seeu-regime') {
    t.closest('details')?.removeAttribute('open');
    const task = state.tasks.get(t.dataset.taskId);
    if (t.dataset.regime && task && !task.regime) {
      updateDoc(doc(db, 'tasks', task.id), { regime: t.dataset.regime, updatedAt: serverTimestamp(),
        history: arrayUnion({ uid: state.uid, name: state.me.name, action: 'regime', at: Timestamp.now(), note: REGIMES[t.dataset.regime] }) })
        .catch(e => fail(e, 'salvar o regime'));
    }
  }
  if (action === 'classificar') openClassifyDialog(t.dataset.taskId);
  if (action === 'goto-task' || action === 'focus-task') {
    const task = state.tasks.get(t.dataset.taskId);
    if (!task) return;
    if (action === 'goto-task') openChat(task.chatId);
    requestAnimationFrame(() => {
      const card = document.getElementById(`task-${task.id}`);
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card?.classList.add('flash');
      setTimeout(() => card?.classList.remove('flash'), 1600);
    });
  }
});

document.addEventListener('submit', async event => {
  const form = event.target;
  if (form.id === 'message-form') {
    event.preventDefault();
    const input = $('.message-input', form);
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    updateComposer(input);
    sendMessage(state.chatId, { kind: 'text', text }).catch(e => { input.value = text; fail(e, 'enviar a mensagem'); });
  }
  if (form.id === 'task-form') {
    event.preventDefault();
    try { await createTask(form); $('#task-dialog').close(); toast('Solicitação enviada'); } catch (e) { fail(e, 'criar a solicitação'); }
  }
  if (form.id === 'classify-form') {
    event.preventDefault();
    try { await classificarTask(form); $('#classify-dialog').close(); toast('Pedido atribuído à regional'); } catch (e) { fail(e, 'atribuir a regional'); }
  }
  if (form.id === 'note-form') {
    event.preventDefault();
    const note = form.text.value.trim();
    $('#note-dialog').close();
    taskAction(state.dialogTask, state.noteMode, note);
  }
});

document.addEventListener('input', event => {
  if (event.target.matches('.message-input')) updateComposer(event.target);
  if (event.target.id === 'conversation-search') { state.query = event.target.value; renderSidebar(); }
  if (event.target.id === 'task-search' || event.target.id === 'busca-regional') {
    const id = event.target.id;
    if (id === 'busca-regional') state.busca = event.target.value; else state.taskQuery = event.target.value;
    const pos = event.target.selectionStart;
    renderMain();
    const input = document.getElementById(id);
    input.focus();
    input.setSelectionRange(pos, pos);
  }
});

document.addEventListener('keydown', event => {
  if (event.target.matches('.message-input') && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    event.target.form.requestSubmit();
  }
});

document.addEventListener('change', event => {
  const el = event.target;
  if (el.id === 'classify-fila') fillComarcas(el.value);
  if (el.dataset.change === 'user-role') {
    updateDoc(doc(db, 'users', el.dataset.uid), { role: el.value }).then(() => toast('Cargo atualizado')).catch(e => fail(e, 'mudar o cargo'));
  }
  if (el.dataset.change === 'marcador') {
    updateDoc(doc(db, 'users', el.dataset.uid), { marcador: el.value.trim() }).then(() => toast('Marcador salvo')).catch(e => fail(e, 'salvar o marcador'));
  }
  if (event.target.id === 'file-input' && event.target.files.length) {
    uploadFiles([...event.target.files]);
    event.target.value = '';
  }
});

document.addEventListener('paste', event => {
  const files = [...(event.clipboardData?.files || [])];
  if (files.length && state.booted && state.tab === 'chats' && state.view === 'thread') { event.preventDefault(); uploadFiles(files); }
});
document.addEventListener('dragover', event => { if (state.booted) event.preventDefault(); });
document.addEventListener('drop', event => {
  if (!state.booted) return;
  event.preventDefault();
  if (state.tab === 'chats' && state.view === 'thread' && event.dataTransfer.files.length) uploadFiles([...event.dataTransfer.files]);
});
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.booted && state.tab === 'chats') markRead(state.chatId); });

try {
  if (localStorage.getItem('theme') === 'dark') {
    document.documentElement.dataset.theme = 'dark';
    $('[data-theme-icon]').textContent = 'light_mode';
  }
} catch { /* sem storage */ }
