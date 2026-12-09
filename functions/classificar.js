const { FILAS, APELIDOS, SO_COM_CONTEXTO } = require('./nucleos');

const norm = s => ` ${String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9/\n]+/g, ' ').replace(/[ \t]+/g, ' ')} `;
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Lista plana {forma normalizada, comarca, nucleo}, da forma mais longa para a mais curta,
// para "Poços de Caldas" ganhar de "Caldas" e "São João Nepomuceno" de "Nepomuceno".
const FORMAS = Object.entries(FILAS)
  .flatMap(([nucleo, comarcas]) => comarcas.flatMap(comarca => [comarca, ...(APELIDOS[comarca] || [])]
    .map(forma => ({ forma: norm(forma).trim(), comarca, nucleo, soContexto: SO_COM_CONTEXTO.has(forma) }))))
  .sort((a, b) => b.forma.length - a.forma.length);

// Contexto forte primeiro: "comarca de X" > "vara/VEC/foro … de X" > "X/MG".
const CONTEXTOS = [
  f => new RegExp(`\\bcomarca (?:de |da |do |dos |das )?${f}\\b`, 'g'),
  f => new RegExp(`\\b(?:vara|vec|vep|foro|forum|juizo|juiz)\\b[^\\n]{0,80}?\\b(?:de|da|do|em) ${f}\\b`, 'g'),
  f => new RegExp(`\\b${f} ?/ ?mg\\b|\\b${f} mg\\b`, 'g')
];

const PROCESSO = /\b\d{7}-?\d{2}\.?\d{4}\.?\d\.?\d{2}\.?\d{4}\b/;

function buscar(texto, comContexto) {
  let t = texto;
  const achados = [];
  for (const item of FORMAS) {
    if (!comContexto && item.soContexto) continue;
    const f = reEsc(item.forma);
    const regras = comContexto ? CONTEXTOS.map((mk, nivel) => [mk(f), nivel]) : [[new RegExp(`\\b${f}\\b`, 'g'), 9]];
    for (const [re, nivel] of regras) {
      for (const m of t.matchAll(re)) {
        achados.push({ ...item, nivel, pos: m.index });
        // apaga o trecho para um nome mais curto contido nele não casar de novo
        t = t.slice(0, m.index) + ' '.repeat(m[0].length) + t.slice(m.index + m[0].length);
      }
    }
  }
  return achados.sort((a, b) => a.nivel - b.nivel || a.pos - b.pos);
}

/**
 * Decide o núcleo de um pedido a partir do assunto e do corpo do e-mail.
 * Retorna { nucleo: fila 'I.1'…'VIII.2' | 'triagem' (sem classificação), comarca, via, candidatos, processo }.
 */
function classificar({ assunto = '', corpo = '' }) {
  const processo = (`${assunto}\n${corpo}`.match(PROCESSO) || [''])[0];
  const comContexto = buscar(norm(`${assunto}\n${corpo}`), true);
  if (comContexto.length) {
    const melhor = comContexto[0];
    return { nucleo: melhor.nucleo, comarca: melhor.comarca, via: 'contexto', candidatos: [], processo };
  }
  for (const parte of [assunto, corpo]) {
    const achados = buscar(norm(parte), false);
    const nucleos = [...new Set(achados.map(a => a.nucleo))];
    if (nucleos.length === 1) return { nucleo: nucleos[0], comarca: achados[0].comarca, via: 'nome', candidatos: [], processo };
    if (nucleos.length > 1) {
      return { nucleo: 'triagem', comarca: null, via: 'ambiguo', candidatos: [...new Set(achados.map(a => a.comarca))], processo };
    }
  }
  return { nucleo: 'triagem', comarca: null, via: 'nenhuma', candidatos: [], processo };
}

module.exports = { classificar };
