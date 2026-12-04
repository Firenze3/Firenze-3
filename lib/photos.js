'use strict';
// Foto da banca dati gratuita (Unsplash o Pexels) tramite le loro API ufficiali.
// Servono chiavi gratuite nelle variabili d'ambiente del progetto: PEXELS_API_KEY (usata per prima) e UNSPLASH_ACCESS_KEY (riserva).
// Le foto vengono cercate dal server e verificate una per una prima di passarle al modello:
// il modello può usare SOLO questi URL, quindi nel mockup non finiscono link inventati o rotti.

const UNSPLASH = process.env.UNSPLASH_ACCESS_KEY || '';
const PEXELS = process.env.PEXELS_API_KEY || '';

const stockConfigured = () => !!(UNSPLASH || PEXELS);

async function jfetch(url, headers, ms = 8000) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { headers, signal: ac.signal }); } finally { clearTimeout(t); }
}

// Verifica che l'URL risponda davvero con un'immagine (solo host delle banche dati, mai host arbitrari)
async function imageOk(url) {
  try {
    const r = await jfetch(url, { Range: 'bytes=0-1023' }, 8000);
    return (r.status === 200 || r.status === 206) && /^image\//i.test(r.headers.get('content-type') || '');
  } catch (_) { return false; }
}

// Chiede a un modello piccolo 5-6 ricerche in inglese adatte all'attività (usa la chiave dell'agente)
async function buildQueries(form, dossier, { key, base, signal }) {
  const ctx = [
    'Attività: ' + form.nome,
    dossier && dossier.title ? 'Titolo sito: ' + dossier.title : '',
    dossier && dossier.description ? 'Descrizione sito: ' + dossier.description : '',
    form.pagina ? 'Pagina interna: ' + form.pagina : '',
    form.note ? 'Note: ' + form.note : '',
    form.social ? 'Dati social/scheda: ' + form.social.slice(0, 1500) : ''
  ].filter(Boolean).join('\n');
  const r = await fetch(base + '/v1/messages', {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({
      model: process.env.QUERY_MODEL || 'claude-haiku-5-5', max_tokens: 400,
      messages: [{ role: 'user', content:
        'Servono foto di repertorio per il sito di questa attività. Rispondi SOLO con un array JSON di 5 o 6 stringhe, ' +
        'ricerche in inglese di 2-4 parole, specifiche per il settore e per ciò che l\'attività offre (prodotti, ambienti, lavorazioni), ' +
        'senza persone riconoscibili e senza marchi.\n\n' + ctx }]
    })
  });
  if (!r.ok) throw new Error('query ' + r.status);
  const j = await r.json();
  const txt = (j.content && j.content[0] && j.content[0].text) || '[]';
  const m = txt.match(/\[[\s\S]*\]/);
  const arr = JSON.parse(m ? m[0] : '[]');
  return arr.filter((q) => typeof q === 'string').slice(0, 6).map((q) => q.slice(0, 60));
}

async function searchUnsplash(q) {
  const u = 'https://api.unsplash.com/search/photos?per_page=4&orientation=landscape&content_filter=high&query=' + encodeURIComponent(q);
  const r = await jfetch(u, { Authorization: 'Client-ID ' + UNSPLASH, 'Accept-Version': 'v1' });
  if (!r.ok) throw new Error('unsplash ' + r.status);
  const j = await r.json();
  return (j.results || []).map((p) => ({
    url: p.urls.raw + (p.urls.raw.includes('?') ? '&' : '?') + 'auto=format&fit=crop&w=1400&q=70',
    alt: p.alt_description || p.description || q, credit: (p.user && p.user.name ? p.user.name + ' / Unsplash' : 'Unsplash'), query: q
  }));
}

async function searchPexels(q) {
  const u = 'https://api.pexels.com/v1/search?per_page=4&orientation=landscape&query=' + encodeURIComponent(q);
  const r = await jfetch(u, { Authorization: PEXELS });
  if (!r.ok) throw new Error('pexels ' + r.status);
  const j = await r.json();
  return (j.photos || []).map((p) => ({ url: p.src.large2x || p.src.large, alt: p.alt || q, credit: (p.photographer || '') + ' / Pexels', query: q }));
}

// Ordine: prima Pexels (200 richieste/ora); se è esaurito, in errore o senza risultati, passa a Unsplash.
async function searchOne(q) {
  const order = [];
  if (PEXELS) order.push(['pexels', searchPexels]);
  if (UNSPLASH) order.push(['unsplash', searchUnsplash]);
  for (const [name, fn] of order) {
    try {
      const r = await fn(q);
      if (r.length) return r;
    } catch (_) { /* limite raggiunto o errore: provo la fonte successiva */ }
  }
  return [];
}

async function stockPhotos(form, dossier, opts) {
  const queries = await buildQueries(form, dossier, opts);
  const found = await Promise.all(queries.map((q) => searchOne(q)));
  const seen = new Set(); const cands = [];
  found.forEach((list) => list.forEach((p) => { if (!seen.has(p.url)) { seen.add(p.url); cands.push(p); } }));
  const checked = await Promise.all(cands.map(async (p) => ((await imageOk(p.url)) ? p : null)));
  return { queries, photos: checked.filter(Boolean).slice(0, 16) };
}

module.exports = { stockConfigured, stockPhotos };
