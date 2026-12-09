const { test } = require('node:test');
const assert = require('node:assert/strict');
const { noPlantao, aceito } = require('./plantao');
const d = s => Date.parse(s);

test('só aceita e-mails dentro das janelas do plantão', () => {
  assert.equal(noPlantao(d('2026-12-18T17:59:59-03:00')), false);
  assert.equal(noPlantao(d('2026-12-18T18:00:00-03:00')), true);
  assert.equal(noPlantao(d('2026-12-20T23:59:59-03:00')), true);
  assert.equal(noPlantao(d('2026-12-21T00:00:00-03:00')), false);
  assert.equal(noPlantao(d('2026-12-22T12:00:00-03:00')), false);
  assert.equal(noPlantao(d('2026-12-25T03:00:00-03:00')), true);
  assert.equal(noPlantao(d('2026-12-28T00:00:01-03:00')), false);
  assert.equal(noPlantao(d('2026-12-30T18:00:00-03:00')), true);
  assert.equal(noPlantao(d('2027-01-03T23:59:00-03:00')), true);
  assert.equal(noPlantao(d('2027-01-04T00:00:00-03:00')), false);
});

test('antes do plantão só entram e-mails de teste', () => {
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'Teste 1 - Comarca de Uberlândia'), true);
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'teste'), true);
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'Pedido de alvará'), false);
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'Testemunha'), false);
  assert.equal(aceito(d('2026-12-22T12:00:00-03:00'), 'Teste'), false);
  assert.equal(aceito(d('2026-12-19T12:00:00-03:00'), 'Pedido de alvará'), true);
});
