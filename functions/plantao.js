// Janelas do plantão (horário de Brasília). E-mails recebidos fora delas são ignorados:
// a caixa já responde sozinha avisando que está fora do plantão.
const PLANTOES = [
  ['2026-12-18T18:00:00-03:00', '2026-12-21T00:00:00-03:00'],
  ['2026-12-23T18:00:00-03:00', '2026-12-28T00:00:00-03:00'],
  ['2026-12-30T18:00:00-03:00', '2027-01-04T00:00:00-03:00']
].map(([ini, fim]) => [Date.parse(ini), Date.parse(fim)]);

const noPlantao = data => PLANTOES.some(([ini, fim]) => data >= ini && data < fim);

// Antes do primeiro plantão, e-mails com assunto "Teste…" entram para testar o fluxo; depois disso, só as janelas.
const aceito = (data, assunto) => noPlantao(data) || (data < PLANTOES[0][0] && /^\s*teste\b/i.test(String(assunto || '')));

module.exports = { PLANTOES, noPlantao, aceito };
