# Integração SEEU (inativa)

O botão **"Abrir no SEEU"** foi removido do aplicativo. As informações abaixo documentam a implementação anterior; os arquivos de tokens e geração foram mantidos como referência, mas não são carregados pelo app.

## Comportamento da implementação anterior

Tudo abaixo foi testado no SEEU real em 16/11/2026 (SEEU v20.14.2), só com navegação.

## Como o SEEU faz isso (é o mesmo endereço do "abrir em nova aba" do próprio SEEU)

O SEEU é um frameset. A URL de entrada aceita dois parâmetros:

- `mainFrame` = tela de fundo. Se for a tela de troca de vara, ela **troca a vara** ao carregar.
- `userMainFrame` = tela de dentro. Aqui vai a capa do processo.

```
https://seeu.pje.jus.br/seeu/?mainFrame=<TROCA_DE_VARA>&userMainFrame=<CAPA_DO_PROCESSO>
```

As duas partes vão **codificadas** com `encodeURIComponent` (ou `URLSearchParams`).

**CAPA_DO_PROCESSO** (número CNJ só com os 20 dígitos):
```
/seeu/visualizacaoProcesso.do?actionType=visualizar&numeroUnico=44004092520238130024
```

**TROCA_DE_VARA**:
```
/seeu/usuario/areaAtuacao.do?_tj=<TOKEN_DA_VARA>
```
O `_tj` é um token fixo por vara. Ele é igual para todos os usuários e todas as sessões: foi conferido com contas e logins diferentes. A tabela com os tokens das 603 varas do TJMG está no arquivo `seeu-varas-tjmg.json`, que eu colo/anexo junto. Formato: `{ "TJMG - ABAETE - EXECUCAO PENAL - REGIME ABERTO": "c31c048f…", ... }`.

Exemplo real completo (Belo Horizonte, Regime Fechado e Semiaberto; processo 4400409-25.2023.8.13.0024):
```
https://seeu.pje.jus.br/seeu/?mainFrame=%2Fseeu%2Fusuario%2FareaAtuacao.do%3F_tj%3Dc31c048f2b62f2b2541f47048a5fb8f45381c4b5344d518368f33b5f2defb8d81bc9d992632d6baf6e221223798ab593e10913278bdd05c8&userMainFrame=%2Fseeu%2FvisualizacaoProcesso.do%3FactionType%3Dvisualizar%26numeroUnico%3D44004092520238130024
```

Código sugerido:
```js
import VARAS from './seeu-varas-tjmg.json'; // nome da vara -> token _tj

const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toUpperCase().replace(/\s+/g, ' ').trim();
const VARAS_NORM = Object.fromEntries(Object.entries(VARAS).map(([k, v]) => [norm(k), v]));

function urlAbrirNoSeeu(numeroProcesso, nomeVara) {
  const digitos = String(numeroProcesso).replace(/\D/g, '');
  const capa = '/seeu/visualizacaoProcesso.do?actionType=visualizar&numeroUnico=' + digitos;
  const tj = VARAS_NORM[norm(nomeVara)];
  const p = new URLSearchParams();
  if (tj) p.set('mainFrame', '/seeu/usuario/areaAtuacao.do?_tj=' + tj);
  p.set('userMainFrame', capa);
  return 'https://seeu.pje.jus.br/seeu/?' + p.toString();
}
// <a href={urlAbrirNoSeeu(card.numero, card.vara)} target="_blank" rel="noopener">Abrir no SEEU</a>
```

## Mapear a vara do card para a chave da tabela

- A chave é o nome exato da vara no SEEU: `TJMG - <COMARCA> - <VARA>`, por exemplo `TJMG - BELO HORIZONTE - EXECUCAO PENAL - REGIME ABERTO`. Normalize os dois lados (sem acento, maiúsculas, espaços colapsados), porque alguns nomes do SEEU têm espaço sobrando no fim e a tabela tem acentos (ex.: `AÇUCENA`).
- **Atenção: comarca sozinha não basta.** Quase toda comarca tem duas varas: `EXECUCAO PENAL - REGIME ABERTO` e `EXECUCAO PENAL - REGIME FECHADO E SEMIABERTO`. Algumas têm variações (`REGIME SEMIABERTO`, `REGIME FECHADO/SEMIABERTO`) e BH tem ainda `CORREGEDORIA DOS PRESIDIOS`, `MULTA PENAL` e `CEMES`. Se o card tiver o nome completo da vara, use direto. Se tiver só a comarca, decida o regime por outro campo do card. Se não houver, use REGIME ABERTO como padrão e deixe isso claro no código. Confira primeiro o que o campo do card realmente guarda.
- Se a vara não estiver na tabela, abra só a capa (o código acima já faz isso, sem `mainFrame`).

## Comportamentos confirmados

- Com o usuário logado, a aba abre na vara pedida e com a capa do processo. Testado: estava em BH Regime Aberto, o link trocou para BH Fechado e Semiaberto e abriu a capa.
- O usuário só consegue entrar nas varas a que tem acesso. Vara sem acesso mostra "Perfil sem Área de Atuação registrada. Acesso negado!".
- A troca de vara vale para a sessão inteira do SEEU, inclusive outras abas já abertas. Vale um aviso no tooltip do botão: "Troca a vara do SEEU para a vara deste processo".
- Sem login, o SEEU cai na tela de login.
- Só a capa, sem trocar a vara, também abre: `/seeu/visualizacaoProcesso.do?actionType=visualizar&numeroUnico=<20 dígitos>`. A busca do próprio cabeçalho do SEEU usa esse mesmo endereço.
- Não use `buscaProcesso.do`: ele dá "Erro geral".
- `areaAtuacao.do?codigo=<n>&tipoAreaAtuacao=vara` sem `_tj` também dá "Erro geral". Por isso o caminho é o token da tabela.

## Se um dia os tokens pararem de funcionar

A tabela foi tirada da tela de escolha de vara do SEEU (`/seeu/usuario/postLogon.do?actionType=iniciar`), salva por uma conta com acesso a todas as varas do TJMG. Para regerar: abra essa tela logado com uma conta assim, salve a página e extraia os pares `<a href=".../areaAtuacao.do?_tj=…" title="TJMG - …">`.
