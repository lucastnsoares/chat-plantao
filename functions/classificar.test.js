const { test } = require('node:test');
const assert = require('node:assert/strict');
const { classificar } = require('./classificar');
const { FILAS } = require('./nucleos');

const c = (assunto, corpo = '') => classificar({ assunto, corpo });

test('nenhuma comarca aparece em duas filas e há 16 filas', () => {
  const vistos = new Map();
  assert.equal(Object.keys(FILAS).length, 16);
  for (const [n, lista] of Object.entries(FILAS)) {
    for (const comarca of lista) {
      assert.ok(!vistos.has(comarca), `${comarca} em ${vistos.get(comarca)} e ${n}`);
      vistos.set(comarca, n);
    }
  }
});

test('"comarca de X" classifica, com ou sem acento', () => {
  assert.equal(c('Pedido de progressão - Comarca de Uberlândia').nucleo, 'V.1');
  assert.equal(c('pedido', 'Processo da comarca de uberlandia, favor analisar').nucleo, 'V.1');
  assert.equal(c('Urgente', 'COMARCA DE SÃO JOÃO DEL-REI').comarca, 'São João del-Rei');
});

test('a comarca é encaminhada à fila do período em que o e-mail foi recebido', () => {
  assert.equal(classificar({
    assunto: 'Pedido - Comarca de Uberlândia',
    data: Date.parse('2026-12-28T17:59:59-03:00')
  }).nucleo, 'V.1');
  assert.equal(classificar({
    assunto: 'Pedido - Comarca de Uberlândia',
    data: Date.parse('2026-12-28T18:00:00-03:00')
  }).nucleo, 'V.2');
});

test('nome mais longo ganha do contido nele', () => {
  assert.equal(c('Execução - Poços de Caldas').comarca, 'Poços de Caldas');
  assert.equal(c('VEC São João Nepomuceno').comarca, 'São João Nepomuceno');
  assert.equal(c('Comarca de Várzea da Palma').nucleo, 'VI.1');
  assert.equal(c('Comarca de Lagoa da Prata').nucleo, 'I.1');
});

test('palavras comuns e sobrenomes só valem com contexto', () => {
  assert.equal(c('Pedido de luz para a cela').nucleo, 'triagem');
  assert.equal(c('Dr. João Oliveira - alvará').nucleo, 'triagem');
  assert.equal(c('Pedido', 'Comarca de Oliveira').nucleo, 'I.1');
  assert.equal(c('Pedido', 'Execução em trâmite em Passos/MG').nucleo, 'II.1');
});

test('contexto vence assinatura do advogado', () => {
  const r = c('Pedido de remição', 'Execução da comarca de Montes Claros.\n\nAtt,\nDr. Fulano\nAv. Afonso Pena, Belo Horizonte/MG');
  assert.equal(r.nucleo, 'VI.1');
  assert.equal(r.comarca, 'Montes Claros');
});

test('vara/VEC de X', () => {
  assert.equal(c('Pedido à VEC de Ribeirão das Neves').nucleo, 'VIII.1');
  assert.equal(c('Juízo da 2ª Vara Criminal de Três Corações').nucleo, 'III.1');
});

test('nome sem contexto vale se só aponta um núcleo; ambíguo vai para triagem', () => {
  assert.equal(c('Pedido de saída temporária - Juiz de Fora').nucleo, 'IV.1');
  const r = c('Pedido Uberaba e Ipatinga');
  assert.equal(r.nucleo, 'triagem');
  assert.deepEqual(r.candidatos.sort(), ['Ipatinga', 'Uberaba']);
});

test('sem comarca vai para triagem e extrai o número do processo', () => {
  const r = c('Pedido urgente', 'Processo 0001234-56.2026.8.13.0702, requer alvará.');
  assert.equal(r.nucleo, 'triagem');
  assert.equal(r.processo, '0001234-56.2026.8.13.0702');
});
