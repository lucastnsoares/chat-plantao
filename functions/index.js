const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore, FieldValue, Timestamp } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const { timingSafeEqual } = require('node:crypto');
const { classificar } = require('./classificar');
const { aceito, periodoPlantao } = require('./plantao');

initializeApp();
const SEGREDO = defineSecret('EMAIL_SECRET');

const igual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && timingSafeEqual(x, y);
};
const texto = (v, max) => String(v ?? '').slice(0, max);

const autorizado = req => igual(req.get('x-plantao-secret') || '', SEGREDO.value());

async function salvarAnexos(anexosRecebidos, pasta) {
  const bucket = getStorage().bucket();
  const anexos = [];
  for (const [i, a] of (Array.isArray(anexosRecebidos) ? anexosRecebidos : []).slice(0, 20).entries()) {
    const nome = texto(a.nome, 150) || `anexo-${i + 1}`;
    const dados = Buffer.from(String(a.base64 || ''), 'base64');
    if (!dados.length) continue;
    const path = `${pasta}/${i}_${nome.replace(/[^\w.\- ]+/g, '_')}`;
    await bucket.file(path).save(dados, { contentType: texto(a.tipo, 100) || 'application/octet-stream', resumable: false });
    anexos.push({ name: nome, path, contentType: texto(a.tipo, 100), size: dados.length });
  }
  return anexos;
}

/**
 * Recebe um e-mail do Apps Script da caixa do plantão e cria um card na fila do núcleo.
 * Corpo JSON: { id, de, assunto, corpo, data (ISO), anexos: [{ nome, tipo, base64 }] }
 * Idempotente: o mesmo id do Gmail nunca gera dois cards. Fora dos períodos, guarda para revisão gerencial.
 */
exports.receberEmail = onRequest(
  { region: 'southamerica-east1', secrets: [SEGREDO], memory: '512MiB', timeoutSeconds: 120, maxInstances: 5 },
  async (req, res) => {
    if (req.method !== 'POST') return res.status(405).send('Use POST');
    if (!autorizado(req)) return res.status(401).send('Não autorizado');

    const m = req.body || {};
    if (typeof m.id !== 'string' || !/^[\w-]{1,100}$/.test(m.id)) return res.status(400).send('id inválido');

    const recebidoMs = Number.isNaN(Date.parse(m.data)) ? Date.now() : Date.parse(m.data);
    const db = getFirestore();
    const ref = db.doc(`tasks/email_${m.id}`);
    // Fora do plantão: guarda para revisão gerencial, sem criar uma tarefa.
    if (!aceito(recebidoMs, m.assunto) && process.env.FUNCTIONS_EMULATOR !== 'true') {
      if ((await ref.get()).exists) return res.json({ ok: true, duplicado: true });

      const reviewRef = db.doc(`emailsForaPeriodo/${m.id}`);
      const existing = await reviewRef.get();
      if (existing.exists) {
        return res.json({
          ok: true,
          emRevisao: existing.get('status') === 'pendente',
          descartado: existing.get('status') === 'descartado'
        });
      }

      const assunto = texto(m.assunto, 300);
      const corpo = texto(m.corpo, 20000);
      const c = classificar({ assunto, corpo, data: recebidoMs });
      const anexos = await salvarAnexos(m.anexos, `revisao/${m.id}`);
      const recebido = Timestamp.fromMillis(recebidoMs);
      try {
        await reviewRef.create({
          gmailId: m.id, de: texto(m.de, 200), assunto, corpo, recebidoEm: recebido,
          anexos, nucleoSugerido: c.nucleo, comarcaSugerida: c.comarca,
          candidatos: c.candidatos, processoSugerido: c.processo,
          status: 'pendente', createdAt: FieldValue.serverTimestamp()
        });
      } catch (e) {
        if (e.code === 6) return res.json({ ok: true, emRevisao: true, duplicado: true });
        throw e;
      }
      return res.json({ ok: true, emRevisao: true });
    }

    if ((await ref.get()).exists) return res.json({ ok: true, duplicado: true });

    const assunto = texto(m.assunto, 300);
    const corpo = texto(m.corpo, 20000);
    const c = classificar({ assunto, corpo, data: recebidoMs });

    const anexos = await salvarAnexos(m.anexos, `pedidos/${ref.id}`);
    const recebido = Timestamp.fromMillis(recebidoMs);
    const de = texto(m.de, 200);
    try {
      await ref.create({
        origem: 'email', chatId: null, members: [],
        nucleo: c.nucleo, comarca: c.comarca, classificacao: c.via, candidatos: c.candidatos,
        periodo: periodoPlantao(recebidoMs) || 1,
        processo: c.processo, tipo: 'Demanda recebida por e-mail', descricao: '', prioridade: 'normal',
        email: { de, assunto, corpo, recebidoEm: recebido, anexos, gmailId: m.id },
        requesterId: null, requesterName: de.replace(/<.*>/, '').trim() || de,
        assigneeId: null, assigneeName: null, status: 'pendente', notes: [],
        history: [{ uid: 'email', name: 'E-mail', action: 'recebido', at: Timestamp.now() }],
        createdAt: FieldValue.serverTimestamp(), updatedAt: FieldValue.serverTimestamp()
      });
    } catch (e) {
      if (e.code === 6) return res.json({ ok: true, duplicado: true }); // ALREADY_EXISTS: corrida entre duas chamadas
      throw e;
    }
    res.json({ ok: true, nucleo: c.nucleo, comarca: c.comarca });
  }
);

/**
 * Diz ao Apps Script quais marcadores pôr em cada e-mail: o do servidor que pegou o pedido
 * (users.marcador, ou o nome) e "Concluído" quando terminou.
 * Corpo: { desde: ms }. Resposta: { agora, marcadores: [todos os marcadores de servidores], itens: [{ gmailId, marcador, concluido }] }
 */
exports.sincronizarMarcadores = onRequest(
  { region: 'southamerica-east1', secrets: [SEGREDO], maxInstances: 2 },
  async (req, res) => {
    if (req.method !== 'POST') return res.status(405).send('Use POST');
    if (!autorizado(req)) return res.status(401).send('Não autorizado');
    const agora = Date.now();
    const desde = Number(req.body?.desde) || 0;
    const db = getFirestore();
    const [pedidos, usuarios] = await Promise.all([
      db.collection('tasks').where('origem', '==', 'email').where('updatedAt', '>=', Timestamp.fromMillis(desde)).get(),
      db.collection('users').where('status', '==', 'aprovado').get()
    ]);
    const marcadorDe = new Map(usuarios.docs.map(d => [d.id, String(d.get('marcador') || d.get('name') || '').trim()]));
    res.json({
      agora,
      marcadores: [...new Set([...marcadorDe.values()].filter(Boolean))],
      itens: pedidos.docs.filter(d => d.get('email.gmailId')).map(d => {
        const quem = d.get('assigneeId');
        return {
          gmailId: d.get('email.gmailId'),
          marcador: quem ? (marcadorDe.get(quem) || d.get('assigneeName') || null) : null,
          concluido: d.get('status') === 'concluida'
        };
      })
    });
  }
);
