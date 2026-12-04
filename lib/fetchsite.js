'use strict';
// Lettura sicura del sito del cliente + estrazione del "dossier" da passare a Claude.
const dns = require('dns').promises;
const net = require('net');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const cheerio = require('cheerio');

const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE === '1'; // solo per i test locali

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (v.startsWith('::ffff:')) { const m = v.slice(7); return net.isIPv4(m) ? isPrivateIp(m) : true; }
  return /^f[cd]/.test(v) || /^fe[89ab]/.test(v) || v.startsWith('ff');
}

async function resolveSafe(host) {
  if (net.isIP(host)) {
    if (!ALLOW_PRIVATE && isPrivateIp(host)) throw new Error('indirizzo non consentito');
    return { address: host, family: net.isIPv4(host) ? 4 : 6 };
  }
  const list = await dns.lookup(host, { all: true });
  if (!list.length) throw new Error('dominio non trovato');
  if (!ALLOW_PRIVATE && list.some((a) => isPrivateIp(a.address))) throw new Error('indirizzo non consentito');
  return list[0];
}

function decode(buf, enc) {
  try {
    if (enc === 'gzip') return zlib.gunzipSync(buf);
    if (enc === 'br') return zlib.brotliDecompressSync(buf);
    if (enc === 'deflate') return zlib.inflateSync(buf);
  } catch (_) { /* usa il contenuto grezzo */ }
  return buf;
}

function requestOnce(u, { timeout, maxBytes }) {
  return new Promise((resolve, reject) => {
    (async () => {
      const host = u.hostname.replace(/^\[|\]$/g, '');
      const addr = await resolveSafe(host); // l'indirizzo controllato è lo stesso a cui ci colleghiamo
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.request({
        protocol: u.protocol, hostname: host, port: u.port || undefined,
        path: u.pathname + u.search, method: 'GET', timeout,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; MockupBot/1.0)',
          'Accept': 'text/html,text/css,*/*;q=0.8',
          'Accept-Language': 'it-IT,it;q=0.9',
          'Accept-Encoding': 'gzip, deflate, br'
        },
        lookup: (h, o, cb) => (o && o.all
          ? cb(null, [{ address: addr.address, family: addr.family }])
          : cb(null, addr.address, addr.family))
      }, (res) => {
        const chunks = []; let size = 0; let truncated = false;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) { truncated = true; req.destroy(); return; }
          chunks.push(c);
        });
        const finish = () => resolve({
          status: res.statusCode, headers: res.headers, truncated,
          body: decode(Buffer.concat(chunks), res.headers['content-encoding'])
        });
        res.on('end', finish);
        res.on('close', () => { if (truncated) finish(); });
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', (e) => { if (!/aborted|socket hang up/.test(e.message)) reject(e); });
      req.end();
    })().catch(reject);
  });
}

async function get(urlStr, { timeout = 10000, maxBytes = 1500000 } = {}) {
  let u = new URL(urlStr);
  for (let hop = 0; hop < 5; hop++) {
    if (!/^https?:$/.test(u.protocol)) throw new Error('protocollo non consentito');
    if (!ALLOW_PRIVATE && u.port && !['80', '443'].includes(u.port)) throw new Error('porta non consentita');
    const r = await requestOnce(u, { timeout, maxBytes });
    if ([301, 302, 303, 307, 308].includes(r.status) && r.headers.location) {
      u = new URL(r.headers.location, u); continue;
    }
    const type = String(r.headers['content-type'] || '');
    let text;
    const head = r.body.subarray(0, 2048).toString('latin1');
    const cs = (type.match(/charset=([\w-]+)/i) || head.match(/charset=["']?([\w-]+)/i) || [])[1] || 'utf-8';
    try { text = new TextDecoder(cs).decode(r.body); } catch (_) { text = r.body.toString('utf8'); }
    return { status: r.status, finalUrl: u.href, type, text, truncated: r.truncated };
  }
  throw new Error('troppi reindirizzamenti');
}

function normalizeUrl(s) {
  let t = String(s || '').trim();
  if (!t) throw new Error('indirizzo vuoto');
  if (!/^https?:\/\//i.test(t)) t = 'https://' + t;
  return new URL(t).href;
}

const abs = (href, base) => { if (!href) return null; try { return new URL(href, base).href; } catch (_) { return null; } };
const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function hexColors(css) {
  const counts = {};
  for (const m of css.matchAll(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi)) {
    let h = m[1].toLowerCase(); if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
    if (Math.max(r, g, b) - Math.min(r, g, b) < 24) continue; // scarta bianchi, neri, grigi
    counts[h] = (counts[h] || 0) + 1;
  }
  return counts;
}

function extractPage(html, base) {
  const $ = cheerio.load(html);
  const out = {};
  out.title = clean($('title').first().text());
  out.description = clean($('meta[name="description"]').attr('content'));
  out.themeColor = $('meta[name="theme-color"]').attr('content') || null;
  out.ogImage = abs($('meta[property="og:image"]').attr('content'), base);
  out.favicon = abs($('link[rel~="icon"], link[rel="apple-touch-icon"]').first().attr('href'), base);

  const jsonld = [];
  $('script[type="application/ld+json"]').each((_, el) => {
    try {
      const j = JSON.parse($(el).contents().text());
      (Array.isArray(j) ? j : [j]).forEach((x) => {
        const g = x['@graph'] || [x];
        g.forEach((n) => jsonld.push({
          type: n['@type'], name: n.name, telephone: n.telephone, email: n.email,
          address: n.address, openingHours: n.openingHours || n.openingHoursSpecification,
          sameAs: n.sameAs
        }));
      });
    } catch (_) { /* json-ld non valido: ignora */ }
  });
  out.jsonld = jsonld.filter((n) => n.name || n.telephone || n.address).slice(0, 3);

  out.tel = [...new Set($('a[href^="tel:"]').map((_, e) => $(e).attr('href').replace('tel:', '').trim()).get())].slice(0, 5);
  out.mail = [...new Set($('a[href^="mailto:"]').map((_, e) => $(e).attr('href').replace('mailto:', '').split('?')[0].trim()).get())].slice(0, 5);
  out.social = [...new Set($('a[href]').map((_, e) => $(e).attr('href')).get()
    .filter((h) => /(instagram|facebook|linkedin|youtube|tiktok|wa\.me|whatsapp)/i.test(h || '')))].slice(0, 8);

  const tb = $('body').clone(); tb.find('script,style,noscript,svg').remove();
  tb.find('br,p,div,li,a,h1,h2,h3,h4,h5,section,header,footer,nav,td,th,span,button').after(' ');
  const bodyText = clean(tb.text());
  const piva = bodyText.match(/(?:P\.?\s?IVA|partita\s+iva)[^0-9]{0,15}(\d{11})/i);
  out.piva = piva ? piva[1] : null;

  const nav = [];
  const seen = new Set();
  $('nav a, header a, [class*="menu"] a, [id*="menu"] a').each((_, el) => {
    const t = clean($(el).text()); const h = abs($(el).attr('href'), base);
    if (!t || t.length > 40 || !h || h.startsWith('javascript') || seen.has(t.toLowerCase())) return;
    seen.add(t.toLowerCase()); nav.push({ label: t, href: h });
  });
  out.menu = nav.slice(0, 30);

  out.headings = $('h1,h2,h3').map((_, e) => clean($(e).text())).get().filter((t) => t && t.length < 120).slice(0, 25);

  const imgs = [];
  $('img').each((_, el) => {
    const raw = $(el).attr('data-src') || $(el).attr('data-lazy-src') || $(el).attr('src') || '';
    const src = abs(raw, base);
    if (!src || src.startsWith('data:') || /\.(gif|svg)(\?|$)/i.test(src)) return;
    const w = parseInt($(el).attr('width'), 10) || 0;
    if (w && w < 80) return;
    const alt = clean($(el).attr('alt'));
    const ctx = ($(el).attr('class') || '') + ' ' + ($(el).attr('id') || '') + ' ' + src + ' ' + alt;
    imgs.push({ url: src, alt, logoCandidate: /logo|brand|marchio/i.test(ctx) });
  });
  const seenImg = new Set();
  out.images = imgs.filter((i) => !seenImg.has(i.url) && seenImg.add(i.url)).slice(0, 40);

  out.text = bodyText.slice(0, 6000);
  const stylesheets = $('link[rel="stylesheet"]').map((_, e) => abs($(e).attr('href'), base)).get().filter(Boolean);
  const inlineCss = $('style').map((_, e) => $(e).text()).get().join('\n');
  return { out, stylesheets, inlineCss, $ };
}

const EXTRA = /(chi\s*siamo|azienda|about|servizi|cosa\s*facciamo|prodotti|lavorazioni|contatti|dove\s*siamo)/i;

async function buildDossier(siteUrl, onStatus = () => {}) {
  const url = normalizeUrl(siteUrl);
  onStatus('Leggo la home del sito…');
  const home = await get(url);
  if (home.status >= 400) throw new Error('il sito risponde con errore ' + home.status);
  const base = home.finalUrl;
  const { out, stylesheets, inlineCss, $ } = extractPage(home.text, base);

  // Colori: stile in pagina + fino a 2 fogli di stile dello stesso sito
  const host = new URL(base).hostname;
  let css = inlineCss;
  for (const s of stylesheets.filter((x) => { try { return new URL(x).hostname === host; } catch (_) { return false; } }).slice(0, 2)) {
    try { css += '\n' + (await get(s, { timeout: 6000, maxBytes: 400000 })).text; } catch (_) { /* foglio non leggibile */ }
  }
  const counts = hexColors(css);
  out.colors = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6).map(([c, n]) => ({ hex: '#' + c, uses: n }));

  // Pagine interne utili (max 3)
  const pages = [];
  const links = out.menu.filter((m) => { try { return new URL(m.href).hostname === host && new URL(m.href).pathname !== '/' && EXTRA.test(m.label); } catch (_) { return false; } });
  for (const l of links.slice(0, 3)) {
    onStatus('Leggo la pagina «' + l.label + '»…');
    try {
      const p = await get(l.href, { timeout: 8000, maxBytes: 800000 });
      if (p.status < 400) {
        const e = extractPage(p.text, p.finalUrl).out;
        pages.push({ label: l.label, url: p.finalUrl, text: e.text.slice(0, 2500), headings: e.headings.slice(0, 10) });
        const known = new Set(out.images.map((i) => i.url));
        e.images.filter((i) => !known.has(i.url)).slice(0, 10).forEach((i) => out.images.push(i));
        e.tel.forEach((t) => !out.tel.includes(t) && out.tel.push(t));
        e.mail.forEach((t) => !out.mail.includes(t) && out.mail.push(t));
        if (!out.piva && e.piva) out.piva = e.piva;
      }
    } catch (_) { /* pagina non leggibile: si va avanti */ }
  }
  out.pages = pages;
  out.sourceUrl = base;
  return out;
}

module.exports = { buildDossier, isPrivateIp, normalizeUrl };
