"""Gera public/seeu.json (comarca normalizada -> token _tj da vara de regime aberto 'a' e fechado 'f')
a partir de seeu/varas-tjmg.json (tabela tirada do SEEU; ver seeu/README.md). Rode: python3 seeu/gerar.py"""
import json, re, unicodedata, pathlib

raiz = pathlib.Path(__file__).resolve().parent.parent
varas = json.load(open(raiz / 'seeu/varas-tjmg.json', encoding='utf-8'))

def norm(s):  # igual a normSeeu() em public/app.js; o Ç da tabela veio corrompido como U+FFFD
    s = unicodedata.normalize('NFD', s.replace('�', 'C'))
    s = ''.join(c for c in s if not unicodedata.combining(c)).upper()
    return re.sub(r'[^A-Z0-9]+', ' ', s).strip()

mapa = {}
for nome, token in varas.items():
    partes = [p.strip() for p in re.split(r'\s*-\s*', nome, maxsplit=2)]
    if partes[1] == 'CPE/FECHADO':  # Francisco Sá, Gov. Valadares e Ubá: regime fechado fica na CPE
        mapa.setdefault(norm(partes[2]), {})['f'] = token
        continue
    vara, comarca = norm(partes[2]), norm(partes[1])
    if 'REGIME ABERTO' in vara:
        mapa.setdefault(comarca, {})['a'] = token
    elif 'REGIME' in vara:  # FECHADO E SEMIABERTO, FECHADO/SEMIABERTO ou só SEMIABERTO
        mapa.setdefault(comarca, {}).setdefault('f', token)

filas = json.load(open(raiz / 'functions/filas.json', encoding='utf-8'))
# O site usa a vara que existir; sem nenhuma, abre só a capa do processo.
faltam = [c for lista in filas.values() for c in lista if not {'a', 'f'} <= set(mapa.get(norm(c), {}))]
print('comarcas sem as duas varas no SEEU:', faltam)
json.dump(mapa, open(raiz / 'public/seeu.json', 'w'), separators=(',', ':'), sort_keys=True)
print(len(mapa), 'comarcas')
