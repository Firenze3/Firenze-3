'use strict';
// POST /api/mockup — legge il sito, chiama Claude con la chiave dell'agente, risponde in streaming (NDJSON).
// La chiave arriva nell'header x-anthropic-key, viene usata per questa sola richiesta e non viene salvata né registrata.
const { buildDossier } = require('../lib/fetchsite');
const { SYSTEM, userMessage } = require('../lib/prompt');
const { stockConfigured, stockPhotos } = require('../lib/photos');
const { googleProfile } = require('../lib/places');

const API_BASE = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
const MODEL = process.env.MODEL || 'claude-sonnet-5-5';
const MAX_TOKENS = parseInt(process.env.MAX_TOKENS || '32000', 10);

function readBody(req) {
  if (req.body && typeof req.body === 'object') return Promise.resolve(req.body);
  return new Promise((resolve, reject) => {
    let s = ''; req.on('data', (c) => { s += c; if (s.length > 200000) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

const str = (v, n) => String(v == null ? '' : v).trim().slice(0, n);

function friendlyApiError(status, body) {
  let msg = '';
  try { msg = JSON.parse(body).error.message || ''; } catch (_) { msg = body.slice(0, 200); }
  if (status === 401) return 'Chiave API non valida o disattivata. Controlla di averla copiata per intero.';
  if (status === 403) return 'La chiave non ha i permessi per usare questo modello.';
  if (status === 429) return 'Troppe richieste o limite raggiunto sulla tua chiave. Riprova tra qualche minuto.';
  if (status === 400 && /credit/i.test(msg)) return 'Credito esaurito sul tuo account API. Ricaricalo dalla Console Anthropic e riprova.';
  if (status === 529 || status >= 500) return 'Il servizio Claude è momentaneamente sovraccarico. Riprova tra poco.';
  return 'Errore dal servizio Claude (' + status + '): ' + msg;
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') { res.statusCode = 405; return res.end('Metodo non consentito'); }

  const send = (o) => { try { res.write(JSON.stringify(o) + '\n'); } catch (_) { /* client chiuso */ } };
  const fail = (code, m) => { res.statusCode = code; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ t: 'error', m })); };

  let body;
  try { body = await readBody(req); } catch (_) { return fail(400, 'Richiesta non valida.'); }

  if (process.env.ACCESS_CODE && str(req.headers['x-access-code'], 100) !== process.env.ACCESS_CODE) {
    return fail(401, 'Codice di accesso errato.');
  }
  const key = str(req.headers['x-anthropic-key'], 300);
  if (!/^sk-ant-/.test(key)) return fail(400, 'Inserisci la tua chiave API Anthropic (inizia con sk-ant-).');

  const f = body.form || {};
  const form = {
    nome: str(f.nome, 120), sito: str(f.sito, 300), ig: str(f.ig, 300), fb: str(f.fb, 300), gbp: str(f.gbp, 400),
    alberatura: f.alberatura === 'nuova' ? 'nuova' : 'replica', voci: str(f.voci, 2000),
    pagina: str(f.pagina, 1500), landing: !!f.landing,
    obiettivi: Array.isArray(f.obiettivi) ? f.obiettivi.map((x) => str(x, 60)).slice(0, 6) : [],
    immagini: str(f.immagini, 120), note: str(f.note, 2000), social: str(f.social, 8000)
  };
  if (!form.nome || !form.sito) return fail(400, 'Mancano il nome dell\'attività o il sito.');

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('X-Accel-Buffering', 'no');
  if (res.flushHeaders) res.flushHeaders();

  const ac = new AbortController();
  res.on('close', () => ac.abort());

  // 1) Lettura del sito
  let dossier = null; let dossierError = '';
  if (!/^(nessuno|nessuna|no|-)$/i.test(form.sito)) {
    try { dossier = await buildDossier(form.sito, (m) => send({ t: 'status', m })); }
    catch (e) {
      dossierError = e.message;
      send({ t: 'status', m: 'Sito non leggibile (' + e.message + '): proseguo con i dati forniti.' });
    }
  }
  if (ac.signal.aborted) return;

  // 1a) Scheda Google (solo se la chiave Places è configurata)
  const gprofile = await googleProfile(form);
  if (gprofile && gprofile.verificata) send({ t: 'status', m: 'Scheda Google letta: ' + (gprofile.valutazione || '-') + ' stelle, ' + (gprofile.numero_recensioni || 0) + ' recensioni.' });
  if (ac.signal.aborted) return;

  // 1b) Foto da banca dati: cercate e verificate dal server, il modello usa solo quelle
  let stock = null;
  if (/banca|entrambe/i.test(form.immagini)) {
    if (!stockConfigured()) {
      send({ t: 'error', m: 'Le foto da banca dati non sono ancora attive su questo servizio (manca la chiave Unsplash o Pexels nelle impostazioni). Scegli "Foto del sito attuale" oppure avvisa chi gestisce lo strumento.' });
      return res.end();
    }
    send({ t: 'status', m: 'Cerco e controllo le foto di repertorio…' });
    try { stock = await stockPhotos(form, dossier, { key, base: API_BASE, signal: ac.signal }); }
    catch (e) { stock = { queries: [], photos: [] }; }
    if (ac.signal.aborted) return;
    if (!stock.photos.length) {
      send({ t: 'error', m: 'Non ho trovato foto di repertorio utilizzabili per questa attività. Riprova, oppure scegli "Foto del sito attuale".' });
      return res.end();
    }
  }

  // 2) Chiamata a Claude in streaming
  send({ t: 'status', m: 'Claude sta costruendo il mockup (può richiedere qualche minuto)…' });
  let r;
  try {
    r = await fetch(API_BASE + '/v1/messages', {
      method: 'POST', signal: ac.signal,
      headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL, max_tokens: MAX_TOKENS, stream: true, system: SYSTEM,
        messages: [{ role: 'user', content: userMessage(form, dossier, dossierError, stock, gprofile) }]
      })
    });
  } catch (e) {
    if (!ac.signal.aborted) send({ t: 'error', m: 'Impossibile contattare il servizio Claude.' });
    return res.end();
  }
  if (!r.ok) { send({ t: 'error', m: friendlyApiError(r.status, await r.text()) }); return res.end(); }

  let stop = null; let inTok = 0; let outTok = 0; let buf = '';
  const dec = new TextDecoder();
  try {
    for await (const chunk of r.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const block = buf.slice(0, i); buf = buf.slice(i + 2);
        const line = block.split('\n').find((l) => l.startsWith('data:'));
        if (!line) continue;
        let ev; try { ev = JSON.parse(line.slice(5)); } catch (_) { continue; }
        if (ev.type === 'message_start') inTok = (ev.message && ev.message.usage && ev.message.usage.input_tokens) || 0;
        else if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') send({ t: 'text', d: ev.delta.text });
        else if (ev.type === 'message_delta') {
          if (ev.delta && ev.delta.stop_reason) stop = ev.delta.stop_reason;
          if (ev.usage && ev.usage.output_tokens) outTok = ev.usage.output_tokens;
        } else if (ev.type === 'error') {
          send({ t: 'error', m: friendlyApiError(500, JSON.stringify({ error: ev.error || {} })) }); return res.end();
        }
      }
    }
  } catch (e) {
    if (!ac.signal.aborted) send({ t: 'error', m: 'Collegamento interrotto durante la generazione. Riprova.' });
    return res.end();
  }
  send({ t: 'done', stop, usage: { input: inTok, output: outTok }, siteRead: !!dossier });
  res.end();
};
