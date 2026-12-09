// Fonte: "Escala de Plantão - SEEU - Final de ano 2026/2027".
// filas.json: cada região (núcleo) tem duas filas, x.1 e x.2. Por enquanto todas as comarcas estão na x.1;
// quando a divisão for definida, mova os nomes para a x.2 correspondente. O site lê uma cópia em
// public/filas.json (copiada no deploy). Ids iguais a validFila() em firestore.rules.
const FILAS = require('./filas.json');

// Outras formas de escrever a comarca.
const APELIDOS = {
  'Belo Horizonte': ['BH'],
  'Governador Valadares': ['Gov Valadares', 'Gov. Valadares'],
  'São João del-Rei': ['São João del Rey'],
  'Ribeirão das Neves': ['Neves']
};

// Nomes que também são palavras comuns ou sobrenomes: só contam com contexto ("comarca de X", "X/MG").
const SO_COM_CONTEXTO = new Set(['Luz', 'Prata', 'Oliveira', 'Machado', 'Cristina', 'Cássia', 'Espinosa', 'Barroso', 'Tiros',
  'Conquista', 'Palma', 'Divino', 'Formiga', 'Arcos', 'Passos', 'Prados', 'Salinas', 'Manga', 'Campanha', 'Medina', 'Guarani',
  'Mercês', 'Ferros', 'Mutum', 'Natércia', 'Bicas', 'Campestre', 'Ipanema', 'Extrema', 'Candeias', 'Caldas', 'Perdizes', 'Bonfim',
  'Mesquita', 'Teixeiras', 'Lambari', 'Jacinto', 'Serro', 'Corinto', 'Buritis', 'Perdões', 'Sacramento', 'Frutal', 'Mariana',
  'Nepomuceno', 'Neves', 'BH', 'Palma', 'Tombos', 'Areado', 'Carandaí', 'Cláudio', 'Luz', 'Contagem', 'Esmeraldas', 'Igarapé',
  'Jacuí', 'Capelinha', 'Diamantina', 'Turmalina', 'Resplendor', 'Galiléia', 'Almenara']);

module.exports = { FILAS, APELIDOS, SO_COM_CONTEXTO };
