// Períodos em que os e-mails viram tarefas automaticamente (horário de Brasília).
// Mensagens recebidas fora deles aguardam análise da gerência.
const PLANTOES = [
  ['2026-12-18T18:00:00-03:00', '2026-12-28T18:00:00-03:00'],
  ['2026-12-28T18:00:00-03:00', '2027-01-07T00:00:00-03:00']
].map(([ini, fim]) => [Date.parse(ini), Date.parse(fim)]);

const periodoPlantao = data => {
  const instante = typeof data === 'number' ? data : Date.parse(data);
  const index = PLANTOES.findIndex(([ini, fim]) => instante >= ini && instante < fim);
  return index < 0 ? null : index + 1;
};
const noPlantao = data => periodoPlantao(data) !== null;

// Antes do primeiro plantão, e-mails com assunto "Teste…" entram diretamente para testar o fluxo.
const aceito = (data, assunto) => noPlantao(data) || (data < PLANTOES[0][0] && /^\s*teste\b/i.test(String(assunto || '')));

module.exports = { PLANTOES, periodoPlantao, noPlantao, aceito };
