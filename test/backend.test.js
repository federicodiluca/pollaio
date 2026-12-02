/**
 * Prova apps-script/Code.gs in Node con un finto Google Sheet in memoria.
 * Copre solo i servizi che lo script usa davvero.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

class FintoFoglio {
  constructor(righe = []) {
    this.righe = righe.map((r) => r.slice());
  }
  getLastRow() {
    return this.righe.length;
  }
  getLastColumn() {
    return this.righe.reduce((m, r) => Math.max(m, r.length), 0);
  }
  cella(r, c) {
    return (this.righe[r - 1] || [])[c - 1] ?? '';
  }
  scrivi(r, c, v) {
    while (this.righe.length < r) this.righe.push([]);
    const riga = this.righe[r - 1];
    while (riga.length < c) riga.push('');
    riga[c - 1] = v;
  }
  appendRow(v) {
    this.righe.push(v.slice());
  }
  setFrozenRows() {}
  getDataRange() {
    return this.getRange(1, 1, Math.max(1, this.getLastRow()), Math.max(1, this.getLastColumn()));
  }
  getRange(r, c, nr = 1, nc = 1) {
    const f = this;
    const range = {
      getValues: () =>
        Array.from({ length: nr }, (_, i) =>
          Array.from({ length: nc }, (_, j) => f.cella(r + i, c + j)),
        ),
      getValue: () => f.cella(r, c),
      setValue: (v) => (f.scrivi(r, c, v), range),
      setValues: (vals) => (
        vals.forEach((riga, i) => riga.forEach((v, j) => f.scrivi(r + i, c + j, v))),
        range
      ),
      setFontWeight: () => range,
      createTextFinder: (testo) => ({
        matchEntireCell: () => ({
          findNext: () => {
            for (let i = 0; i < nr; i++) {
              if (String(f.cella(r + i, c)) === testo) return { getRow: () => r + i };
            }
            return null;
          },
        }),
      }),
    };
    return range;
  }
}

function carica(fogli, pin = '1234') {
  const ss = {
    fogli,
    getSheetByName: (n) => fogli[n] || null,
    insertSheet: (n) => (fogli[n] = new FintoFoglio()),
  };
  const cache = new Map();
  const ctx = {
    SpreadsheetApp: { getActiveSpreadsheet: () => ss },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => pin }) },
    CacheService: {
      getScriptCache: () => ({ get: (k) => cache.get(k) ?? null, put: (k, v) => cache.set(k, v) }),
    },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    ContentService: {
      MimeType: { JSON: 'json' },
      createTextOutput: (t) => ({
        testo: t,
        setMimeType() {
          return this;
        },
      }),
    },
    Utilities: {
      getUuid: (() => {
        let n = 0;
        return () => 'uuid-' + ++n;
      })(),
    },
    Logger: { log: () => {} },
  };
  vm.createContext(ctx);
  vm.runInContext(readFileSync(new URL('../apps-script/Code.gs', import.meta.url), 'utf8'), ctx);
  const get = (params) => JSON.parse(ctx.doGet({ parameter: { pin, ...params } }).testo);
  const post = (body) =>
    JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify({ pin, ...body }) } }).testo);
  return { ctx, get, post, ss };
}

/** Un foglio "vecchio": niente colonna categorie in Classi, niente cagnaccio in Studenti. */
function foglioVecchio() {
  return {
    Classi: new FintoFoglio([
      ['id', 'nome'],
      ['3J', '3J'],
    ]),
    Studenti: new FintoFoglio([
      ['id', 'classeId', 'nome', 'titolo', 'attivo', 'pollo', 'tacchino', 'salame', 'pagliaccio'],
      ['s1', '3J', 'Gino P.', '', 'TRUE', 2, 1, 0, 0],
      ['s2', '3J', 'Ada T.', '', 'TRUE', 0, 0, 0, 0],
    ]),
  };
}

test('PIN sbagliato: rifiutato in lettura e scrittura', () => {
  const { ctx } = carica(foglioVecchio());
  const g = JSON.parse(ctx.doGet({ parameter: { pin: 'no', action: 'listClassi' } }).testo);
  assert.equal(g.ok, false);
  assert.match(g.errore, /PIN/);
  const p = JSON.parse(
    ctx.doPost({ postData: { contents: '{"pin":"no","action":"azzera"}' } }).testo,
  );
  assert.equal(p.ok, false);
});

test('foglio vecchio: lettura senza errori e intestazioni completate', () => {
  const { get, ss } = carica(foglioVecchio());
  const r = get({ action: 'getClasse', classeId: '3J' });
  assert.equal(r.ok, true, r.errore);
  assert.equal(r.data.classe.categorie, '');
  assert.equal(r.data.studenti[0].pollo, 2);
  assert.ok(ss.fogli.Classi.righe[0].includes('categorie'));
  assert.ok(ss.fogli.Studenti.righe[0].includes('cagnaccio'));
});

test('categoria mai vista: la colonna nasce al primo +1', () => {
  const { post, get, ss } = carica(foglioVecchio());
  const r = post({ action: 'conta', studenteId: 's1', categoria: 'gufo', delta: 1 });
  assert.equal(r.ok, true, r.errore);
  assert.equal(r.data.studente.gufo, 1);
  assert.ok(ss.fogli.Studenti.righe[0].includes('gufo'));
  post({ action: 'conta', studenteId: 's1', categoria: 'gufo', delta: 1 });
  const s = get({ action: 'getClasse', classeId: '3J' }).data.studenti;
  assert.equal(s[0].gufo, 2);
  assert.equal(s[1].gufo, 0);
});

test('conta: mai sotto zero, categorie non valide rifiutate', () => {
  const { post } = carica(foglioVecchio());
  const r = post({ action: 'conta', studenteId: 's2', categoria: 'salame', delta: -1 });
  assert.equal(r.data.studente.salame, 0);
  for (const cat of ['nome', 'Pollo', '=1+1', '', 'a'.repeat(30)]) {
    assert.equal(
      post({ action: 'conta', studenteId: 's1', categoria: cat, delta: 1 }).ok,
      false,
      cat,
    );
  }
});

test('categorie per classe e nuovo studente con tutti i contatori a zero', () => {
  const { post, get } = carica(foglioVecchio());
  post({ action: 'conta', studenteId: 's1', categoria: 'cagnaccio', delta: 1 });
  const c = post({ action: 'editClass', classe: { id: '3J', categorie: 'pollo,cagnaccio,pollo' } });
  assert.equal(c.data.classe.categorie, 'pollo,cagnaccio');
  assert.equal(post({ action: 'editClass', classe: { id: '3J', categorie: ',,' } }).ok, false);
  const n = post({ action: 'addStudent', studente: { classeId: '3J', nome: '=Furbo' } });
  assert.equal(n.ok, true, n.errore);
  assert.equal(n.data.studente.cagnaccio, 0);
  const tutti = get({ action: 'getClasse', classeId: '3J' }).data;
  assert.equal(tutti.classe.categorie, 'pollo,cagnaccio');
  assert.equal(tutti.studenti.length, 3);
  assert.equal(tutti.studenti[2].nome, "'=Furbo", 'testo protetto dalle formule');
});

test('azzera: contatori a zero, nomi e titoli intatti, altre classi intatte', () => {
  const f = foglioVecchio();
  f.Classi.appendRow(['4M', '4M']);
  f.Studenti.appendRow(['s3', '4M', 'Ugo P.', 'Re', 'TRUE', 5, 5, 5, 5]);
  const { post, get } = carica(f);
  post({ action: 'editStudent', studente: { id: 's1', titolo: 'Mago' } });
  assert.equal(post({ action: 'azzera', classeId: '3J' }).data.azzerati, 2);
  const s1 = get({ action: 'getClasse', classeId: '3J' }).data.studenti[0];
  assert.deepEqual([s1.nome, s1.titolo, s1.pollo, s1.tacchino], ['Gino P.', 'Mago', 0, 0]);
  assert.equal(get({ action: 'getClasse', classeId: '4M' }).data.studenti[0].pollo, 5);
});

test('setup su foglio vuoto crea i tab', () => {
  const { ctx, ss, post } = carica({});
  ctx.setup();
  assert.equal(JSON.stringify(ss.fogli.Classi.righe[0]), '["id","nome","categorie"]');
  assert.equal(post({ action: 'addClass', classe: { id: '1M' } }).ok, true);
});
