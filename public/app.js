import { initializeApp } from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-app.js';
import {
  getAuth, onAuthStateChanged, signInWithPopup, GoogleAuthProvider, signOut, connectAuthEmulator
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where,
  orderBy, limitToLast, onSnapshot, writeBatch, runTransaction, serverTimestamp, Timestamp, arrayUnion
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-firestore.js';
import {
  getStorage, connectStorageEmulator, ref as storageRef, uploadBytesResumable, getBlob
} from 'https://www.gstatic.com/firebasejs/12.6.0/firebase-storage.js';
import { compareDistributionCandidates, hasReceivedDemand } from './distribution.js';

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
const ESCALA = [
  ['18/12/2026 às 18h', '28/12/2026 às 18h'],
  ['28/12/2026 às 18h', '06/01/2027 (inclusive)']
]; // período de cada uma das duas varas acima
const PERIODOS = [
  [new Date('2026-12-18T18:00:00-03:00'), new Date('2026-12-28T18:00:00-03:00')],
  [new Date('2026-12-28T18:00:00-03:00'), new Date('2027-01-07T00:00:00-03:00')]
];
// Cada núcleo tem duas filas (regionais x.1 e x.2); ids iguais a validFila() em firestore.rules.
const FILA_IDS = Object.keys(NUCLEOS).flatMap(n => [`${n}.1`, `${n}.2`]);
// Comarcas de cada fila: cópia de functions/filas.json publicada no deploy.
const COMARCAS = await fetch('filas.json').then(r => r.json()).catch(() => ({}));
const numero = id => `${Object.keys(NUCLEOS).indexOf(id.split('.')[0]) + 1}.${id.split('.')[1]}`;
const filaNome = id => (id === 'triagem' ? 'Sem classificação' : FILA_IDS.includes(id)
  ? `Regional ${numero(id)} · ${id.endsWith('.1') ? '1º' : '2º'} período`
  : `Regional ${id || '?'}`);
function varaPlantonista(id) {
  const vara = NUCLEOS[String(id).split('.')[0]];
  if (!vara) return '';
  const i = String(id).endsWith('.2') ? 1 : 0;
  return `${vara[i]} (${ESCALA[i][0]} a ${ESCALA[i][1]})`;
}
const ROLES = { servidor: 'Servidor', assessor: 'Assessor', subgerencia: 'Subgerência', gerencia: 'Gerência' };
const roleNome = r => ROLES[r] || 'Servidor';
const classifica = () => ['gerencia', 'subgerencia'].includes(state.me?.role);
const REGIMES = { aberto: 'Regime aberto', fechado: 'Fechado / semiaberto' };
// A lista de comarcas é comum aos dois períodos; o sufixo da fila identifica o período.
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
  pendingEmails: new Map(),
  reviewPeriods: new Map(),
  agrupadores: new Map(),
  messages: [],
  tab: 'regionais',
  view: 'thread',
  fila: null,
  assessorFila: null,
  filaStatus: 'todas',
  overviewStatus: 'todas',
  overviewPainel: 'todos',
  overviewFila: 'todas',
  overviewAssignee: 'todos',
  originFilter: 'todas',
  agrupadorFilter: 'todos',
  onlyUrgent: false,
  onlyRetorno: false,
  overviewFiltersOpen: false,
  meusPainel: 'todos',
  sortBy: 'padrao',
  meusScope: 'atribuidas',
  viewMode: 'lista',
  sidebarCollapsed: false,
  busca: '',
  chatId: 'geral',
  adminFilter: 'pendente',
  adminQuery: '',
  adminRoleFilter: 'todos',
  bulkFilters: { query: '', status: 'todas', painel: 'todos', fila: 'todas' },
  bulkSelected: new Set(),
  bulkRunning: false,
  archiveIds: [],
  query: '',
  taskQuery: '',
  dialogTask: null,
  detailTaskId: null,
  newTaskChatId: null,
  autoAssignScope: null,
  transferMode: null,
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
function periodoDaData(ts) {
  const date = ts instanceof Date ? ts : (typeof ts === 'number' ? new Date(ts) : toDate(ts));
  if (!date) return null;
  const index = PERIODOS.findIndex(([ini, fim]) => date >= ini && date < fim);
  return index < 0 ? null : index + 1;
}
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

const userEtiqueta = uid => String(state.users.get(uid)?.etiqueta || '').trim();
const userTagMarkup = uid => {
  const tag = userEtiqueta(uid);
  return tag ? `<span class="user-tag" title="${esc(tag)}">${esc(tag)}</span>` : '';
};

function chatList() {
  const ids = new Set(['geral', ...state.chats.keys()]);
  if (state.chatId) ids.add(state.chatId);
  const q = state.query.trim().toLocaleLowerCase('pt-BR');
  return [...ids]
    .filter(id => !q || `${chatTitle(id)} ${id === 'geral' ? '' : userEtiqueta(otherUid(id))}`.toLocaleLowerCase('pt-BR').includes(q))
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

function openChat(chatId, { pushHash = true } = {}) {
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
  if (pushHash) syncHash();
  renderAll();
  markRead(chatId);
}

/* ---------- Solicitações (tasks) ---------- */

const STATUS = {
  pendente: { label: 'Sem responsável', icon: 'person_off' },
  aguardando: { label: 'Aguardando andamento', icon: 'hourglass_top' },
  andamento: { label: 'Em andamento', icon: 'autorenew' },
  concluida: { label: 'Concluída', icon: 'task_alt' },
  cancelada: { label: 'Cancelada', icon: 'block' }
};
function taskDisplayStatus(task) {
  if (task?.status === 'pendente') {
    return task.assigneeId
      ? { key: 'aguardando', label: 'Aguardando andamento', icon: 'hourglass_top', cls: 'st-aguardando' }
      : { key: 'sem_resp', label: 'Sem responsável', icon: 'person_off', cls: 'st-pendente' };
  }
  const s = STATUS[task?.status] || STATUS.pendente;
  return { key: task?.status || 'sem_resp', label: s.label, icon: s.icon, cls: `st-${task?.status || 'pendente'}` };
}
const ACTION_VERB = {
  criou: 'abriu', assumir: 'assumiu', concluir: 'concluiu', reabrir: 'reabriu', cancelar: 'cancelou', nota: 'comentou',
  editar: 'editou a demanda', prioridade: 'alterou a prioridade para', assunto: 'definiu o assunto', regional: 'alterou a regional',
  recebido: 'recebido', mover: 'atribuiu a', regime: 'informou o regime:',
  designar: 'designou para', desatribuir: 'devolveu para a fila',
  encaminhar: 'encaminhou para Assessoria', despachar: 'despachou e devolveu para Secretaria'
};

const ORIGENS = {
  email: { label: 'E-mail', icon: 'mail', cls: 'orig-email' },
  chat: { label: 'Chat', icon: 'forum', cls: 'orig-chat' },
  painel: { label: 'Painel', icon: 'assignment_turned_in', cls: 'orig-painel' }
};
function userSectorLabel(uid) {
  if (!uid || uid === 'email' || uid === 'sistema') return '';
  const u = state.users.get(uid);
  if (!u) return '';
  return (u.role || 'servidor') === 'assessor' ? 'Assessoria' : 'Secretaria';
}
function formatHistoryPerson(name, uid) {
  const sec = userSectorLabel(uid);
  return sec ? `${name} (${sec})` : name;
}

const taskOrigem = t => (t.origem === 'email' ? 'email' : t.origem === 'painel' ? 'painel' : (!t.origem || t.origem === 'chat') ? 'chat' : String(t.origem));
const taskNucleo = t => (FILA_IDS.includes(t.nucleo) ? t.nucleo : 'triagem');
const filaPeriodo = fila => {
  const match = /\.([12])$/.exec(String(fila || ''));
  return match ? Number(match[1]) : null;
};
const taskPeriodo = task => filaPeriodo(task.nucleo)
  || ([1, 2].includes(Number(task.periodo)) ? Number(task.periodo) : periodoDaData(task.email?.recebidoEm || task.createdAt));
const taskPainel = t => (t.painel === 'assessores' ? 'assessores' : 'servidores');
const DEFAULT_EMAIL_TITLE = 'Demanda recebida por e-mail';
function taskTitle(t) {
  if (!t) return '';
  if (taskOrigem(t) === 'email') {
    const assunto = String(t.email?.assunto || '').trim();
    const tipo = String(t.tipo || '').trim();
    if (!tipo || tipo === '(sem assunto)' || (assunto && tipo === assunto)) return DEFAULT_EMAIL_TITLE;
  }
  return t.tipo || '';
}
const taskAgrupador = t => String(t?.agrupador || '').trim();
const activeAgrupadores = () => [...state.agrupadores.values()]
  .filter(a => a.ativo !== false && String(a.nome || '').trim())
  .sort((a, b) => a.nome.localeCompare(b.nome, 'pt-BR'));
function allAgrupadorNames() {
  const set = new Set();
  for (const a of state.agrupadores.values()) {
    const n = String(a.nome || '').trim();
    if (n) set.add(n);
  }
  for (const t of state.tasks.values()) {
    const n = taskAgrupador(t);
    if (n) set.add(n);
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'pt-BR'));
}
function matchesAgrupador(t) {
  if (state.agrupadorFilter === 'todos') return true;
  const ag = taskAgrupador(t);
  if (state.agrupadorFilter === '__none__') return !ag;
  return ag === state.agrupadorFilter;
}
function matchesUrgent(t) {
  return !state.onlyUrgent || t.prioridade === 'urgente';
}
function matchesRetorno(t) {
  return !state.onlyRetorno || (taskPainel(t) === 'servidores' && Boolean(lastDespachoInfo(t)));
}
function assuntoChipsBarMarkup(items, { showRetorno = false, showUrgent = true } = {}) {
  const counts = new Map();
  let semAssunto = 0;
  for (const t of items) {
    const ag = taskAgrupador(t);
    if (ag) counts.set(ag, (counts.get(ag) || 0) + 1);
    else semAssunto++;
  }
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'pt-BR'));
  const hasSubjectPills = items.length > 0;
  const afterAssunto = items.filter(matchesAgrupador);
  const retornoCount = showRetorno ? afterAssunto.filter(t => taskPainel(t) === 'servidores' && Boolean(lastDespachoInfo(t))).length : 0;
  const urgentCount = showUrgent ? afterAssunto.filter(matchesRetorno).filter(t => t.prioridade === 'urgente').length : 0;
  const quickPills = [];
  if (showRetorno) {
    quickPills.push(`<button type="button" class="assunto-chip chip-retorno ${state.onlyRetorno ? 'active' : ''}" data-action="toggle-retorno-filter" aria-pressed="${state.onlyRetorno}"><span class="material-icons-outlined">fact_check</span>Retorno da assessoria <b>${retornoCount}</b></button>`);
  }
  if (showUrgent) {
    quickPills.push(`<button type="button" class="assunto-chip chip-urgente ${state.onlyUrgent ? 'active' : ''}" data-action="toggle-urgent-filter" aria-pressed="${state.onlyUrgent}"><span class="material-icons-outlined">priority_high</span>Só urgentes <b>${urgentCount}</b></button>`);
  }
  if (!hasSubjectPills && !quickPills.length) return { html: '', hasSubjectPills: false };
  const subjectHtml = hasSubjectPills
    ? `<button type="button" class="assunto-chip ${state.agrupadorFilter === 'todos' ? 'active' : ''}" data-action="pick-assunto" data-assunto="todos">Todos <b>${items.length}</b></button>`
      + entries.map(([nome, n]) => `<button type="button" class="assunto-chip ${state.agrupadorFilter === nome ? 'active' : ''}" data-action="pick-assunto" data-assunto="${esc(nome)}"><span class="material-icons-outlined">workspaces</span>${esc(nome)} <b>${n}</b></button>`).join('')
      + (semAssunto ? `<button type="button" class="assunto-chip ${state.agrupadorFilter === '__none__' ? 'active' : ''}" data-action="pick-assunto" data-assunto="__none__">Sem assunto <b>${semAssunto}</b></button>` : '')
    : '';
  const sep = hasSubjectPills && quickPills.length ? '<span class="chips-sep" aria-hidden="true"></span>' : '';
  return {
    hasSubjectPills,
    html: `<div class="assunto-chips-bar" aria-label="Filtros rápidos por assunto e destaque">${subjectHtml}${sep}${quickPills.join('')}</div>`
  };
}
function lastDespachoInfo(t) {
  const hist = t?.history || [];
  let lastDesp = -1;
  let lastEnc = -1;
  hist.forEach((h, i) => {
    if (h.action === 'despachar') lastDesp = i;
    if (h.action === 'encaminhar') lastEnc = i;
  });
  return lastDesp > lastEnc ? hist[lastDesp] : null;
}
// Quem recebe a demanda na volta da Assessoria: quem a enviou por último ou, se nasceu lá, quem a criou.
// Retorna null (volta para a fila da regional) se a pessoa não puder atuar na Secretaria.
function returnAssignee(task) {
  const lastSend = [...(task.history || [])].reverse().find(h => h.action === 'encaminhar');
  const uid = task.enviadoPorId || lastSend?.uid || task.requesterId;
  // Demanda antiga, sem enviadoPorId: as regras só deixam o assessor devolver a quem a criou.
  if (!classifica() && uid !== (task.enviadoPorId || task.requesterId)) return null;
  const user = state.users.get(uid);
  if (!user || user.status !== 'aprovado' || user.role === 'assessor') return null;
  if (task.chatId && task.chatId !== 'geral' && !(task.members || []).includes(uid)) return null;
  return user;
}
function origemInfo(t) {
  const o = taskOrigem(t);
  if (o === 'email') return ORIGENS.email;
  if (o === 'painel') return ORIGENS.painel;
  if (o === 'chat') {
    const direct = t.chatId && t.chatId !== 'geral';
    return { ...ORIGENS.chat, label: direct ? 'Chat · Direta' : 'Chat · Geral' };
  }
  return { label: o, icon: 'label', cls: 'orig-other' };
}
const allStoredTasks = () => [...state.tasks.values()];
const allTasks = () => allStoredTasks().filter(t => !t.archivedAt);
const archivedTasks = () => allStoredTasks().filter(t => Boolean(t.archivedAt));
const isOpen = t => t.status === 'pendente' || t.status === 'andamento';
const myOpenTasks = () => allTasks().filter(t => isOpen(t) && t.assigneeId === state.uid);
const visibleFilaIds = () => FILA_IDS;
const filaAll = (fila, painel = 'servidores') => allTasks().filter(t => {
  if (fila === 'meus') {
    if (state.meusScope === 'pedidas') return t.requesterId === state.uid;
    if (state.meusScope === 'despachadas') return (t.history || []).some(h => h.uid === state.uid && h.action === 'despachar');
    return t.assigneeId === state.uid;
  }
  return taskPainel(t) === painel && taskNucleo(t) === fila;
});
function matchesPainelFilter(t, value) {
  if (value === 'todos') return true;
  if (value === 'despachadas') return taskPainel(t) === 'servidores' && Boolean(lastDespachoInfo(t));
  return taskPainel(t) === value;
}
function filaList(fila, done = false, painel = 'servidores') {
  return filaAll(fila, painel).filter(t => (done ? !isOpen(t) : isOpen(t)));
}

function userWorkload(uid) {
  let open = 0;
  let total = 0;
  let lastAt = 0;
  let received = 0;
  for (const t of allStoredTasks()) {
    // O histórico inclui as arquivadas, menos as de teste; a carga atual só conta as ativas.
    if (t.archiveReason !== 'demandas_de_teste' && hasReceivedDemand(t, uid)) received++;
    if (t.archivedAt) continue;
    if (t.assigneeId !== uid || t.status === 'cancelada') continue;
    total++;
    if (isOpen(t)) open++;
    const ts = toDate(t.updatedAt || t.createdAt)?.getTime() || 0;
    if (ts > lastAt) lastAt = ts;
  }
  return { open, total, lastAt, received };
}

function userAssessorRegionais(u) {
  if (!Array.isArray(u?.assessorRegionais)) return [];
  return FILA_IDS.filter(id => u.assessorRegionais.includes(id));
}
const isRestrictedAssessor = () => state.me?.role === 'assessor';
const myAssessorRegionais = () => userAssessorRegionais(state.me);
function canActOnTask(task) {
  if (!task || task.archivedAt) return false;
  if (classifica()) return true;
  if (taskPainel(task) === 'assessores') {
    if (state.me?.role !== 'assessor' || !myAssessorRegionais().includes(taskNucleo(task))) return false;
  } else if (state.me?.role === 'assessor') {
    return false;
  }
  return !task.assigneeId || task.assigneeId === state.uid;
}
function canEditTask(task) {
  if (!task || task.archivedAt || !isOpen(task)) return false;
  if (classifica()) return true;
  if (taskOrigem(task) === 'painel' && task.requesterId === state.uid && (!task.assigneeId || task.assigneeId === state.uid)) return true;
  if (taskOrigem(task) === 'chat' && task.assigneeId === state.uid) return true;
  return false;
}
function canChangeTaskRegion(task) {
  return Boolean(task && !task.archivedAt && isOpen(task) && taskPainel(task) === 'servidores'
    && state.me?.role === 'servidor' && (!task.assigneeId || task.assigneeId === state.uid)
    && (!task.chatId || task.chatId === 'geral' || (task.members || []).includes(state.uid)));
}
const canPostToTaskChat = task => Boolean(task?.chatId) && (task.chatId === 'geral' || (task.members || []).includes(state.uid));
function ensureValidAssessorFila() {
  if (!isRestrictedAssessor()) return;
  const allowed = myAssessorRegionais();
  if (!allowed.includes(state.assessorFila)) state.assessorFila = allowed[0] || null;
  if (state.tab === 'regionais') {
    state.tab = 'assessores';
    syncHash(true);
  }
  if (state.overviewFila !== 'todas' && !allowed.includes(state.overviewFila)) {
    state.overviewFila = 'todas';
  }
}

function userAutoConfig(u) {
  const role = u.role || 'servidor';
  const recebe = role === 'assessor' ? false : (typeof u.autoRecebe === 'boolean' ? u.autoRecebe : role === 'servidor');
  const regionais = Array.isArray(u.autoRegionais) ? u.autoRegionais.filter(r => r === 'triagem' || FILA_IDS.includes(r)) : [];
  const origens = ['todas', 'email', 'chat', 'painel'].includes(u.autoOrigens) ? u.autoOrigens : 'todas';
  const limite = Number.isInteger(u.autoLimite) && u.autoLimite >= 1 ? u.autoLimite : null;
  return { recebe, regionais, origens, limite };
}

function userAutoSummary(u) {
  const cfg = userAutoConfig(u);
  const parts = [cfg.regionais.length ? `Regionais: ${cfg.regionais.map(r => (r === 'triagem' ? 'Sem reg.' : numero(r))).join(', ')}` : 'Todas regionais'];
  if (cfg.origens !== 'todas') parts.push(cfg.origens === 'email' ? 'Só E-mail' : cfg.origens === 'painel' ? 'Só Painel' : 'Só Chat');
  if (cfg.limite) parts.push(`Limite: ${cfg.limite}`);
  return parts.join(' · ');
}

function userMatchesTaskRules(u, task, currentOpen) {
  const isDirect = task?.chatId && task.chatId !== 'geral';
  if (isDirect && !(task.members || []).includes(u.id)) return false;
  const role = u.role || 'servidor';
  if (role === 'assessor') return false;
  if (taskPainel(task) === 'assessores') return false;
  const cfg = userAutoConfig(u);
  if (cfg.limite != null && currentOpen >= cfg.limite) return false;
  if (cfg.origens !== 'todas' && taskOrigem(task) !== cfg.origens) return false;
  if (cfg.regionais.length && !cfg.regionais.includes(taskNucleo(task))) return false;
  return true;
}

// Na redistribuição, o que está na Assessoria só pode ir para outro assessor da mesma regional.
function userMatchesRedistribution(u, task, currentOpen) {
  if (taskPainel(task) !== 'assessores') return userMatchesTaskRules(u, task, currentOpen);
  return eligibleUsersForTask(task).some(e => e.id === u.id);
}

function eligibleUsersForTask(task) {
  const isDirect = task?.chatId && task.chatId !== 'geral';
  const isAssPanel = taskPainel(task) === 'assessores';
  const nucleo = taskNucleo(task);
  return [...state.users.values()]
    .filter(u => {
      if (u.status !== 'aprovado') return false;
      if (isDirect && !(task.members || []).includes(u.id)) return false;
      const role = u.role || 'servidor';
      if (isAssPanel) {
        return role === 'assessor' && nucleo !== 'triagem' && userAssessorRegionais(u).includes(nucleo);
      }
      if (!isDirect && role === 'assessor') return false;
      return true;
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
}

function planEquitableDistribution(tasks, selectedIds, strategy = 'received', matches = userMatchesTaskRules) {
  const allowed = new Set(selectedIds);
  const sim = new Map();
  for (const uid of allowed) {
    const u = state.users.get(uid);
    if (u?.status === 'aprovado') sim.set(uid, { user: u, ...userWorkload(uid), added: 0 });
  }
  const recebido = t => toDate(t.email?.recebidoEm || t.createdAt)?.getTime() || 0;
  const ordered = [...tasks].sort((a, b) =>
    Number(b.prioridade === 'urgente') - Number(a.prioridade === 'urgente') || recebido(a) - recebido(b));
  const assignments = [];
  let skipped = 0;
  ordered.forEach((task, i) => {
    const candidates = [...sim.values()].filter(s => matches(s.user, task, s.open));
    if (!candidates.length) { skipped++; return; }
    candidates.sort((a, b) => compareDistributionCandidates(a, b, strategy));
    const chosen = candidates[0];
    chosen.open++;
    chosen.total++;
    if (!hasReceivedDemand(task, chosen.user.id)) chosen.received++;
    chosen.added++;
    chosen.lastAt = Date.now() + i;
    assignments.push({ task, user: chosen.user });
  });
  return { assignments, sim, skipped };
}

const isAutoAssignee = value => value === '__auto__' || value === '__auto_current__';
const autoAssigneeStrategy = value => value === '__auto_current__' ? 'current' : 'received';

function pickEquitableUser(task, strategy = 'received') {
  const eligible = eligibleUsersForTask(task).filter(u => userAutoConfig(u).recebe);
  if (!eligible.length) return null;
  const { assignments } = planEquitableDistribution([task], eligible.map(u => u.id), strategy);
  return assignments[0]?.user || null;
}

function slaBadge(task) {
  if (!isOpen(task)) return '';
  const d = toDate(task.email?.recebidoEm || task.createdAt);
  if (!d) return '';
  const mins = Math.max(0, Math.floor((Date.now() - d.getTime()) / 60000));
  const label = mins < 1 ? 'agora'
    : mins < 60 ? `há ${mins} min`
    : mins < 1440 ? `há ${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`
    : `há ${Math.floor(mins / 1440)}d ${Math.floor((mins % 1440) / 60)}h`;
  const cls = mins >= 360 ? 'sla-late' : mins >= 120 ? 'sla-warn' : 'sla-ok';
  return `<span class="sla-tag ${cls}" title="Tempo em aberto"><span class="material-icons-outlined">schedule</span>${label}</span>`;
}

function notify(title, body, tag) {
  if ('Notification' in window && Notification.permission === 'granted') new Notification(title, { body, tag });
}

async function createTask(form) {
  const chatId = state.newTaskChatId;
  const data = Object.fromEntries(new FormData(form));
  const isPrivateDm = Boolean(chatId && chatId !== 'geral');
  const rawPainel = data.painel || $('#task-painel')?.value || 'servidores';
  const painel = isPrivateDm ? 'servidores'
    : (isRestrictedAssessor() ? 'assessores' : (rawPainel === 'assessores' ? 'assessores' : 'servidores'));
  const agrupador = (data.agrupador || '').trim();
  if (!agrupador) {
    toast('Selecione um assunto.');
    return false;
  }
  const nucleo = FILA_IDS.includes(data.fila) ? data.fila : 'triagem';
  if (painel === 'assessores' && nucleo === 'triagem') {
    toast('Escolha a regional para enviar à assessoria.');
    return false;
  }
  const comarca = nucleo === 'triagem' ? '' : (data.comarca || '').trim();
  const isChat = Boolean(chatId);
  const origem = isChat ? 'chat' : 'painel';
  const members = isChat ? chatMembers(chatId) : [];
  const isAuto = isAutoAssignee(data.assignee);
  const assignee = isAuto
    ? pickEquitableUser({ origem, painel, chatId: chatId || null, members, nucleo }, autoAssigneeStrategy(data.assignee))
    : (data.assignee ? state.users.get(data.assignee) : null);
  const tipo = agrupador;
  const processo = data.processo.trim();
  const payload = {
    origem, painel, chatId: chatId || null, members, nucleo, periodo: filaPeriodo(nucleo) || periodoDaData(Date.now()), comarca, processo, tipo, agrupador,
    descricao: data.descricao.trim(), prioridade: data.prioridade,
    requesterId: state.uid, requesterName: state.me.name,
    assigneeId: assignee ? assignee.id : null, assigneeName: assignee?.name || null,
    status: 'pendente', notes: [],
    history: [
      { uid: state.uid, name: state.me.name, action: 'criou', at: Timestamp.now() },
      ...(assignee ? [{
        uid: state.uid, name: state.me.name, action: 'designar', at: Timestamp.now(),
        destinatario: assignee.name, destinatarioId: assignee.id,
        ...(isAuto ? { auto: true } : {})
      }] : [])
    ],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  const taskRef = doc(collection(db, 'tasks'));
  if (isChat) {
    const batch = writeBatch(db);
    batch.set(taskRef, payload);
    await sendMessage(chatId, { kind: 'task', taskId: taskRef.id, text: `Solicitação: ${tipo} · Proc. ${processo}` }, batch);
  } else {
    await setDoc(taskRef, payload);
  }
  return painel === 'assessores' ? 'Demanda enviada ao painel da Assessoria' : 'Demanda criada no painel da Secretaria';
}

async function taskAction(taskId, action, note = '', nucleo = null) {
  const task = state.tasks.get(taskId);
  if (!task || task.archivedAt) return;
  if (action === 'assumir' && !taskAgrupador(task)) {
    openAssuntoDialog(taskId, 'assumir');
    return;
  }
  const at = Timestamp.now();
  const entry = { uid: state.uid, name: state.me.name, action, at, ...(note ? { note } : {}), ...(nucleo ? { para: nucleo } : {}) };
  const update = {
    history: arrayUnion(entry), updatedAt: serverTimestamp(),
    ...(nucleo ? { nucleo, periodo: filaPeriodo(nucleo) || taskPeriodo(task) } : {})
  };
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
    // Só escreve mensagem de sistema no chat se o usuário participa daquela conversa.
    if (canPostToTaskChat(task)) await sendMessage(task.chatId, { kind: 'system', taskId, action, text: text.slice(0, 4000) }, batch);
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

function taskCard(task, { showChat = false, inModal = false, contextPainel = null, contextFila = null } = {}) {
  if (!task) return '<div class="task-card loading">Carregando solicitação…</div>';
  const s = taskDisplayStatus(task);
  const mineReq = task.requesterId === state.uid;
  const canAct = canActOnTask(task);
  const canEdit = canEditTask(task);
  const canAssume = (!task.assigneeId || task.assigneeId === state.uid) && canAct;
  const canConcluir = task.status === 'andamento' && task.assigneeId === state.uid && canAct && !isRestrictedAssessor();
  const email = taskOrigem(task) === 'email';
  const orig = origemInfo(task);
  const nucleo = taskNucleo(task);
  const painel = taskPainel(task);
  const ag = taskAgrupador(task);
  const despacho = painel === 'servidores' ? lastDespachoInfo(task) : null;
  const canForward = !task.archivedAt && painel === 'servidores' && isOpen(task) && (canAssume || classifica());
  const canDespachar = !task.archivedAt && painel === 'assessores' && isOpen(task) && ((state.me?.role === 'assessor' && canAct && canAssume) || classifica());
  const mail = task.email || {};
  const notes = task.notes || [];
  const history = task.history || [];

  const displayTitle = taskTitle(task);
  // Badges do topo (sem separadores soltos e sem repetir o título)
  const topBadges = [];
  if (painel === 'assessores' && contextPainel !== 'assessores') {
    topBadges.push('<span class="panel-tag panel-assessores"><span class="material-icons-outlined">gavel</span>Assessoria</span>');
  } else if (despacho && isOpen(task)) {
    topBadges.push('<span class="panel-tag panel-despachada"><span class="material-icons-outlined">fact_check</span>Retorno da assessoria</span>');
  }
  if (task.prioridade === 'urgente') topBadges.push('<span class="urgent-tag">Urgente</span>');
  if (task.archivedAt) topBadges.push(`<span class="panel-tag">${task.archiveReason === 'demandas_de_teste' ? 'Arquivada · teste' : 'Arquivada'}</span>`);
  if (ag && ag !== displayTitle) topBadges.push(`<span class="agrupador-tag"><span class="material-icons-outlined">workspaces</span>${esc(ag)}</span>`);

  // Sublinha discreta de contexto
  const subParts = [
    `<span class="tc-sub-item"><span class="material-icons-outlined">${orig.icon}</span>${esc(orig.label)}</span>`
  ];
  if (inModal || contextFila !== nucleo) subParts.push(`<span class="tc-sub-item">${esc(filaNome(nucleo))}</span>`);
  if (task.comarca) subParts.push(`<span class="tc-sub-item">${esc(task.comarca)}</span>`);
  if (task.regime && REGIMES[task.regime]) subParts.push(`<span class="tc-sub-item">Regime ${esc(REGIMES[task.regime].toLowerCase())}</span>`);

  const respText = task.assigneeName || 'Sem responsável';
  const updatedTs = task.updatedAt || task.createdAt;
  const shortRequester = email ? String(task.requesterName || mail.de || '').replace(/\s*<[^>]+>/, '').trim() : (task.requesterName || '');

  // Ações principais (1 linha limpa) + menu secundário "⋯"
  const primaryBtns = [];
  let despUsedPrimary = false;
  if (task.status === 'pendente' && canAssume) {
    primaryBtns.push(`<button type="button" class="btn-primary" data-action="task" data-act="assumir" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">front_hand</span>Assumir</button>`);
  } else if (canConcluir) {
    primaryBtns.push(`<button type="button" class="btn-success" data-action="task" data-act="concluir" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">task_alt</span>${email ? 'Concluir' : 'Concluir'}</button>`);
  } else if (task.status === 'andamento' && canDespachar) {
    despUsedPrimary = true;
    primaryBtns.push(`<button type="button" class="btn-success" data-action="despachar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">send</span>Devolver p/ Secretaria</button>`);
  }
  if (canForward) {
    primaryBtns.push(`<button type="button" class="btn-secondary" data-action="encaminhar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">gavel</span>Enviar p/ Assessoria</button>`);
  } else if (canDespachar && !despUsedPrimary) {
    primaryBtns.push(`<button type="button" class="btn-success" data-action="despachar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">send</span>Devolver p/ Secretaria</button>`);
  }
  if (!ag && isOpen(task) && canAct) {
    primaryBtns.push(`<button type="button" class="btn-secondary btn-set-assunto" data-action="definir-assunto" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">workspaces</span>Definir assunto</button>`);
  }
  if (!primaryBtns.length && canEdit) {
    primaryBtns.push(`<button type="button" class="btn-secondary" data-action="edit-task" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">edit</span>Editar</button>`);
  }

  const menuItems = [];
  if (canEdit && primaryBtns.some(b => !b.includes('data-action="edit-task"'))) {
    menuItems.push(`<button type="button" data-action="edit-task" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">edit</span>Editar demanda</button>`);
  }
  if (canAct) {
    primaryBtns.push(`<button type="button" class="btn-secondary" data-action="task" data-act="nota" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">add_comment</span>Adicionar observação</button>`);
  }
  if (isOpen(task) && canAct) {
    const isUrg = task.prioridade === 'urgente';
    menuItems.push(`<button type="button" data-action="toggle-urgente" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">${isUrg ? 'low_priority' : 'priority_high'}</span>${isUrg ? 'Remover urgência' : 'Marcar como urgente'}</button>`);
  }
  if (isOpen(task) && classifica() && !task.archivedAt) {
    menuItems.push(`<button type="button" data-action="designar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">assignment_ind</span>${task.assigneeId ? 'Reatribuir responsável' : 'Designar responsável'}</button>`);
  }
  if (classifica() && !task.archivedAt) {
    primaryBtns.push(`<button type="button" class="btn-secondary" data-action="classificar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">place</span>${nucleo === 'triagem' ? 'Atribuir regional' : 'Alterar regional'}</button>`);
  } else if (canChangeTaskRegion(task)) {
    primaryBtns.push(`<button type="button" class="btn-secondary" data-action="change-region" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">place</span>${nucleo === 'triagem' ? 'Atribuir regional' : 'Alterar regional'}</button>`);
  }
  if (state.me?.role === 'gerencia' && !task.archivedAt) {
    menuItems.push(`<button type="button" data-action="open-archive" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">archive</span>Arquivar demanda</button>`);
  }
  if (!inModal) {
    menuItems.push(`<button type="button" data-action="open-detail" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">open_in_full</span>Ver detalhes completos</button>`);
  }
  if (showChat && canPostToTaskChat(task)) {
    menuItems.push(`<button type="button" data-action="goto-task" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">forum</span>Ir para ${esc(chatTitle(task.chatId))}</button>`);
  }
  const dangerItems = [];
  if (!isOpen(task) && canAct) {
    dangerItems.push(`<button type="button" data-action="task" data-act="reabrir" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">replay</span>Reabrir solicitação</button>`);
  }
  if (isOpen(task) && mineReq && canAct) {
    dangerItems.push(`<button type="button" class="danger" data-action="task" data-act="cancelar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">block</span>Cancelar solicitação</button>`);
  }
  const allMenu = [...menuItems, ...(menuItems.length && dangerItems.length ? ['<div class="tc-menu-sep"></div>'] : []), ...dangerItems];

  const histMarkup = history.map(h => `<li><time>${esc(fmt(h.at))}</time> ${esc(formatHistoryPerson(h.name, h.uid))} ${esc(ACTION_VERB[h.action] || h.action)}${h.destinatario ? ` ${esc(formatHistoryPerson(h.destinatario, h.destinatarioId))}` : ''}${h.deResponsavel ? ` (antes com ${esc(formatHistoryPerson(h.deResponsavel, h.deResponsavelId))})` : ''}${h.para ? ` · ${esc(filaNome(h.para))}` : ''}${h.retornoPara ? ` · responsável: ${esc(formatHistoryPerson(h.retornoPara, h.retornoParaId))}` : ''}${h.comarca ? ` · ${esc(h.comarca)}` : ''}${h.paraTipo ? ` · assunto: “${esc(h.deTipo || '')}” → “${esc(h.paraTipo)}”` : ''}${h.paraAgrupador !== undefined && !h.paraTipo ? (h.action === 'assunto' ? ` “${esc(h.paraAgrupador)}”` : (h.deAgrupador ? ` · assunto: “${esc(h.deAgrupador)}” → “${esc(h.paraAgrupador || 'Sem assunto')}”` : ` · assunto: “${esc(h.paraAgrupador)}”`)) : ''}${h.prioridade ? ` · prioridade: ${h.prioridade === 'urgente' ? 'Urgente' : 'Normal'}` : ''}${h.action === 'prioridade' && h.note ? ` ${esc(h.note)}` : ''}${h.action === 'editar' && h.note ? ` (${esc(h.note)})` : ''}${h.action === 'regime' ? ` ${esc(h.note || '')}` : ''}</li>`).join('');
  const lastNote = notes.length ? notes[notes.length - 1] : null;
  const mailCorpo = email ? String(mail.corpo || '').trim() : '';
  const mailAssunto = email ? String(mail.assunto || '').trim() : '';
  const mailShort = email && (!mailCorpo || (mailCorpo.length <= 220 && mailCorpo.split('\n').length <= 3));
  const mailPreviewText = mailAssunto
    ? `${mailAssunto}${mailCorpo ? ` — ${mailCorpo.replace(/\s+/g, ' ').slice(0, 120)}…` : ''}`
    : `${mailCorpo.replace(/\s+/g, ' ').slice(0, 160)}…`;
  const emailBlock = !email ? '' : `
    ${nucleo !== 'triagem' ? '' : `<p class="task-hint"><span class="material-icons-outlined">help</span>${task.candidatos?.length
      ? `Mais de uma comarca citada: ${esc(task.candidatos.join(', '))}.` : 'Comarca não identificada.'} A gerência ou subgerência classifica na regional certa.</p>`}
    ${mailShort
      ? `<div class="tc-email-box">
          ${inModal && mail.de ? `<div class="email-from"><span class="material-icons-outlined">mail</span><span>${esc(mail.de)}</span><time>${esc(fmtFull(mail.recebidoEm))}</time></div>` : ''}
          ${mailAssunto ? `<div class="email-subject"><span class="email-subject-label">Assunto do e-mail:</span> ${esc(mailAssunto)}</div>` : ''}
          <p class="tc-desc">${esc(mailCorpo || '(sem texto)')}</p>
        </div>`
      : `<details class="email-body" ${inModal ? 'open' : ''}><summary><span class="email-preview">${esc(mailPreviewText)}</span><span class="email-open-label">Detalhes do e-mail (recolher)</span></summary>
          ${mailAssunto ? `<div class="email-subject"><span class="email-subject-label">Assunto do e-mail:</span> ${esc(mailAssunto)}</div>` : ''}
          <div class="email-from" style="margin-bottom:6px"><span class="material-icons-outlined">mail</span><span>${esc(mail.de)}</span><time>${esc(fmtFull(mail.recebidoEm))}</time></div>
          <pre>${esc(mailCorpo)}</pre></details>`}
    ${(mail.anexos || []).map(f => `<button type="button" class="file-chip" data-action="open-file" data-path="${esc(f.path)}" data-name="${esc(f.name)}" data-type="${esc(f.contentType)}">
      <span class="material-icons-outlined">${f.contentType === 'application/pdf' ? 'picture_as_pdf' : 'attach_file'}</span>
      <span><strong>${esc(f.name)}</strong><small>${fmtSize(f.size)}</small></span><span class="material-icons-outlined">open_in_new</span></button>`).join('')}`;

  return `
    <article class="task-card ${esc(s.cls)}" id="task-${esc(task.id)}">
      <div class="tc-top">
        <div class="tc-badges">${topBadges.join('')}</div>
        <div class="tc-right">
          ${slaBadge(task)}
          <span class="status-pill ${esc(s.cls)}"><span class="material-icons-outlined">${s.icon}</span>${s.label}</span>
        </div>
      </div>
      <div>
        <h3 class="tc-title">${esc(displayTitle)}</h3>
        <div class="tc-sub">${subParts.join('<span class="task-context-sep">·</span>')}</div>
      </div>
      ${task.processo ? `<div class="tc-proc-bar"><button type="button" class="task-proc" data-action="copy" data-copy="${esc(task.processo)}" title="Copiar número do processo">
        <span class="material-icons-outlined">content_copy</span>${esc(task.processo)}
      </button></div>` : ''}
      ${task.descricao ? `<p class="tc-desc ${inModal ? '' : 'clamped'}">${esc(task.descricao)}</p>` : ''}
      ${despacho && isOpen(task) ? `<p class="task-hint despacho-hint"><span class="material-icons-outlined">gavel</span>Retorno da assessoria por ${esc(formatHistoryPerson(despacho.name, despacho.uid))}${despacho.note ? `: “${esc(despacho.note)}”` : ' — pronta para cumprimento na regional.'}</p>` : ''}
      ${task.status === 'pendente' && task.assigneeId === state.uid ? '<p class="task-hint assigned-hint"><span class="material-icons-outlined">assignment_ind</span>Designada para você — clique em Assumir para iniciar.</p>' : ''}
      ${emailBlock}
      <div class="tc-info">
        <span class="tc-info-item">Resp.: <strong>${esc(respText)}</strong>${task.assigneeId ? userTagMarkup(task.assigneeId) : ''}</span>
        ${shortRequester ? `<span class="tc-info-item" title="${esc(email ? (mail.de || shortRequester) : shortRequester)}">Por: ${esc(shortRequester)}${!email && task.requesterId ? userTagMarkup(task.requesterId) : ''}</span>` : ''}
        <span class="tc-info-time" title="${esc(fmtFull(email ? (mail.recebidoEm || updatedTs) : updatedTs))}">${esc(inModal ? fmtFull(email ? (mail.recebidoEm || updatedTs) : updatedTs) : fmt(updatedTs))}</span>
      </div>
      <div class="tc-folds">
        ${lastNote ? `<details class="tc-fold" ${inModal ? 'open' : ''}><summary><span class="material-icons-outlined">chat_bubble_outline</span><span>Obs. (${notes.length})</span><span class="tc-fold-preview">${esc(formatHistoryPerson(lastNote.name, lastNote.uid))}: ${esc(lastNote.text)}</span></summary>
          <ul class="task-notes">${notes.map(n => `<li><strong>${esc(formatHistoryPerson(n.name, n.uid))}</strong> <time>${esc(fmt(n.at))}</time><p>${esc(n.text)}</p></li>`).join('')}</ul>
        </details>` : ''}
        <details class="tc-fold"><summary><span class="material-icons-outlined">history</span>Histórico (${history.length})</summary>
          <ul class="tc-hist-list">${histMarkup}</ul>
        </details>
      </div>
      <footer class="tc-actions">
        ${primaryBtns.length ? primaryBtns.join('') : (!canAct ? `<span class="tc-readonly"><span class="material-icons-outlined">visibility</span>${task.assigneeId && task.assigneeId !== state.uid ? `Atribuída a ${esc(task.assigneeName || 'outro responsável')}` : 'Apenas visualização'}</span>` : '')}
        ${allMenu.length ? `<details class="tc-menu"><summary class="tc-menu-btn" title="Mais ações" aria-label="Mais ações"><span class="material-icons-outlined">more_horiz</span></summary>
          <div class="tc-menu-pop">${allMenu.join('')}</div>
        </details>` : ''}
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
  const head = `<div class="message-author">${esc(state.users.get(m.authorId)?.name || m.authorName)}${userTagMarkup(m.authorId)}</div>`;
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
  const otherTag = chatId === 'geral' ? '' : userEtiqueta(otherUid(chatId));
  const sub = chatId === 'geral' ? 'Todos os participantes aprovados' : (otherTag || 'Conversa individual');
  const openTasks = allTasks().filter(t => t.chatId === chatId && isOpen(t)).length;
  return `
    <header class="thread-header">
      ${avatar(chatId)}
      <span class="thread-title"><strong>${esc(chatTitle(chatId))}</strong><small>${esc(sub)}${openTasks ? ` · ${openTasks} solicitação(ões) em aberto` : ''}</small></span>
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
          <span><strong>${esc(u.name)}</strong><small>${roleNome(u.role)}</small>${userTagMarkup(u.id)}</span>
        </button>`).join('') || '<div class="empty-list"><div><span class="material-icons-outlined">person_search</span><strong>Ninguém aprovado ainda</strong><p>A gerência aprova novos acessos na aba Gerência.</p></div></div>'}
      </div>
    </div>`;
}

function originFilterMarkup() {
  return `<select id="origin-filter" class="origin-select" aria-label="Filtrar por origem">
    <option value="todas" ${state.originFilter === 'todas' ? 'selected' : ''}>Todas origens</option>
    <option value="email" ${state.originFilter === 'email' ? 'selected' : ''}>Somente E-mail</option>
    <option value="chat" ${state.originFilter === 'chat' ? 'selected' : ''}>Somente Chat</option>
    <option value="painel" ${state.originFilter === 'painel' ? 'selected' : ''}>Somente Painel</option>
  </select>`;
}

function agrupadorFilterMarkup() {
  const names = allAgrupadorNames();
  return `<select id="agrupador-filter" class="origin-select" aria-label="Filtrar por assunto">
    <option value="todos" ${state.agrupadorFilter === 'todos' ? 'selected' : ''}>Todos assuntos</option>
    <option value="__none__" ${state.agrupadorFilter === '__none__' ? 'selected' : ''}>Sem assunto</option>
    ${names.map(n => `<option value="${esc(n)}" ${state.agrupadorFilter === n ? 'selected' : ''}>${esc(n)}</option>`).join('')}
  </select>`;
}

function viewToggleMarkup() {
  return `<div class="view-toggle" role="group" aria-label="Modo de exibição">
    <button type="button" class="${state.viewMode !== 'lista' ? 'active' : ''}" data-action="view-mode" data-mode="cards" title="Exibir como cards"><span class="material-icons-outlined">grid_view</span>Cards</button>
    <button type="button" class="${state.viewMode === 'lista' ? 'active' : ''}" data-action="view-mode" data-mode="lista" title="Exibir como lista compacta"><span class="material-icons-outlined">view_list</span>Lista</button>
  </div>`;
}

function taskRow(task, { contextPainel = null, contextFila = null } = {}) {
  const s = taskDisplayStatus(task);
  const orig = origemInfo(task);
  const nucleo = taskNucleo(task);
  const painel = taskPainel(task);
  const email = taskOrigem(task) === 'email';
  const ag = taskAgrupador(task);
  const despacho = painel === 'servidores' ? lastDespachoInfo(task) : null;
  const shortRequester = email ? String(task.requesterName || task.email?.de || '').replace(/\s*<[^>]+>/, '').trim() : (task.requesterName || '');
  const displayTitle = taskTitle(task);
  const canAct = canActOnTask(task);
  const canAssume = (!task.assigneeId || task.assigneeId === state.uid) && canAct;
  const canConcluir = task.status === 'andamento' && task.assigneeId === state.uid && canAct && !isRestrictedAssessor();
  const canDespachar = painel === 'assessores' && isOpen(task) && ((state.me?.role === 'assessor' && canAct && canAssume) || classifica());
  let quickBtn = '';
  if (task.status === 'pendente' && canAssume) {
    quickBtn = `<button type="button" class="btn-primary row-quick-btn" data-action="task" data-act="assumir" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">front_hand</span>Assumir</button>`;
  } else if (canConcluir) {
    quickBtn = `<button type="button" class="btn-success row-quick-btn" data-action="task" data-act="concluir" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">task_alt</span>Concluir</button>`;
  } else if (task.status === 'andamento' && canDespachar) {
    quickBtn = `<button type="button" class="btn-success row-quick-btn" data-action="despachar" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">send</span>Devolver p/ Secretaria</button>`;
  }
  const badges = [];
  if (painel === 'assessores' && contextPainel !== 'assessores') {
    badges.push('<span class="panel-tag panel-assessores"><span class="material-icons-outlined">gavel</span>Assessoria</span>');
  } else if (despacho && isOpen(task)) {
    badges.push('<span class="panel-tag panel-despachada"><span class="material-icons-outlined">fact_check</span>Retorno da assessoria</span>');
  }
  if (task.prioridade === 'urgente') badges.push('<span class="urgent-tag">Urgente</span>');
  if (ag && ag !== displayTitle) badges.push(`<span class="agrupador-tag"><span class="material-icons-outlined">workspaces</span>${esc(ag)}</span>`);
  const subParts = [];
  if (task.processo) subParts.push(`<span class="task-row-proc">${esc(task.processo)}</span>`);
  if (email && task.email?.assunto) subParts.push(`<span>${esc(task.email.assunto)}</span>`);
  subParts.push(`<span>${esc(orig.label)}</span>`);
  if (contextFila !== nucleo) subParts.push(`<span>${esc(filaNome(nucleo))}</span>`);
  if (task.comarca) subParts.push(`<span>${esc(task.comarca)}</span>`);
  if (shortRequester) subParts.push(`<span>Por: ${esc(shortRequester)}</span>`);
  return `<div class="task-row ${esc(s.cls)}" role="button" tabindex="0" data-action="open-detail" data-task-id="${esc(task.id)}">
    <span class="task-row-main">
      ${badges.length ? `<span class="task-row-badges">${badges.join('')}</span>` : ''}
      <span class="task-row-top"><strong>${esc(displayTitle)}</strong></span>
      <span class="task-row-sub">${subParts.join('<span class="task-context-sep">·</span>')}</span>
    </span>
    <span class="task-row-right">
      <span class="task-row-who" title="${esc(task.assigneeName ? `${task.assigneeName}${userEtiqueta(task.assigneeId) ? ` · ${userEtiqueta(task.assigneeId)}` : ''}` : 'Sem responsável')}">Resp.: ${esc(task.assigneeName || 'Sem responsável')}</span>
      ${slaBadge(task)}
      <span class="status-pill ${esc(s.cls)}"><span class="material-icons-outlined">${s.icon}</span>${s.label}</span>
      ${!ag && isOpen(task) && canAct ? `<button type="button" class="btn-secondary btn-set-assunto row-quick-btn" data-action="definir-assunto" data-task-id="${esc(task.id)}" title="Definir assunto da demanda"><span class="material-icons-outlined">workspaces</span>Definir assunto</button>` : ''}
      ${quickBtn}
    </span>
  </div>`;
}

function taskCollectionMarkup(list, emptyHtml, opts = {}) {
  if (!list.length) return `<div class="task-grid">${emptyHtml}</div>`;
  if (state.viewMode === 'lista') return `<div class="task-list">${list.map(t => taskRow(t, opts)).join('')}</div>`;
  return `<div class="task-grid">${list.map(t => taskCard(t, { showChat: Boolean(t.chatId), ...opts })).join('')}</div>`;
}

function sortSelectMarkup() {
  const opts = [
    ['padrao', 'Ordenar: Padrão'],
    ['antigas', 'Mais antigas primeiro'],
    ['recentes', 'Mais recentes primeiro'],
    ['atualizadas', 'Atualizadas por último'],
    ['urgentes', 'Urgentes primeiro'],
    ['responsavel', 'Responsável (A–Z)'],
    ['regional', 'Regional / Comarca']
  ];
  return `<select id="task-sort" class="origin-select" aria-label="Ordenar demandas">
    ${opts.map(([v, label]) => `<option value="${v}" ${state.sortBy === v ? 'selected' : ''}>${label}</option>`).join('')}
  </select>`;
}

function sortTasks(tasks, activeStatus) {
  const statusOrder = { sem_resp: 0, aguardando: 1, andamento: 2, concluida: 3, cancelada: 4 };
  const recebido = t => toDate(t.email?.recebidoEm || t.createdAt)?.getTime() || 0;
  const atualizado = t => toDate(t.updatedAt || t.createdAt)?.getTime() || 0;
  const filaIdx = t => {
    const n = taskNucleo(t);
    return n === 'triagem' ? -1 : FILA_IDS.indexOf(n);
  };
  return [...tasks].sort((a, b) => {
    if (state.sortBy === 'antigas') return recebido(a) - recebido(b);
    if (state.sortBy === 'recentes') return recebido(b) - recebido(a);
    if (state.sortBy === 'atualizadas') return atualizado(b) - atualizado(a);
    if (state.sortBy === 'urgentes') {
      return (Number(b.prioridade === 'urgente') - Number(a.prioridade === 'urgente')) || (recebido(a) - recebido(b));
    }
    if (state.sortBy === 'responsavel') {
      const na = a.assigneeName || '';
      const nb = b.assigneeName || '';
      if (!na && nb) return -1;
      if (na && !nb) return 1;
      return na.localeCompare(nb, 'pt-BR') || (recebido(a) - recebido(b));
    }
    if (state.sortBy === 'regional') {
      return (filaIdx(a) - filaIdx(b))
        || String(a.comarca || '').localeCompare(String(b.comarca || ''), 'pt-BR')
        || (recebido(a) - recebido(b));
    }
    if (activeStatus === 'concluida' || activeStatus === 'cancelada') return atualizado(b) - atualizado(a);
    const oa = statusOrder[taskDisplayStatus(a).key] ?? 9;
    const ob = statusOrder[taskDisplayStatus(b).key] ?? 9;
    if (oa !== ob) return oa - ob;
    if (isOpen(a)) {
      const urg = Number(b.prioridade === 'urgente') - Number(a.prioridade === 'urgente');
      if (urg) return urg;
      return a.status === 'pendente' ? recebido(a) - recebido(b) : atualizado(b) - atualizado(a);
    }
    return atualizado(b) - atualizado(a);
  });
}

function matchesOrigin(t) {
  return state.originFilter === 'todas' || taskOrigem(t) === state.originFilter;
}

function overviewMarkup() {
  const q = state.taskQuery.trim().toLocaleLowerCase('pt-BR');
  const isAssOnly = isRestrictedAssessor();
  const myRegs = myAssessorRegionais();
  if (isAssOnly && !myRegs.length) {
    return `
      <div class="new-view tasks-view">
        <header class="view-heading">
          <span class="brand-mark"><span class="material-icons-outlined">dashboard</span></span>
          <div><span class="section-label">Visão geral · Assessoria</span><h2>Nenhuma regional atribuída</h2><p>Peça à gerência para definir sua(s) regional(is) de atuação na aba Gerência.</p></div>
        </header>
        <div class="empty-list"><div><span class="material-icons-outlined">place</span><strong>Aguardando atribuição de regional</strong><p>Assim que a gerência atribuir uma ou mais regionais ao seu perfil, o resumo das demandas da Assessoria aparecerá aqui.</p></div></div>
      </div>`;
  }
  const effectivePainel = isAssOnly ? 'assessores' : state.overviewPainel;
  const scopedAll = isAssOnly
    ? allTasks().filter(t => taskPainel(t) === 'assessores' && myRegs.includes(taskNucleo(t)))
    : allTasks();
  const matchesOvFila = t => state.overviewFila === 'todas' || taskNucleo(t) === state.overviewFila;
  const matchesOvAssignee = t => state.overviewAssignee === 'todos'
    || (state.overviewAssignee === '__unassigned__' ? !t.assigneeId : t.assigneeId === state.overviewAssignee);
  const prePainel = scopedAll.filter(matchesOrigin).filter(matchesOvFila).filter(matchesOvAssignee);
  const countTodos = prePainel.length;
  const countSec = prePainel.filter(t => taskPainel(t) === 'servidores').length;
  const countAss = prePainel.filter(t => taskPainel(t) === 'assessores').length;

  const baseScope = prePainel.filter(t => matchesPainelFilter(t, effectivePainel));
  const showRetorno = !isAssOnly && effectivePainel !== 'assessores';
  const chips = assuntoChipsBarMarkup(baseScope, { showRetorno, showUrgent: true });
  const base = baseScope.filter(matchesAgrupador).filter(t => !showRetorno || matchesRetorno(t)).filter(matchesUrgent);
  const semResp = base.filter(t => t.status === 'pendente' && !t.assigneeId);
  const aguardando = base.filter(t => t.status === 'pendente' && Boolean(t.assigneeId));
  const andamento = base.filter(t => t.status === 'andamento');
  const concluidas = base.filter(t => t.status === 'concluida');
  const canceladas = base.filter(t => t.status === 'cancelada');
  const buckets = { todas: base, sem_resp: semResp, aguardando, andamento, concluida: concluidas, cancelada: canceladas };
  const stats = effectivePainel === 'assessores'
    ? [
      ['todas', 'list_alt', 'Todas', base.length, ''],
      ['sem_resp', 'person_off', 'Sem responsável', semResp.length, 'st-pendente'],
      ...(aguardando.length ? [['aguardando', 'hourglass_top', 'Aguardando andamento', aguardando.length, 'st-aguardando']] : []),
      ['andamento', 'autorenew', 'Em andamento', andamento.length, 'st-andamento'],
      ...(concluidas.length ? [['concluida', 'task_alt', 'Concluídas', concluidas.length, 'st-concluida']] : []),
      ...(canceladas.length ? [['cancelada', 'block', 'Canceladas', canceladas.length, 'st-cancelada']] : [])
    ]
    : [
      ['todas', 'list_alt', 'Todas', base.length, ''],
      ['sem_resp', 'person_off', 'Sem responsável', semResp.length, 'st-pendente'],
      ['aguardando', 'hourglass_top', 'Aguardando andamento', aguardando.length, 'st-aguardando'],
      ['andamento', 'autorenew', 'Em andamento', andamento.length, 'st-andamento'],
      ['concluida', 'task_alt', 'Concluídas', concluidas.length, 'st-concluida'],
      ['cancelada', 'block', 'Canceladas', canceladas.length, 'st-cancelada']
    ];
  const validOverviewKeys = new Set(stats.map(([key]) => key));
  const activeOverview = validOverviewKeys.has(state.overviewStatus) ? state.overviewStatus : 'todas';
  const list = sortTasks((buckets[activeOverview] || base)
    .filter(t => !q || `${t.processo} ${taskTitle(t)} ${t.email?.assunto} ${t.descricao} ${taskAgrupador(t)} ${t.comarca} ${filaNome(taskNucleo(t))} ${origemInfo(t).label} ${taskPainel(t)} ${t.requesterName} ${t.assigneeName} ${t.email?.corpo}`.toLocaleLowerCase('pt-BR').includes(q)), activeOverview);
  const emptyTitle = {
    todas: 'Nenhuma tarefa registrada',
    sem_resp: 'Nenhuma tarefa sem responsável',
    aguardando: 'Nenhuma tarefa aguardando andamento',
    andamento: 'Nenhuma tarefa em andamento',
    concluida: 'Nenhuma tarefa concluída ainda',
    cancelada: 'Nenhuma tarefa cancelada'
  }[activeOverview] || 'Nada por aqui';
  const unassignedCount = (isAssOnly || effectivePainel === 'assessores') ? 0
    : base.filter(t => taskPainel(t) === 'servidores' && t.status === 'pendente' && !t.assigneeId).length;
  const approvedUsers = [...state.users.values()].filter(u => u.status === 'aprovado')
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const teamUsers = approvedUsers.filter(u => (u.role || 'servidor') !== 'assessor');
  const assessorUsers = approvedUsers.filter(u => (u.role || 'servidor') === 'assessor');
  const renderUserOpt = u => `<option value="${esc(u.id)}" ${state.overviewAssignee === u.id ? 'selected' : ''}>${esc(u.name)} (${userWorkload(u.id).open})</option>`;
  const assigneeOpts = (isAssOnly || effectivePainel === 'assessores')
    ? assessorUsers.map(renderUserOpt).join('')
    : effectivePainel === 'servidores'
      ? teamUsers.map(renderUserOpt).join('')
      : [
        teamUsers.length ? `<optgroup label="Secretaria e Gerência">${teamUsers.map(renderUserOpt).join('')}</optgroup>` : '',
        assessorUsers.length ? `<optgroup label="Assessoria">${assessorUsers.map(renderUserOpt).join('')}</optgroup>` : ''
      ].join('');
  const filaScopeTasks = scopedAll.filter(t => matchesPainelFilter(t, effectivePainel));
  const filaCount = id => filaScopeTasks.filter(t => taskNucleo(t) === id).length;
  const filaOpts = isAssOnly ? myRegs : visibleFilaIds();
  const extraCount = Number(state.overviewFila !== 'todas') + Number(state.overviewAssignee !== 'todos') + Number(state.originFilter !== 'todas');
  const hasAnyFilter = activeOverview !== 'todas' || (!isAssOnly && state.overviewPainel !== 'todos') || extraCount > 0 || state.agrupadorFilter !== 'todos' || state.onlyUrgent || (showRetorno && state.onlyRetorno) || Boolean(state.taskQuery.trim());
  const statusLabels = {
    sem_resp: 'Sem responsável', aguardando: 'Aguardando andamento',
    andamento: 'Em andamento', concluida: 'Concluídas', cancelada: 'Canceladas'
  };
  const originLabels = { email: 'E-mail', painel: 'Painel', chat: 'Chat' };
  const activePills = [];
  if (!isAssOnly && state.overviewPainel !== 'todos') {
    activePills.push(['painel', state.overviewPainel === 'servidores' ? 'Painel: Secretaria' : 'Painel: Assessoria']);
  }
  if (activeOverview !== 'todas') activePills.push(['status', `Status: ${statusLabels[activeOverview] || activeOverview}`]);
  if (state.overviewFila !== 'todas') {
    activePills.push(['fila', state.overviewFila === 'triagem' ? 'Regional: Sem regional' : `Regional: ${filaNome(state.overviewFila)}`]);
  }
  if (state.overviewAssignee !== 'todos') {
    const aName = state.overviewAssignee === '__unassigned__' ? 'Sem responsável' : (state.users.get(state.overviewAssignee)?.name || 'Usuário');
    activePills.push(['assignee', `Responsável: ${aName}`]);
  }
  if (state.agrupadorFilter !== 'todos') {
    activePills.push(['agrupador', state.agrupadorFilter === '__none__' ? 'Assunto: Sem assunto' : `Assunto: ${state.agrupadorFilter}`]);
  }
  if (showRetorno && state.onlyRetorno) activePills.push(['retorno', 'Retorno da assessoria']);
  if (state.onlyUrgent) activePills.push(['urgent', 'Só urgentes']);
  if (state.originFilter !== 'todas') activePills.push(['origin', `Origem: ${originLabels[state.originFilter] || state.originFilter}`]);
  if (state.taskQuery.trim()) activePills.push(['query', `Busca: “${state.taskQuery.trim()}”`]);

  const headingSub = isAssOnly
    ? `Demandas para despacho nas suas regionais (${myRegs.map(filaNome).join(' · ')}).`
    : 'Acompanhe todas as demandas de Secretaria e Assessoria em um só lugar. Filtre por painel, status, assunto ou regional.';
  return `
    <div class="new-view tasks-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">dashboard</span></span>
        <div><span class="section-label">${isAssOnly ? 'Painel geral · Assessoria' : 'Painel geral'}</span><h2>${isAssOnly ? 'Visão geral da Assessoria' : 'Visão geral das tarefas'}</h2><p>${esc(headingSub)}</p></div>
        <div class="view-heading-actions">
          ${!isAssOnly && classifica() && unassignedCount ? `<button type="button" class="btn-secondary" data-action="open-auto-assign" data-scope="geral"><span class="material-icons-outlined">auto_awesome</span>Distribuir (${unassignedCount})</button>` : ''}
          ${isAssOnly
            ? `<button type="button" class="btn-primary" data-action="new-task-global" data-painel="assessores" ${myRegs[0] ? `data-fila="${esc(myRegs[0])}"` : ''}><span class="material-icons-outlined">gavel</span>Nova demanda p/ Assessoria</button>`
            : `<button type="button" class="btn-secondary" data-action="new-task-global" data-painel="assessores"><span class="material-icons-outlined">gavel</span>Enviar p/ Assessoria</button>
               <button type="button" class="btn-primary" data-action="new-task-global" data-painel="servidores"><span class="material-icons-outlined">post_add</span>Nova solicitação</button>`}
        </div>
      </header>
      ${!isAssOnly ? `<div class="overview-panel-tabs" role="tablist" aria-label="Filtrar por painel">
        <button type="button" class="ov-panel-tab ${effectivePainel === 'todos' ? 'active' : ''}" data-action="overview-painel" data-painel="todos"><span class="material-icons-outlined">layers</span>Todos os painéis <b>${countTodos}</b></button>
        <button type="button" class="ov-panel-tab ${effectivePainel === 'servidores' ? 'active' : ''}" data-action="overview-painel" data-painel="servidores"><span class="material-icons-outlined">assignment</span>Secretaria <b>${countSec}</b></button>
        <button type="button" class="ov-panel-tab ${effectivePainel === 'assessores' ? 'active' : ''}" data-action="overview-painel" data-painel="assessores"><span class="material-icons-outlined">gavel</span>Assessoria <b>${countAss}</b></button>
      </div>` : ''}
      <div class="overview-stats" style="--ov-cols:${stats.length}" aria-label="Resumo por status">
        ${stats.map(([key, icon, label, count, cls]) => `
          <button type="button" class="overview-stat ${cls} ${activeOverview === key ? 'active' : ''}" data-action="overview-status" data-status="${key}">
            <span class="stat-icon material-icons-outlined">${icon}</span>
            <span><strong>${count}</strong><small>${label}</small></span>
          </button>`).join('')}
      </div>
      <div class="overview-filter-panel">
        <div class="overview-toolbar">
          <label class="search-control task-search"><span class="material-icons-outlined">search</span>
            <input id="task-search" type="search" placeholder="Buscar por processo, assunto, comarca, regional, responsável ou texto" value="${esc(state.taskQuery)}" autocomplete="off"></label>
          ${!chips.hasSubjectPills ? agrupadorFilterMarkup() : ''}
          <button type="button" class="filter-toggle-btn ${state.overviewFiltersOpen || extraCount ? 'active' : ''}" data-action="toggle-overview-filters" aria-expanded="${state.overviewFiltersOpen}">
            <span class="material-icons-outlined">tune</span>Filtros${extraCount ? `<span class="filter-count-dot">${extraCount}</span>` : ''}
          </button>
          ${sortSelectMarkup()}
          ${viewToggleMarkup()}
          <button type="button" class="btn-secondary ${hasAnyFilter ? 'btn-clear-active' : ''}" data-action="clear-filters" ${hasAnyFilter ? '' : 'disabled'} title="Limpar todos os filtros e exibir tudo"><span class="material-icons-outlined">filter_alt_off</span>Limpar filtros</button>
        </div>
        ${chips.html}
        ${state.overviewFiltersOpen ? `<div class="overview-extra-filters" aria-label="Filtros avançados">
          <select id="overview-fila" class="origin-select" aria-label="Filtrar por regional">
            <option value="todas" ${state.overviewFila === 'todas' ? 'selected' : ''}>${isAssOnly ? `Todas minhas regionais (${myRegs.length})` : 'Todas regionais'}</option>
            ${!isAssOnly ? `<option value="triagem" ${state.overviewFila === 'triagem' ? 'selected' : ''}>Sem regional (${filaCount('triagem')})</option>` : ''}
            ${filaOpts.map(id => `<option value="${id}" ${state.overviewFila === id ? 'selected' : ''}>${esc(filaNome(id))} (${filaCount(id)})</option>`).join('')}
          </select>
          <select id="overview-assignee" class="origin-select" aria-label="Filtrar por responsável">
            <option value="todos" ${state.overviewAssignee === 'todos' ? 'selected' : ''}>Todos responsáveis</option>
            <option value="__unassigned__" ${state.overviewAssignee === '__unassigned__' ? 'selected' : ''}>Sem responsável</option>
            ${assigneeOpts}
          </select>
          ${originFilterMarkup()}
        </div>` : ''}
      </div>
      <div class="overview-result-bar">
        <span class="overview-result-count">${hasAnyFilter
          ? `Exibindo <strong>${list.length}</strong> de <strong>${scopedAll.length}</strong> demanda(s)`
          : `<strong>${list.length}</strong> demanda(s) no total`}</span>
        ${activePills.length ? `<div class="active-filter-pills">${activePills.map(([key, label]) =>
          `<button type="button" class="active-filter-pill" data-action="remove-filter" data-filter="${key}" title="Remover filtro">${esc(label)}<span class="material-icons-outlined">close</span></button>`
        ).join('')}</div>` : ''}
      </div>
      ${taskCollectionMarkup(list, `<div class="empty-list"><div><span class="material-icons-outlined">inbox</span><strong>${emptyTitle}</strong><p>${isAssOnly ? 'As demandas encaminhadas para a Assessoria nas suas regionais aparecem aqui em tempo real.' : 'As demandas aparecem aqui em tempo real conforme chegam por e-mail, pelo chat ou pelos painéis.'}</p>${hasAnyFilter ? '<button type="button" class="btn-secondary empty-clear-btn" data-action="clear-filters"><span class="material-icons-outlined">filter_alt_off</span>Limpar filtros e exibir tudo</button>' : ''}</div></div>`, {
        contextPainel: effectivePainel === 'assessores' ? 'assessores' : null,
        contextFila: state.overviewFila !== 'todas' ? state.overviewFila : null
      })}
    </div>`;
}

function filasMarkup(k, painel = 'servidores') {
  if (painel === 'assessores' && isRestrictedAssessor() && !k) {
    return `
      <div class="new-view tasks-view">
        <header class="view-heading">
          <span class="brand-mark"><span class="material-icons-outlined">gavel</span></span>
          <div><span class="section-label">Painel da Assessoria</span><h2>Nenhuma regional atribuída</h2><p>Peça à gerência para definir sua(s) regional(is) de atuação na aba Gerência.</p></div>
        </header>
        <div class="empty-list"><div><span class="material-icons-outlined">place</span><strong>Aguardando atribuição de regional</strong><p>Assim que a gerência atribuir uma ou mais regionais ao seu perfil, as demandas para despacho aparecerão aqui automaticamente.</p></div></div>
      </div>`;
  }
  const q = state.taskQuery.trim().toLocaleLowerCase('pt-BR');
  const isMeus = k === 'meus';
  const isAss = painel === 'assessores' && !isMeus;
  const isSrv = painel === 'servidores' && !isMeus;
  const baseFila = filaAll(k, painel)
    .filter(matchesOrigin)
    .filter(t => !isMeus || isRestrictedAssessor() || matchesPainelFilter(t, state.meusPainel));
  const showRetornoPill = isSrv || (isMeus && !isRestrictedAssessor() && state.meusPainel !== 'assessores');
  const chips = assuntoChipsBarMarkup(baseFila, { showRetorno: showRetornoPill, showUrgent: true });
  const all = baseFila.filter(matchesAgrupador).filter(t => !showRetornoPill || matchesRetorno(t)).filter(matchesUrgent);
  const semResp = all.filter(t => t.status === 'pendente' && !t.assigneeId);
  const aguardando = all.filter(t => t.status === 'pendente' && Boolean(t.assigneeId));
  const andamento = all.filter(t => t.status === 'andamento');
  const concluidas = all.filter(t => t.status === 'concluida');
  const canceladas = all.filter(t => t.status === 'cancelada');
  const buckets = { todas: all, sem_resp: semResp, aguardando, andamento, concluida: concluidas, cancelada: canceladas };
  const filters = isAss
    ? [
      ['todas', 'Todas', all.length],
      ['sem_resp', 'Sem responsável', semResp.length],
      ...(aguardando.length ? [['aguardando', 'Aguardando andamento', aguardando.length]] : []),
      ['andamento', 'Em andamento', andamento.length],
      ...(concluidas.length ? [['concluida', 'Concluídas', concluidas.length]] : []),
      ...(canceladas.length ? [['cancelada', 'Canceladas', canceladas.length]] : [])
    ]
    : isSrv
      ? [
        ['todas', 'Todas', all.length],
        ['sem_resp', 'Sem responsável', semResp.length],
        ['aguardando', 'Aguardando andamento', aguardando.length],
        ['andamento', 'Em andamento', andamento.length],
        ['concluida', 'Concluídas', concluidas.length],
        ['cancelada', 'Canceladas', canceladas.length]
      ]
      : (state.meusScope === 'atribuidas'
        ? [
          ['todas', 'Todas', all.length],
          ['aguardando', 'Aguardando andamento', aguardando.length],
          ['andamento', 'Em andamento', andamento.length],
          ...(!isRestrictedAssessor() || concluidas.length ? [['concluida', 'Concluídas', concluidas.length]] : []),
          ...(!isRestrictedAssessor() || canceladas.length ? [['cancelada', 'Canceladas', canceladas.length]] : [])
        ]
        : [
          ['todas', 'Todas', all.length],
          ['sem_resp', 'Sem responsável', semResp.length],
          ['aguardando', 'Aguardando andamento', aguardando.length],
          ['andamento', 'Em andamento', andamento.length],
          ['concluida', 'Concluídas', concluidas.length],
          ['cancelada', 'Canceladas', canceladas.length]
        ]);
  const validStatusKeys = new Set(filters.map(([key]) => key));
  const active = validStatusKeys.has(state.filaStatus) ? state.filaStatus : 'todas';
  const list = sortTasks(buckets[active]
    .filter(t => !q || `${t.processo} ${taskTitle(t)} ${t.email?.assunto} ${t.descricao} ${taskAgrupador(t)} ${t.comarca} ${origemInfo(t).label} ${t.requesterName} ${t.assigneeName} ${t.email?.corpo}`.toLocaleLowerCase('pt-BR').includes(q)), active);
  const comarcas = COMARCAS[k] || [];
  const sub = isMeus ? 'Demandas dos painéis Secretaria e Assessoria atribuídas a você, que você solicitou ou que despachou.'
    : isAss
      ? ((state.me?.role === 'servidor' ? 'Apenas visualização para a Secretaria · ' : '')
        + (k === 'triagem' ? 'Demandas para despacho ainda sem regional definida. A gerência ou subgerência classifica.'
          : `Painel da Assessoria · Núcleo ${k.split('.')[0]} · Vara plantonista: ${varaPlantonista(k)}`))
      : (k === 'triagem' ? 'Demandas por e-mail, chat ou painel ainda sem regional definida. A gerência ou a subgerência classifica cada uma.'
        : `Painel da Secretaria · Núcleo ${k.split('.')[0]} · Vara plantonista: ${varaPlantonista(k)}`);
  const meusAssigned = allTasks().filter(t => t.assigneeId === state.uid && matchesOrigin(t) && matchesAgrupador(t) && (!showRetornoPill || matchesRetorno(t)) && matchesUrgent(t) && (isRestrictedAssessor() || matchesPainelFilter(t, state.meusPainel))).length;
  const meusRequested = allTasks().filter(t => t.requesterId === state.uid && matchesOrigin(t) && matchesAgrupador(t) && (!showRetornoPill || matchesRetorno(t)) && matchesUrgent(t) && (isRestrictedAssessor() || matchesPainelFilter(t, state.meusPainel))).length;
  const meusDespachadas = allTasks().filter(t => (t.history || []).some(h => h.uid === state.uid && h.action === 'despachar') && matchesOrigin(t) && matchesAgrupador(t) && (!showRetornoPill || matchesRetorno(t)) && matchesUrgent(t) && (isRestrictedAssessor() || matchesPainelFilter(t, state.meusPainel))).length;
  const showDespScope = isRestrictedAssessor() || classifica() || meusDespachadas > 0;
  const meusBase = state.meusScope === 'pedidas' ? 'Demandas que eu pedi'
    : state.meusScope === 'despachadas' ? 'Demandas despachadas por mim'
    : 'Minhas Demandas';
  const meusTitle = {
    todas: meusBase,
    sem_resp: `${meusBase} · Sem responsável`,
    aguardando: `${meusBase} · Aguardando andamento`,
    andamento: `${meusBase} · Em andamento`,
    concluida: `${meusBase} · Concluídas`,
    cancelada: `${meusBase} · Canceladas`
  }[active] || meusBase;
  const emptyTitle = {
    todas: 'Fila vazia',
    sem_resp: 'Nenhuma tarefa sem responsável',
    aguardando: 'Nenhuma tarefa aguardando andamento',
    andamento: 'Nenhuma tarefa em andamento',
    concluida: 'Nada concluído ainda',
    cancelada: 'Nenhuma tarefa cancelada'
  }[active] || 'Fila vazia';
  const unassignedCount = (isMeus || isAss) ? 0 : all.filter(t => t.status === 'pendente' && !t.assigneeId).length;
  const totalSecUnassigned = isSrv ? allTasks().filter(t => taskPainel(t) === 'servidores' && t.status === 'pendente' && !t.assigneeId).length : 0;
  const autoScope = `${painel}:${k}`;
  const hasAnyFilter = active !== 'todas' || state.agrupadorFilter !== 'todos' || state.originFilter !== 'todas' || state.onlyUrgent || (showRetornoPill && state.onlyRetorno) || (isMeus && !isRestrictedAssessor() && state.meusPainel !== 'todos') || Boolean(state.taskQuery.trim());
  const distributeBtns = !classifica() || !isSrv ? ''
    : (unassignedCount && totalSecUnassigned > unassignedCount
      ? `<button type="button" class="btn-secondary" data-action="open-auto-assign" data-scope="${esc(autoScope)}"><span class="material-icons-outlined">auto_awesome</span>Distribuir fila (${unassignedCount})</button>
         <button type="button" class="btn-secondary" data-action="open-auto-assign" data-scope="servidores:todas"><span class="material-icons-outlined">auto_awesome</span>Distribuir todas (${totalSecUnassigned})</button>`
      : unassignedCount
        ? `<button type="button" class="btn-secondary" data-action="open-auto-assign" data-scope="${esc(autoScope)}"><span class="material-icons-outlined">auto_awesome</span>Distribuir (${unassignedCount})</button>`
        : totalSecUnassigned
          ? `<button type="button" class="btn-secondary" data-action="open-auto-assign" data-scope="servidores:todas"><span class="material-icons-outlined">auto_awesome</span>Distribuir todas (${totalSecUnassigned})</button>`
          : '');
  return `
    <div class="new-view tasks-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">${isMeus ? 'assignment_ind' : isAss ? 'gavel' : k === 'triagem' ? 'help_center' : 'inbox'}</span></span>
        <div><span class="section-label">${isMeus ? 'Minhas Demandas' : isAss ? 'Painel da Assessoria' : 'Painel da Secretaria'}</span><h2>${isMeus ? meusTitle : k === 'triagem' ? 'Sem regional' : esc(filaNome(k))}</h2><p>${esc(sub)}</p></div>
        <div class="view-heading-actions">
          ${distributeBtns}
          ${isAss || isRestrictedAssessor() ? `<button type="button" class="btn-primary" data-action="new-task-global" data-painel="assessores" ${FILA_IDS.includes(k) ? `data-fila="${esc(k)}"` : (isRestrictedAssessor() && myAssessorRegionais()[0] ? `data-fila="${esc(myAssessorRegionais()[0])}"` : '')}><span class="material-icons-outlined">gavel</span>Nova demanda p/ Assessoria</button>`
            : `<button type="button" class="btn-secondary" data-action="new-task-global" data-painel="assessores" ${FILA_IDS.includes(k) ? `data-fila="${esc(k)}"` : ''}><span class="material-icons-outlined">gavel</span>Enviar p/ Assessoria</button>
               <button type="button" class="btn-primary" data-action="new-task-global" data-painel="servidores" ${FILA_IDS.includes(k) ? `data-fila="${esc(k)}"` : ''}><span class="material-icons-outlined">post_add</span>Nova solicitação</button>`}
        </div>
      </header>
      ${FILA_IDS.includes(k) ? `<details class="comarca-list" open><summary>Comarcas desta regional (${comarcas.length})</summary>
        <p>${comarcas.length ? comarcas.map(esc).join(' · ') : 'Nenhuma comarca definida ainda.'}</p></details>` : ''}
      ${isMeus ? `<div class="chat-tabs fila-toggle meus-scope">
        <button type="button" class="${state.meusScope === 'atribuidas' ? 'active' : ''}" data-action="meus-scope" data-scope="atribuidas">Atribuídas a mim (${meusAssigned})</button>
        <button type="button" class="${state.meusScope === 'pedidas' ? 'active' : ''}" data-action="meus-scope" data-scope="pedidas">Que eu pedi (${meusRequested})</button>
        ${showDespScope ? `<button type="button" class="${state.meusScope === 'despachadas' ? 'active' : ''}" data-action="meus-scope" data-scope="despachadas">Despachadas por mim (${meusDespachadas})</button>` : ''}
      </div>` : ''}
      ${chips.html}
      <div class="fila-toolbar">
        <div class="chat-tabs fila-toggle">
          ${filters.map(([key, label, count]) => `<button type="button" class="${active === key ? 'active' : ''}" data-action="fila-status" data-status="${key}">${label} (${count})</button>`).join('')}
        </div>
        ${isMeus && !isRestrictedAssessor() ? `<select id="meus-painel" class="origin-select" aria-label="Filtrar por painel">
          <option value="todos" ${state.meusPainel === 'todos' ? 'selected' : ''}>Todos painéis</option>
          <option value="servidores" ${state.meusPainel === 'servidores' ? 'selected' : ''}>Painel Secretaria</option>
          <option value="assessores" ${state.meusPainel === 'assessores' ? 'selected' : ''}>Com Assessoria</option>
        </select>` : ''}
        ${!chips.hasSubjectPills ? agrupadorFilterMarkup() : ''}
        ${originFilterMarkup()}
        ${sortSelectMarkup()}
        ${viewToggleMarkup()}
        <button type="button" class="btn-secondary ${hasAnyFilter ? 'btn-clear-active' : ''}" data-action="clear-filters" ${hasAnyFilter ? '' : 'disabled'} title="Limpar todos os filtros e exibir tudo"><span class="material-icons-outlined">filter_alt_off</span>Limpar filtros</button>
        <label class="search-control task-search"><span class="material-icons-outlined">search</span>
          <input id="task-search" type="search" placeholder="Buscar por processo, assunto, comarca, origem, remetente ou texto" value="${esc(state.taskQuery)}" autocomplete="off"></label>
      </div>
      ${taskCollectionMarkup(list, `<div class="empty-list"><div><span class="material-icons-outlined">${isAss ? 'gavel' : 'inbox'}</span><strong>${emptyTitle}</strong><p>${isAss ? 'Demandas encaminhadas ou criadas para a Assessoria aparecem aqui.' : 'Demandas chegam por e-mail, pelo chat, pelos painéis ou retornam da Assessoria.'}</p>${hasAnyFilter ? '<button type="button" class="btn-secondary empty-clear-btn" data-action="clear-filters"><span class="material-icons-outlined">filter_alt_off</span>Limpar filtros e exibir tudo</button>' : ''}</div></div>`, {
        contextPainel: isMeus ? null : painel,
        contextFila: isMeus ? null : k
      })}
    </div>`;
}

// Regional por número ("5", "5.1", "regional 5"), romano ("V", "V.1", "núcleo V") ou comarca, sem acento.
function buscarRegional(texto, allowedIds = null) {
  const q = semAcento(texto).replace(/\s+/g, ' ');
  if (!q) return { regionais: [], comarcas: [] };
  const pool = allowedIds || visibleFilaIds();
  const poolSet = new Set(pool);
  const regionais = pool.filter(id => {
    const [rom, s] = id.split('.');
    const num = numero(id).split('.')[0];
    const chaves = [num, rom, `${num}.${s}`, `${rom}.${s}`, `regional ${num}`, `regional ${num}.${s}`, `nucleo ${rom}`, `nucleo ${num}`].map(semAcento);
    return chaves.includes(q) || (q.length >= 3 && `regional ${num}.${s}`.startsWith(q));
  });
  const comarcas = q.length < 2 ? [] : Object.entries(COMARCAS)
    .filter(([id]) => poolSet.has(id))
    .flatMap(([id, lista]) => lista.filter(c => semAcento(c).includes(q)).map(c => ({ comarca: c, id })))
    .sort((a, b) => Number(semAcento(b.comarca).startsWith(q)) - Number(semAcento(a.comarca).startsWith(q)) || a.comarca.localeCompare(b.comarca, 'pt-BR'))
    .slice(0, 60);
  return { regionais, comarcas };
}

function distribuicaoMarkup() {
  const q = semAcento(state.adminQuery);
  const allApproved = [...state.users.values()].filter(u => u.status === 'aprovado' && (u.role || 'servidor') !== 'assessor')
    .sort((a, b) => Number(userAutoConfig(b).recebe) - Number(userAutoConfig(a).recebe) || a.name.localeCompare(b.name, 'pt-BR'));
  const approved = allApproved.filter(u => !q || semAcento(`${u.name} ${u.email} ${u.etiqueta || ''}`).includes(q));
  const ativos = allApproved.filter(u => userAutoConfig(u).recebe).length;
  const filaOpts = ['triagem', ...visibleFilaIds()];
  return `
    <div class="new-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">tune</span></span>
        <div>
          <span class="section-label">Distribuição automática</span>
          <h2>Regras de recebimento (${ativos} ativo${ativos === 1 ? '' : 's'})</h2>
          <p>Defina quem recebe demandas automaticamente no Painel da Secretaria, de quais regionais, qual origem e o limite máximo de tarefas em aberto. A Assessoria não participa da distribuição automática.</p>
        </div>
        <div class="view-heading-actions">
          <button type="button" class="btn-secondary" data-action="auto-bulk-recebe" data-mode="servidores"><span class="material-icons-outlined">how_to_reg</span>Ativar servidores</button>
          <button type="button" class="btn-secondary" data-action="auto-bulk-recebe" data-mode="nenhum"><span class="material-icons-outlined">pause_circle</span>Pausar todos</button>
        </div>
      </header>
      <div class="admin-toolbar">
        <label class="search-control task-search"><span class="material-icons-outlined">search</span>
          <input id="admin-user-search" type="search" placeholder="Buscar participante por nome, e-mail ou etiqueta" value="${esc(state.adminQuery)}" autocomplete="off"></label>
      </div>
      <div class="dist-list">${approved.map(u => {
        const cfg = userAutoConfig(u);
        const w = userWorkload(u.id);
        const atLimit = cfg.limite != null && w.open >= cfg.limite;
        const self = u.id === state.uid;
        return `<article class="dist-card ${cfg.recebe ? '' : 'paused'}">
          <div class="dist-card-head">
            <span class="avatar">${esc(initials(u.name))}</span>
            <span class="admin-who">
              <strong>${esc(u.name)}${self ? ' (você)' : ''} ${userTagMarkup(u.id)}</strong>
              <small>${roleNome(u.role)} · ${w.open} em aberto · ${w.total} no plantão${atLimit ? ' · <span class="dist-badge-limit">No limite</span>' : ''}</small>
            </span>
            <label class="dist-switch ${cfg.recebe ? 'on' : ''}">
              <input type="checkbox" data-change="auto-recebe" data-uid="${esc(u.id)}" ${cfg.recebe ? 'checked' : ''}>
              <span>${cfg.recebe ? 'Recebe automaticamente' : 'Pausado'}</span>
            </label>
          </div>
          <div class="dist-controls">
            <label class="dist-field"><span>Etiqueta:</span>
              <input list="etiqueta-presets" maxlength="80" value="${esc(u.etiqueta || '')}" placeholder="Ex.: Servidor Plantonista" data-change="etiqueta" data-uid="${esc(u.id)}" aria-label="Etiqueta de ${esc(u.name)}">
            </label>
            <label class="dist-field"><span>Origem:</span>
              <select data-change="auto-origens" data-uid="${esc(u.id)}" aria-label="Origem para ${esc(u.name)}">
                <option value="todas" ${cfg.origens === 'todas' ? 'selected' : ''}>Todas as origens</option>
                <option value="email" ${cfg.origens === 'email' ? 'selected' : ''}>Somente E-mail</option>
                <option value="chat" ${cfg.origens === 'chat' ? 'selected' : ''}>Somente Chat</option>
                <option value="painel" ${cfg.origens === 'painel' ? 'selected' : ''}>Somente Painel</option>
              </select>
            </label>
            <label class="dist-field"><span>Limite em aberto:</span>
              <input type="number" min="1" max="999" placeholder="Sem limite" value="${cfg.limite ?? ''}" data-change="auto-limite" data-uid="${esc(u.id)}" aria-label="Limite em aberto de ${esc(u.name)}">
            </label>
          </div>
          <div class="dist-regions">
            <span class="dist-regions-label">Regionais atendidas</span>
            <div class="dist-chips">
              <button type="button" class="region-chip ${cfg.regionais.length === 0 ? 'active' : ''}" data-action="toggle-auto-regional" data-uid="${esc(u.id)}" data-fila="todas">Todas</button>
              ${filaOpts.map(id => `<button type="button" class="region-chip ${cfg.regionais.includes(id) ? 'active' : ''}" data-action="toggle-auto-regional" data-uid="${esc(u.id)}" data-fila="${esc(id)}">${id === 'triagem' ? 'Sem regional' : esc(filaNome(id))}</button>`).join('')}
            </div>
          </div>
        </article>`;
      }).join('') || '<div class="empty-list"><div><span class="material-icons-outlined">group_off</span><strong>Nenhum usuário aprovado</strong></div></div>'}</div>
    </div>`;
}

function agrupadoresMarkup() {
  const list = [...state.agrupadores.values()]
    .sort((a, b) => Number(b.ativo !== false) - Number(a.ativo !== false) || String(a.nome || '').localeCompare(String(b.nome || ''), 'pt-BR'));
  const ativos = list.filter(a => a.ativo !== false).length;
  return `
    <div class="new-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">workspaces</span></span>
        <div>
          <span class="section-label">Organização</span>
          <h2>Assuntos (${ativos} ativo${ativos === 1 ? '' : 's'})</h2>
          <p>Cadastre os assuntos padronizados utilizados ao criar demandas, encaminhar à Assessoria, devolver à Secretaria e filtrar os painéis.</p>
        </div>
      </header>
      <form id="agrupador-create-form" class="agrupador-create-form">
        <input name="nome" required maxlength="80" placeholder="Nome do assunto (ex.: Alvará de soltura, Progressão, Livramento condicional)" autocomplete="off" aria-label="Nome do novo assunto">
        <button type="submit" class="btn-primary"><span class="material-icons-outlined">add</span>Adicionar assunto</button>
      </form>
      <div class="dist-list">${list.map(a => {
        const ativo = a.ativo !== false;
        const openCount = allTasks().filter(t => isOpen(t) && taskAgrupador(t) === a.nome).length;
        return `<article class="agrupador-row ${ativo ? '' : 'inactive'}">
          <input class="agrupador-name-input" data-change="agrupador-nome" data-id="${esc(a.id)}" maxlength="80" value="${esc(a.nome || '')}" aria-label="Nome do assunto">
          <span class="agrupador-meta">${openCount} em aberto</span>
          <label class="dist-switch ${ativo ? 'on' : ''}">
            <input type="checkbox" data-change="agrupador-ativo" data-id="${esc(a.id)}" ${ativo ? 'checked' : ''}>
            <span>${ativo ? 'Ativo' : 'Inativo'}</span>
          </label>
          <button type="button" class="btn-danger-soft" data-action="delete-agrupador" data-id="${esc(a.id)}" title="Excluir assunto"><span class="material-icons-outlined">delete_outline</span>Excluir</button>
        </article>`;
      }).join('') || '<div class="empty-list"><div><span class="material-icons-outlined">workspaces</span><strong>Nenhum assunto cadastrado</strong><p>Adicione acima o primeiro assunto para liberar a criação e organização das demandas.</p></div></div>'}</div>
    </div>`;
}

function adminMarkup() {
  if (state.adminFilter === 'agrupadores' && state.me?.role === 'gerencia') return agrupadoresMarkup();
  if (state.adminFilter === 'distribuicao' || state.me?.role !== 'gerencia') return distribuicaoMarkup();
  if (state.adminFilter === 'emails-fora-periodo') return emailReviewMarkup();
  if (state.adminFilter === 'relatorios') return reportMarkup();
  if (state.adminFilter === 'redistribuir') return redistributeMarkup();
  if (state.adminFilter === 'arquivar') return bulkArchiveMarkup();
  if (state.adminFilter === 'arquivadas') return archivedMarkup();
  const statusTab = ['pendente', 'aprovado', 'recusado'].includes(state.adminFilter) ? state.adminFilter : 'pendente';
  const allUsers = [...state.users.values()];
  const countPend = allUsers.filter(u => u.status === 'pendente').length;
  const countAprov = allUsers.filter(u => u.status === 'aprovado').length;
  const countRec = allUsers.filter(u => u.status === 'recusado').length;
  const q = semAcento(state.adminQuery);
  const byStatus = allUsers.filter(u => u.status === statusTab);
  const list = byStatus
    .filter(u => state.adminRoleFilter === 'todos' || (u.role || 'servidor') === state.adminRoleFilter)
    .filter(u => !q || semAcento(`${u.name} ${u.email} ${u.etiqueta || ''} ${u.marcador || ''} ${roleNome(u.role)}`).includes(q))
    .sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
  const visFilas = visibleFilaIds();
  const emptyMsg = statusTab === 'pendente'
    ? ['Nenhum acesso aguardando aprovação', 'Novos usuários que entrarem com conta Google aparecerão aqui para aprovação.']
    : statusTab === 'recusado'
      ? ['Nenhum acesso recusado', 'Usuários recusados ou bloqueados ficam listados aqui caso precisem ser reativados.']
      : ['Nenhum usuário encontrado', 'Ajuste a busca ou o filtro de cargo para ver outros usuários aprovados.'];
  return `
    <div class="new-view">
      <header class="view-heading">
        <span class="brand-mark"><span class="material-icons-outlined">group</span></span>
        <div>
          <span class="section-label">Gerência · Pessoas e acessos</span>
          <h2>Usuários do plantão</h2>
          <p>Aprove ou recuse acessos e atribua as regionais dos assessores por período: .1 = 18/12/2026 às 18h–28/12 às 18h; .2 = 28/12 às 18h–06/01/2027 (inclusive). Demandas abertas permanecem na fila original; a gerência acompanha os dois períodos.</p>
        </div>
      </header>
      <div class="overview-panel-tabs" role="tablist" aria-label="Status dos usuários">
        <button type="button" class="ov-panel-tab ${statusTab === 'pendente' ? 'active' : ''} ${countPend ? 'has-alert' : ''}" data-action="admin-filter" data-filter="pendente"><span class="material-icons-outlined">hourglass_top</span>Aguardando aprovação <b>${countPend}</b></button>
        <button type="button" class="ov-panel-tab ${statusTab === 'aprovado' ? 'active' : ''}" data-action="admin-filter" data-filter="aprovado"><span class="material-icons-outlined">verified_user</span>Aprovados <b>${countAprov}</b></button>
        <button type="button" class="ov-panel-tab ${statusTab === 'recusado' ? 'active' : ''}" data-action="admin-filter" data-filter="recusado"><span class="material-icons-outlined">person_off</span>Recusados <b>${countRec}</b></button>
      </div>
      <div class="admin-toolbar">
        <label class="search-control task-search"><span class="material-icons-outlined">search</span>
          <input id="admin-user-search" type="search" placeholder="Buscar por nome, e-mail ou etiqueta" value="${esc(state.adminQuery)}" autocomplete="off"></label>
        <select id="admin-role-filter" class="origin-select" aria-label="Filtrar por cargo">
          <option value="todos" ${state.adminRoleFilter === 'todos' ? 'selected' : ''}>Todos os cargos (${byStatus.length})</option>
          ${Object.entries(ROLES).map(([r, nome]) => `<option value="${r}" ${state.adminRoleFilter === r ? 'selected' : ''}>${esc(nome)} (${byStatus.filter(u => (u.role || 'servidor') === r).length})</option>`).join('')}
        </select>
      </div>
      <div class="admin-user-list">${list.map(u => {
        const self = u.id === state.uid;
        const role = u.role || 'servidor';
        const isAss = role === 'assessor';
        const assRegs = userAssessorRegionais(u);
        const assFilaOpts = FILA_IDS.filter(id => visFilas.includes(id) || assRegs.includes(id));
        const btn = (status, icon, label, cls = 'btn-secondary') =>
          `<button type="button" class="${cls}" data-action="set-user" data-uid="${esc(u.id)}" data-status="${status}" ${self ? 'disabled' : ''}><span class="material-icons-outlined">${icon}</span>${label}</button>`;
        const showGmailField = statusTab === 'aprovado';
        return `<article class="admin-user-card st-${esc(u.status)}">
          <div class="admin-user-head">
            <span class="avatar">${esc(initials(u.name))}</span>
            <div class="admin-user-identity">
              <div class="admin-user-name-line">
                <strong>${esc(u.name)}${self ? ' (você)' : ''}</strong>
                <span class="role-pill role-${esc(role)}">${esc(roleNome(role))}</span>
                ${userTagMarkup(u.id)}
              </div>
              <span class="admin-user-email">${esc(u.email)}</span>
            </div>
            <div class="admin-actions">
              ${u.status !== 'aprovado' ? btn('aprovado', 'how_to_reg', 'Aprovar', 'btn-success') : ''}
              ${u.status !== 'recusado' ? btn('recusado', 'person_off', u.status === 'aprovado' ? 'Bloquear' : 'Recusar', 'btn-danger-soft') : ''}
            </div>
          </div>
          <div class="admin-user-fields">
            <label class="admin-field">
              <span><span class="material-icons-outlined">work_outline</span>Cargo no plantão</span>
              <select data-change="user-role" data-uid="${esc(u.id)}" aria-label="Cargo de ${esc(u.name)}" ${self ? 'disabled' : ''}>
                ${Object.entries(ROLES).map(([r, nome]) => `<option value="${r}" ${r === role ? 'selected' : ''}>${nome}</option>`).join('')}
              </select>
            </label>
            <label class="admin-field">
              <span><span class="material-icons-outlined">badge</span>Etiqueta de identificação</span>
              <input list="etiqueta-presets" data-change="etiqueta" data-uid="${esc(u.id)}" maxlength="80" value="${esc(u.etiqueta || '')}" placeholder="Ex.: Servidor Plantonista" aria-label="Etiqueta de ${esc(u.name)}">
            </label>
            ${showGmailField ? `<label class="admin-field">
              <span><span class="material-icons-outlined">label</span>Marcador no Gmail</span>
              <input data-change="marcador" data-uid="${esc(u.id)}" maxlength="60" value="${esc(u.marcador || '')}" placeholder="${esc(u.name)}" aria-label="Marcador no Gmail de ${esc(u.name)}">
            </label>` : ''}
          </div>
          ${isAss ? `<div class="admin-assessor-regions">
            <div class="admin-assessor-head">
              <span class="material-icons-outlined">gavel</span>
              <span>Regionais que este assessor enxerga e despacha (${assRegs.length}):</span>
              ${assRegs.length ? '' : '<span class="admin-assessor-warn">Selecione ao menos uma regional</span>'}
            </div>
            <div class="dist-chips">
              ${assFilaOpts.map(id => `<button type="button" class="region-chip ${assRegs.includes(id) ? 'active' : ''}" data-action="toggle-assessor-regional" data-uid="${esc(u.id)}" data-fila="${esc(id)}">${esc(filaNome(id))}</button>`).join('')}
            </div>
          </div>` : ''}
        </article>`;
      }).join('') || `<div class="empty-list"><div><span class="material-icons-outlined">done_all</span><strong>${emptyMsg[0]}</strong><p>${emptyMsg[1]}</p></div></div>`}</div>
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
  const chat = state.tab === 'chats';
  const reg = state.tab === 'regionais' || state.tab === 'assessores';
  const curPainel = state.tab === 'assessores' ? 'assessores' : 'servidores';
  const activeFila = curPainel === 'assessores' ? state.assessorFila : state.fila;
  const solo = ['geral', 'meus'].includes(state.tab);
  const searchWrap = $('.chat-sidebar .search-control');
  const searchInput = $('#conversation-search');
  searchWrap.hidden = !(chat || reg);
  if (chat || reg) {
    searchInput.placeholder = reg ? 'Buscar comarca ou regional…' : 'Buscar conversas';
    const expected = reg ? state.busca : state.query;
    if (document.activeElement !== searchInput && searchInput.value !== expected) searchInput.value = expected;
  }
  $('#new-conv-btn').hidden = !chat;
  $('#sidebar-expand').hidden = solo || !state.sidebarCollapsed;
  $('.chat-layout').classList.toggle('solo', solo);
  $('.chat-layout').classList.toggle('sidebar-collapsed', !solo && state.sidebarCollapsed);
  const [titulo, sub] = {
    regionais: ['Secretaria', 'Busque comarca ou escolha a fila'],
    assessores: ['Assessoria', 'Demandas para despacho por regional'],
    admin: state.me?.role === 'gerencia' ? ['Gerência', 'Acessos e configurações'] : ['Distribuição', 'Regras automáticas']
  }[state.tab] || ['Mensagens', 'Plantão judicial'];
  $('#sidebar-title').textContent = titulo;
  $('#sidebar-sub').textContent = sub;
  document.querySelectorAll('#topnav [data-tab]').forEach(b => {
    const on = b.dataset.tab === state.tab;
    b.classList.toggle('active', on);
    b.setAttribute('aria-selected', String(on));
  });

  if (reg) {
    const restrictedAss = curPainel === 'assessores' && isRestrictedAssessor();
    const allowedIds = restrictedAss ? myAssessorRegionais() : visibleFilaIds();
    const filaPreview = all => {
      const semResp = all.filter(t => t.status === 'pendente' && !t.assigneeId).length;
      const aguard = all.filter(t => t.status === 'pendente' && Boolean(t.assigneeId)).length;
      const and = all.filter(t => t.status === 'andamento').length;
      const done = all.filter(t => t.status === 'concluida').length;
      if (curPainel === 'assessores') {
        return aguard ? `${semResp} s/ resp. · ${aguard} aguard. · ${and} em and.` : `${semResp} s/ resp. · ${and} em and.`;
      }
      return aguard ? `${semResp} s/ resp. · ${aguard} aguard. · ${and} em and.` : `${semResp} s/ resp. · ${and} em and. · ${done} concl.`;
    };
    const triagemItem = () => {
      const all = filaAll('triagem', curPainel);
      const pend = all.filter(t => t.status === 'pendente').length;
      return sideItem({
        action: 'fila', attrs: `data-fila="triagem" data-painel="${curPainel}"`, active: activeFila === 'triagem',
        icon: '<span class="material-icons-outlined">help_center</span>',
        iconClass: 'supervision',
        title: 'Sem regional<span class="kind-tag">Triagem</span>',
        preview: filaPreview(all),
        badge: pend, unread: (curPainel === 'assessores' ? state.me?.role === 'assessor' || classifica() : classifica()) && pend > 0
      });
    };
    const filaItem = (k, title = `${esc(filaNome(k))}<span class="kind-tag">Núcleo ${k.split('.')[0]}</span>`, customPreview = null) => {
      const all = filaAll(k, curPainel);
      const pend = all.filter(t => t.status === 'pendente').length;
      return sideItem({
        action: 'fila', attrs: `data-fila="${k}" data-painel="${curPainel}"`, active: activeFila === k,
        icon: `<span class="roman">${numero(k)}</span>`,
        iconClass: 'group', title,
        preview: customPreview ?? filaPreview(all),
        badge: pend
      });
    };
    if (restrictedAss && !allowedIds.length) {
      list.innerHTML = '<div class="empty-list"><div><span class="material-icons-outlined">place</span><strong>Nenhuma regional atribuída</strong><p>A gerência define suas regiões na aba Gerência.</p></div></div>';
      return;
    }
    if (state.busca.trim()) {
      const { regionais, comarcas } = buscarRegional(state.busca, allowedIds);
      const parts = [];
      const qNorm = semAcento(state.busca);
      if (!restrictedAss && qNorm.length >= 2 && ('sem regional'.includes(qNorm) || 'triagem'.includes(qNorm))) {
        parts.push('<div class="sidebar-section-label">Triagem</div>', triagemItem());
      }
      if (regionais.length) {
        parts.push('<div class="sidebar-section-label">Regionais</div>', ...regionais.map(k => filaItem(k)));
      }
      if (comarcas.length) {
        parts.push('<div class="sidebar-section-label">Comarcas</div>', ...comarcas.map(r =>
          filaItem(r.id, esc(r.comarca), `${filaNome(r.id)} · Núcleo ${r.id.split('.')[0]}`)));
      }
      list.innerHTML = parts.join('') || '<div class="empty-list"><div><span class="material-icons-outlined">search_off</span><strong>Nenhuma comarca ou regional encontrada</strong></div></div>';
      return;
    }
    const totalSecUnassigned = curPainel === 'servidores' && classifica()
      ? allTasks().filter(t => taskPainel(t) === 'servidores' && t.status === 'pendente' && !t.assigneeId).length
      : 0;
    const autoAllBtn = totalSecUnassigned
      ? `<button type="button" class="sidebar-auto-btn" data-action="open-auto-assign" data-scope="servidores:todas" title="Distribuir todas as demandas sem responsável da Secretaria"><span class="material-icons-outlined">auto_awesome</span><span>Distribuir todas</span><b>${totalSecUnassigned}</b></button>`
      : '';
    list.innerHTML = autoAllBtn + (restrictedAss ? allowedIds.map(k => filaItem(k)) : [triagemItem(), ...allowedIds.map(k => filaItem(k))]).join('');
    return;
  }
  if (state.tab === 'admin') {
    const isBoss = state.me?.role === 'gerencia';
    const items = [];
    if (isBoss) {
      const allUsers = [...state.users.values()];
      const nPend = allUsers.filter(u => u.status === 'pendente').length;
      const nAprov = allUsers.filter(u => u.status === 'aprovado').length;
      const inUsers = ['pendente', 'aprovado', 'recusado'].includes(state.adminFilter);
      items.push('<div class="sidebar-section-label">Pessoas e acessos</div>');
      items.push(sideItem({
        action: 'admin-filter', attrs: `data-filter="${nPend ? 'pendente' : 'aprovado'}"`,
        icon: '<span class="material-icons-outlined">group</span>', iconClass: 'group',
        title: 'Usuários',
        preview: nPend ? `${nPend} pendente(s) · ${nAprov} aprovado(s)` : `${nAprov} aprovado(s)`,
        badge: nPend, unread: nPend > 0, active: inUsers
      }));
      items.push('<div class="sidebar-section-label">Configurações do plantão</div>');
      const ativosAg = activeAgrupadores().length;
      items.push(sideItem({
        action: 'admin-filter', attrs: 'data-filter="agrupadores"',
        icon: '<span class="material-icons-outlined">workspaces</span>', iconClass: 'group',
        title: 'Assuntos', preview: `${ativosAg} ativo(s)`,
        active: state.adminFilter === 'agrupadores'
      }));
      items.push('<div class="sidebar-section-label">Demandas</div>');
      const emailsPendentes = [...state.pendingEmails.values()].filter(email => email.status === 'pendente').length;
      items.push(sideItem({
        action: 'admin-filter', attrs: 'data-filter="emails-fora-periodo"',
        icon: '<span class="material-icons-outlined">mark_email_unread</span>', iconClass: 'supervision',
        title: 'E-mails fora do período', preview: `${emailsPendentes} aguardando análise`,
        badge: emailsPendentes, unread: emailsPendentes > 0, active: state.adminFilter === 'emails-fora-periodo'
      }));
      items.push(sideItem({
        action: 'admin-filter', attrs: 'data-filter="relatorios"',
        icon: '<span class="material-icons-outlined">assessment</span>', iconClass: 'group',
        title: 'Relatórios', preview: 'Recebidas e concluídas por período',
        active: state.adminFilter === 'relatorios'
      }));
      items.push(sideItem({
        action: 'admin-filter', attrs: 'data-filter="redistribuir"',
        icon: '<span class="material-icons-outlined">swap_horiz</span>', iconClass: 'group',
        title: 'Redistribuir demandas', preview: 'Passar as de uma pessoa aos demais',
        active: state.adminFilter === 'redistribuir'
      }));
      items.push(sideItem({
        action: 'admin-filter', attrs: 'data-filter="arquivar"',
        icon: '<span class="material-icons-outlined">archive</span>', iconClass: 'group',
        title: 'Arquivar em massa', preview: `${allTasks().length} demanda(s) nos painéis`,
        active: state.adminFilter === 'arquivar'
      }));
      const arquivadas = archivedTasks().length;
      items.push(sideItem({
        action: 'admin-filter', attrs: 'data-filter="arquivadas"',
        icon: '<span class="material-icons-outlined">inventory_2</span>', iconClass: 'group',
        title: 'Arquivadas', preview: `${arquivadas} demanda(s)`,
        active: state.adminFilter === 'arquivadas'
      }));
    } else {
      items.push('<div class="sidebar-section-label">Configurações do plantão</div>');
    }
    const ativos = [...state.users.values()].filter(u => u.status === 'aprovado' && (u.role || 'servidor') !== 'assessor' && userAutoConfig(u).recebe).length;
    items.push(sideItem({
      action: 'admin-filter', attrs: 'data-filter="distribuicao"',
      icon: '<span class="material-icons-outlined">tune</span>', iconClass: 'supervision',
      title: 'Distribuição automática', preview: `${ativos} participante(s) ativo(s)`,
      active: state.adminFilter === 'distribuicao' || !isBoss
    }));
    list.innerHTML = items.join('');
    return;
  }
  list.innerHTML = chatList().map(id => {
    const chat = state.chats.get(id);
    const prefix = chat?.lastAuthorId === state.uid ? 'Você' : chat?.lastAuthorName?.split(' ')[0];
    return sideItem({
      action: 'open-chat', attrs: `data-chat-id="${esc(id)}"`,
      icon: id === 'geral' ? '<span class="material-icons-outlined">groups</span>' : esc(initials(state.users.get(otherUid(id))?.name)),
      iconClass: id === 'geral' ? 'group' : '', title: `${esc(chatTitle(id))}${id === 'geral' ? '<span class="kind-tag">Geral</span>' : userTagMarkup(otherUid(id))}`,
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

  if (state.tab === 'geral') main.innerHTML = overviewMarkup();
  else if (state.tab === 'regionais') main.innerHTML = filasMarkup(state.fila, 'servidores');
  else if (state.tab === 'assessores') main.innerHTML = filasMarkup(state.assessorFila, 'assessores');
  else if (state.tab === 'meus') main.innerHTML = filasMarkup('meus');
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
  syncBulkSelection();
}

function renderDetailDialog() {
  const dlg = $('#task-detail-dialog');
  if (!state.detailTaskId || !dlg?.open) return;
  const task = state.tasks.get(state.detailTaskId);
  if (!task) { dlg.close(); return; }
  const body = $('#task-detail-body');
  body.innerHTML = taskCard(task, { showChat: Boolean(task.chatId), inModal: true });
  hydrateImages(body);
}

function emailReviewMarkup() {
  const emails = [...state.pendingEmails.values()]
    .filter(email => email.status === 'pendente')
    .sort((a, b) => (toDate(b.recebidoEm)?.getTime() || 0) - (toDate(a.recebidoEm)?.getTime() || 0));
  return `<div class="new-view">
    <header class="view-heading">
      <span class="brand-mark"><span class="material-icons-outlined">mark_email_unread</span></span>
      <div><span class="section-label">Gerência · Revisão</span><h2>E-mails fora do período (${emails.length})</h2>
        <p>Analise o conteúdo e os anexos antes de importar. Escolha o período/fila de destino; a importação cria a demanda nos painéis.</p></div>
    </header>
    ${emails.length ? `<div class="review-email-list">${emails.map(email => {
      const period = state.reviewPeriods.get(email.id) || null;
      const suggestion = email.comarcaSugerida ? `Sugestão de comarca: ${esc(email.comarcaSugerida)}` : '';
      return `<article class="review-email-card">
        <div class="review-email-head"><div><strong>${esc(email.assunto || '(sem assunto)')}</strong>
          <span>${esc(email.de || 'Remetente desconhecido')} · ${esc(fmtFull(email.recebidoEm))}</span></div>
          <span class="status-pill st-pendente">Aguardando análise</span></div>
        ${suggestion ? `<p class="review-email-suggestion">${suggestion}</p>` : ''}
        <details class="review-email-body"><summary>Ver mensagem completa</summary><pre>${esc(email.corpo || '(sem texto)')}</pre></details>
        ${(email.anexos || []).map(file => `<button type="button" class="file-chip" data-action="open-file" data-path="${esc(file.path)}" data-name="${esc(file.name)}" data-type="${esc(file.contentType)}">
          <span class="material-icons-outlined">${file.contentType === 'application/pdf' ? 'picture_as_pdf' : 'attach_file'}</span>
          <span><strong>${esc(file.name)}</strong><small>${fmtSize(file.size)}</small></span><span class="material-icons-outlined">open_in_new</span></button>`).join('')}
        <div class="review-email-actions">
          <label class="form-field"><span>Período/fila ao importar</span>
            <select data-change="review-period" data-id="${esc(email.id)}">
              <option value="" disabled ${period ? '' : 'selected'}>Selecione o período…</option>
              <option value="1" ${period === 1 ? 'selected' : ''}>1º período · 18/12 a 28/12</option>
              <option value="2" ${period === 2 ? 'selected' : ''}>2º período · 28/12 a 06/01</option>
            </select></label>
          <button type="button" class="btn-primary" data-action="import-review-email" data-id="${esc(email.id)}" ${period ? '' : 'disabled'}><span class="material-icons-outlined">move_to_inbox</span>Importar como demanda</button>
          <button type="button" class="btn-danger-soft" data-action="discard-review-email" data-id="${esc(email.id)}"><span class="material-icons-outlined">delete_outline</span>Descartar</button>
        </div>
      </article>`;
    }).join('')}</div>` : '<div class="empty-list"><div><span class="material-icons-outlined">mark_email_read</span><strong>Nenhum e-mail aguardando análise</strong><p>Novas mensagens recebidas fora do período aparecerão aqui.</p></div></div>'}
  </div>`;
}

function reportMarkup() {
  const tasks = allStoredTasks().filter(task => task.archiveReason !== 'demandas_de_teste');
  const periods = [
    { id: 1, title: '1º período · 18/12 a 28/12' },
    { id: 2, title: '2º período · 28/12 a 06/01' },
    { id: null, title: 'Sem período definido' }
  ];
  const rows = periods.map(period => {
    const matched = tasks.filter(task => taskPeriodo(task) === period.id);
    return { ...period, received: matched.length, completed: matched.filter(task => task.status === 'concluida').length };
  });
  const total = {
    received: rows.reduce((sum, row) => sum + row.received, 0),
    completed: rows.reduce((sum, row) => sum + row.completed, 0)
  };
  return `<div class="new-view">
    <header class="view-heading">
      <span class="brand-mark"><span class="material-icons-outlined">assessment</span></span>
      <div><span class="section-label">Gerência · Indicadores</span><h2>Relatórios de demandas</h2>
        <p>Contagem de demandas de e-mail, chat e painéis por período/fila. Arquivadas como “Demandas de teste” são excluídas; as demais permanecem nas estatísticas.</p></div>
    </header>
    <div class="report-table-wrap"><table class="report-table">
      <thead><tr><th>Período</th><th>Recebidas</th><th>Concluídas</th></tr></thead>
      <tbody>${rows.map(row => `<tr><th>${esc(row.title)}</th><td>${row.received}</td><td>${row.completed}</td></tr>`).join('')}
      <tr class="report-total"><th>Total</th><td>${total.received}</td><td>${total.completed}</td></tr></tbody>
    </table></div>
  </div>`;
}

function archivedMarkup() {
  const tasks = archivedTasks().sort((a, b) =>
    (toDate(b.archivedAt)?.getTime() || 0) - (toDate(a.archivedAt)?.getTime() || 0));
  return `<div class="new-view">
    <header class="view-heading">
      <span class="brand-mark"><span class="material-icons-outlined">inventory_2</span></span>
      <div><span class="section-label">Gerência · Arquivo</span><h2>Demandas arquivadas (${tasks.length})</h2>
        <p>Demandas arquivadas saem dos painéis ativos. Você pode restaurá-las para que voltem a aparecer.</p></div>
    </header>
    ${tasks.length ? `<div class="admin-user-list">${tasks.map(task => `<div class="archived-task-card">
      ${taskCard(task)}
      <p class="archive-reason">Motivo: <strong>${task.archiveReason === 'demandas_de_teste' ? 'Demandas de teste' : 'Demandas finalizadas'}</strong> · Arquivada ${esc(fmtFull(task.archivedAt))}</p>
      <button type="button" class="btn-secondary" data-action="restore-task" data-task-id="${esc(task.id)}"><span class="material-icons-outlined">unarchive</span>Restaurar demanda</button>
    </div>`).join('')}</div>` : '<div class="empty-list"><div><span class="material-icons-outlined">inventory_2</span><strong>Nenhuma demanda arquivada</strong></div></div>'}
  </div>`;
}

async function importarEmailPendente(id) {
  const email = state.pendingEmails.get(id);
  if (state.me?.role !== 'gerencia' || !email || email.status !== 'pendente') return;
  const periodo = Number(state.reviewPeriods.get(id));
  if (![1, 2].includes(periodo)) throw new Error('Selecione um período válido.');
  const taskId = `email_${email.gmailId}`;
  const taskRef = doc(db, 'tasks', taskId);
  const emailRef = doc(db, 'emailsForaPeriodo', id);
  const nucleoBase = FILA_IDS.includes(email.nucleoSugerido) ? email.nucleoSugerido.split('.')[0] : null;
  const nucleo = nucleoBase ? `${nucleoBase}.${periodo}` : 'triagem';
  const at = Timestamp.now();
  const recebidaEm = email.recebidoEm || at;
  const payload = {
    origem: 'email', chatId: null, members: [], nucleo, periodo,
    comarca: nucleo === 'triagem' ? '' : (email.comarcaSugerida || ''),
    classificacao: email.nucleoSugerido === 'triagem' ? 'revisao-gerencial' : 'comarca',
    candidatos: email.candidatos || [], processo: email.processoSugerido || '',
    tipo: 'Demanda recebida por e-mail', descricao: '', prioridade: 'normal',
    email: {
      de: email.de || '', assunto: email.assunto || '', corpo: email.corpo || '',
      recebidoEm: recebidaEm, anexos: email.anexos || [], gmailId: email.gmailId
    },
    requesterId: null, requesterName: String(email.de || '').replace(/<.*>/, '').trim() || email.de || '',
    assigneeId: null, assigneeName: null, status: 'pendente', notes: [],
    history: [
      { uid: 'email', name: 'E-mail', action: 'recebido', at: recebidaEm },
      { uid: state.uid, name: state.me.name, action: 'importado', at, note: `${periodo}º período` }
    ],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  await runTransaction(db, async transaction => {
    const [reviewSnap, taskSnap] = await Promise.all([transaction.get(emailRef), transaction.get(taskRef)]);
    if (!reviewSnap.exists() || reviewSnap.data().status !== 'pendente') {
      throw new Error('Este e-mail já foi analisado ou não está mais aguardando revisão.');
    }
    if (taskSnap.exists()) throw new Error('Já existe uma demanda criada para este e-mail.');
    transaction.set(taskRef, payload);
    transaction.update(emailRef, {
      status: 'importado', periodo, taskId, reviewedBy: state.uid, reviewedAt: serverTimestamp()
    });
  });
  toast(`E-mail importado para o ${periodo}º período`);
}

function redistributeMarkup() {
  const byPerson = new Map();
  for (const t of allTasks()) {
    if (!isOpen(t) || !t.assigneeId) continue;
    const p = byPerson.get(t.assigneeId) || { id: t.assigneeId, name: t.assigneeName, total: 0, andamento: 0, assessoria: 0 };
    p.total++;
    if (t.status === 'andamento') p.andamento++;
    if (taskPainel(t) === 'assessores') p.assessoria++;
    byPerson.set(p.id, p);
  }
  // Inclui quem perdeu o acesso: as demandas dessa pessoa também precisam de novo responsável.
  const people = [...byPerson.values()].map(p => ({ ...p, user: state.users.get(p.id) }))
    .sort((a, b) => b.total - a.total || String(a.name).localeCompare(String(b.name), 'pt-BR'));
  return `<div class="new-view">
    <header class="view-heading">
      <span class="brand-mark"><span class="material-icons-outlined">swap_horiz</span></span>
      <div><span class="section-label">Gerência · Demandas</span><h2>Redistribuir demandas</h2>
        <p>Passe as demandas em aberto de uma pessoa para os demais colaboradores. Você escolhe quem recebe e confere a prévia antes de confirmar.</p></div>
    </header>
    ${people.length ? `<div class="dist-list">${people.map(p => {
      const name = p.user?.name || p.name || 'Responsável';
      const detail = [p.user ? roleNome(p.user.role) : 'Usuário removido', p.user && p.user.status !== 'aprovado' ? 'Sem acesso' : '',
        `${p.total} em aberto`, `${p.andamento} em andamento`, p.assessoria ? `${p.assessoria} na Assessoria` : ''].filter(Boolean).join(' · ');
      return `<article class="dist-card"><div class="dist-card-head">
        <span class="avatar">${esc(initials(name))}</span>
        <span class="admin-who"><strong>${esc(name)}${p.id === state.uid ? ' (você)' : ''} ${userTagMarkup(p.id)}</strong><small>${esc(detail)}</small></span>
        <button type="button" class="btn-secondary" data-action="open-auto-assign" data-scope="pessoa:${esc(p.id)}"><span class="material-icons-outlined">swap_horiz</span>Redistribuir (${p.total})</button>
      </div></article>`;
    }).join('')}</div>` : '<div class="empty-list"><div><span class="material-icons-outlined">task_alt</span><strong>Ninguém tem demandas em aberto</strong></div></div>'}
  </div>`;
}

function bulkArchiveList() {
  const { query: busca, status, painel, fila } = state.bulkFilters;
  const q = semAcento(busca);
  return allTasks()
    .filter(t => status === 'todas' || (status === 'abertas' ? isOpen(t) : t.status === status))
    .filter(t => painel === 'todos' || taskPainel(t) === painel)
    .filter(t => fila === 'todas' || taskNucleo(t) === fila)
    .filter(t => !q || semAcento([taskTitle(t), t.tipo, taskAgrupador(t), t.processo, t.descricao, t.comarca, t.requesterName,
      t.assigneeName, t.email?.assunto, t.email?.de, t.email?.corpo].filter(Boolean).join(' ')).includes(q))
    .sort((a, b) => (toDate(b.createdAt)?.getTime() || 0) - (toDate(a.createdAt)?.getTime() || 0));
}

function bulkArchiveMarkup() {
  const list = bulkArchiveList();
  // Só vale o que está na tela: o que saiu do filtro deixa de estar selecionado.
  const visible = new Set(list.map(t => t.id));
  state.bulkSelected = new Set([...state.bulkSelected].filter(id => visible.has(id)));
  const n = state.bulkSelected.size;
  const f = state.bulkFilters;
  const option = (value, label, current) => `<option value="${esc(value)}" ${value === current ? 'selected' : ''}>${esc(label)}</option>`;
  return `<div class="new-view">
    <header class="view-heading">
      <span class="brand-mark"><span class="material-icons-outlined">archive</span></span>
      <div><span class="section-label">Gerência · Arquivo</span><h2>Arquivar em massa</h2>
        <p>Filtre, selecione as demandas e arquive todas de uma vez. Elas saem dos painéis e podem ser restauradas em “Arquivadas”.</p></div>
    </header>
    <div class="admin-toolbar">
      <label class="search-control task-search"><span class="material-icons-outlined">search</span>
        <input id="bulk-search" type="search" placeholder="Buscar por processo, assunto, comarca, pessoa ou texto" value="${esc(f.query)}" autocomplete="off"></label>
      <select class="origin-select" data-bulk-filter="status" aria-label="Filtrar por status">
        ${option('todas', 'Todos os status', f.status)}${option('abertas', 'Em aberto', f.status)}${Object.entries(STATUS).map(([id, st]) => option(id, st.label, f.status)).join('')}
      </select>
      <select class="origin-select" data-bulk-filter="painel" aria-label="Filtrar por painel">
        ${option('todos', 'Todos os painéis', f.painel)}${option('servidores', 'Secretaria', f.painel)}${option('assessores', 'Assessoria', f.painel)}
      </select>
      <select class="origin-select" data-bulk-filter="fila" aria-label="Filtrar por regional">
        ${option('todas', 'Todas as regionais', f.fila)}${option('triagem', 'Sem regional', f.fila)}${FILA_IDS.map(id => option(id, filaNome(id), f.fila)).join('')}
      </select>
    </div>
    ${list.length ? `<div class="bulk-bar">
      <label class="bulk-all"><input type="checkbox" id="bulk-select-all" ${n === list.length ? 'checked' : ''}><span>Selecionar todas (${list.length})</span></label>
      <span id="bulk-count" aria-live="polite">${bulkCountLabel(n)}</span>
      <button type="button" class="btn-primary" id="bulk-archive-btn" data-action="bulk-archive" ${n && !state.bulkRunning ? '' : 'disabled'}><span class="material-icons-outlined">archive</span>Arquivar selecionadas</button>
    </div>
    <div class="bulk-list">${list.map(t => {
      const s = taskDisplayStatus(t);
      const sub = [t.processo, taskPainel(t) === 'assessores' ? 'Assessoria' : 'Secretaria', filaNome(taskNucleo(t)), t.comarca,
        `Resp.: ${t.assigneeName || 'Sem responsável'}`, fmt(t.createdAt)].filter(Boolean).map(esc).join(' · ');
      return `<div class="bulk-row">
        <label><input type="checkbox" data-bulk-id="${esc(t.id)}" ${state.bulkSelected.has(t.id) ? 'checked' : ''}>
          <span class="bulk-row-text"><strong>${esc(taskTitle(t))}</strong><small>${sub}</small></span></label>
        <span class="status-pill ${esc(s.cls)}"><span class="material-icons-outlined">${s.icon}</span>${s.label}</span>
        <button type="button" class="btn-link" data-action="open-detail" data-task-id="${esc(t.id)}">Ver</button>
      </div>`;
    }).join('')}</div>` : '<div class="empty-list"><div><span class="material-icons-outlined">inbox</span><strong>Nenhuma demanda encontrada</strong><p>Ajuste a busca ou os filtros.</p></div></div>'}
  </div>`;
}

const bulkCountLabel = n => (n ? `${n} selecionada(s)` : 'Nenhuma selecionada');

// Atualiza só a barra e as caixas, sem redesenhar a lista (preserva foco e rolagem).
function syncBulkSelection() {
  const boxes = [...document.querySelectorAll('[data-bulk-id]')];
  boxes.forEach(box => { box.checked = state.bulkSelected.has(box.dataset.bulkId); });
  const n = state.bulkSelected.size;
  const all = $('#bulk-select-all');
  if (!all) return;
  all.checked = n > 0 && n === boxes.length;
  all.indeterminate = n > 0 && n < boxes.length;
  $('#bulk-count').textContent = bulkCountLabel(n);
  $('#bulk-archive-btn').disabled = !n || state.bulkRunning;
}

function openArchiveDialog(ids) {
  const tasks = ids.map(id => state.tasks.get(id)).filter(t => t && !t.archivedAt);
  if (state.me?.role !== 'gerencia' || !tasks.length) return;
  state.archiveIds = tasks.map(t => t.id);
  const [first] = tasks;
  const open = tasks.filter(isOpen).length;
  const many = tasks.length > 1;
  $('#archive-form').reset();
  $('#archive-title').textContent = many ? `Arquivar ${tasks.length} demandas` : 'Arquivar demanda';
  $('#archive-sub').textContent = many ? 'O motivo escolhido vale para todas as selecionadas.'
    : `${taskTitle(first)}${first.processo ? ` · Proc. ${first.processo}` : ''}`;
  $('#archive-warning').hidden = !open;
  $('#archive-warning-text').textContent = many
    ? `${open} de ${tasks.length} ainda não foram concluídas nem canceladas e sairão dos painéis.`
    : 'Esta demanda ainda não foi concluída nem cancelada e sairá dos painéis.';
  $('#archive-task-dialog').showModal();
}

async function arquivarDemandas(ids, motivo) {
  if (state.me?.role !== 'gerencia') return;
  if (state.bulkRunning) { toast('Aguarde: ainda há demandas sendo arquivadas.'); return; }
  const labels = { demandas_de_teste: 'Demandas de teste', demandas_finalizadas: 'Demandas finalizadas' };
  if (!labels[motivo]) throw new Error('Motivo de arquivamento inválido.');
  const pending = ids.filter(id => state.tasks.has(id) && !state.tasks.get(id).archivedAt);
  if (!pending.length) return;
  const update = () => ({
    archivedAt: serverTimestamp(), archiveReason: motivo, archivedBy: state.uid,
    history: arrayUnion({ uid: state.uid, name: state.me.name, action: 'arquivar', at: Timestamp.now(), note: labels[motivo] }),
    updatedAt: serverTimestamp()
  });
  const CHUNK = 100;
  let done = 0;
  let lastError = null;
  state.bulkRunning = true;
  syncBulkSelection();
  try {
    for (let i = 0; i < pending.length; i += CHUNK) {
      const chunk = pending.slice(i, i + CHUNK);
      if (pending.length > CHUNK) toast(`Arquivando… ${done} de ${pending.length}`, 0);
      try {
        const batch = writeBatch(db);
        chunk.forEach(id => batch.update(doc(db, 'tasks', id), update()));
        await batch.commit();
        done += chunk.length;
      } catch (batchError) {
        // O lote falha inteiro por causa de uma só demanda (ex.: já arquivada por outra pessoa): tenta uma a uma.
        lastError = batchError;
        const results = await Promise.allSettled(chunk.map(id => updateDoc(doc(db, 'tasks', id), update())));
        done += results.filter(r => r.status === 'fulfilled').length;
      }
    }
  } finally {
    state.bulkRunning = false;
    syncBulkSelection();
  }
  if (!done) throw lastError;
  const failed = pending.length - done;
  if (failed) console.error(lastError);
  toast(failed ? `${done} demanda(s) arquivada(s); ${failed} não puderam ser arquivadas.`
    : (done === 1 ? 'Demanda arquivada' : `${done} demandas arquivadas`), failed ? 6000 : 2400);
}

async function restaurarDemanda(taskId) {
  const task = state.tasks.get(taskId);
  if (state.me?.role !== 'gerencia' || !task?.archivedAt) return;
  await updateDoc(doc(db, 'tasks', taskId), {
    archivedAt: null, archiveReason: null, archivedBy: null,
    history: arrayUnion({ uid: state.uid, name: state.me.name, action: 'desarquivar', at: Timestamp.now() }),
    updatedAt: serverTimestamp()
  });
  toast('Demanda restaurada aos painéis');
}

function openTaskDetail(taskId) {
  if (!state.tasks.has(taskId)) return;
  state.detailTaskId = taskId;
  const dlg = $('#task-detail-dialog');
  if (!dlg.open) dlg.showModal();
  renderDetailDialog();
}

function currentRouteHash() {
  if (state.tab === 'regionais') return `#regionais/${state.fila || FILA_IDS[0]}`;
  if (state.tab === 'assessores') return state.assessorFila ? `#assessores/${state.assessorFila}` : '#assessores';
  if (state.tab === 'chats') return `#chats/${state.chatId || 'geral'}`;
  return `#${state.tab}`;
}

function syncHash(replace = false) {
  if (!state.booted) return;
  const target = currentRouteHash();
  if (location.hash === target) return;
  try {
    if (replace) history.replaceState(null, '', target);
    else history.pushState(null, '', target);
  } catch { /* sem history */ }
}

function applyHash() {
  const raw = location.hash.replace(/^#\/?/, '').trim();
  if (!raw) return false;
  const [tab, param] = raw.split('/');
  if (tab === 'geral' || tab === 'meus') {
    state.tab = tab;
    return true;
  }
  if (tab === 'triagem') {
    if (isRestrictedAssessor()) { state.tab = 'assessores'; ensureValidAssessorFila(); return true; }
    state.tab = 'regionais';
    state.fila = 'triagem';
    return true;
  }
  if (tab === 'regionais') {
    if (isRestrictedAssessor()) { state.tab = 'assessores'; ensureValidAssessorFila(); return true; }
    state.tab = 'regionais';
    if (param === 'triagem' || FILA_IDS.includes(param)) state.fila = param;
    return true;
  }
  if (tab === 'assessores') {
    state.tab = 'assessores';
    if (isRestrictedAssessor()) {
      const allowed = myAssessorRegionais();
      state.assessorFila = allowed.includes(param) ? param : (allowed[0] || null);
    } else if (param === 'triagem' || FILA_IDS.includes(param)) {
      state.assessorFila = param;
    }
    return true;
  }
  if (tab === 'admin' && classifica()) {
    state.tab = 'admin';
    if (param === 'distribuicao' || state.me?.role !== 'gerencia') state.adminFilter = 'distribuicao';
    return true;
  }
  if (tab === 'chats') {
    const cid = param || 'geral';
    if (cid === 'geral' || cid.split('_').includes(state.uid)) openChat(cid, { pushHash: false });
    else openChat('geral', { pushHash: false });
    return true;
  }
  return false;
}

function renderStats() {
  const unread = chatList().filter(isUnread).length;
  $('#stat-unread').textContent = unread;
  const triagem = allTasks().filter(t => taskPainel(t) === 'servidores' && taskNucleo(t) === 'triagem' && t.status === 'pendente').length;
  const assRegs = myAssessorRegionais();
  const assPend = allTasks().filter(t => taskPainel(t) === 'assessores' && t.status === 'pendente' && (!isRestrictedAssessor() || assRegs.includes(taskNucleo(t)))).length;
  const meus = myOpenTasks().length;
  $('#stat-open').textContent = classifica() ? triagem : meus;
  $('#stat-open-label').textContent = classifica() ? 'sem classificação' : 'com você';
  const statBtn = $('#stat-open-btn');
  statBtn.dataset.action = classifica() ? 'fila' : 'tab';
  statBtn.dataset.fila = 'triagem';
  statBtn.dataset.painel = 'servidores';
  statBtn.dataset.tab = 'meus';
  const badge = (id, n) => { const b = $(id); b.hidden = !n; b.textContent = n > 99 ? '99+' : n; };
  badge('#badge-triagem', classifica() ? triagem : 0);
  badge('#badge-assessores', assPend);
  badge('#badge-meus', meus);
  badge('#badge-chat', unread);
  $('#tab-secretaria').hidden = isRestrictedAssessor();
  $('#tab-admin').hidden = !classifica();
  $('#tab-admin .nav-label').textContent = state.me?.role === 'gerencia' ? 'Gerência' : 'Distribuição';
  const pending = [...state.users.values()].filter(u => u.status === 'pendente').length;
  badge('#badge-admin', state.me?.role === 'gerencia' ? pending : 0);
  const total = unread + (classifica() ? triagem : 0) + (state.me?.role === 'assessor' ? assPend : 0) + (state.me?.role === 'gerencia' ? pending : 0);
  document.title = total ? `(${total}) Chat Plantão` : 'Chat Plantão';
}

function renderAll() {
  if (!state.booted) return;
  ensureValidAssessorFila();
  renderStats();
  renderSidebar();
  renderMain();
  renderDetailDialog();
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
  onSnapshot(collection(db, 'agrupadores'), snap => {
    state.agrupadores = new Map(snap.docs.map(d => [d.id, snapData(d)]));
    renderAll();
  }, e => fail(e, 'carregar os assuntos'));
  if (state.me?.role === 'gerencia') {
    onSnapshot(collection(db, 'emailsForaPeriodo'), snap => {
      state.pendingEmails = new Map(snap.docs.map(d => [d.id, snapData(d)]));
      renderAll();
    }, e => fail(e, 'carregar e-mails fora do período'));
  }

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

  // shortcut: carrega todas as solicitações (e-mail, painel e chat) em uma única assinatura.
  let firstTasks = true;
  onSnapshot(collection(db, 'tasks'), snap => {
    snap.docChanges().forEach(c => {
      if (c.type === 'removed') { state.tasks.delete(c.doc.id); return; }
      const prev = state.tasks.get(c.doc.id);
      const next = snapData(c.doc);
      state.tasks.set(c.doc.id, next);
      if (!firstTasks && c.type === 'added') {
        const orig = taskOrigem(next);
        const p = taskPainel(next);
        if (orig === 'email') {
          if ((next.nucleo === 'triagem' && classifica()) || (state.tab === 'regionais' && next.nucleo === state.fila)) {
            notify(`Novo pedido · ${filaNome(next.nucleo)}`, next.email?.assunto || taskTitle(next), next.id);
          }
        } else if (next.requesterId !== state.uid) {
          if (next.assigneeId === state.uid) {
            notify('Nova demanda atribuída a você', `${taskTitle(next)}${next.processo ? ` · Proc. ${next.processo}` : ''}`, `new-${next.id}`);
          } else if (p === 'assessores' && ((state.me?.role === 'assessor' && myAssessorRegionais().includes(taskNucleo(next))) || classifica())) {
            notify(`Nova demanda p/ Assessoria · ${filaNome(taskNucleo(next))}`, taskTitle(next), `painel-${next.id}`);
          } else if (p === 'servidores' && state.me?.role !== 'assessor' && ((taskNucleo(next) === 'triagem' && classifica()) || (state.tab === 'regionais' && taskNucleo(next) === state.fila))) {
            notify(`Nova demanda · ${filaNome(taskNucleo(next))}`, taskTitle(next), `painel-${next.id}`);
          }
        }
      } else if (c.type === 'modified' && prev) {
        if (prev.assigneeId !== state.uid && next.assigneeId === state.uid && next.status === 'pendente') {
          notify(taskPainel(prev) === 'assessores' && taskPainel(next) === 'servidores' ? 'Retorno da assessoria para você' : 'Tarefa designada para você', `${next.tipo}${next.processo ? ` · Proc. ${next.processo}` : ''}`, `assign-${next.id}`);
        } else if (taskPainel(prev) !== 'assessores' && taskPainel(next) === 'assessores' && state.me?.role === 'assessor' && myAssessorRegionais().includes(taskNucleo(next))) {
          notify('Demanda enviada para Assessoria', `${next.tipo}${next.processo ? ` · Proc. ${next.processo}` : ''}`, `ass-${next.id}`);
        } else if (taskPainel(prev) === 'assessores' && taskPainel(next) === 'servidores' && state.me?.role !== 'assessor' && !next.assigneeId) {
          notify(`Retorno da assessoria · ${filaNome(taskNucleo(next))}`, `${next.tipo}${next.processo ? ` · Proc. ${next.processo}` : ''}`, `desp-${next.id}`);
        }
      }
    });
    firstTasks = false;
    renderAll();
  }, e => fail(e, 'carregar as demandas'));

  state.fila = visibleFilaIds()[0] || FILA_IDS[0];
  state.assessorFila = isRestrictedAssessor() ? (myAssessorRegionais()[0] || null) : 'triagem';
  $('#topnav').hidden = false;
  openChat('geral', { pushHash: false });
  if (!applyHash()) {
    if (state.me?.role === 'assessor') { state.tab = 'assessores'; ensureValidAssessorFila(); }
    else if (classifica()) { state.tab = 'regionais'; state.fila = 'triagem'; }
    else state.tab = 'meus';
  }
  syncHash(true);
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
    const myTag = String(state.me.etiqueta || '').trim();
    pill.title = myTag ? `${state.me.name} · ${myTag}` : state.me.name;
    pill.innerHTML = `<span class="material-icons-outlined">${state.me.role === 'assessor' ? 'gavel' : state.me.role === 'servidor' ? 'person' : 'admin_panel_settings'}</span> ${esc(state.me.name.split(' ')[0])} · ${esc(myTag || roleNome(state.me.role))}`;
    if (state.me.status === 'aprovado') { boot(); renderAll(); return; }
    if (state.booted) { location.reload(); return; }
    gate(state.me.status === 'recusado'
      ? `<span class="brand-mark"><span class="material-icons-outlined">block</span></span><h1>Acesso não autorizado</h1><p>A gerência não liberou o acesso para <strong>${esc(state.me.email)}</strong>.</p>`
      : `<span class="brand-mark"><span class="material-icons-outlined">hourglass_top</span></span><span class="section-label">Cadastro recebido</span><h1>Aguardando aprovação</h1><p>Seu acesso (<strong>${esc(state.me.email)}</strong>) foi registrado. Assim que a gerência aprovar, o sistema abre automaticamente nesta tela.</p>`);
  }, e => fail(e, 'carregar seu perfil'));
});

/* ---------- Eventos ---------- */

function openAssuntoDialog(taskId, mode = 'definir') {
  const task = state.tasks.get(taskId);
  if (!task || !isOpen(task) || !canActOnTask(task)) return;
  state.dialogTask = taskId;
  state.assuntoMode = mode;
  const form = $('#assunto-form');
  form.reset();
  const isAssumir = mode === 'assumir';
  $('#assunto-icon').textContent = isAssumir ? 'front_hand' : 'workspaces';
  $('#assunto-kicker').textContent = isAssumir ? 'Assumir demanda' : 'Assunto da demanda';
  $('#assunto-title').textContent = isAssumir ? 'Defina o assunto para assumir' : 'Definir assunto';
  const baseSub = `${taskTitle(task)}${task.processo ? ` · Proc. ${task.processo}` : ''}`;
  $('#assunto-sub').textContent = isAssumir
    ? `${baseSub} — É obrigatório definir um assunto antes de assumir esta demanda.`
    : baseSub;
  const ok = populateAgrupadorSelect($('#assunto-select'), $('#assunto-hint'), {
    required: true, selected: taskAgrupador(task)
  });
  const submit = $('#assunto-submit');
  submit.disabled = !ok;
  submit.innerHTML = isAssumir
    ? '<span class="material-icons-outlined">front_hand</span> Definir e assumir'
    : '<span class="material-icons-outlined">check</span> Salvar assunto';
  $('#assunto-dialog').showModal();
}

async function submitAssunto(form) {
  const task = state.tasks.get(state.dialogTask);
  if (!task || !isOpen(task) || !canActOnTask(task)) return false;
  const data = Object.fromEntries(new FormData(form));
  const nextAg = (data.agrupador || '').trim();
  if (!nextAg) {
    toast('Selecione um assunto.');
    return false;
  }
  const at = Timestamp.now();
  const isAssumir = state.assuntoMode === 'assumir';
  if (isAssumir) {
    if (task.status !== 'pendente' || (task.assigneeId && task.assigneeId !== state.uid)) {
      toast('Esta demanda não está disponível para assumir.');
      return false;
    }
    const entry = { uid: state.uid, name: state.me.name, action: 'assumir', at, paraAgrupador: nextAg };
    const update = {
      agrupador: nextAg,
      assigneeId: state.uid,
      assigneeName: state.me.name,
      status: 'andamento',
      history: arrayUnion(entry),
      updatedAt: serverTimestamp()
    };
    const batch = writeBatch(db);
    batch.update(doc(db, 'tasks', task.id), update);
    if (canPostToTaskChat(task)) {
      const text = `${state.me.name} assumiu “${task.tipo}” · Proc. ${task.processo} · assunto: ${nextAg}`;
      await sendMessage(task.chatId, { kind: 'system', taskId: task.id, action: 'assumir', text: text.slice(0, 4000) }, batch);
    } else {
      await batch.commit();
    }
    return `Assunto “${nextAg}” definido e demanda assumida`;
  }
  if (taskAgrupador(task) === nextAg) return 'noop';
  const entry = { uid: state.uid, name: state.me.name, action: 'assunto', at, paraAgrupador: nextAg };
  await updateDoc(doc(db, 'tasks', task.id), {
    agrupador: nextAg,
    history: arrayUnion(entry),
    updatedAt: serverTimestamp()
  });
  return `Assunto definido: ${nextAg}`;
}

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

function userOptionLabel(u) {
  const { open } = userWorkload(u.id);
  const suffix = u.id === state.uid ? ' (você)' : '';
  const tag = String(u.etiqueta || '').trim();
  return `${u.name}${suffix}${tag ? ` · ${tag}` : ''} · ${open} em aberto`;
}

function fillClassifyAssignees(task, fila) {
  const assignField = $('#classify-assignee-field');
  const assignSel = $('#classify-assignee');
  if (!isOpen(task)) {
    assignField.hidden = true;
    assignSel.innerHTML = '<option value=""></option>';
    return;
  }
  const prev = assignSel.value;
  assignField.hidden = false;
  const simulated = FILA_IDS.includes(fila) ? { ...task, nucleo: fila } : task;
  const people = eligibleUsersForTask(simulated);
  const autoUser = pickEquitableUser(simulated);
  const keepLabel = task.assigneeName ? `Manter responsável atual (${task.assigneeName})` : 'Não designar agora';
  const autoOpt = autoUser
    ? `<option value="__auto__">⚡ Automático — menos demandas recebidas (${esc(autoUser.name)} · ${userWorkload(autoUser.id).received} no histórico)</option>`
    : '';
  const currentAutoUser = pickEquitableUser(simulated, 'current');
  const currentAutoOpt = currentAutoUser
    ? `<option value="__auto_current__">⚖ Automático — menor carga atual (${esc(currentAutoUser.name)} · ${userWorkload(currentAutoUser.id).open} em aberto)</option>`
    : '';
  assignSel.innerHTML = `<option value="">${esc(keepLabel)}</option>${autoOpt}${currentAutoOpt}`
    + people.map(u => `<option value="${esc(u.id)}">${esc(userOptionLabel(u))}</option>`).join('');
  if (prev && [...assignSel.options].some(o => o.value === prev)) assignSel.value = prev;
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
  $('#classify-assignee').value = '';
  fillClassifyAssignees(task, atual);
  $('#classify-dialog').showModal();
}

async function classificarTask(form) {
  const task = state.tasks.get(state.dialogTask);
  const { fila, comarca, regime, assignee: pick } = Object.fromEntries(new FormData(form));
  const at = Timestamp.now();
  const chosen = !pick || !isOpen(task) ? null
    : (isAutoAssignee(pick)
      ? pickEquitableUser({ ...task, nucleo: fila }, autoAssigneeStrategy(pick))
      : state.users.get(pick));
  const willAssign = Boolean(chosen && chosen.id !== (task.assigneeId || null));
  const histEntries = [{ uid: state.uid, name: state.me.name, action: 'mover', at, para: fila, comarca }];
  const update = {
    nucleo: fila, periodo: filaPeriodo(fila) || taskPeriodo(task),
    comarca, regime: regime === 'nao-sei' ? null : regime, updatedAt: serverTimestamp()
  };
  if (willAssign) {
    update.assigneeId = chosen.id;
    update.assigneeName = chosen.name;
    update.status = 'pendente';
    histEntries.push({
      uid: state.uid, name: state.me.name, action: 'designar', at,
      destinatario: chosen.name, destinatarioId: chosen.id, ...(isAutoAssignee(pick) ? { auto: true } : {})
    });
  }
  update.history = arrayUnion(...histEntries);
  const batch = writeBatch(db);
  batch.update(doc(db, 'tasks', task.id), update);
  if (canPostToTaskChat(task)) {
    const proc = task.processo ? ` · Proc. ${task.processo}` : '';
    const extra = willAssign ? ` e designou para ${chosen.name}` : '';
    const text = `${state.me.name} atribuiu “${task.tipo}”${proc} à ${filaNome(fila)} · ${comarca}${extra}`;
    await sendMessage(task.chatId, { kind: 'system', taskId: task.id, action: 'mover', text: text.slice(0, 4000) }, batch);
  } else {
    await batch.commit();
  }
  return willAssign ? `Atribuído à ${filaNome(fila)} e designado para ${chosen.name}` : `Pedido atribuído à ${filaNome(fila)}`;
}

function openAssignDialog(taskId) {
  const task = state.tasks.get(taskId);
  if (!task || !isOpen(task)) return;
  state.dialogTask = taskId;
  const form = $('#assign-form');
  form.reset();
  $('#assign-title').textContent = task.assigneeId ? 'Reatribuir tarefa' : 'Designar tarefa';
  $('#assign-sub').textContent = `${task.tipo}${task.processo ? ` · Proc. ${task.processo}` : ''}`;
  const people = eligibleUsersForTask(task);
  const autoUser = pickEquitableUser(task);
  const firstOpt = task.assigneeId
    ? '<option value="">Ninguém (devolver para a fila)</option>'
    : `<option value="" disabled selected>${people.length ? 'Escolha o responsável…' : (taskPainel(task) === 'assessores' ? 'Nenhum assessor vinculado a esta regional' : 'Nenhum responsável disponível')}</option>`;
  const autoOpt = autoUser
    ? `<option value="__auto__">⚡ Automático — menos demandas recebidas (${esc(autoUser.name)} · ${userWorkload(autoUser.id).received} no histórico)</option>`
    : '';
  const currentAutoUser = pickEquitableUser(task, 'current');
  const currentAutoOpt = currentAutoUser
    ? `<option value="__auto_current__">⚖ Automático — menor carga atual (${esc(currentAutoUser.name)} · ${userWorkload(currentAutoUser.id).open} em aberto)</option>`
    : '';
  $('#assign-user').innerHTML = firstOpt + autoOpt + currentAutoOpt + people.map(u => {
    const selected = u.id === task.assigneeId ? 'selected' : '';
    return `<option value="${esc(u.id)}" ${selected}>${esc(userOptionLabel(u))}</option>`;
  }).join('');
  $('#assign-dialog').showModal();
}

async function designarTask(form) {
  const task = state.tasks.get(state.dialogTask);
  if (!task || !isOpen(task)) return false;
  const data = Object.fromEntries(new FormData(form));
  const isAuto = isAutoAssignee(data.assignee);
  const autoUser = isAuto ? pickEquitableUser(task, autoAssigneeStrategy(data.assignee)) : null;
  if (isAuto && !autoUser) {
    toast('Nenhum usuário disponível para designação automática.');
    return false;
  }
  const nextUid = isAuto ? autoUser.id : (data.assignee || null);
  const note = (data.note || '').trim();
  const currentUid = task.assigneeId || null;
  if (nextUid === currentUid) {
    toast(nextUid ? 'Esta tarefa já está com esse responsável.' : 'Escolha um responsável.');
    return false;
  }
  const assignee = nextUid ? state.users.get(nextUid) : null;
  if (nextUid && !assignee) {
    toast('Usuário não encontrado.');
    return false;
  }
  const at = Timestamp.now();
  const action = assignee ? 'designar' : 'desatribuir';
  const entry = {
    uid: state.uid, name: state.me.name, action, at,
    ...(assignee ? { destinatario: assignee.name, destinatarioId: assignee.id } : {}),
    ...(isAuto ? { auto: true } : {}),
    ...(note ? { note } : {})
  };
  const update = {
    assigneeId: assignee ? assignee.id : null,
    assigneeName: assignee ? assignee.name : null,
    status: 'pendente',
    history: arrayUnion(entry),
    updatedAt: serverTimestamp(),
    ...(note ? { notes: arrayUnion({ uid: state.uid, name: state.me.name, text: note, at }) } : {})
  };
  const batch = writeBatch(db);
  batch.update(doc(db, 'tasks', task.id), update);
  if (canPostToTaskChat(task)) {
    const proc = task.processo ? ` · Proc. ${task.processo}` : '';
    const text = assignee
      ? `${state.me.name} designou “${task.tipo}”${proc} para ${assignee.name}${note ? ` — ${note}` : ''}`
      : `${state.me.name} devolveu “${task.tipo}”${proc} para a fila${note ? ` — ${note}` : ''}`;
    await sendMessage(task.chatId, { kind: 'system', taskId: task.id, action, text: text.slice(0, 4000) }, batch);
  } else {
    await batch.commit();
  }
  return assignee ? `Tarefa designada para ${assignee.name}` : 'Tarefa devolvida para a fila';
}

function parseAutoScope(scope) {
  if (scope === 'geral') return { kind: 'geral', painel: state.overviewPainel, fila: state.overviewFila };
  if (String(scope).startsWith('pessoa:')) return { kind: 'pessoa', uid: scope.slice('pessoa:'.length) };
  if (scope === 'servidores:todas') return { kind: 'todas_secretaria', painel: 'servidores', fila: 'todas' };
  const idx = String(scope || '').indexOf(':');
  if (idx > 0) return { kind: 'fila', painel: scope.slice(0, idx), fila: scope.slice(idx + 1) };
  return { kind: 'fila', painel: 'servidores', fila: scope };
}

function autoAssignTasksForScope(scope) {
  const parsed = parseAutoScope(scope);
  if (parsed.kind === 'pessoa') return allTasks().filter(t => isOpen(t) && t.assigneeId === parsed.uid);
  if (parsed.kind === 'todas_secretaria') {
    return allTasks().filter(t => taskPainel(t) === 'servidores' && t.status === 'pendente' && !t.assigneeId);
  }
  if (parsed.kind === 'geral') {
    if (parsed.painel === 'assessores') return [];
    const myRegs = myAssessorRegionais();
    return allTasks()
      .filter(matchesOrigin)
      .filter(matchesAgrupador)
      .filter(matchesRetorno)
      .filter(matchesUrgent)
      .filter(t => taskPainel(t) === 'servidores' && matchesPainelFilter(t, parsed.painel))
      .filter(t => parsed.fila === 'todas'
        || (parsed.fila === '__my_regions__' ? myRegs.includes(taskNucleo(t)) : taskNucleo(t) === parsed.fila))
      .filter(t => t.status === 'pendente' && !t.assigneeId);
  }
  if (parsed.painel === 'assessores') return [];
  return filaAll(parsed.fila, 'servidores').filter(matchesOrigin).filter(matchesAgrupador).filter(matchesRetorno).filter(matchesUrgent).filter(t => t.status === 'pendente' && !t.assigneeId);
}

// Plano do diálogo aberto, conferindo de novo se cada demanda ainda está na situação de origem.
function currentAutoAssignPlan() {
  const { taskIds, fromUid } = state.autoAssignScope;
  const tasks = taskIds.map(id => state.tasks.get(id)).filter(t => t && !t.archivedAt
    && (fromUid ? isOpen(t) && t.assigneeId === fromUid : t.status === 'pendente' && !t.assigneeId));
  const selectedIds = [...document.querySelectorAll('#auto-assign-users input[type="checkbox"]:checked')].map(el => el.value);
  const strategy = $('#auto-assign-strategy').value;
  return { selectedIds, strategy, ...planEquitableDistribution(tasks, selectedIds, strategy, fromUid ? userMatchesRedistribution : userMatchesTaskRules) };
}

function updateAutoAssignPreview() {
  if (!state.autoAssignScope) return;
  const { fromUid, fromName } = state.autoAssignScope;
  const { selectedIds, strategy, assignments, sim, skipped } = currentAutoAssignPlan();
  document.querySelectorAll('#auto-assign-users .auto-assign-row').forEach(row => {
    const uid = row.dataset.uid;
    const workload = userWorkload(uid);
    const info = sim.get(uid);
    const badge = $('.auto-assign-load', row);
    if (info && info.added > 0) {
      badge.textContent = strategy === 'received'
        ? `${workload.received} → ${info.received} recebidas (+${info.added})`
        : `${workload.open} → ${info.open} em aberto (+${info.added})`;
      badge.classList.add('will-add');
    } else {
      badge.textContent = strategy === 'received'
        ? `${workload.received} recebidas`
        : `${workload.open} em aberto`;
      badge.classList.remove('will-add');
    }
  });
  const submit = $('#auto-assign-submit');
  submit.disabled = !assignments.length;
  submit.innerHTML = `<span class="material-icons-outlined">auto_awesome</span> ${fromUid ? 'Redistribuir' : 'Distribuir'} (${assignments.length})`;
  const preview = $('#auto-assign-preview');
  if (!selectedIds.length) {
    preview.textContent = 'Selecione ao menos um participante para distribuir as tarefas.';
  } else if (!assignments.length) {
    preview.textContent = fromUid ? `Ninguém selecionado pode receber estas demandas (verifique regional, origem ou limite). Elas continuam com ${fromName}.`
      : 'Nenhuma tarefa elegível para os participantes selecionados (verifique regras de regional, origem ou limite em aberto).';
  } else {
    const criterion = strategy === 'received' ? 'pelo total histórico de demandas recebidas' : 'pela carga atualmente em aberto';
    preview.textContent = fromUid
      ? `${assignments.length} demanda(s) serão redistribuídas ${criterion} e voltam a Pendente até o novo responsável assumir.${skipped ? ` ${skipped} continuam com ${fromName}, por regra de regional, origem, limite ou conversa privada.` : ''}`
      : `${assignments.length} tarefa(s) serão distribuídas ${criterion} (mantendo status Pendente até cada servidor assumir).${skipped ? ` ${skipped} tarefa(s) ficaram de fora por regra de regional, origem, limite ou conversa privada.` : ''}`;
  }
}

function openAutoAssignDialog(scope) {
  const parsed = parseAutoScope(scope);
  const fromUid = parsed.kind === 'pessoa' ? parsed.uid : null;
  if (fromUid && state.me?.role !== 'gerencia') return;
  const tasks = autoAssignTasksForScope(scope);
  if (!tasks.length) { toast(fromUid ? 'Esta pessoa não tem demandas em aberto.' : 'Não há tarefas pendentes sem responsável neste filtro.'); return; }
  const fromName = fromUid ? (state.users.get(fromUid)?.name || tasks[0].assigneeName || 'Responsável') : '';
  const filaLabel = fromUid ? '' : parsed.kind === 'geral' ? 'Visão geral'
    : parsed.kind === 'todas_secretaria' ? 'Todas as regionais'
    : parsed.fila === 'triagem' ? 'Sem regional' : filaNome(parsed.fila);
  const label = parsed.kind === 'geral' ? filaLabel : `Painel Secretaria · ${filaLabel}`;
  state.autoAssignScope = { scope, painel: 'servidores', label, fromUid, fromName, taskIds: tasks.map(t => t.id) };
  $('#auto-assign-title').textContent = fromUid ? `Redistribuir demandas de ${fromName}` : 'Designação automática';
  $('#auto-assign-strategy').value = 'received';
  $('#auto-assign-sub').textContent = fromUid ? `${tasks.length} demanda(s) em aberto` : `${label} · ${tasks.length} tarefa(s) sem responsável`;
  $('#auto-assign-count').innerHTML = `<strong>${fromUid ? 'Quem vai receber?' : 'Quem participa da distribuição?'}</strong>`;
  const needsSec = !fromUid || tasks.some(t => taskPainel(t) === 'servidores');
  const needsAss = Boolean(fromUid) && tasks.some(t => taskPainel(t) === 'assessores');
  const approved = [...state.users.values()].filter(u => u.status === 'aprovado' && u.id !== fromUid
    && ((u.role || 'servidor') === 'assessor' ? needsAss : needsSec))
    .sort((a, b) => Number(userAutoConfig(b).recebe) - Number(userAutoConfig(a).recebe)
      || userWorkload(a.id).received - userWorkload(b.id).received || a.name.localeCompare(b.name, 'pt-BR'));
  $('#auto-assign-users').innerHTML = approved.map(u => {
    const isAss = u.role === 'assessor';
    const pre = isAss || userAutoConfig(u).recebe;
    const summary = isAss ? `Regionais: ${userAssessorRegionais(u).map(numero).join(', ') || 'nenhuma'}` : userAutoSummary(u);
    const w = userWorkload(u.id);
    return `<label class="auto-assign-row" data-uid="${esc(u.id)}">
      <input type="checkbox" value="${esc(u.id)}" data-role="${esc(u.role || 'servidor')}" data-default="${pre ? '1' : '0'}" ${pre ? 'checked' : ''}>
      <span class="auto-assign-name"><strong>${esc(u.name)}${u.id === state.uid ? ' (você)' : ''} ${userTagMarkup(u.id)}</strong><small>${roleNome(u.role)} · ${esc(summary)} · ${w.received} demandas recebidas</small></span>
      <span class="auto-assign-load">${w.received} recebidas</span>
    </label>`;
  }).join('') || `<div class="empty-list"><div><strong>${fromUid ? 'Nenhum outro colaborador disponível' : 'Nenhum servidor aprovado'}</strong></div></div>`;
  updateAutoAssignPreview();
  $('#auto-assign-dialog').showModal();
}

async function executeAutoAssign() {
  if (!state.autoAssignScope) return 0;
  const { fromUid, fromName } = state.autoAssignScope;
  if (fromUid && state.me?.role !== 'gerencia') return 0;
  const { assignments } = currentAutoAssignPlan();
  if (!assignments.length) return 0;
  const at = Timestamp.now();
  const CHUNK = 100;
  for (let i = 0; i < assignments.length; i += CHUNK) {
    const batch = writeBatch(db);
    for (const { task, user } of assignments.slice(i, i + CHUNK)) {
      const entry = {
        uid: state.uid, name: state.me.name, action: 'designar', at,
        destinatario: user.name, destinatarioId: user.id, auto: true,
        ...(fromUid ? { deResponsavel: fromName, deResponsavelId: fromUid } : {})
      };
      batch.update(doc(db, 'tasks', task.id), {
        assigneeId: user.id, assigneeName: user.name, status: 'pendente',
        history: arrayUnion(entry), updatedAt: serverTimestamp()
      });
      if (canPostToTaskChat(task)) {
        const proc = task.processo ? ` · Proc. ${task.processo}` : '';
        const text = (fromUid
          ? `${state.me.name} redistribuiu “${task.tipo}”${proc} de ${fromName} para ${user.name}`
          : `${state.me.name} designou “${task.tipo}”${proc} para ${user.name} (distribuição automática)`).slice(0, 4000);
        batch.set(doc(collection(db, 'chats', task.chatId, 'messages')), {
          authorId: state.uid, authorName: state.me.name, createdAt: serverTimestamp(),
          kind: 'system', taskId: task.id, action: 'designar', text
        });
        batch.set(doc(db, 'chats', task.chatId), {
          type: task.chatId === 'geral' ? 'geral' : 'direct',
          ...(task.chatId === 'geral' ? {} : { members: chatMembers(task.chatId) }),
          lastAt: serverTimestamp(), lastText: text.slice(0, 140),
          lastAuthorId: state.uid, lastAuthorName: state.me.name
        }, { merge: true });
      }
    }
    await batch.commit();
  }
  return assignments.length;
}

function fillTaskComarcas(fila) {
  const el = $('#task-comarca');
  if (!FILA_IDS.includes(fila)) {
    el.disabled = true;
    el.innerHTML = '<option value="">Sem comarca</option>';
    return;
  }
  el.disabled = false;
  el.innerHTML = '<option value="">Opcional…</option>' + comarcasDaFila(fila).map(c => `<option>${esc(c)}</option>`).join('');
}

function populateAgrupadorSelect(selectEl, hintEl, { required = false, selected = '', emptyLabel = 'Sem assunto' } = {}) {
  const active = activeAgrupadores().map(a => a.nome);
  const opts = [...active];
  const hasSelectedLegacy = Boolean(selected && !opts.includes(selected));
  if (required) {
    if (!opts.length && !hasSelectedLegacy) {
      selectEl.disabled = true;
      selectEl.required = true;
      selectEl.innerHTML = '<option value="" disabled selected>Nenhum assunto cadastrado</option>';
      if (hintEl) {
        hintEl.hidden = false;
        hintEl.textContent = 'Nenhum assunto ativo. Peça à gerência para cadastrar em Gerência → Assuntos.';
      }
      return false;
    }
    selectEl.disabled = false;
    selectEl.required = true;
    selectEl.innerHTML = `<option value="" disabled ${selected ? '' : 'selected'}>Escolha o assunto…</option>`
      + (hasSelectedLegacy ? `<option value="${esc(selected)}" selected>${esc(selected)} (inativo)</option>` : '')
      + opts.map(n => `<option value="${esc(n)}" ${n === selected ? 'selected' : ''}>${esc(n)}</option>`).join('');
    if (hintEl) hintEl.hidden = true;
    return true;
  }
  selectEl.disabled = false;
  selectEl.required = false;
  selectEl.innerHTML = `<option value="" ${selected ? '' : 'selected'}>${esc(emptyLabel)}</option>`
    + (hasSelectedLegacy ? `<option value="${esc(selected)}" selected>${esc(selected)} (inativo)</option>` : '')
    + opts.map(n => `<option value="${esc(n)}" ${n === selected ? 'selected' : ''}>${esc(n)}</option>`).join('');
  if (hintEl) hintEl.hidden = true;
  return true;
}

function refreshTaskAgrupador() {
  const field = $('#task-agrupador-field');
  const label = $('#task-agrupador-label');
  const sel = $('#task-agrupador');
  const hint = $('#task-agrupador-hint');
  const submit = $('#task-form button[type="submit"]');
  field.hidden = false;
  label.textContent = 'Assunto *';
  const ok = populateAgrupadorSelect(sel, hint, { required: true, selected: sel.value || '' });
  if (submit) submit.disabled = !ok;
}

function refreshTaskDialogHeader(painel) {
  const isAss = painel === 'assessores';
  $('#task-dialog-icon').textContent = isAss ? 'gavel' : 'post_add';
  $('#task-dialog-kicker').textContent = isAss ? 'Painel da Assessoria' : 'Nova solicitação';
  $('#task-dialog-title').textContent = isAss ? 'Enviar demanda para Assessoria' : 'Pedir providência em processo';
  $('#task-dialog-sub').textContent = isAss
    ? 'Selecione o assunto e informe o processo. A demanda entra no painel da Assessoria para despacho e retorno à Secretaria.'
    : 'Selecione o assunto e crie o card com status, regional, responsável e observações.';
  refreshTaskAgrupador();
}

function refreshTaskAssignees() {
  const chatId = state.newTaskChatId;
  const select = $('#task-assignee');
  const prev = select.value;
  if (chatId && chatId !== 'geral') {
    const other = state.users.get(otherUid(chatId));
    select.innerHTML = `<option value="${esc(otherUid(chatId))}">${esc(other ? userOptionLabel(other) : 'Participante')}</option>`;
    return;
  }
  const painel = $('#task-painel').value === 'assessores' ? 'assessores' : 'servidores';
  const fila = $('#task-fila').value || 'triagem';
  const origem = chatId ? 'chat' : 'painel';
  const prefRole = painel === 'assessores' ? 'assessor' : 'servidor';
  const people = eligibleUsersForTask({ origem, painel, chatId: chatId || null, members: [], nucleo: fila })
    .sort((a, b) => Number((b.role || 'servidor') === prefRole) - Number((a.role || 'servidor') === prefRole)
      || a.name.localeCompare(b.name, 'pt-BR'));
  const autoUser = pickEquitableUser({ origem, painel, chatId: chatId || null, members: [], nucleo: fila });
  const autoOpt = autoUser
    ? `<option value="__auto__">⚡ Automático — menos demandas recebidas (${esc(autoUser.name)} · ${userWorkload(autoUser.id).received} no histórico)</option>`
    : '';
  const currentAutoUser = pickEquitableUser({ origem, painel, chatId: chatId || null, members: [], nucleo: fila }, 'current');
  const currentAutoOpt = currentAutoUser
    ? `<option value="__auto_current__">⚖ Automático — menor carga atual (${esc(currentAutoUser.name)} · ${userWorkload(currentAutoUser.id).open} em aberto)</option>`
    : '';
  const anyLabel = painel === 'assessores'
    ? (fila === 'triagem'
      ? 'Qualquer assessor (selecione a regional p/ listar)'
      : (people.length ? 'Qualquer assessor desta regional' : 'Qualquer assessor (nenhum vinculado a esta regional)'))
    : 'Qualquer pessoa do plantão';
  select.innerHTML = `<option value="">${anyLabel}</option>${autoOpt}${currentAutoOpt}`
    + people.map(u => `<option value="${esc(u.id)}">${esc(userOptionLabel(u))}</option>`).join('');
  if (prev && [...select.options].some(o => o.value === prev)) select.value = prev;
}

// Para a Assessoria a regional é obrigatória; na Secretaria a demanda pode nascer sem regional (triagem).
function fillTaskFilas(painel, selected) {
  const sel = $('#task-fila');
  const isAss = painel === 'assessores';
  const allowed = isAss && isRestrictedAssessor() ? myAssessorRegionais() : FILA_IDS;
  const pre = allowed.includes(selected) ? selected : '';
  sel.required = isAss;
  $('#task-fila-label').textContent = isAss ? 'Regional *' : 'Regional';
  sel.innerHTML = (isAss
    ? `<option value="" disabled ${pre ? '' : 'selected'}>${allowed.length ? 'Escolha a regional…' : 'Nenhuma regional atribuída'}</option>`
    : `<option value="triagem" ${pre ? '' : 'selected'}>Sem regional (triagem)</option>`)
    + allowed.map(id => `<option value="${id}" ${id === pre ? 'selected' : ''}>${filaNome(id)} · Núcleo ${id.split('.')[0]}</option>`).join('');
}

function openTaskDialog({ chatId = null, defaultFila = 'triagem', defaultPainel = 'servidores' } = {}) {
  state.newTaskChatId = chatId;
  const form = $('#task-form');
  form.reset();
  const isPrivateDm = Boolean(chatId && chatId !== 'geral');
  const lockAssessor = isRestrictedAssessor() && !isPrivateDm;
  const painel = isPrivateDm ? 'servidores' : (lockAssessor || defaultPainel === 'assessores' ? 'assessores' : 'servidores');
  const painelSel = $('#task-painel');
  painelSel.value = painel;
  painelSel.disabled = isPrivateDm || lockAssessor;
  refreshTaskDialogHeader(painel);
  const myRegs = myAssessorRegionais();
  fillTaskFilas(painel, lockAssessor && !myRegs.includes(defaultFila) ? myRegs[0] : defaultFila);
  fillTaskComarcas($('#task-fila').value);
  $('#task-assignee').value = '';
  refreshTaskAssignees();
  $('#task-dialog').showModal();
}

function fillTransferComarcas(fila, selected = '') {
  const el = $('#transfer-comarca');
  if (!FILA_IDS.includes(fila)) {
    el.disabled = true;
    el.innerHTML = '<option value="">Sem comarca</option>';
    return;
  }
  el.disabled = false;
  el.innerHTML = '<option value="">Opcional…</option>' + comarcasDaFila(fila).map(c => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

function fillRegionComarcas(fila, selected = '') {
  const el = $('#region-comarca');
  if (!FILA_IDS.includes(fila)) {
    el.disabled = true;
    el.innerHTML = '<option value="">Sem comarca</option>';
    return;
  }
  el.disabled = false;
  el.innerHTML = '<option value="">Opcional…</option>' + comarcasDaFila(fila).map(c => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

function openRegionDialog(taskId) {
  const task = state.tasks.get(taskId);
  if (!canChangeTaskRegion(task)) return;
  state.dialogTask = taskId;
  $('#region-sub').textContent = `${task.tipo}${task.processo ? ` · Proc. ${task.processo}` : ''}`;
  const fila = taskNucleo(task);
  $('#region-fila').innerHTML = `<option value="triagem" ${fila === 'triagem' ? 'selected' : ''}>Sem regional (triagem)</option>`
    + FILA_IDS.map(id => `<option value="${id}" ${id === fila ? 'selected' : ''}>${filaNome(id)} · Núcleo ${id.split('.')[0]}</option>`).join('');
  fillRegionComarcas(fila, task.comarca || '');
  $('#region-dialog').showModal();
}

async function submitRegionChange(form) {
  const task = state.tasks.get(state.dialogTask);
  if (!canChangeTaskRegion(task)) return false;
  const { fila, comarca } = Object.fromEntries(new FormData(form));
  const nextFila = FILA_IDS.includes(fila) || fila === 'triagem' ? fila : 'triagem';
  const nextComarca = nextFila === 'triagem' ? '' : (comarca || '').trim();
  if (nextFila === taskNucleo(task) && nextComarca === (task.comarca || '')) {
    toast('Nenhuma alteração feita');
    return 'noop';
  }
  const at = Timestamp.now();
  const entry = {
    uid: state.uid, name: state.me.name, action: 'regional', at,
    para: nextFila, ...(nextComarca ? { comarca: nextComarca } : {})
  };
  const update = {
    nucleo: nextFila, comarca: nextComarca,
    ...(filaPeriodo(nextFila) ? { periodo: filaPeriodo(nextFila) } : {}),
    history: arrayUnion(entry), updatedAt: serverTimestamp()
  };
  const batch = writeBatch(db);
  batch.update(doc(db, 'tasks', task.id), update);
  if (canPostToTaskChat(task)) {
    const proc = task.processo ? ` · Proc. ${task.processo}` : '';
    const destination = `${filaNome(nextFila)}${nextComarca ? ` · ${nextComarca}` : ''}`;
    await sendMessage(task.chatId, {
      kind: 'system', taskId: task.id, action: 'regional',
      text: `${state.me.name} alterou a regional de “${task.tipo}”${proc} para ${destination}`
    }, batch);
  } else {
    await batch.commit();
  }
  return `Regional alterada para ${filaNome(nextFila)}${nextComarca ? ` · ${nextComarca}` : ''}`;
}

// Quem envia à Assessoria define a regional; na devolução, só gerência/subgerência pode trocá-la.
const canPickTransferRegion = isDesp => (isDesp ? classifica() : !isRestrictedAssessor());

function openTransferDialog(taskId, mode) {
  const task = state.tasks.get(taskId);
  if (!task || !isOpen(task)) return;
  state.dialogTask = taskId;
  state.transferMode = mode;
  const form = $('#transfer-form');
  form.reset();
  const isDesp = mode === 'despachar';
  const canPickRegion = canPickTransferRegion(isDesp);
  const curFila = taskNucleo(task);
  $('#transfer-icon').textContent = isDesp ? 'send' : 'gavel';
  $('#transfer-kicker').textContent = isDesp ? 'Retorno à Secretaria' : 'Encaminhamento · Painel Assessoria';
  $('#transfer-title').textContent = isDesp ? 'Devolver para Secretaria' : 'Enviar para Assessoria';
  const curTitle = taskTitle(task);
  const destInfo = isDesp && !canPickRegion ? ` → Retorno para ${filaNome(curFila)}${task.comarca ? ` · ${task.comarca}` : ''}` : '';
  $('#transfer-sub').textContent = `${curTitle}${task.processo ? ` · Proc. ${task.processo}` : ''}${destInfo}`;
  const curAg = taskAgrupador(task);
  $('#transfer-agrupador-label').textContent = isDesp ? 'Assunto no retorno (mantenha ou altere)' : 'Assunto *';
  const agOk = populateAgrupadorSelect($('#transfer-agrupador'), $('#transfer-agrupador-hint'), {
    required: !isDesp, selected: curAg, emptyLabel: 'Sem assunto'
  });
  $('#transfer-submit').disabled = !isDesp && !agOk;
  $('#transfer-prioridade').value = task.prioridade === 'urgente' ? 'urgente' : 'normal';
  const returnTo = isDesp ? returnAssignee(task) : null;
  $('#transfer-return').hidden = !isDesp;
  $('#transfer-return-text').textContent = returnTo
    ? `Volta para ${returnTo.name}${returnTo.id === state.uid ? ' (você)' : ''}, que enviou a demanda, para conclusão.`
    : 'Quem enviou não está disponível na Secretaria: a demanda volta para a fila da regional, sem responsável.';
  $('#transfer-fila-row').hidden = !canPickRegion;
  $('#transfer-fila-label').textContent = isDesp ? 'Regional de destino *' : 'Regional *';
  const filaSel = $('#transfer-fila');
  filaSel.required = canPickRegion;
  if (canPickRegion) {
    const pre = FILA_IDS.includes(curFila) ? curFila : '';
    filaSel.innerHTML = `<option value="" disabled ${pre ? '' : 'selected'}>Escolha a regional…</option>`
      + FILA_IDS.map(id => `<option value="${id}" ${id === pre ? 'selected' : ''}>${filaNome(id)} · Núcleo ${id.split('.')[0]}</option>`).join('');
    fillTransferComarcas(pre, task.comarca || '');
  } else {
    filaSel.innerHTML = '';
  }
  $('#transfer-note-label').textContent = isDesp ? 'Despacho / orientação para a Secretaria (opcional)' : 'Orientação para a Assessoria (opcional)';
  $('#transfer-note').placeholder = isDesp ? 'Ex.: Alvará deferido, expedir com urgência' : 'Ex.: Aguardando decisão sobre pedido de progressão';
  $('#transfer-submit').innerHTML = isDesp
    ? '<span class="material-icons-outlined">send</span> Devolver p/ Secretaria'
    : '<span class="material-icons-outlined">gavel</span> Enviar para Assessoria';
  $('#transfer-dialog').showModal();
}

async function submitTransfer(form) {
  const task = state.tasks.get(state.dialogTask);
  const mode = state.transferMode;
  if (!task || !isOpen(task)) return false;
  const data = Object.fromEntries(new FormData(form));
  const note = (data.note || '').trim();
  const at = Timestamp.now();
  const isDesp = mode === 'despachar';
  const canPickRegion = canPickTransferRegion(isDesp);
  const nextPainel = isDesp ? 'servidores' : 'assessores';
  const curAg = taskAgrupador(task);
  const nextAg = (data.agrupador || '').trim();
  if (!isDesp && !nextAg) {
    toast('Selecione um assunto para enviar à assessoria.');
    return false;
  }
  const nextFila = canPickRegion ? (data.fila || '') : taskNucleo(task);
  if ((canPickRegion || !isDesp) && !FILA_IDS.includes(nextFila)) {
    toast(isDesp ? 'Escolha a regional de destino.' : 'Escolha a regional para enviar à assessoria.');
    return false;
  }
  const agChanged = nextAg !== curAg;
  const syncTipo = agChanged && nextAg && taskOrigem(task) !== 'email';
  const nextPrio = data.prioridade === 'urgente' ? 'urgente' : 'normal';
  const prioChanged = nextPrio !== (task.prioridade || 'normal');
  const nextComarca = canPickRegion ? (data.comarca || '').trim() : (task.comarca || '');
  const returnTo = isDesp ? returnAssignee(task) : null;
  const entry = {
    uid: state.uid, name: state.me.name, action: mode, at,
    para: nextFila, ...(nextComarca ? { comarca: nextComarca } : {}),
    ...(returnTo ? { retornoPara: returnTo.name, retornoParaId: returnTo.id } : {}),
    ...(agChanged ? { deAgrupador: curAg, paraAgrupador: nextAg } : {}),
    ...(prioChanged ? { prioridade: nextPrio } : {}),
    ...(note ? { note } : {})
  };
  const update = {
    painel: nextPainel,
    status: 'pendente',
    assigneeId: returnTo?.id || null,
    assigneeName: returnTo?.name || null,
    ...(isDesp ? {} : { enviadoPorId: state.uid }),
    history: arrayUnion(entry),
    updatedAt: serverTimestamp(),
    ...(agChanged ? { agrupador: nextAg || null } : {}),
    ...(syncTipo ? { tipo: nextAg } : {}),
    ...(prioChanged ? { prioridade: nextPrio } : {}),
    ...(note ? { notes: arrayUnion({ uid: state.uid, name: state.me.name, text: note, at }) } : {})
  };
  if (canPickRegion) {
    update.nucleo = nextFila;
    update.periodo = filaPeriodo(nextFila) || taskPeriodo(task);
    update.comarca = nextComarca;
  }
  const batch = writeBatch(db);
  batch.update(doc(db, 'tasks', task.id), update);
  if (canPostToTaskChat(task)) {
    const proc = task.processo ? ` · Proc. ${task.processo}` : '';
    const text = isDesp
      ? `${state.me.name} despachou “${task.tipo}”${proc} para ${filaNome(nextFila)}${nextComarca ? ` · ${nextComarca}` : ''}${returnTo ? ` · responsável: ${returnTo.name}` : ''}${note ? ` — ${note}` : ''}`
      : `${state.me.name} encaminhou “${task.tipo}”${proc} para o painel da Assessoria · ${filaNome(nextFila)}${nextComarca ? ` · ${nextComarca}` : ''}${note ? ` — ${note}` : ''}`;
    await sendMessage(task.chatId, { kind: 'system', taskId: task.id, action: mode, text: text.slice(0, 4000) }, batch);
  } else {
    await batch.commit();
  }
  return isDesp ? `Demanda devolvida para ${returnTo ? `${returnTo.name} · ` : ''}${filaNome(nextFila)}` : `Demanda encaminhada à Assessoria · ${filaNome(nextFila)}`;
}

function fillEditTaskComarcas(fila, selected = '') {
  const el = $('#edit-task-comarca');
  if (!FILA_IDS.includes(fila)) {
    el.disabled = true;
    el.innerHTML = '<option value="">Sem comarca</option>';
    return;
  }
  el.disabled = false;
  el.innerHTML = '<option value="">Opcional…</option>' + comarcasDaFila(fila).map(c => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('');
}

function openEditTaskDialog(taskId) {
  const task = state.tasks.get(taskId);
  if (!task || !canEditTask(task)) return;
  state.dialogTask = taskId;
  const form = $('#edit-task-form');
  form.reset();
  const isAss = taskPainel(task) === 'assessores';
  const isEmail = taskOrigem(task) === 'email';
  $('#edit-task-sub').textContent = `${isAss ? 'Painel Assessoria' : 'Painel Secretaria'} · ${origemInfo(task).label}`;
  $('#edit-task-processo').value = task.processo || '';
  $('#edit-task-descricao').value = task.descricao || '';
  $('#edit-task-prioridade').value = task.prioridade === 'urgente' ? 'urgente' : 'normal';
  const curAg = taskAgrupador(task) || (!isEmail ? (task.tipo || '') : '');
  const requireAssunto = isAss || !isEmail;
  $('#edit-task-agrupador-label').textContent = requireAssunto ? 'Assunto *' : 'Assunto';
  const agOk = populateAgrupadorSelect($('#edit-task-agrupador'), $('#edit-task-agrupador-hint'), {
    required: requireAssunto, selected: curAg, emptyLabel: 'Sem assunto'
  });
  $('#edit-task-submit').disabled = requireAssunto && !agOk;
  const curFila = taskNucleo(task);
  const editFila = $('#edit-task-fila');
  editFila.required = isAss;
  $('#edit-task-fila-label').textContent = isAss ? 'Regional *' : 'Regional';
  editFila.innerHTML = (isAss
    ? `<option value="" disabled ${curFila === 'triagem' ? 'selected' : ''}>Escolha a regional…</option>`
    : `<option value="triagem" ${curFila === 'triagem' ? 'selected' : ''}>Sem regional (triagem)</option>`)
    + FILA_IDS.map(id => `<option value="${id}" ${id === curFila ? 'selected' : ''}>${filaNome(id)} · Núcleo ${id.split('.')[0]}</option>`).join('');
  fillEditTaskComarcas(curFila, task.comarca || '');
  // Assessor não troca regional nem comarca, mesmo em demanda criada por ele.
  editFila.disabled = isRestrictedAssessor();
  if (isRestrictedAssessor()) $('#edit-task-comarca').disabled = true;
  $('#edit-task-regime').value = task.regime || '';
  $('#edit-task-dialog').showModal();
}

async function submitEditTask(form) {
  const task = state.tasks.get(state.dialogTask);
  if (!task || !canEditTask(task)) return false;
  const data = Object.fromEntries(new FormData(form));
  const isAss = taskPainel(task) === 'assessores';
  const isEmail = taskOrigem(task) === 'email';
  const nextProcesso = (data.processo || '').trim();
  const nextDesc = (data.descricao || '').trim();
  const nextPrio = data.prioridade === 'urgente' ? 'urgente' : 'normal';
  const nextAg = (data.agrupador || '').trim();
  const lockFila = isRestrictedAssessor();
  const nextFila = lockFila ? taskNucleo(task) : (FILA_IDS.includes(data.fila) ? data.fila : 'triagem');
  const nextComarca = lockFila ? (task.comarca || '') : (nextFila === 'triagem' ? '' : (data.comarca || '').trim());
  const nextRegime = ['aberto', 'fechado'].includes(data.regime) ? data.regime : null;
  if (!nextProcesso) { toast('Informe o número do processo.'); return false; }
  if ((isAss || !isEmail) && !nextAg) { toast('Selecione um assunto.'); return false; }
  if (isAss && !lockFila && nextFila === 'triagem') { toast('Escolha a regional.'); return false; }

  const changes = [];
  const update = {};
  if (nextProcesso !== (task.processo || '')) { update.processo = nextProcesso; changes.push('processo'); }
  if (nextAg !== taskAgrupador(task) || (!isEmail && nextAg && nextAg !== (task.tipo || ''))) {
    update.agrupador = nextAg || null;
    if (!isEmail && nextAg) update.tipo = nextAg;
    changes.push('assunto');
  }
  if (nextDesc !== (task.descricao || '')) { update.descricao = nextDesc; changes.push('detalhes'); }
  if (nextPrio !== (task.prioridade || 'normal')) { update.prioridade = nextPrio; changes.push('prioridade'); }
  if (nextFila !== taskNucleo(task) || nextComarca !== (task.comarca || '')) {
    update.nucleo = nextFila;
    if (classifica()) update.periodo = filaPeriodo(nextFila) || taskPeriodo(task);
    update.comarca = nextComarca;
    changes.push('regional/comarca');
  }
  if (nextRegime !== (task.regime || null)) { update.regime = nextRegime; changes.push('regime'); }

  if (!changes.length) { toast('Nenhuma alteração feita'); return 'noop'; }

  const at = Timestamp.now();
  const entry = {
    uid: state.uid, name: state.me.name, action: 'editar', at,
    note: changes.join(', '),
    ...('agrupador' in update ? { deAgrupador: taskAgrupador(task) || (!isEmail ? (task.tipo || '') : ''), paraAgrupador: nextAg } : {})
  };
  update.history = arrayUnion(entry);
  update.updatedAt = serverTimestamp();
  await updateDoc(doc(db, 'tasks', task.id), update);
  return 'Demanda atualizada';
}

document.addEventListener('click', async event => {
  if ('Notification' in window && Notification.permission === 'default' && state.booted) Notification.requestPermission();
  const clickedMenu = event.target.closest('details.tc-menu');
  document.querySelectorAll('details.tc-menu[open]').forEach(d => { if (d !== clickedMenu) d.removeAttribute('open'); });
  const t = event.target.closest('[data-action]');
  if (!t) return;
  t.closest('details.tc-menu')?.removeAttribute('open');
  const { action } = t.dataset;

  if (action === 'toggle-theme') {
    const dark = document.documentElement.dataset.theme !== 'dark';
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    $('[data-theme-icon]').textContent = dark ? 'light_mode' : 'dark_mode';
    try { localStorage.setItem('theme', dark ? 'dark' : 'light'); } catch { /* sem storage */ }
  }
  if (action === 'toggle-sidebar') { state.sidebarCollapsed = !state.sidebarCollapsed; renderSidebar(); }
  if (action === 'login') signInWithPopup(auth, new GoogleAuthProvider()).catch(e => e.code !== 'auth/popup-closed-by-user' && fail(e, 'entrar'));
  if (action === 'logout') signOut(auth);
  if (action === 'tab') {
    if (t.dataset.tab === 'regionais' && isRestrictedAssessor()) return;
    state.tab = t.dataset.tab;
    state.filaStatus = 'todas';
    state.originFilter = 'todas';
    state.agrupadorFilter = 'todos';
    state.onlyUrgent = false;
    state.onlyRetorno = false;
    if (state.tab === 'chats') state.view = 'thread';
    if (state.tab === 'admin' && state.me?.role === 'gerencia' && ['pendente', 'aprovado', 'recusado'].includes(state.adminFilter)) {
      const hasPend = [...state.users.values()].some(u => u.status === 'pendente');
      if (state.adminFilter === 'pendente' && !hasPend) state.adminFilter = 'aprovado';
    }
    syncHash();
    renderAll();
  }
  if (action === 'open-chat') openChat(t.dataset.chatId);
  if (action === 'new-conversation') { state.tab = 'chats'; state.view = 'new'; renderAll(); }
  if (action === 'start-dm') openChat(directId(t.dataset.uid));
  if (action === 'meus-scope') { state.meusScope = t.dataset.scope; state.filaStatus = 'todas'; renderAll(); }
  if (action === 'fila') {
    const painel = t.dataset.painel || (state.tab === 'assessores' ? 'assessores' : 'servidores');
    if (painel === 'assessores') {
      if (isRestrictedAssessor() && !myAssessorRegionais().includes(t.dataset.fila)) return;
      state.assessorFila = t.dataset.fila;
      state.tab = 'assessores';
    } else {
      if (isRestrictedAssessor()) return;
      state.fila = t.dataset.fila;
      state.tab = 'regionais';
    }
    state.filaStatus = 'todas';
    syncHash();
    renderAll();
  }
  if (action === 'fila-status') { state.filaStatus = t.dataset.status; renderAll(); }
  if (action === 'overview-status') { state.overviewStatus = t.dataset.status; renderAll(); }
  if (action === 'overview-painel') {
    if (isRestrictedAssessor()) return;
    state.overviewPainel = t.dataset.painel;
    state.overviewAssignee = 'todos';
    if (t.dataset.painel === 'assessores') state.onlyRetorno = false;
    renderMain();
  }
  if (action === 'remove-filter') {
    const f = t.dataset.filter;
    if (f === 'painel') { state.overviewPainel = 'todos'; state.overviewAssignee = 'todos'; }
    else if (f === 'status') state.overviewStatus = 'todas';
    else if (f === 'fila') state.overviewFila = 'todas';
    else if (f === 'assignee') state.overviewAssignee = 'todos';
    else if (f === 'agrupador') state.agrupadorFilter = 'todos';
    else if (f === 'retorno') state.onlyRetorno = false;
    else if (f === 'urgent') state.onlyUrgent = false;
    else if (f === 'origin') state.originFilter = 'todas';
    else if (f === 'query') state.taskQuery = '';
    renderMain();
  }
  if (action === 'view-mode') {
    state.viewMode = t.dataset.mode === 'lista' ? 'lista' : 'cards';
    try { localStorage.setItem('viewMode', state.viewMode); } catch { /* sem storage */ }
    renderMain();
  }
  if (action === 'open-detail') openTaskDetail(t.dataset.taskId);
  if (action === 'open-archive') {
    openArchiveDialog([t.dataset.taskId]);
  }
  if (action === 'bulk-archive') openArchiveDialog([...state.bulkSelected]);
  if (action === 'import-review-email') {
    try { await importarEmailPendente(t.dataset.id); }
    catch (e) { fail(e, 'importar o e-mail'); }
  }
  if (action === 'discard-review-email') {
    const email = state.pendingEmails.get(t.dataset.id);
    if (!email || state.me?.role !== 'gerencia' || !confirm(`Descartar “${email.assunto || '(sem assunto)'}”?`)) return;
    updateDoc(doc(db, 'emailsForaPeriodo', email.id), {
      status: 'descartado', reviewedBy: state.uid, reviewedAt: serverTimestamp()
    }).then(() => toast('E-mail descartado da fila de revisão'))
      .catch(e => fail(e, 'descartar o e-mail'));
  }
  if (action === 'restore-task') {
    if (!confirm('Restaurar esta demanda aos painéis?')) return;
    try { await restaurarDemanda(t.dataset.taskId); }
    catch (e) { fail(e, 'restaurar a demanda'); }
  }
  if (action === 'admin-filter') {
    state.adminFilter = t.dataset.filter;
    state.bulkSelected.clear();
    state.adminRoleFilter = 'todos';
    renderAll();
  }
  if (action === 'new-task') openTaskDialog({ chatId: state.chatId, defaultPainel: isRestrictedAssessor() ? 'assessores' : 'servidores' });
  if (action === 'new-task-global') openTaskDialog({ chatId: null, defaultFila: t.dataset.fila || 'triagem', defaultPainel: t.dataset.painel || 'servidores' });
  if (action === 'encaminhar') openTransferDialog(t.dataset.taskId, 'encaminhar');
  if (action === 'despachar') openTransferDialog(t.dataset.taskId, 'despachar');
  if (action === 'edit-task') openEditTaskDialog(t.dataset.taskId);
  if (action === 'definir-assunto') openAssuntoDialog(t.dataset.taskId, 'definir');
  if (action === 'toggle-urgente') {
    const task = state.tasks.get(t.dataset.taskId);
    if (!task || !isOpen(task) || !canActOnTask(task)) return;
    const nextPrio = task.prioridade === 'urgente' ? 'normal' : 'urgente';
    updateDoc(doc(db, 'tasks', task.id), {
      prioridade: nextPrio,
      history: arrayUnion({ uid: state.uid, name: state.me.name, action: 'prioridade', at: Timestamp.now(), note: nextPrio === 'urgente' ? 'Urgente' : 'Normal' }),
      updatedAt: serverTimestamp()
    }).then(() => toast(nextPrio === 'urgente' ? 'Demanda marcada como urgente' : 'Urgência removida'))
      .catch(e => fail(e, 'alterar a urgência'));
  }
  if (action === 'open-auto-assign') openAutoAssignDialog(t.dataset.scope);
  if (action === 'auto-pick') {
    const mode = t.dataset.mode;
    document.querySelectorAll('#auto-assign-users input[type="checkbox"]').forEach(cb => {
      cb.checked = mode === 'todos' ? true
        : mode === 'servidores' ? cb.dataset.role === 'servidor'
        : mode === 'config' ? cb.dataset.default === '1'
        : false;
    });
    updateAutoAssignPreview();
  }
  if (action === 'open-dist-config') {
    if ($('#auto-assign-dialog')?.open) $('#auto-assign-dialog').close();
    state.tab = 'admin';
    state.adminFilter = 'distribuicao';
    syncHash();
    renderAll();
  }
  if (action === 'auto-bulk-recebe') {
    const mode = t.dataset.mode;
    const batch = writeBatch(db);
    let count = 0;
    for (const u of state.users.values()) {
      if (u.status !== 'aprovado' || (u.role || 'servidor') === 'assessor') continue;
      const val = mode === 'servidores' ? (u.role || 'servidor') === 'servidor' : false;
      if (userAutoConfig(u).recebe !== val) {
        batch.update(doc(db, 'users', u.id), { autoRecebe: val });
        count++;
      }
    }
    if (!count) { toast('Nenhuma alteração necessária'); return; }
    batch.commit().then(() => toast('Regras de recebimento atualizadas')).catch(e => fail(e, 'atualizar a distribuição'));
  }
  if (action === 'toggle-assessor-regional') {
    const u = state.users.get(t.dataset.uid);
    if (!u) return;
    const fila = t.dataset.fila;
    const cur = new Set(userAssessorRegionais(u));
    if (cur.has(fila)) cur.delete(fila); else cur.add(fila);
    const next = FILA_IDS.filter(id => cur.has(id));
    updateDoc(doc(db, 'users', u.id), { assessorRegionais: next })
      .then(() => toast(next.length ? `Regiões do assessor atualizadas (${next.length})` : 'Assessor sem regionais atribuídas'))
      .catch(e => fail(e, 'salvar as regiões do assessor'));
  }
  if (action === 'toggle-auto-regional') {
    const u = state.users.get(t.dataset.uid);
    if (!u) return;
    const fila = t.dataset.fila;
    let next = [];
    if (fila !== 'todas') {
      const cur = new Set(userAutoConfig(u).regionais);
      if (cur.has(fila)) cur.delete(fila); else cur.add(fila);
      next = [...cur];
    }
    updateDoc(doc(db, 'users', u.id), { autoRegionais: next })
      .then(() => toast(next.length ? 'Regionais atualizadas' : 'Definido para todas as regionais'))
      .catch(e => fail(e, 'salvar as regionais'));
  }
  if (action === 'close-dialog') t.closest('dialog').close();
  if (action === 'attach') $('#file-input').click();
  if (action === 'open-file') openFile(t.dataset.path, t.dataset.name, t.dataset.type);
  if (action === 'copy') { navigator.clipboard?.writeText(t.dataset.copy); toast('Número do processo copiado'); }
  if (action === 'toggle-urgent-filter') {
    state.onlyUrgent = !state.onlyUrgent;
    renderMain();
  }
  if (action === 'toggle-retorno-filter') {
    state.onlyRetorno = !state.onlyRetorno;
    renderMain();
  }
  if (action === 'toggle-overview-filters') {
    state.overviewFiltersOpen = !state.overviewFiltersOpen;
    renderMain();
  }
  if (action === 'pick-assunto') {
    const val = t.dataset.assunto;
    state.agrupadorFilter = state.agrupadorFilter === val ? 'todos' : val;
    renderMain();
  }
  if (action === 'clear-filters') {
    state.overviewStatus = 'todas';
    state.filaStatus = 'todas';
    state.overviewPainel = 'todos';
    state.overviewFila = 'todas';
    state.overviewAssignee = 'todos';
    state.meusPainel = 'todos';
    state.agrupadorFilter = 'todos';
    state.originFilter = 'todas';
    state.onlyUrgent = false;
    state.onlyRetorno = false;
    state.taskQuery = '';
    renderMain();
  }
  if (action === 'delete-agrupador') {
    const ag = state.agrupadores.get(t.dataset.id);
    if (!ag || !confirm(`Excluir o assunto “${ag.nome}”? Demandas já criadas manterão o assunto registrado.`)) return;
    deleteDoc(doc(db, 'agrupadores', ag.id))
      .then(() => toast('Assunto excluído'))
      .catch(e => fail(e, 'excluir o assunto'));
  }
  if (action === 'set-user') {
    updateDoc(doc(db, 'users', t.dataset.uid), { status: t.dataset.status })
      .then(() => toast('Usuário atualizado')).catch(e => fail(e, 'atualizar o usuário'));
  }
  if (action === 'task') {
    const { act, taskId } = t.dataset;
    if (act === 'assumir') {
      const task = state.tasks.get(taskId);
      if (task && !taskAgrupador(task)) openAssuntoDialog(taskId, 'assumir');
      else taskAction(taskId, act);
    } else if (act === 'nota' || act === 'concluir') openNoteDialog(taskId, act);
    else if (act !== 'cancelar' || confirm('Cancelar esta solicitação?')) taskAction(taskId, act);
  }
  if (action === 'classificar') openClassifyDialog(t.dataset.taskId);
  if (action === 'change-region') openRegionDialog(t.dataset.taskId);
  if (action === 'designar') openAssignDialog(t.dataset.taskId);
  if (action === 'goto-task' || action === 'focus-task') {
    const task = state.tasks.get(t.dataset.taskId);
    if (!task) return;
    if ($('#task-detail-dialog')?.open) $('#task-detail-dialog').close();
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
    try { const msg = await createTask(form); if (msg) { $('#task-dialog').close(); toast(msg); } } catch (e) { fail(e, 'criar a solicitação'); }
  }
  if (form.id === 'agrupador-create-form') {
    event.preventDefault();
    const nome = (form.nome.value || '').trim();
    if (!nome) return;
    const dup = [...state.agrupadores.values()].some(a => semAcento(a.nome) === semAcento(nome));
    if (dup) { toast('Já existe um assunto com este nome.'); return; }
    try {
      await setDoc(doc(collection(db, 'agrupadores')), {
        nome, ativo: true, createdAt: serverTimestamp(), createdBy: state.uid
      });
      form.reset();
      toast(`Assunto “${nome}” adicionado`);
    } catch (e) { fail(e, 'adicionar o assunto'); }
  }
  if (form.id === 'transfer-form') {
    event.preventDefault();
    try {
      const msg = await submitTransfer(form);
      if (msg) { $('#transfer-dialog').close(); toast(msg); }
    } catch (e) { fail(e, state.transferMode === 'despachar' ? 'despachar a demanda' : 'encaminhar para assessores'); }
  }
  if (form.id === 'region-form') {
    event.preventDefault();
    try {
      const msg = await submitRegionChange(form);
      if (msg) { $('#region-dialog').close(); if (msg !== 'noop') toast(msg); }
    } catch (e) { fail(e, 'alterar a regional'); }
  }
  if (form.id === 'edit-task-form') {
    event.preventDefault();
    try {
      const res = await submitEditTask(form);
      if (res) {
        $('#edit-task-dialog').close();
        if (res !== 'noop') toast(res);
      }
    } catch (e) { fail(e, 'editar a demanda'); }
  }
  if (form.id === 'assunto-form') {
    event.preventDefault();
    try {
      const res = await submitAssunto(form);
      if (res) {
        $('#assunto-dialog').close();
        if (res !== 'noop') toast(res);
      }
    } catch (e) { fail(e, 'definir o assunto'); }
  }
  if (form.id === 'classify-form') {
    event.preventDefault();
    try {
      const msg = await classificarTask(form);
      $('#classify-dialog').close();
      toast(msg || 'Pedido atribuído à regional');
    } catch (e) { fail(e, 'atribuir a regional'); }
  }
  if (form.id === 'assign-form') {
    event.preventDefault();
    try {
      const msg = await designarTask(form);
      if (msg) { $('#assign-dialog').close(); toast(msg); }
    } catch (e) { fail(e, 'designar a tarefa'); }
  }
  if (form.id === 'auto-assign-form') {
    event.preventDefault();
    try {
      const n = await executeAutoAssign();
      $('#auto-assign-dialog').close();
      if (n) toast(state.autoAssignScope.fromUid ? `${n} demanda(s) de ${state.autoAssignScope.fromName} redistribuída(s)` : `${n} tarefa(s) distribuída(s) equitativamente`);
    } catch (e) { fail(e, 'distribuir as tarefas'); }
  }
  if (form.id === 'note-form') {
    event.preventDefault();
    const note = form.text.value.trim();
    $('#note-dialog').close();
    taskAction(state.dialogTask, state.noteMode, note);
  }
  if (form.id === 'archive-form') {
    event.preventDefault();
    const motivo = form.reason.value;
    $('#archive-task-dialog').close();
    try { await arquivarDemandas(state.archiveIds, motivo); }
    catch (e) { fail(e, 'arquivar'); }
  }
});

document.addEventListener('input', event => {
  if (event.target.matches('.message-input')) updateComposer(event.target);
  if (event.target.id === 'conversation-search') {
    if (state.tab === 'regionais' || state.tab === 'assessores') state.busca = event.target.value;
    else state.query = event.target.value;
    renderSidebar();
  }
  if (event.target.id === 'task-search') {
    state.taskQuery = event.target.value;
    const pos = event.target.selectionStart;
    renderMain();
    const input = document.getElementById('task-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  }
  if (event.target.id === 'bulk-search') {
    state.bulkFilters.query = event.target.value;
    const pos = event.target.selectionStart;
    renderMain();
    const input = document.getElementById('bulk-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  }
  if (event.target.id === 'admin-user-search') {
    state.adminQuery = event.target.value;
    const pos = event.target.selectionStart;
    renderMain();
    const input = document.getElementById('admin-user-search');
    input.focus();
    input.setSelectionRange(pos, pos);
  }
});

document.addEventListener('keydown', event => {
  if (event.target.matches('.message-input') && event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    event.target.form.requestSubmit();
  }
  if (event.target.matches('.task-row[role="button"]') && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    openTaskDetail(event.target.dataset.taskId);
  }
});

document.addEventListener('change', event => {
  const el = event.target;
  if (el.id === 'classify-fila') {
    fillComarcas(el.value);
    const task = state.tasks.get(state.dialogTask);
    if (task) fillClassifyAssignees(task, el.value);
  }
  if (el.id === 'task-painel') {
    refreshTaskDialogHeader(el.value);
    fillTaskFilas(el.value, $('#task-fila').value);
    refreshTaskAssignees();
  }
  if (el.id === 'task-fila') {
    fillTaskComarcas(el.value);
    refreshTaskAssignees();
  }
  if (el.id === 'transfer-fila') fillTransferComarcas(el.value);
  if (el.id === 'region-fila') fillRegionComarcas(el.value);
  if (el.id === 'edit-task-fila') fillEditTaskComarcas(el.value);
  if (el.id === 'origin-filter') { state.originFilter = el.value; renderMain(); }
  if (el.id === 'agrupador-filter') { state.agrupadorFilter = el.value; renderMain(); }
  if (el.id === 'task-sort') {
    state.sortBy = el.value;
    try { localStorage.setItem('sortBy', state.sortBy); } catch { /* sem storage */ }
    renderMain();
  }
  if (el.id === 'overview-painel') {
    state.overviewPainel = el.value;
    state.overviewAssignee = 'todos';
    if (el.value === 'assessores') state.onlyRetorno = false;
    renderMain();
  }
  if (el.id === 'meus-painel') {
    state.meusPainel = el.value;
    if (el.value === 'assessores') state.onlyRetorno = false;
    renderMain();
  }
  if (el.id === 'overview-fila') { state.overviewFila = el.value; renderMain(); }
  if (el.id === 'overview-assignee') { state.overviewAssignee = el.value; renderMain(); }
  if (el.dataset.bulkFilter) { state.bulkFilters[el.dataset.bulkFilter] = el.value; renderMain(); }
  if (el.id === 'bulk-select-all') {
    state.bulkSelected = new Set(el.checked ? [...document.querySelectorAll('[data-bulk-id]')].map(box => box.dataset.bulkId) : []);
    syncBulkSelection();
  }
  if (el.dataset.bulkId) {
    if (el.checked) state.bulkSelected.add(el.dataset.bulkId); else state.bulkSelected.delete(el.dataset.bulkId);
    syncBulkSelection();
  }
  if (el.id === 'admin-role-filter') { state.adminRoleFilter = el.value; renderMain(); }
  if (el.dataset.change === 'review-period') {
    state.reviewPeriods.set(el.dataset.id, Number(el.value));
    const importButton = el.closest('.review-email-actions')?.querySelector('[data-action="import-review-email"]');
    if (importButton) importButton.disabled = false;
  }
  if (el.closest('#auto-assign-users') || el.id === 'auto-assign-strategy') updateAutoAssignPreview();
  if (el.dataset.change === 'auto-recebe') {
    updateDoc(doc(db, 'users', el.dataset.uid), { autoRecebe: el.checked })
      .then(() => toast(el.checked ? 'Recebimento automático ativado' : 'Recebimento automático pausado'))
      .catch(e => fail(e, 'salvar a configuração'));
  }
  if (el.dataset.change === 'auto-origens') {
    updateDoc(doc(db, 'users', el.dataset.uid), { autoOrigens: el.value })
      .then(() => toast('Origem salva'))
      .catch(e => fail(e, 'salvar a origem'));
  }
  if (el.dataset.change === 'auto-limite') {
    const raw = el.value.trim();
    const val = raw === '' ? null : Math.max(1, Math.min(999, Math.floor(Number(raw))));
    if (raw !== '' && !Number.isFinite(val)) return;
    updateDoc(doc(db, 'users', el.dataset.uid), { autoLimite: val })
      .then(() => toast(val ? `Limite definido em ${val}` : 'Limite removido'))
      .catch(e => fail(e, 'salvar o limite'));
  }
  if (el.dataset.change === 'agrupador-ativo') {
    updateDoc(doc(db, 'agrupadores', el.dataset.id), { ativo: el.checked })
      .then(() => toast(el.checked ? 'Assunto ativado' : 'Assunto desativado'))
      .catch(e => fail(e, 'atualizar o assunto'));
  }
  if (el.dataset.change === 'agrupador-nome') {
    const nome = el.value.trim();
    if (!nome) { renderMain(); return; }
    updateDoc(doc(db, 'agrupadores', el.dataset.id), { nome })
      .then(() => toast('Nome do assunto salvo'))
      .catch(e => fail(e, 'renomear o assunto'));
  }
  if (el.dataset.change === 'user-role') {
    updateDoc(doc(db, 'users', el.dataset.uid), { role: el.value }).then(() => toast('Cargo atualizado')).catch(e => fail(e, 'mudar o cargo'));
  }
  if (el.dataset.change === 'etiqueta') {
    updateDoc(doc(db, 'users', el.dataset.uid), { etiqueta: el.value.trim() }).then(() => toast('Etiqueta salva')).catch(e => fail(e, 'salvar a etiqueta'));
  }
  if (el.dataset.change === 'marcador') {
    updateDoc(doc(db, 'users', el.dataset.uid), { marcador: el.value.trim() }).then(() => toast('Marcador salvo')).catch(e => fail(e, 'salvar o marcador'));
  }
  if (event.target.id === 'file-input' && event.target.files.length) {
    uploadFiles([...event.target.files]);
    event.target.value = '';
  }
});

$('#task-detail-dialog')?.addEventListener('close', () => { state.detailTaskId = null; });
window.addEventListener('hashchange', () => { if (state.booted && applyHash()) renderAll(); });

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
  const savedView = localStorage.getItem('viewMode');
  if (savedView === 'cards' || savedView === 'lista') state.viewMode = savedView;
  const savedSort = localStorage.getItem('sortBy');
  if (['padrao', 'antigas', 'recentes', 'atualizadas', 'urgentes', 'responsavel', 'regional'].includes(savedSort)) state.sortBy = savedSort;
} catch { /* sem storage */ }
