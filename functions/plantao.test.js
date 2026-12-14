const { test } = require('node:test');
const assert = require('node:assert/strict');
const { noPlantao, periodoPlantao, aceito } = require('./plantao');
const d = s => Date.parse(s);

test('períodos do plantão são contíguos e respeitam a troca às 18h de 28/12', () => {
  assert.equal(noPlantao(d('2026-12-18T17:59:59-03:00')), false);
  assert.equal(noPlantao(d('2026-12-18T18:00:00-03:00')), true);
  assert.equal(periodoPlantao(d('2026-12-22T12:00:00-03:00')), 1);
  assert.equal(periodoPlantao(d('2026-12-28T17:59:59-03:00')), 1);
  assert.equal(periodoPlantao(d('2026-12-28T18:00:00-03:00')), 2);
  assert.equal(noPlantao(d('2026-12-29T12:00:00-03:00')), true);
  assert.equal(periodoPlantao(d('2027-01-06T23:59:59-03:00')), 2);
  assert.equal(noPlantao(d('2027-01-07T00:00:00-03:00')), false);
  assert.equal(periodoPlantao(d('2027-01-07T00:00:00-03:00')), null);
});

test('antes do plantão só entram e-mails de teste', () => {
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'Teste 1 - Comarca de Uberlândia'), true);
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'teste'), true);
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'Pedido de alvará'), false);
  assert.equal(aceito(d('2026-11-16T14:00:00-03:00'), 'Testemunha'), false);
  assert.equal(aceito(d('2026-12-17T17:59:59-03:00'), 'Pedido de alvará'), false);
  assert.equal(aceito(d('2026-12-22T12:00:00-03:00'), 'Pedido de alvará'), true);
  assert.equal(aceito(d('2026-12-19T12:00:00-03:00'), 'Pedido de alvará'), true);
});
