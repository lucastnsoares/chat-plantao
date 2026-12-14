import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareDistributionCandidates, countReceivedDemands } from '../public/distribution.js';

test('conta cada demanda recebida uma vez por pessoa, inclusive atribuições anteriores', () => {
  const tasks = [
    { assigneeId: 'ana', history: [{ action: 'designar', destinatarioId: 'ana' }] },
    { assigneeId: 'bruno', history: [
      { action: 'designar', destinatarioId: 'ana' },
      { action: 'designar', destinatarioId: 'ana' }
    ] },
    { assigneeId: null, history: [{ action: 'assumir', uid: 'ana' }] },
    { assigneeId: 'bruno', history: [] }
  ];

  assert.equal(countReceivedDemands(tasks, 'ana'), 3);
  assert.equal(countReceivedDemands(tasks, 'bruno'), 2);
});

test('o critério padrão prioriza menor total histórico recebido', () => {
  const candidate = (name, received, open, total) => ({
    user: { name }, received, open, total, lastAt: 0
  });
  const fewerReceived = candidate('Ana', 2, 8, 20);
  const fewerOpen = candidate('Bruno', 3, 0, 3);

  assert.ok(compareDistributionCandidates(fewerReceived, fewerOpen) < 0);
});

test('o critério atual prioriza menor carga em aberto e desempata pelo total vinculado', () => {
  const candidate = (name, open, total) => ({
    user: { name }, received: 10, open, total, lastAt: 0
  });

  assert.ok(compareDistributionCandidates(candidate('Ana', 2, 9), candidate('Bruno', 3, 3), 'current') < 0);
  assert.ok(compareDistributionCandidates(candidate('Ana', 2, 9), candidate('Bruno', 2, 10), 'current') < 0);
});
