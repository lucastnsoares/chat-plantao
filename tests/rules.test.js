// Testes das regras de segurança. Rodar: npm test (sobe os emuladores sozinho).
import { test, before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, collection, getDocs, query, where, serverTimestamp, Timestamp, arrayUnion } from 'firebase/firestore';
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

test('solicitação: pedido original imutável, status e observações editáveis por participantes', async () => {
  const t = db => doc(db, 'tasks/t1');
  const at = Timestamp.now();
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
  await assertFails(updateDoc(t(as('carol')), { status: 'cancelada', history: arrayUnion({ uid: 'carol', action: 'cancelar', at }), updatedAt: serverTimestamp() }));
  await assertFails(getDoc(t(as('carol'))));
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

test('cargos e marcador: só gerência define; subgerência é aceita', async () => {
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/alice'), { role: 'subgerencia' }));
  await assertFails(updateDoc(doc(as('boss'), 'users/alice'), { role: 'chefe' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/bob'), { marcador: 'Bob Silva' }));
  await assertSucceeds(updateDoc(doc(as('boss'), 'users/boss'), { marcador: 'Gabriel' }));
  await assertFails(updateDoc(doc(as('alice'), 'users/alice'), { marcador: 'Alice' }));
  await assertFails(updateDoc(doc(as('pend'), 'users/pend'), { nucleo: 'I' }));
});

test('pedido por e-mail: aprovados veem e pegam; só gerência/subgerência classifica; ninguém cria pelo app', async () => {
  await env.withSecurityRulesDisabled(ctx => setDoc(doc(ctx.firestore(), 'tasks/email_1'), {
    origem: 'email', chatId: null, members: [], nucleo: 'triagem', processo: '', tipo: 'Pedido', status: 'pendente',
    requesterId: null, notes: [], history: [{ uid: 'email', action: 'recebido' }], createdAt: Timestamp.now(), updatedAt: Timestamp.now()
  }));
  const t = db => doc(db, 'tasks/email_1');
  const h = uid => arrayUnion({ uid, action: 'x', at: Timestamp.now() });
  await assertSucceeds(getDocs(query(collection(as('carol'), 'tasks'), where('origem', '==', 'email'))));
  await assertFails(getDoc(t(as('pend'))));
  const mover = (uid, nucleo, extra = {}) => updateDoc(t(as(uid)), { nucleo, comarca: 'Araxá', regime: 'aberto', history: h(uid), updatedAt: serverTimestamp(), ...extra });
  await assertFails(mover('carol', 'V.1'));
  await assertSucceeds(mover('boss', 'V.1'));
  await assertFails(mover('boss', 'V'));
  await assertFails(mover('boss', 'V.1', { regime: 'semiaberto' }));
  await assertFails(mover('boss', 'V.2', { comarca: 123 })); // comarca precisa ser texto
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), 'users/bob'), { role: 'subgerencia' }));
  await assertSucceeds(mover('bob', 'II.2', { comarca: 'Andradas', regime: null }));
  // regime qualquer aprovado informa (ao abrir no SEEU); comarca não
  await assertSucceeds(updateDoc(t(as('carol')), { regime: 'fechado', history: h('carol'), updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(t(as('carol')), { comarca: 'Uberaba', history: h('carol'), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(t(as('carol')), { status: 'andamento', assigneeId: 'carol', assigneeName: 'carol', history: h('carol'), updatedAt: serverTimestamp() }));
  // só quem assumiu conclui
  await assertFails(updateDoc(t(as('boss')), { status: 'concluida', history: h('boss'), updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(t(as('carol')), { status: 'concluida', history: h('carol'), updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(as('carol'), 'tasks/fake'), {
    origem: 'email', chatId: 'geral', members: [], processo: '1', tipo: 'x', descricao: '', requesterId: 'carol',
    status: 'pendente', notes: [], history: [], createdAt: serverTimestamp(), updatedAt: serverTimestamp()
  }));
  const st = uid => env.authenticatedContext(uid, { email: `${uid}@x.com` }).storage();
  await assertFails(uploadString(ref(st('carol'), 'pedidos/email_1/a.txt'), 'x'));
});
