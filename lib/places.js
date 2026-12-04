'use strict';
// Scheda Google (Google Business Profile) tramite Places API (New), con una chiave Google del progetto.
// Variabile d'ambiente: GOOGLE_PLACES_API_KEY. Se manca, il passaggio viene saltato senza errori.
// Il risultato è un dato "da fonte Google": il mockup lo usa per telefono, indirizzo, orari, valutazione e recensioni.

const KEY = process.env.GOOGLE_PLACES_API_KEY || '';
const placesConfigured = () => !!KEY;

const FIELDS = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.nationalPhoneNumber', 'places.websiteUri',
  'places.googleMapsUri', 'places.rating', 'places.userRatingCount', 'places.primaryTypeDisplayName',
  'places.editorialSummary', 'places.regularOpeningHours.weekdayDescriptions', 'places.priceLevel', 'places.reviews'
].join(',');

const host = (u) => { try { return new URL(/^https?:/i.test(u) ? u : 'https://' + u).hostname.replace(/^www\./, '').toLowerCase(); } catch (_) { return ''; } };

async function findPlace(form) {
  const siteHost = host(form.sito);
  const q = (form.nome + ' ' + (siteHost || '')).trim();
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 9000);
  let r;
  try {
    r = await fetch('https://places.googleapis.com/v1/places:searchText', {
      method: 'POST', signal: ac.signal,
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': KEY, 'X-Goog-FieldMask': FIELDS },
      body: JSON.stringify({ textQuery: q, languageCode: 'it', regionCode: 'IT', maxResultCount: 5 })
    });
  } finally { clearTimeout(t); }
  if (!r.ok) throw new Error('places ' + r.status);
  const j = await r.json();
  const list = j.places || [];
  if (!list.length) return null;
  // Se il cliente ha un sito, la scheda giusta è quella con lo stesso dominio: altrimenti non la uso (omonimi)
  const match = siteHost ? list.find((p) => host(p.websiteUri || '') === siteHost) : null;
  const pick = match || (siteHost ? null : list[0]);
  if (!pick) return { nonVerificata: true, candidati: list.slice(0, 3).map((p) => ({ nome: p.displayName && p.displayName.text, indirizzo: p.formattedAddress, sito: p.websiteUri || '' })) };
  return {
    verificata: !!match,
    nome: pick.displayName && pick.displayName.text,
    categoria: pick.primaryTypeDisplayName && pick.primaryTypeDisplayName.text,
    indirizzo: pick.formattedAddress, telefono: pick.nationalPhoneNumber, sito: pick.websiteUri, mappa: pick.googleMapsUri,
    valutazione: pick.rating, numero_recensioni: pick.userRatingCount,
    descrizione: pick.editorialSummary && pick.editorialSummary.text,
    orari: pick.regularOpeningHours && pick.regularOpeningHours.weekdayDescriptions,
    recensioni: (pick.reviews || []).slice(0, 5).map((v) => ({
      stelle: v.rating, testo: v.text && v.text.text ? v.text.text.slice(0, 400) : '', quando: v.relativePublishTimeDescription
    }))
  };
}

async function googleProfile(form) {
  if (!KEY) return null;
  try { return await findPlace(form); } catch (_) { return null; }
}

module.exports = { placesConfigured, googleProfile };
