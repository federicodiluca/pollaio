/**
 * Il Pollaio: backend Google Apps Script (versione leggera).
 *
 * Da incollare nell'editor Apps Script del foglio (Estensioni > Apps Script).
 * Istruzioni complete in apps-script/README.md.
 *
 * Letture: GET  ?action=...&pin=...&classeId=...
 * Scritture: POST con corpo JSON (Content-Type text/plain) { action, pin, ... }
 * Risposta: { ok: true, data } oppure { ok: false, errore }
 */

const FOGLI = {
  Classi: ['id', 'nome', 'categorie'],
  Studenti: [
    'id',
    'classeId',
    'nome',
    'titolo',
    'attivo',
    'pollo',
    'tacchino',
    'salame',
    'pagliaccio',
    'cagnaccio',
  ],
};

/**
 * Il server non conosce le categorie: ogni colonna di Studenti che non è tra queste è un
 * contatore. Una categoria nuova (decisa dal sito) crea la sua colonna al primo +1.
 * Così aggiungere categorie non richiede mai di aggiornare questo script.
 */
const BASE_STUDENTI = ['id', 'classeId', 'nome', 'titolo', 'attivo'];
const NOME_CATEGORIA = /^[a-z][a-z0-9]{0,19}$/;

const MAX_TENTATIVI_PIN = 20;
const FINESTRA_TENTATIVI_SEC = 15 * 60;

/* ------------------------------------------------------------------ */
/* Setup                                                                */
/* ------------------------------------------------------------------ */

/** Crea i tab mancanti con le intestazioni. Si può rieseguire senza danni. */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(FOGLI).forEach(function (nome) {
    let sh = ss.getSheetByName(nome);
    if (!sh) sh = ss.insertSheet(nome);
    const intestazioni = FOGLI[nome];
    if (sh.getLastRow() === 0) {
      sh.appendRow(intestazioni);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, intestazioni.length).setFontWeight('bold');
    }
  });
  completaIntestazioni();
  const pin = PropertiesService.getScriptProperties().getProperty('PIN');
  Logger.log(
    pin
      ? 'Setup completato. PIN già impostato.'
      : 'Setup completato. ATTENZIONE: imposta la proprietà di script PIN (Impostazioni progetto > Proprietà script).',
  );
}

/** Aggiunge in fondo le colonne nate con le versioni nuove (es. cagnaccio, categorie). */
function completaIntestazioni() {
  Object.keys(FOGLI).forEach(function (nome) {
    const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nome);
    if (!sh || sh.getLastRow() === 0) return;
    const voluti = FOGLI[nome];
    const presenti = sh.getLastColumn();
    if (presenti >= voluti.length) return;
    sh.getRange(1, presenti + 1, 1, voluti.length - presenti)
      .setValues([voluti.slice(presenti)])
      .setFontWeight('bold');
  });
}

/* ------------------------------------------------------------------ */
/* Ingresso HTTP                                                        */
/* ------------------------------------------------------------------ */

function doGet(e) {
  return gestisci(function () {
    const p = (e && e.parameter) || {};
    controllaPin(p.pin);
    completaIntestazioni();
    switch (p.action) {
      case 'listClassi':
        return leggiRighe('Classi').map(normalizzaClasse);
      case 'getClasse':
        return getClasse(richiesto(p.classeId, 'classeId'));
      case 'exportAll':
        return {
          esportatoIl: new Date().toISOString(),
          classi: leggiRighe('Classi').map(normalizzaClasse),
          studenti: leggiRighe('Studenti').map(normalizza),
        };
      default:
        throw new Error('Azione di lettura sconosciuta: ' + p.action);
    }
  });
}

function doPost(e) {
  return gestisci(function () {
    let body;
    try {
      body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    } catch {
      throw new Error('JSON non valido');
    }
    controllaPin(body.pin);
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(10000)) throw new Error('Foglio occupato, riprova tra poco');
    try {
      completaIntestazioni();
      switch (body.action) {
        case 'conta':
          return conta(richiesto(body.studenteId, 'studenteId'), body.categoria, body.delta);
        case 'addClass':
          return addClass(body.classe || {});
        case 'editClass':
          return editClass(body.classe || {});
        case 'addStudent':
          return addStudent(body.studente || {});
        case 'editStudent':
          return editStudent(body.studente || {});
        case 'azzera':
          return azzera(richiesto(body.classeId, 'classeId'));
        default:
          throw new Error('Azione di scrittura sconosciuta: ' + body.action);
      }
    } finally {
      lock.releaseLock();
    }
  });
}

function gestisci(fn) {
  let out;
  try {
    out = { ok: true, data: fn() };
  } catch (err) {
    out = { ok: false, errore: String((err && err.message) || err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(
    ContentService.MimeType.JSON,
  );
}

function controllaPin(pin) {
  const atteso = PropertiesService.getScriptProperties().getProperty('PIN');
  if (!atteso) throw new Error('PIN non configurato sul server');
  const cache = CacheService.getScriptCache();
  const falliti = Number(cache.get('pinFalliti') || 0);
  if (falliti >= MAX_TENTATIVI_PIN) {
    throw new Error('Troppi tentativi con PIN errato: riprova tra 15 minuti');
  }
  if (String(pin || '') !== atteso) {
    cache.put('pinFalliti', String(falliti + 1), FINESTRA_TENTATIVI_SEC);
    throw new Error('PIN errato');
  }
}

/* ------------------------------------------------------------------ */
/* Azioni                                                               */
/* ------------------------------------------------------------------ */

function getClasse(classeId) {
  const classe = leggiRighe('Classi').find(function (c) {
    return String(c.id) === classeId;
  });
  if (!classe) throw new Error('Classe non trovata: ' + classeId);
  return {
    classe: normalizzaClasse(classe),
    studenti: leggiRighe('Studenti')
      .filter(function (s) {
        return String(s.classeId) === classeId;
      })
      .map(normalizza),
  };
}

/** +1 o -1 su un contatore (mai sotto zero). La colonna nasce se non c'è. */
function conta(studenteId, categoria, delta) {
  const cat = String(categoria || '');
  if (!NOME_CATEGORIA.test(cat) || BASE_STUDENTI.indexOf(cat) >= 0) {
    throw new Error('Categoria non valida: ' + cat);
  }
  const d = Number(delta) === -1 ? -1 : 1;
  const sh = foglio('Studenti');
  const riga = trovaRiga(sh, studenteId);
  if (!riga) throw new Error('Studente non trovato');
  const cella = sh.getRange(riga, colonna(sh, cat, true));
  cella.setValue(Math.max(0, (Number(cella.getValue()) || 0) + d));
  return { studente: leggiStudente(riga) };
}

function addClass(c) {
  const id = pulisci(richiesto(c.id, 'id'), 20);
  if (trovaRiga(foglio('Classi'), id)) throw new Error('Classe già esistente: ' + id);
  const nuova = { id: id, nome: pulisci(c.nome || id, 60), categorie: '' };
  aggiungiRiga('Classi', nuova);
  return { classe: normalizzaClasse(nuova) };
}

/** Nome e categorie accese di una classe ("pollo,salame"). Vuoto = tutte. */
function editClass(c) {
  const sh = foglio('Classi');
  const riga = trovaRiga(sh, richiesto(c.id, 'id'));
  if (!riga) throw new Error('Classe non trovata: ' + c.id);
  if (c.nome !== undefined) {
    sh.getRange(riga, colonna(sh, 'nome', true)).setValue(sicuro(pulisci(c.nome, 60)));
  }
  if (c.categorie !== undefined) {
    const scelte = String(c.categorie)
      .split(',')
      .map(function (x) {
        return x.trim();
      })
      .filter(function (x, i, tutte) {
        return NOME_CATEGORIA.test(x) && tutte.indexOf(x) === i;
      });
    if (!scelte.length) throw new Error('Serve almeno una categoria');
    sh.getRange(riga, colonna(sh, 'categorie', true)).setValue(scelte.join(','));
  }
  return { classe: normalizzaClasse(leggiRiga(sh, riga)) };
}

function addStudent(s) {
  const classeId = richiesto(s.classeId, 'classeId');
  if (!trovaRiga(foglio('Classi'), classeId)) throw new Error('Classe non trovata: ' + classeId);
  const nuovo = {
    id: Utilities.getUuid(),
    classeId: classeId,
    nome: pulisci(richiesto(s.nome, 'nome'), 40),
    titolo: pulisci(s.titolo, 60),
    attivo: 'TRUE',
  };
  // I contatori esistenti partono da zero
  intestazioni(foglio('Studenti')).forEach(function (h) {
    if (h && BASE_STUDENTI.indexOf(h) < 0) nuovo[h] = 0;
  });
  aggiungiRiga('Studenti', nuovo);
  return { studente: normalizza(nuovo) };
}

function editStudent(s) {
  const sh = foglio('Studenti');
  const riga = trovaRiga(sh, richiesto(s.id, 'id'));
  if (!riga) throw new Error('Studente non trovato');
  if (s.nome !== undefined) {
    sh.getRange(riga, colonna(sh, 'nome', true)).setValue(
      sicuro(pulisci(richiesto(s.nome, 'nome'), 40)),
    );
  }
  if (s.titolo !== undefined) {
    sh.getRange(riga, colonna(sh, 'titolo', true)).setValue(sicuro(pulisci(s.titolo, 60)));
  }
  if (s.attivo !== undefined) {
    sh.getRange(riga, colonna(sh, 'attivo', true)).setValue(s.attivo ? 'TRUE' : 'FALSE');
  }
  return { studente: leggiStudente(riga) };
}

/** Rimette a zero tutti i contatori della classe (nomi e titoli restano). */
function azzera(classeId) {
  const sh = foglio('Studenti');
  const valori = sh.getDataRange().getValues();
  const intest = valori[0].map(String);
  const iClasse = intest.indexOf('classeId');
  let n = 0;
  for (let i = 1; i < valori.length; i++) {
    if (String(valori[i][iClasse]) !== classeId) continue;
    const riga = valori[i].map(function (v, k) {
      return intest[k] && BASE_STUDENTI.indexOf(intest[k]) < 0 ? 0 : v;
    });
    sh.getRange(i + 1, 1, 1, riga.length).setValues([riga]);
    n++;
  }
  return { azzerati: n };
}

/* ------------------------------------------------------------------ */
/* Utilità foglio                                                       */
/* ------------------------------------------------------------------ */

function foglio(nome) {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(nome);
  if (!sh) throw new Error('Manca il tab "' + nome + '": esegui setup()');
  return sh;
}

function intestazioni(sh) {
  if (sh.getLastColumn() === 0) return [];
  return sh
    .getRange(1, 1, 1, sh.getLastColumn())
    .getValues()[0]
    .map(function (h) {
      return String(h).trim();
    });
}

/** Numero di colonna (da 1) di un'intestazione; con `crea` la aggiunge in fondo se manca. */
function colonna(sh, nome, crea) {
  const i = intestazioni(sh).indexOf(nome);
  if (i >= 0) return i + 1;
  if (!crea) throw new Error('Colonna mancante: ' + nome);
  const nuova = sh.getLastColumn() + 1;
  sh.getRange(1, nuova).setValue(nome).setFontWeight('bold');
  return nuova;
}

function leggiRighe(nome) {
  const valori = foglio(nome).getDataRange().getValues();
  const intest = (valori.shift() || []).map(String);
  return valori
    .filter(function (r) {
      return r[0] !== '';
    })
    .map(function (r) {
      const o = {};
      intest.forEach(function (h, i) {
        if (h) o[h] = r[i];
      });
      return o;
    });
}

function leggiRiga(sh, riga) {
  const intest = intestazioni(sh);
  const valori = sh.getRange(riga, 1, 1, intest.length).getValues()[0];
  const o = {};
  intest.forEach(function (h, i) {
    if (h) o[h] = valori[i];
  });
  return o;
}

function leggiStudente(riga) {
  return normalizza(leggiRiga(foglio('Studenti'), riga));
}

function normalizzaClasse(c) {
  return {
    id: String(c.id),
    nome: String(c.nome || c.id),
    categorie: String(c.categorie || ''),
  };
}

/** Campi fissi più un numero per ogni colonna-contatore. */
function normalizza(s) {
  const o = {
    id: String(s.id),
    classeId: String(s.classeId),
    nome: String(s.nome),
    titolo: String(s.titolo || ''),
    attivo: String(s.attivo).toUpperCase() !== 'FALSE',
  };
  Object.keys(s).forEach(function (k) {
    if (BASE_STUDENTI.indexOf(k) < 0 && NOME_CATEGORIA.test(k)) o[k] = Number(s[k]) || 0;
  });
  return o;
}

/** Aggiunge una riga mettendo ogni valore sotto la sua intestazione. */
function aggiungiRiga(nome, obj) {
  const sh = foglio(nome);
  Object.keys(obj).forEach(function (k) {
    colonna(sh, k, true);
  });
  sh.appendRow(
    intestazioni(sh).map(function (h) {
      const v = obj[h] === undefined ? '' : obj[h];
      return typeof v === 'string' ? sicuro(v) : v;
    }),
  );
}

function trovaRiga(sh, id) {
  if (sh.getLastRow() < 2) return null;
  const cella = sh
    .getRange(2, 1, sh.getLastRow() - 1, 1)
    .createTextFinder(String(id))
    .matchEntireCell(true)
    .findNext();
  return cella ? cella.getRow() : null;
}

function richiesto(v, nome) {
  if (v === undefined || v === null || String(v).trim() === '') {
    throw new Error('Parametro mancante: ' + nome);
  }
  return String(v).trim();
}

function pulisci(v, max) {
  return (
    String(v === undefined || v === null ? '' : v)
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f]/g, ' ')
      .trim()
      .slice(0, max)
  );
}

/** Evita che un testo venga interpretato come formula dal foglio. */
function sicuro(s) {
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}
