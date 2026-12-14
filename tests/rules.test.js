// Testes das regras de segurança. Rodar: npm test (sobe os emuladores sozinho).
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, writeBatch, collection, getDocs, query, where, serverTimestamp, Timestamp, arrayUnion } from 'firebase/firestore';
import { ref, uploadString, getBytes } from 'firebase/storage';

const BOSS = 'gabriel.souza.biagini@tjmg.jus.br';
let env;
const DM = 'alice_bob'; // ids ordenados

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-chat-plantao',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
    storage: { rules: readFileSync('storage.rules', 'utf8'), host: '127.0.0.1', port: 9199 }
  });
});
after(() => env.cleanup());

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const user = (name, status, role = 'servidor') => ({ name, email: `${name}@x.com`, photo: '', role, status, createdAt: Timestamp.now() });
    await setDoc(doc(db, 'users/alice'), user('alice', 'aprovado'));
    await setDoc(doc(db, 'users/bob'), user('bob', 'aprovado'));
    await setDoc(doc(db, 'users/carol'), user('carol', 'aprovado'));
    await setDoc(doc(db, 'users/boss'), user('boss', 'aprovado', 'gerencia'));
    await setDoc(doc(db, 'users/pend'), user('pend', 'pendente'));
    await setDoc(doc(db, `chats/${DM}/messages/m1`), { authorId: 'alice', text: 'oi', kind: 'text', createdAt: Timestamp.now() });
    await setDoc(doc(db, 'chats/geral/messages/g1'), { authorId: 'alice', text: 'oi', kind: 'text', createdAt: Timestamp.now() });
    await setDoc(doc(db, 'tasks/t1'), {
      chatId: DM, members: ['alice', 'bob'], processo: '123', tipo: 'Juntar atestado', descricao: '', prioridade: 'normal',
      requesterId: 'alice', requesterName: 'alice', assigneeId: 'bob', assigneeName: 'bob', status: 'pendente',
      notes: [], history: [{ uid: 'alice', action: 'criou' }], createdAt: Timestamp.now(), updatedAt: Timestamp.now()
    });
  });
});

const as = (uid, email = `${uid}@x.com`) => env.authenticatedContext(uid, { email, email_verified: true }).firestore();
const newUser = (role, status, email) => ({ name: 'Novo', email, photo: '', role, status, createdAt: serverTimestamp() });

test('pendente não lê conversas, tarefas nem usuários alheios', async () => {
  const db = as('pend');
  await assertSucceeds(getDoc(doc(db, 'users/pend')));
  await assertFails(getDoc(doc(db, 'users/alice')));
  await assertFails(getDocs(collection(db, 'chats/geral/messages')));
  await assertFails(getDoc(doc(db, 'tasks/t1')));
});

test('cadastro novo entra como servidor pendente; não pode se autopromover', async () => {
  await assertSucceeds(setDoc(doc(as('novo'), 'users/novo'), newUser('servidor', 'pendente', 'novo@x.com')));
  await assertFails(setDoc(doc(as('novo2'), 'users/novo2'), newUser('gerencia', 'aprovado', 'novo2@x.com')));
  await assertFails(setDoc(doc(as('novo3'), 'users/novo3'), newUser('servidor', 'aprovado', 'novo3@x.com')));
  await assertFails(updateDoc(doc(as('pend'), 'users/pend'), { status: 'aprovado' }));
  await assertFails(updateDoc(doc(as('alice'), 'users/alice'), { role: 'gerencia' }));
  await assertSucceeds(updateDoc(doc(as('alice'), 'users/alice'), { 'lastRead.geral': serverTimestamp() }));
});

test('e-mail pré-aprovado entra como gerência aprovada', async () => {
  await assertSucceeds(setDoc(doc(as('g', BOSS), 'users/g'), newUser('gerencia', 'aprovado', BOSS)));
  const unverified = env.authenticatedContext('h', { email: BOSS, email_verified: false }).firestore();
  await assertFails(setDoc(doc(unverified, 'users/h'), newUser('gerencia', 'aprovado', BOSS)));
  const PAULA = 'paula.cottini@tjmg.jus.br';
  await assertSucceeds(setDoc(doc(as('p', PAULA), 'users/p'), { ...newUser('gerencia', 'aprovado', PAULA), marcador: 'Paula Cottini' }));
  await assertFails(setDoc(doc(as('x', 'x@x.com'), 'users/x'), { ...newUser('servidor', 'pendente', 'x@x.com'), marcador: 'X' }));
});

test('só gerência aprova usuários, e não a si mesma', async () => {
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/pend'), { status: 'aprovado' }));
  await assertFails(updateDoc(doc(as('alice'), 'users/pend'), { status: 'aprovado' }));
  await assertFails(updateDoc(doc(as('boss'), 'users/pend'), { name: 'x' }));
  await assertFails(updateDoc(doc(as('boss'), 'users/boss'), { role: 'servidor' }));
});

test('conversa direta: só participantes leem e escrevem', async () => {
  await assertSucceeds(getDocs(collection(as('bob'), `chats/${DM}/messages`)));
  await assertFails(getDocs(collection(as('carol'), `chats/${DM}/messages`)));
  await assertFails(getDocs(collection(as('boss'), `chats/${DM}/messages`)));
  const msg = uid => ({ authorId: uid, authorName: uid, text: 'x', kind: 'text', createdAt: serverTimestamp() });
  await assertSucceeds(setDoc(doc(as('bob'), `chats/${DM}/messages/m2`), msg('bob')));
  await assertFails(setDoc(doc(as('carol'), `chats/${DM}/messages/m3`), msg('carol')));
  await assertFails(setDoc(doc(as('bob'), `chats/${DM}/messages/m4`), msg('alice'))); // autor falso
  await assertFails(updateDoc(doc(as('alice'), `chats/${DM}/messages/m1`), { text: 'editado' }));
  await assertSucceeds(getDocs(collection(as('carol'), 'chats/geral/messages')));
  await assertSucceeds(getDocs(query(collection(as('carol'), 'chats'), where('members', 'array-contains', 'carol'))));
});

test('solicitação: visível para aprovados no painel, mas só atribuído (ou gerência) edita e movimenta', async () => {
  const t = db => doc(db, 'tasks/t1');
  const at = Timestamp.now();
  // Carol (não atribuída) pode visualizar no painel, mas não pode editar nem movimentar
  await assertSucceeds(getDoc(t(as('carol'))));
  await assertFails(updateDoc(t(as('carol')), { status: 'cancelada', history: arrayUnion({ uid: 'carol', action: 'cancelar', at }), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('carol')), { prioridade: 'urgente', history: arrayUnion({ uid: 'carol', action: 'prioridade', at }), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('carol')), { processo: '999', history: arrayUnion({ uid: 'carol', action: 'editar', at }), updatedAt: serverTimestamp() }));
  // Alice (quem enviou, mas atribuída a bob) também não edita nem movimenta
  await assertFails(updateDoc(t(as('alice')), { processo: '999', history: arrayUnion({ uid: 'alice', action: 'editar', at }), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('alice')), { prioridade: 'urgente', history: arrayUnion({ uid: 'alice', action: 'prioridade', at }), updatedAt: serverTimestamp() }));
  // Bob (a quem está atribuída) pode editar enquanto aberta e movimentar
  await assertSucceeds(updateDoc(t(as('bob')), {
    processo: '123-editado', descricao: 'Atualizado pelo responsável', history: arrayUnion({ uid: 'bob', action: 'editar', at }), updatedAt: serverTimestamp()
  }));
  const concluir = () => updateDoc(t(as('bob')), {
    status: 'concluida', history: arrayUnion({ uid: 'bob', action: 'concluir', at }),
    notes: arrayUnion({ uid: 'bob', text: 'feito', at }), updatedAt: serverTimestamp()
  });
  await assertFails(concluir()); // precisa assumir antes
  await assertSucceeds(updateDoc(t(as('bob')), {
    status: 'andamento', assigneeId: 'bob', assigneeName: 'bob', history: arrayUnion({ uid: 'bob', action: 'assumir', at }), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(concluir());
  await assertFails(updateDoc(t(as('bob')), { processo: '999', history: arrayUnion({ uid: 'bob', action: 'x', at: Timestamp.now() }), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('bob')), { status: 'pendente', updatedAt: serverTimestamp() })); // sem histórico
  await assertSucceeds(getDocs(query(collection(as('bob'), 'tasks'), where('members', 'array-contains', 'bob'))));
  await assertSucceeds(getDocs(query(collection(as('carol'), 'tasks'), where('chatId', '==', 'geral'))));
});

test('solicitação nova precisa ser do próprio usuário, pendente e com membros corretos', async () => {
  const base = { processo: '1', tipo: 'x', descricao: '', prioridade: 'normal', requesterName: 'a', assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/n1'), { ...base, chatId: DM, members: ['alice', 'bob'], requesterId: 'alice' }));
  await assertSucceeds(setDoc(doc(as('carol'), 'tasks/n2'), { ...base, chatId: 'geral', members: [], requesterId: 'carol' }));
  await assertFails(setDoc(doc(as('carol'), 'tasks/n3'), { ...base, chatId: DM, members: ['alice', 'bob'], requesterId: 'carol' }));
  await assertFails(setDoc(doc(as('alice'), 'tasks/n4'), { ...base, chatId: DM, members: ['alice', 'carol'], requesterId: 'alice' }));
  await assertFails(setDoc(doc(as('alice'), 'tasks/n5'), { ...base, chatId: DM, members: ['alice', 'bob'], requesterId: 'bob' }));
});

test('storage: só aprovados e participantes', async () => {
  const st = uid => env.authenticatedContext(uid, { email: `${uid}@x.com` }).storage();
  await assertSucceeds(uploadString(ref(st('alice'), `chats/${DM}/a.txt`), 'oi'));
  await assertSucceeds(getBytes(ref(st('bob'), `chats/${DM}/a.txt`)));
  await assertFails(getBytes(ref(st('carol'), `chats/${DM}/a.txt`)));
  await assertFails(uploadString(ref(st('pend'), 'chats/geral/p.txt'), 'oi'));
  await assertSucceeds(uploadString(ref(st('carol'), 'chats/geral/c.txt'), 'oi'));
  await assertFails(uploadString(ref(st('alice'), `chats/${DM}/a.txt`), 'sobrescrever'));
});

test('e-mails fora do período: só gerência lê, importa junto com a tarefa ou descarta', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'emailsForaPeriodo/gmail-1'), {
      gmailId: 'gmail-1', de: 'remetente@x.com', assunto: 'Pedido', corpo: 'Texto',
      recebidoEm: Timestamp.now(), anexos: [], status: 'pendente'
    });
    await uploadString(ref(ctx.storage(), 'revisao/gmail-1/anexo.txt'), 'anexo');
  });
  const review = db => doc(db, 'emailsForaPeriodo/gmail-1');
  await assertSucceeds(getDoc(review(as('boss'))));
  await assertFails(getDoc(review(as('alice'))));
  await assertFails(updateDoc(review(as('alice')), { status: 'descartado', reviewedBy: 'alice', reviewedAt: serverTimestamp() }));

  const manager = as('boss');
  const batch = writeBatch(manager);
  batch.set(doc(manager, 'tasks/email_gmail-1'), {
    origem: 'email', chatId: null, members: [], nucleo: 'I.2', periodo: 2, comarca: 'Abaeté',
    processo: '', tipo: 'Demanda recebida por e-mail', descricao: '', prioridade: 'normal',
    email: { gmailId: 'gmail-1', recebidoEm: Timestamp.now(), anexos: [{ path: 'revisao/gmail-1/anexo.txt' }] },
    requesterId: null, requesterName: 'remetente', assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [{ uid: 'email', action: 'recebido' }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  });
  batch.update(review(manager), {
    status: 'importado', periodo: 2, taskId: 'email_gmail-1',
    reviewedBy: 'boss', reviewedAt: serverTimestamp()
  });
  await assertSucceeds(batch.commit());

  const st = uid => env.authenticatedContext(uid, { email: `${uid}@x.com` }).storage();
  await assertSucceeds(getBytes(ref(st('alice'), 'revisao/gmail-1/anexo.txt')));
});

test('arquivamento: só gerência arquiva e restaura; arquivadas ficam bloqueadas', async () => {
  const task = db => doc(db, 'tasks/t1');
  const archive = {
    archivedAt: serverTimestamp(), archiveReason: 'demandas_de_teste', archivedBy: 'boss',
    history: arrayUnion({ uid: 'boss', action: 'arquivar', at: Timestamp.now() }), updatedAt: serverTimestamp()
  };
  await assertFails(updateDoc(task(as('alice')), archive));
  await assertSucceeds(updateDoc(task(as('boss')), archive));
  await assertFails(updateDoc(task(as('alice')), {
    status: 'cancelada', history: arrayUnion({ uid: 'alice', action: 'cancelar', at: Timestamp.now() }), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(task(as('boss')), {
    archivedAt: null, archiveReason: null, archivedBy: null,
    history: arrayUnion({ uid: 'boss', action: 'desarquivar', at: Timestamp.now() }), updatedAt: serverTimestamp()
  }));
});

test('cargos e marcador: só gerência define; subgerência é aceita', async () => {
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/alice'), { role: 'subgerencia' }));
  await assertFails(updateDoc(doc(as('boss'), 'users/alice'), { role: 'chefe' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/bob'), { marcador: 'Bob Silva' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/boss'), { marcador: 'Gabriel' }));
  await assertFails(updateDoc(doc(as('alice'), 'users/alice'), { marcador: 'Alice' }));
  await assertFails(updateDoc(doc(as('pend'), 'users/pend'), { nucleo: 'I' }));
});

test('pedido por e-mail: servidores podem mudar regional enquanto aberto e sem responsável alheio; ninguém cria pelo app', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'tasks/email_1'), {
    origem: 'email', chatId: null, members: [], nucleo: 'triagem', processo: '', tipo: 'Pedido', status: 'pendente',
    requesterId: null, notes: [], history: [{ uid: 'email', action: 'recebido' }], createdAt: Timestamp.now(), updatedAt: Timestamp.now()
  }));
  const t = db => doc(db, 'tasks/email_1');
  const h = uid => arrayUnion({ uid, action: 'x', at: Timestamp.now() });
  await assertSucceeds(getDocs(query(collection(as('carol'), 'tasks'), where('origem', '==', 'email'))));
  await assertFails(getDoc(t(as('pend'))));
  await assertSucceeds(updateDoc(t(as('carol')), {
    nucleo: 'V.1', comarca: 'Araxá', history: h('carol'), updatedAt: serverTimestamp()
  }));
  const mover = (uid, nucleo, extra = {}) => updateDoc(t(as(uid)), { nucleo, comarca: 'Araxá', regime: 'aberto', history: h(uid), updatedAt: serverTimestamp(), ...extra });
  await assertSucceeds(mover('boss', 'V.1'));
  await assertFails(mover('boss', 'V'));
  await assertFails(mover('boss', 'V.1', { regime: 'semiaberto' }));
  await assertFails(mover('boss', 'V.2', { comarca: 123 })); // comarca precisa ser texto
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'users/bob'), { role: 'subgerencia' }));
  await assertSucceeds(mover('bob', 'II.2', { comarca: 'Andradas', regime: null }));
  // Servidores podem continuar corrigindo a regional/comarca de uma demanda aberta.
  await assertSucceeds(updateDoc(t(as('carol')), {
    nucleo: 'V.1', comarca: 'Araxá', history: h('carol'), updatedAt: serverTimestamp()
  }));
  // Regime continua podendo ser informado por qualquer aprovado.
  await assertSucceeds(updateDoc(t(as('carol')), { regime: 'fechado', history: h('carol'), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(t(as('carol')), { status: 'andamento', assigneeId: 'carol', assigneeName: 'carol', history: h('carol'), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('alice')), {
    nucleo: 'II.2', comarca: 'Andradas', history: h('alice'), updatedAt: serverTimestamp()
  }));
  // só quem assumiu conclui
  await assertFails(updateDoc(t(as('boss')), { status: 'concluida', history: h('boss'), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(t(as('carol')), { status: 'concluida', history: h('carol'), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('alice')), {
    nucleo: 'II.2', comarca: 'Andradas', history: h('alice'), updatedAt: serverTimestamp()
  }));
  await assertFails(setDoc(doc(as('carol'), 'tasks/fake'), {
    origem: 'email', chatId: 'geral', members: [], processo: '1', tipo: 'x', descricao: '', requesterId: 'carol',
    status: 'pendente', notes: [], history: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
  const st = uid => env.authenticatedContext(uid, { email: `${uid}@x.com` }).storage();
  await assertFails(uploadString(ref(st('carol'), 'pedidos/email_1/a.txt'), 'x'));
});

test('servidor só muda regional de demanda de chat privado se for participante', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'tasks/private_region'), {
    chatId: DM, members: ['alice', 'bob'], processo: '123', tipo: 'Pedido', descricao: '',
    prioridade: 'normal', requesterId: 'alice', requesterName: 'alice', assigneeId: null,
    assigneeName: null, status: 'pendente', notes: [], history: [],
    createdAt: Timestamp.now(), updatedAt: Timestamp.now()
  }));
  const task = db => doc(db, 'tasks/private_region');
  const updateRegion = (uid, nucleo) => updateDoc(task(as(uid)), {
    nucleo, comarca: 'Araxá', history: arrayUnion({ uid, action: 'regional', at: Timestamp.now() }),
    updatedAt: serverTimestamp()
  });

  await assertSucceeds(updateRegion('bob', 'V.1'));
  await assertFails(updateRegion('carol', 'V.2'));
});

test('designação de tarefas: só gerência/subgerência designa, reatribui ou devolve para a fila (mantendo pendente)', async () => {
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'tasks/email_2'), {
      origem: 'email', chatId: null, members: [], nucleo: 'I.1', processo: '0001', tipo: 'Pedido', status: 'pendente',
      requesterId: null, assigneeId: null, assigneeName: null, notes: [],
      history: [{ uid: 'email', action: 'recebido' }], createdAt: Timestamp.now(), updatedAt: Timestamp.now()
    });
    await setDoc(doc(db, 'tasks/geral_1'), {
      chatId: 'geral', members: [], processo: '0002', tipo: 'Ofício', descricao: '', prioridade: 'normal',
      requesterId: 'alice', requesterName: 'alice', assigneeId: null, assigneeName: null, status: 'pendente',
      notes: [], history: [{ uid: 'alice', action: 'criou' }], createdAt: Timestamp.now(), updatedAt: Timestamp.now()
    });
  });

  const h = uid => arrayUnion({ uid, action: 'designar', at: Timestamp.now() });
  const emailRef = db => doc(db, 'tasks/email_2');
  const geralRef = db => doc(db, 'tasks/geral_1');
  const dmRef = db => doc(db, 'tasks/t1');

  // Servidor comum não pode designar para outra pessoa
  await assertFails(updateDoc(emailRef(as('carol')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'pendente', history: h('carol'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(geralRef(as('carol')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'pendente', history: h('carol'), updatedAt: serverTimestamp()
  }));

  // Gerência designa mantendo status pendente (não pode pular direto para andamento de outro usuário)
  await assertFails(updateDoc(emailRef(as('boss')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'andamento', history: h('boss'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(emailRef(as('boss')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'pendente', history: h('boss'), updatedAt: serverTimestamp()
  }));

  // Outro servidor não pode assumir tarefa já designada para alice
  await assertFails(updateDoc(emailRef(as('carol')), {
    assigneeId: 'carol', assigneeName: 'carol', status: 'andamento', history: h('carol'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(emailRef(as('carol')), {
    status: 'andamento', history: h('carol'), updatedAt: serverTimestamp()
  }));

  // Alice precisa assumir antes de concluir
  await assertFails(updateDoc(emailRef(as('alice')), {
    status: 'concluida', history: h('alice'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(emailRef(as('alice')), {
    status: 'andamento', assigneeId: 'alice', assigneeName: 'alice', history: h('alice'), updatedAt: serverTimestamp()
  }));

  // Subgerência pode reatribuir tarefa em andamento (volta a pendente) e devolver para a fila
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'users/bob'), { role: 'subgerencia' }));
  await assertSucceeds(updateDoc(emailRef(as('bob')), {
    assigneeId: 'carol', assigneeName: 'carol', status: 'pendente', history: h('bob'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(emailRef(as('bob')), {
    assigneeId: null, assigneeName: null, status: 'pendente', history: h('bob'), updatedAt: serverTimestamp()
  }));

  // Tarefa concluída não pode ser designada sem reabrir
  await assertSucceeds(updateDoc(emailRef(as('carol')), {
    assigneeId: 'carol', assigneeName: 'carol', status: 'andamento', history: h('carol'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(emailRef(as('carol')), {
    status: 'concluida', history: h('carol'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(emailRef(as('boss')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'pendente', history: h('boss'), updatedAt: serverTimestamp()
  }));

  // Solicitação do chat geral e de conversa direta
  await assertSucceeds(updateDoc(geralRef(as('boss')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'pendente', history: h('boss'), updatedAt: serverTimestamp()
  }));
  // Em conversa direta (alice_bob), bob (subgerencia) pode designar para alice ou devolver, mas não para carol (fora da conversa)
  await assertSucceeds(updateDoc(dmRef(as('bob')), {
    assigneeId: 'alice', assigneeName: 'alice', status: 'pendente', history: h('bob'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(dmRef(as('bob')), {
    assigneeId: 'carol', assigneeName: 'carol', status: 'pendente', history: h('bob'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(dmRef(as('bob')), {
    assigneeId: null, assigneeName: null, status: 'pendente', history: h('bob'), updatedAt: serverTimestamp()
  }));
});

test('solicitação do chat pode nascer com origem chat, regional e comarca, e ser classificada pela gerência', async () => {
  const base = {
    chatId: 'geral', members: [], processo: '0003', tipo: 'Ofício', descricao: '', prioridade: 'normal',
    requesterId: 'alice', requesterName: 'alice', assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [{ uid: 'alice', action: 'criou' }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  };
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/c1'), { ...base, origem: 'chat', nucleo: 'V.1', comarca: 'Araxá' }));
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/c2'), { ...base, origem: 'chat', nucleo: 'triagem', comarca: '' }));
  await assertFails(setDoc(doc(as('alice'), 'tasks/c3'), { ...base, origem: 'email', nucleo: 'V.1', comarca: 'Araxá' }));
  await assertFails(setDoc(doc(as('alice'), 'tasks/c4'), { ...base, origem: 'chat', nucleo: 'invalida', comarca: '' }));

  const h = uid => arrayUnion({ uid, action: 'mover', at: Timestamp.now() });
  await assertSucceeds(updateDoc(doc(as('carol'), 'tasks/c2'), {
    nucleo: 'I.1', comarca: 'Divinópolis', history: h('carol'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'tasks/c2'), {
    nucleo: 'I.1', comarca: 'Divinópolis', regime: 'aberto', history: h('boss'), updatedAt: serverTimestamp()
  }));
  // Classificar regional + designar responsável no mesmo passo
  await assertSucceeds(updateDoc(doc(as('boss'), 'tasks/c1'), {
    nucleo: 'VIII.1', comarca: 'Belo Horizonte', regime: 'fechado',
    assigneeId: 'carol', assigneeName: 'carol', status: 'pendente',
    history: arrayUnion({ uid: 'boss', action: 'mover', at: Timestamp.now() }, { uid: 'boss', action: 'designar', at: Timestamp.now() }),
    updatedAt: serverTimestamp()
  }));
});

test('configuração de distribuição automática: só gerência/subgerência edita e valida campos', async () => {
  // Servidor comum não pode alterar sua própria configuração nem a de outro
  await assertFails(updateDoc(doc(as('alice'), 'users/alice'), { autoRecebe: false }));
  await assertFails(updateDoc(doc(as('alice'), 'users/bob'), { autoRegionais: ['I.1'] }));

  // Gerência configura qualquer usuário (inclusive a si mesma)
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/alice'), {
    autoRecebe: true, autoRegionais: ['I.1', 'V.1'], autoOrigens: 'email', autoLimite: 5
  }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/boss'), { autoRecebe: false, autoLimite: null }));

  // Validações de tipo/intervalo
  await assertFails(updateDoc(doc(as('boss'), 'users/alice'), { autoOrigens: 'whatsapp' }));
  await assertFails(updateDoc(doc(as('boss'), 'users/alice'), { autoLimite: 0 }));
  await assertFails(updateDoc(doc(as('boss'), 'users/alice'), { autoRecebe: 'sim' }));

  // Subgerência também pode configurar distribuição automática, mas não pode mudar cargo
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'users/bob'), { role: 'subgerencia' }));
  await assertSucceeds(updateDoc(doc(as('bob'), 'users/carol'), { autoRecebe: true, autoRegionais: [], autoOrigens: 'todas', autoLimite: 10 }));
  await assertFails(updateDoc(doc(as('bob'), 'users/carol'), { role: 'gerencia', autoRecebe: true }));

  // Etiquetas de identificação: gerência e subgerência definem (até 80 caracteres); servidor comum não
  await assertFails(updateDoc(doc(as('alice'), 'users/alice'), { etiqueta: 'Servidor Plantonista' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/alice'), { etiqueta: 'Assessor - Dr. Fulano - Região I' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/boss'), { etiqueta: 'Coordenação Plantão' }));
  await assertSucceeds(updateDoc(doc(as('bob'), 'users/carol'), { etiqueta: 'Servidor Plantonista' }));
  await assertFails(updateDoc(doc(as('boss'), 'users/alice'), { etiqueta: 'x'.repeat(81) }));
});

test('painel servidores ↔ assessores: criar demanda de painel, encaminhar e despachar apenas na região do assessor', async () => {
  // Gerência promove carol para assessor (ainda sem regional atribuída)
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/carol'), { role: 'assessor' }));
  // Assessor e servidor NÃO podem alterar assessorRegionais
  await assertFails(updateDoc(doc(as('carol'), 'users/carol'), { assessorRegionais: ['V.1'] }));
  await assertFails(updateDoc(doc(as('alice'), 'users/carol'), { assessorRegionais: ['V.1'] }));

  const h = (uid, action) => arrayUnion({ uid, action, at: Timestamp.now() });

  // Servidor (alice) cria demanda direta no painel de Assessores (regional V.1)
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/p1'), {
    origem: 'painel', painel: 'assessores', chatId: null, members: [],
    nucleo: 'V.1', comarca: 'Araxá', processo: '0001000-00.2026.8.13.0040',
    tipo: 'Conclusão para despacho', descricao: 'Minuta pronta', prioridade: 'urgente',
    requesterId: 'alice', requesterName: 'alice', assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [{ uid: 'alice', action: 'criou' }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));

  // Outra demanda no painel Assessores em regional diferente (II.1)
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/p2'), {
    origem: 'painel', painel: 'assessores', chatId: null, members: [],
    nucleo: 'II.1', comarca: 'Contagem', processo: '0002000-00.2026.8.13.0079',
    tipo: 'Conclusão urgente', descricao: 'Outra região', prioridade: 'normal',
    requesterId: 'alice', requesterName: 'alice', assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [{ uid: 'alice', action: 'criou' }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));

  // Todos aprovados veem a demanda de painel
  await assertSucceeds(getDoc(doc(as('carol'), 'tasks/p1')));
  await assertSucceeds(getDoc(doc(as('bob'), 'tasks/p1')));

  // Assessor SEM regional atribuída NÃO pode assumir nem despachar no painel Assessores
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p1'), {
    status: 'andamento', assigneeId: 'carol', assigneeName: 'carol',
    history: h('carol', 'assumir'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p1'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));

  // Gerência atribui regional V.1 para a assessora carol
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/carol'), { assessorRegionais: ['V.1'] }));

  // Carol NÃO pode assumir nem despachar demanda de outra regional (II.1)
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p2'), {
    status: 'andamento', assigneeId: 'carol', assigneeName: 'carol',
    history: h('carol', 'assumir'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p2'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));

  // Servidor comum (alice) tem APENAS visualização no painel Assessores: não assume, não observa e não despacha
  await assertFails(updateDoc(doc(as('alice'), 'tasks/p1'), {
    status: 'andamento', assigneeId: 'alice', assigneeName: 'alice',
    history: h('alice', 'assumir'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('alice'), 'tasks/p1'), {
    notes: arrayUnion({ uid: 'alice', text: 'tentando comentar', at: Timestamp.now() }),
    history: h('alice', 'nota'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('alice'), 'tasks/p1'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    history: h('alice', 'despachar'), updatedAt: serverTimestamp()
  }));
  // Gerência (boss) pode tudo no painel Assessores (inclusive adicionar observação ou despachar qualquer região)
  await assertSucceeds(updateDoc(doc(as('boss'), 'tasks/p2'), {
    notes: arrayUnion({ uid: 'boss', text: 'priorizar', at: Timestamp.now() }),
    history: h('boss', 'nota'), updatedAt: serverTimestamp()
  }));

  // Assessor (carol) assume demanda da SUA regional (V.1)
  await assertSucceeds(updateDoc(doc(as('carol'), 'tasks/p1'), {
    status: 'andamento', assigneeId: 'carol', assigneeName: 'carol',
    history: h('carol', 'assumir'), updatedAt: serverTimestamp()
  }));
  // Assessor NÃO pode concluir tarefa diretamente (apenas devolver aos plantonistas)
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p1'), {
    status: 'concluida',
    history: h('carol', 'concluir'), updatedAt: serverTimestamp()
  }));
  // Não pode devolver para quem não enviou nem criou a demanda
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p1'), {
    painel: 'servidores', status: 'pendente', assigneeId: 'bob', assigneeName: 'bob',
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));
  // Assessor NÃO pode alterar regional nem comarca ao despachar
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p1'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    nucleo: 'II.1', comarca: 'Contagem',
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('carol'), 'tasks/p1'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    comarca: 'Uberaba',
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));
  // Despacho válido na sua regional (mantém regional/comarca intactas e pode atualizar o tipo de ação para os servidores)
  await assertSucceeds(updateDoc(doc(as('carol'), 'tasks/p1'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    tipo: 'Expedir alvará de soltura',
    notes: arrayUnion({ uid: 'carol', text: 'Alvará deferido', at: Timestamp.now() }),
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));

  // Servidor (bob) assume a tarefa despachada; NÃO pode alterar o tipo de ação fora do encaminhamento/despacho
  await assertFails(updateDoc(doc(as('bob'), 'tasks/p1'), {
    status: 'andamento', assigneeId: 'bob', assigneeName: 'bob',
    tipo: 'Outro tipo sem encaminhar',
    history: h('bob', 'assumir'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/p1'), {
    status: 'andamento', assigneeId: 'bob', assigneeName: 'bob',
    history: h('bob', 'assumir'), updatedAt: serverTimestamp()
  }));
  // Outro servidor (alice) não pode encaminhar tarefa que está em andamento com bob
  await assertFails(updateDoc(doc(as('alice'), 'tasks/p1'), {
    painel: 'assessores', status: 'pendente', assigneeId: null, assigneeName: null,
    history: h('alice', 'encaminhar'), updatedAt: serverTimestamp()
  }));
  // Não pode encaminhar com tipo vazio
  await assertFails(updateDoc(doc(as('bob'), 'tasks/p1'), {
    painel: 'assessores', status: 'pendente', assigneeId: null, assigneeName: null,
    tipo: '',
    history: h('bob', 'encaminhar'), updatedAt: serverTimestamp()
  }));
  // Bob encaminha para Assessores alterando o tipo de ação (volta pendente e sem responsável no painel Assessores)
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/p1'), {
    painel: 'assessores', status: 'pendente', assigneeId: null, assigneeName: null,
    tipo: 'Minutar decisão', nucleo: 'II.1', comarca: 'Contagem',
    history: h('bob', 'encaminhar'), updatedAt: serverTimestamp()
  }));
});

test('regional obrigatória ao enviar para Assessoria; servidor escolhe/troca no envio e assessor nunca troca', async () => {
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/carol'), { role: 'assessor', assessorRegionais: ['I.1', 'V.1'] }));
  const h = (uid, action) => arrayUnion({ uid, action, at: Timestamp.now() });
  const nova = (uid, extra) => ({
    origem: 'painel', painel: 'assessores', chatId: null, members: [],
    nucleo: 'I.1', periodo: 1, comarca: '', processo: '0005000-00.2026.8.13.0024',
    tipo: 'Alvará', descricao: '', prioridade: 'normal', agrupador: 'Alvará',
    requesterId: uid, requesterName: uid, assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [{ uid, action: 'criou' }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra
  });
  const envio = (uid, extra = {}) => ({
    painel: 'assessores', status: 'pendente', assigneeId: null, assigneeName: null,
    history: h(uid, 'encaminhar'), updatedAt: serverTimestamp(), ...extra
  });

  // Criação direta na Assessoria exige regional; na Secretaria pode nascer sem
  await assertFails(setDoc(doc(as('alice'), 'tasks/r0'), nova('alice', { nucleo: 'triagem' })));
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/r1'), nova('alice', { nucleo: 'triagem', periodo: null, painel: 'servidores' })));

  // Ninguém envia sem regional
  await assertFails(updateDoc(doc(as('bob'), 'tasks/r1'), envio('bob')));
  await assertFails(updateDoc(doc(as('boss'), 'tasks/r1'), envio('boss')));
  // Período precisa corresponder à regional escolhida
  await assertFails(updateDoc(doc(as('bob'), 'tasks/r1'), envio('bob', { nucleo: 'V.2', periodo: 1, comarca: 'Araxá' })));
  // Escolhe a regional no envio
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/r1'), envio('bob', { nucleo: 'V.2', periodo: 2, comarca: 'Araxá' })));

  // Troca a regional já definida no envio
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/r2'), nova('alice', { painel: 'servidores' })));
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/r2'), envio('bob', { nucleo: 'V.1', comarca: 'Araxá' })));

  // Na Secretaria o servidor troca a regional e o período acompanha; depois do envio, não troca mais
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/r4'), nova('alice', { painel: 'servidores' })));
  await assertFails(updateDoc(doc(as('bob'), 'tasks/r4'), {
    nucleo: 'II.2', periodo: 3, comarca: '', history: h('bob', 'regional'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/r4'), {
    nucleo: 'II.2', periodo: 2, comarca: 'Andradas', history: h('bob', 'regional'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('carol'), 'tasks/r4'), {
    nucleo: 'I.1', periodo: 1, comarca: '', history: h('carol', 'regional'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('bob'), 'tasks/r2'), {
    nucleo: 'I.1', comarca: '', history: h('bob', 'regional'), updatedAt: serverTimestamp()
  }));

  // Já na Assessoria, ninguém devolve a regional para triagem, mas a gerência troca
  await assertFails(updateDoc(doc(as('boss'), 'tasks/r2'), {
    nucleo: 'triagem', comarca: '', history: h('boss', 'mover'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'tasks/r2'), {
    nucleo: 'I.1', comarca: 'Belo Horizonte', history: h('boss', 'mover'), updatedAt: serverTimestamp()
  }));

  // Assessor não troca regional nem em demanda que ele mesmo criou, mas edita os demais campos
  await assertSucceeds(setDoc(doc(as('carol'), 'tasks/r3'), nova('carol')));
  await assertFails(updateDoc(doc(as('carol'), 'tasks/r3'), {
    nucleo: 'V.1', comarca: 'Araxá', history: h('carol', 'editar'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(as('carol'), 'tasks/r3'), {
    descricao: 'Detalhe', history: h('carol', 'editar'), updatedAt: serverTimestamp()
  }));
});

test('retorno da assessoria: volta para quem enviou ou criou; redistribuição entre pessoas é da gerência', async () => {
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/carol'), { role: 'assessor', assessorRegionais: ['I.1'] }));
  const h = (uid, action) => arrayUnion({ uid, action, at: Timestamp.now() });
  const nova = (uid, extra = {}) => ({
    origem: 'painel', painel: 'assessores', chatId: null, members: [], nucleo: 'I.1', periodo: 1, comarca: '',
    processo: '1', tipo: 'Alvará', descricao: '', prioridade: 'normal', agrupador: 'Alvará',
    requesterId: uid, requesterName: uid, assigneeId: null, assigneeName: null, status: 'pendente', notes: [],
    history: [{ uid, action: 'criou' }], createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra
  });
  const volta = (uid, para, extra = {}) => ({
    painel: 'servidores', status: 'pendente', assigneeId: para, assigneeName: para,
    history: h(uid, 'despachar'), updatedAt: serverTimestamp(), ...extra
  });
  const envio = (uid, enviadoPorId) => ({
    painel: 'assessores', status: 'pendente', assigneeId: null, assigneeName: null, enviadoPorId,
    history: h(uid, 'encaminhar'), updatedAt: serverTimestamp()
  });
  const t = uid => doc(as(uid), 'tasks/v1');

  // enviadoPorId não pode ser forjado na criação, fora do envio nem em nome de outra pessoa
  await assertFails(setDoc(t('alice'), nova('alice', { enviadoPorId: 'bob' })));
  await assertSucceeds(setDoc(t('alice'), nova('alice')));
  await assertFails(updateDoc(t('carol'), volta('carol', 'bob', { enviadoPorId: 'bob' })));

  // Criada direto na Assessoria: volta para quem criou
  await assertFails(updateDoc(t('carol'), volta('carol', 'bob')));
  await assertFails(updateDoc(t('carol'), volta('carol', 'alice', { status: 'andamento' })));
  await assertSucceeds(updateDoc(t('carol'), volta('carol', 'alice')));

  // Gerência redistribui de alice para bob, inclusive em andamento; servidor não
  await assertSucceeds(updateDoc(t('alice'), {
    status: 'andamento', assigneeId: 'alice', assigneeName: 'alice', history: h('alice', 'assumir'), updatedAt: serverTimestamp()
  }));
  const passar = uid => ({ status: 'pendente', assigneeId: 'bob', assigneeName: 'bob', history: h(uid, 'designar'), updatedAt: serverTimestamp() });
  await assertFails(updateDoc(t('alice'), passar('alice')));
  await assertSucceeds(updateDoc(t('boss'), passar('boss')));

  // Enviada por bob: agora volta para bob, não para alice (que criou)
  await assertFails(updateDoc(t('bob'), envio('bob', 'alice')));
  await assertSucceeds(updateDoc(t('bob'), envio('bob', 'bob')));
  await assertFails(updateDoc(t('carol'), volta('carol', 'alice')));
  await assertSucceeds(updateDoc(t('carol'), volta('carol', 'bob')));
});

test('agrupadores: só gerência cadastra/edita; servidores e assessores selecionam/alteram ao encaminhar e despachar', async () => {
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/carol'), { role: 'assessor', assessorRegionais: ['I.1'] }));

  // Servidor e assessor NÃO podem criar agrupador; gerência pode
  await assertFails(setDoc(doc(as('alice'), 'agrupadores/a1'), {
    nome: 'Alvará', ativo: true, createdAt: serverTimestamp(), createdBy: 'alice'
  }));
  await assertFails(setDoc(doc(as('carol'), 'agrupadores/a1'), {
    nome: 'Alvará', ativo: true, createdAt: serverTimestamp(), createdBy: 'carol'
  }));
  await assertSucceeds(setDoc(doc(as('boss'), 'agrupadores/a1'), {
    nome: 'Alvará', ativo: true, createdAt: serverTimestamp(), createdBy: 'boss'
  }));
  // Todos aprovados podem ler agrupadores
  await assertSucceeds(getDoc(doc(as('alice'), 'agrupadores/a1')));
  await assertSucceeds(getDoc(doc(as('carol'), 'agrupadores/a1')));
  // Gerência pode atualizar e excluir; servidor não
  await assertFails(updateDoc(doc(as('alice'), 'agrupadores/a1'), { ativo: false }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'agrupadores/a1'), { nome: 'Alvará de soltura', ativo: true }));

  const h = (uid, action) => arrayUnion({ uid, action, at: Timestamp.now() });

  // Servidor cria demanda direta para Assessores com agrupador
  await assertSucceeds(setDoc(doc(as('alice'), 'tasks/ag1'), {
    origem: 'painel', painel: 'assessores', chatId: null, members: [],
    nucleo: 'I.1', comarca: 'Belo Horizonte', processo: '0003000-00.2026.8.13.0024',
    tipo: 'Minutar decisão', descricao: 'Urgente', prioridade: 'urgente',
    agrupador: 'Alvará de soltura',
    requesterId: 'alice', requesterName: 'alice', assigneeId: null, assigneeName: null,
    status: 'pendente', notes: [], history: [{ uid: 'alice', action: 'criou' }],
    createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));

  // Assessor NÃO pode alterar agrupador fora do despacho (ex.: ao assumir)
  await assertFails(updateDoc(doc(as('carol'), 'tasks/ag1'), {
    status: 'andamento', assigneeId: 'carol', assigneeName: 'carol',
    agrupador: 'Outro', history: h('carol', 'assumir'), updatedAt: serverTimestamp()
  }));
  // Assessor assume e despacha alterando o agrupador para o retorno aos servidores
  await assertSucceeds(updateDoc(doc(as('carol'), 'tasks/ag1'), {
    status: 'andamento', assigneeId: 'carol', assigneeName: 'carol',
    history: h('carol', 'assumir'), updatedAt: serverTimestamp()
  }));
  await assertSucceeds(updateDoc(doc(as('carol'), 'tasks/ag1'), {
    painel: 'servidores', status: 'pendente', assigneeId: null, assigneeName: null,
    agrupador: 'Expedição urgente',
    history: h('carol', 'despachar'), updatedAt: serverTimestamp()
  }));
  // Servidor encaminha novamente alterando o agrupador
  await assertSucceeds(updateDoc(doc(as('alice'), 'tasks/ag1'), {
    painel: 'assessores', status: 'pendente', assigneeId: null, assigneeName: null,
    agrupador: 'Reanálise',
    history: h('alice', 'encaminhar'), updatedAt: serverTimestamp()
  }));

  // Criador (alice) de demanda de painel pode editar processo, tipo, descrição, prioridade e agrupador mesmo em Assessores
  await assertSucceeds(updateDoc(doc(as('alice'), 'tasks/ag1'), {
    processo: '0003000-01.2026.8.13.0024', tipo: 'Minutar decisão urgente',
    descricao: 'Corrigido número do processo', prioridade: 'normal', agrupador: 'Alvará de soltura',
    history: h('alice', 'editar'), updatedAt: serverTimestamp()
  }));
  // Outro servidor (bob) NÃO pode editar a demanda de painel criada por alice
  await assertFails(updateDoc(doc(as('bob'), 'tasks/ag1'), {
    processo: '9999', history: h('bob', 'editar'), updatedAt: serverTimestamp()
  }));
  // Gerência (boss) pode editar qualquer demanda aberta
  await assertSucceeds(updateDoc(doc(as('boss'), 'tasks/ag1'), {
    descricao: 'Revisado pela gerência', prioridade: 'urgente',
    history: h('boss', 'editar'), updatedAt: serverTimestamp()
  }));

  // Servidor (bob) pode alterar prioridade/urgência de demanda aberta no painel Servidores (inclusive e-mail)
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'tasks/e1'), {
      origem: 'email', nucleo: 'I.1', comarca: 'Belo Horizonte', processo: '0004000-00.2026.8.13.0024',
      tipo: 'Alvará por e-mail', descricao: '', prioridade: 'normal',
      requesterId: null, requesterName: 'Vara', assigneeId: null, assigneeName: null,
      status: 'pendente', notes: [], history: [{ uid: 'sistema', action: 'recebido' }],
      createdAt: Timestamp.now(), updatedAt: Timestamp.now()
    });
  });
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/e1'), {
    prioridade: 'urgente',
    history: h('bob', 'prioridade'), updatedAt: serverTimestamp()
  }));
  // Mas servidor comum (bob) NÃO pode alterar urgência de demanda no painel Assessores (somente visualização)
  await assertFails(updateDoc(doc(as('bob'), 'tasks/ag1'), {
    prioridade: 'normal',
    history: h('bob', 'prioridade'), updatedAt: serverTimestamp()
  }));

  // Servidor pode definir assunto quando ainda não definido (sozinho ou ao assumir), mas não sobrescrever depois
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/e1'), {
    agrupador: 'Alvará de soltura',
    history: h('bob', 'assunto'), updatedAt: serverTimestamp()
  }));
  await assertFails(updateDoc(doc(as('bob'), 'tasks/e1'), {
    agrupador: 'Outro assunto',
    history: h('bob', 'assunto'), updatedAt: serverTimestamp()
  }));
  await env.withSecurityRulesDisabled(async ctx => {
    await setDoc(doc(ctx.firestore(), 'tasks/e2'), {
      origem: 'email', nucleo: 'I.1', comarca: 'Belo Horizonte', processo: '0004001-00.2026.8.13.0024',
      tipo: 'Demanda recebida por e-mail', descricao: '', prioridade: 'normal',
      requesterId: null, requesterName: 'Vara', assigneeId: null, assigneeName: null,
      status: 'pendente', notes: [], history: [{ uid: 'email', action: 'recebido' }],
      createdAt: Timestamp.now(), updatedAt: Timestamp.now()
    });
  });
  await assertSucceeds(updateDoc(doc(as('bob'), 'tasks/e2'), {
    agrupador: 'Alvará de soltura', status: 'andamento', assigneeId: 'bob', assigneeName: 'bob',
    history: h('bob', 'assumir'), updatedAt: serverTimestamp()
  }));
});
