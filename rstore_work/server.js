const express = require('express');
const axios = require('axios');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http_ = require('http');

const app = express();
app.disable('x-powered-by');
app.use(cors());
app.use(express.static(__dirname, { setHeaders: (res, file) => { if (/\.(png|svg|webp|jpe?g)$/i.test(file)) res.setHeader('Cache-Control', 'public, max-age=86400'); } }));

const BASE_URL = 'https://bloxfruitswiki.org';
const STOCK_URL = `${BASE_URL}/wiki/stock/`;          // fuente principal
const VULCAN_URL = process.env.VULCAN_URL || 'https://vulcanvalues.com/stock';   // fuente principal: es la misma del bot de Discord Vulcan
const BACKUP_URL = 'https://fruityblox.com/stock';     // respaldo 2
const STOCK_INTERVAL = 15_000;                         // revision normal
const FAST_INTERVAL = 5_000;                           // justo despues de un reinicio o si el stock esta vencido
const HIDDEN = new Set(['rocket', 'spin']);            // siempre estan en la tienda; el stock real de Vulcan no los lista

const CACHE_FILE = path.join(__dirname, 'stock-cache.json');
let cachedStock = { normal: [], mirage: [], updatedAt: null, source: STOCK_URL };
// Ventanas de stock: normal cambia cada 4 h y Mirage cada 2 h, alineadas a UTC (igual que el wiki).
const PERIOD = { normal: 4 * 3600 * 1000, mirage: 2 * 3600 * 1000 };
const windowStart = (key, t = Date.now()) => Math.floor(t / PERIOD[key]) * PERIOD[key];
const windowEnd = (key, t = Date.now()) => windowStart(key, t) + PERIOD[key];

try {
  const saved = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8'));
  if (Array.isArray(saved.normal) && Array.isArray(saved.mirage)) {
    cachedStock = { ...cachedStock, ...saved };
    // Un stock guardado de una ventana anterior NO es el real: se descarta al arrancar.
    for (const key of ['normal', 'mirage']) {
      const savedAt = Number(saved.meta?.[key]?.fetchedAt || saved.updatedAt || 0);
      if (savedAt < windowStart(key)) cachedStock[key] = [];
    }
  }
} catch {}

// Conexion nueva en cada peticion y solo IPv4: evita sockets viejos o rutas IPv6 que se quedan colgados.
const http = axios.create({
  timeout: 18000,
  httpsAgent: new https.Agent({ keepAlive: false, family: 4 }),
  httpAgent: new http_.Agent({ keepAlive: false, family: 4 }),
  maxRedirects: 5,
  headers: {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
    'Accept-Language': 'en-US,en;q=0.9',
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
    'Upgrade-Insecure-Requests': '1',
    'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none', 'Sec-Fetch-User': '?1'
  }
});

const RARITIES = {
  rocket:'COMMON', spin:'COMMON', blade:'COMMON', chop:'COMMON', spring:'COMMON', bomb:'COMMON', smoke:'COMMON', spike:'COMMON',
  flame:'UNCOMMON', falcon:'UNCOMMON', ice:'UNCOMMON', sand:'UNCOMMON', dark:'UNCOMMON', diamond:'UNCOMMON', eagle:'UNCOMMON',
  light:'RARE', rubber:'RARE', barrier:'RARE', ghost:'RARE', magma:'RARE',
  quake:'LEGENDARY', buddha:'LEGENDARY', love:'LEGENDARY', spider:'LEGENDARY', sound:'LEGENDARY', phoenix:'LEGENDARY', portal:'LEGENDARY', rumble:'LEGENDARY', pain:'LEGENDARY', blizzard:'LEGENDARY', creation:'LEGENDARY',
  gravity:'MYTHICAL', mammoth:'MYTHICAL', 't-rex':'MYTHICAL', dough:'MYTHICAL', shadow:'MYTHICAL', venom:'MYTHICAL', control:'MYTHICAL', spirit:'MYTHICAL', dragon:'MYTHICAL', leopard:'MYTHICAL', tiger:'MYTHICAL', kitsune:'MYTHICAL', yeti:'MYTHICAL', gas:'MYTHICAL', magnet:'MYTHICAL', lightning:'LEGENDARY'
};

function slugify(name) {
  return String(name || '').toLowerCase().trim().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}
function cleanText(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }
const RARITY_RE = '(Common|Uncommon|Rare|Legendary|Mythical)';
function decodeEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&middot;/g, '\u00B7').replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}
function makeItem(name, rarity, beli, robux, source) {
  const slug = slugify(name);
  return {
    name: String(name).trim(), slug,
    rarity: String(rarity || RARITIES[slug] || 'COMMON').toUpperCase(),
    beli: `$${beli}`,
    robux: robux ? `R$ ${robux}` : '',
    image: `/api/fruit-image/${encodeURIComponent(slug)}`,
    source
  };
}

// Fuente principal: vulcanvalues.com/stock (la misma que usa el bot Vulcan).
// Lee el TEXTO visible de la pagina: cada fruta aparece como "Spring Common $60,000 R$ 180". Asi no depende de
// etiquetas, clases ni enlaces. Cada fruta se asigna a la ultima cabecera "Normal Stock" / "Mirage Stock" anterior.
const AGO_MS = { sec: 1e3, second: 1e3, min: 6e4, minute: 6e4, hour: 36e5, hr: 36e5, day: 864e5 };
// Precios de referencia (beli / robux). Solo se usan si la pagina no los trae (ver "Last Seen" mas abajo).
const PRICES = {
  blade:[30000,100], spring:[60000,180], bomb:[80000,220], smoke:[100000,250], spike:[180000,380], flame:[250000,550],
  falcon:[300000,650], ice:[350000,750], sand:[420000,850], dark:[500000,950], eagle:[550000,975], diamond:[600000,1000],
  light:[650000,1100], rubber:[750000,1200], ghost:[940000,1275], magma:[960000,1300], quake:[1000000,1500],
  buddha:[1200000,1650], love:[1300000,1700], creation:[1400000,1750], spider:[1500000,1800], sound:[1700000,1900],
  phoenix:[1800000,2000], portal:[1900000,2000], lightning:[2100000,2100], pain:[2300000,2200], blizzard:[2400000,2250],
  gravity:[2500000,2300], mammoth:[2700000,2350], 't-rex':[2700000,2450], dough:[2800000,2550], shadow:[2900000,2425],
  venom:[3000000,2450], gas:[3200000,2600], control:[3200000,2625], spirit:[3400000,2550], leopard:[5000000,3000],
  yeti:[5000000,3000], kitsune:[8000000,4000], dragon:[15000000,3500]
};
const fmtNum = n => Number(n).toLocaleString('en-US');

function parseVulcanStock(markup) {
  const stock = { normal: [], mirage: [], meta: { normal: {}, mirage: {} } };
  const text = cleanText(decodeEntities(String(markup)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]+>/g, ' ')
    // Jina Reader devuelve markdown: se quitan imagenes y enlaces (dejando el texto, con espacios) y los simbolos de formato.
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, ' $1 ').replace(/[*_`#>|\\\[\]]/g, ' ')));

  const heads = [];
  for (const m of text.matchAll(/\b(Normal|Mirage) Stock\b/g)) heads.push({ at: m.index, key: m[1].toLowerCase() });
  if (!heads.length) return stock;

  // Cada fruta aparece como "Spring Common $60,000 R$ 180" o pegado: "Spring Common$60,000 R$ 180".
  const item = new RegExp(`([A-Za-z][A-Za-z-]*)\\s+${RARITY_RE}\\s*\\$\\s*([\\d,]+)(?:\\s+R\\$\\s*([\\d,]+))?`, 'g');
  let m;
  while ((m = item.exec(text))) {
    const head = [...heads].reverse().find(h => h.at < m.index);
    if (!head) continue;
    const it = makeItem(m[1], m[2], m[3], m[4], VULCAN_URL);
    if (!stock[head.key].some(f => f.slug === it.slug)) stock[head.key].push(it);
  }

  // "Changed 3 hours ago": primer aviso que aparece despues de la cabecera de cada seccion.
  for (let i = 0; i < heads.length; i++) {
    const key = heads[i].key;
    if (stock.meta[key].changedAgoMs != null) continue;
    const end = heads[i + 1] ? heads[i + 1].at : heads[i].at + 2500;
    const ch = text.slice(heads[i].at, end).match(/Changed\s+(?:(just now)|(\d+)\s*(sec|second|min|minute|hour|hr|day)s?\s+ago)/i);
    if (ch) stock.meta[key].changedAgoMs = ch[1] ? 0 : Number(ch[2]) * AGO_MS[ch[3].toLowerCase()];
  }

  // Si una seccion llega vacia (Jina a veces no trae las tarjetas de Mirage), se lee la lista "Last Seen" de la misma pagina,
  // que marca "In normal stock now", "In mirage stock now" o "In normal + mirage stock now". Los precios salen de lo ya leido o de PRICES.
  const priced = {};
  for (const k of ['normal', 'mirage']) for (const f of stock[k]) priced[f.slug] = f;
  const seen = [...text.matchAll(/([A-Za-z][A-Za-z-]*)\s+In\s+(normal\s*\+\s*mirage|mirage|normal)\s+stock\s+now/g)];
  for (const key of ['normal', 'mirage']) {
    if (stock[key].length) continue;
    for (const s of seen) {
      if (!s[2].includes(key)) continue;
      const slug = slugify(s[1]);
      if (stock[key].some(f => f.slug === slug)) continue;
      const known = priced[slug], p = PRICES[slug];
      const it = makeItem(s[1], null, known ? known.beli.slice(1) : p ? fmtNum(p[0]) : '?', known ? known.robux.replace('R$ ', '') : p ? fmtNum(p[1]) : '', VULCAN_URL);
      it.fromLastSeen = true;
      stock[key].push(it);
    }
  }
  return stock;
}

// Fuente principal: bloxfruitswiki.org. Lee solo "Current Stock" y "Current Mirage Stock".
const toUtcMs = (d, t) => Date.parse(`${d}T${t}${t.length === 5 ? ':00' : ''}Z`);
function parseWikiStock(markup) {
  const stock = { normal: [], mirage: [], meta: { normal: {}, mirage: {} } };
  const rec = String(markup).match(/Stock recorded\s+(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})\s*UTC/i);
  if (rec) stock.recordedAt = toUtcMs(rec[1], rec[2]);
  const parts = String(markup).split(/<h[1-4][^>]*>([\s\S]*?)<\/h[1-4]>/i);   // [antes, titulo1, cuerpo1, titulo2, cuerpo2...]
  for (let i = 1; i < parts.length; i += 2) {
    const heading = cleanText(decodeEntities(parts[i].replace(/<[^>]+>/g, ' '))).toLowerCase();
    const section = heading === 'current stock' ? 'normal' : heading === 'current mirage stock' ? 'mirage' : null;
    if (!section) continue;
    // Hora exacta (UTC) en que termina este stock, tal como la publica el wiki.
    const bodyText = decodeEntities(parts[i + 1].replace(/<[^>]+>/g, ' '));
    const rm = bodyText.match(/(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})\s*UTC/i) || parts[i + 1].match(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?)(?:\.\d+)?Z/);
    if (rm) stock.meta[section].resetsAt = toUtcMs(rm[1], rm[2]);
    // Cada icono de fruta pasa a una marca; los iconos de dinero/robux y el resto de etiquetas se vuelven espacios.
    const text = decodeEntities(parts[i + 1]
      .replace(/<img[^>]*src="[^"]*\/icons\/__[^"]*"[^>]*>/gi, ' ')
      .replace(/<img[^>]*src="[^"]*\/icons\/([^"\/]+?)\.webp"[^>]*>/gi, ' \u27E6$1\u27E7 ')
      .replace(/<[^>]+>/g, ' '));
    const re = new RegExp(`\\u27E6([^\\u27E7]+)\\u27E7[^\\u27E6]*?${RARITY_RE}\\s*[\\u00B7\\u2022|\\-\\u2013\\u2014]\\s*[A-Za-z]+\\s+([\\d,]+)(?:\\s+([\\d,]+))?`, 'g');
    let m;
    while ((m = re.exec(text))) {
      const item = makeItem(decodeURIComponent(m[1]), m[2], m[3], m[4], STOCK_URL);
      if (!stock[section].some(f => f.slug === item.slug)) stock[section].push(item);
    }
  }
  return stock;
}

// Respaldo: fruityblox.com incluye el stock como JSON dentro de la pagina.
function parseEmbeddedStock(markup) {
  const stock = { normal: [], mirage: [] };
  const src = String(markup).replace(/\\"/g, '"');
  const m = src.match(/"normal"\s*:\s*(\[[^\]]*\])\s*,\s*"mirage"\s*:\s*(\[[^\]]*\])/);
  if (!m) return stock;
  for (const [key, raw] of [['normal', m[1]], ['mirage', m[2]]]) {
    let list = []; try { list = JSON.parse(raw); } catch {}
    for (const f of list) {
      if (!f || !f.name) continue;
      const beli = Number(f.price ?? f.beli);
      const item = makeItem(f.name, f.rarity, Number.isFinite(beli) ? beli.toLocaleString('en-US') : '0',
        f.robuxPrice != null ? Number(f.robuxPrice).toLocaleString('en-US') : '', BACKUP_URL);
      if (!stock[key].some(x => x.slug === item.slug)) stock[key].push(item);
    }
  }
  return stock;
}

// Fuente directa sin Jina: bloxfruitscalc.com/stock trae el stock ya escrito en el HTML (no depende de JavaScript).
// Da nombre y precio en beli; el robux sale de PRICES. "Feed updated: ... UTC" sirve para comprobar que el stock es el vigente.
const CALC_URL = process.env.CALC_URL || 'https://bloxfruitscalc.com/stock';
function parseCalcStock(markup) {
  const stock = { normal: [], mirage: [], meta: { normal: {}, mirage: {} } };
  const text = cleanText(decodeEntities(String(markup)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ').replace(/<style[\s\S]*?<\/style>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ').replace(/<[^>]+>/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, ' $1 ').replace(/[*_`#>|\\\[\]]/g, ' ')));

  let n = text.search(/Normal Stock\s+Resets/i); if (n < 0) n = text.search(/Normal Stock/i);
  if (n < 0) return stock;
  let mi = text.slice(n + 5).search(/Mirage Stock/i); mi = mi < 0 ? -1 : mi + n + 5;
  const endRel = text.slice(Math.max(mi, n) + 5).search(/Previous Blox Fruits Stock|right in Discord|About Blox Fruits Dealers/i);
  const end = endRel < 0 ? Math.max(mi, n) + 2500 : Math.max(mi, n) + 5 + endRel;   // la seccion "Previous" (rotacion anterior) NO se lee
  const segs = { normal: text.slice(n, mi > n ? mi : end), mirage: mi > n ? text.slice(mi, end) : '' };

  for (const key of ['normal', 'mirage']) {
    const seg = segs[key].replace(/Resets every \d+ hours?/gi, ' ').replace(/(?:--|\d{1,2}):(?:--|\d{2}):(?:--|\d{2})/g, ' ');
    for (const m of seg.matchAll(/([A-Za-z][A-Za-z-]*)\s+(\d[\d,]*)/g)) {
      const slug = slugify(m[1]);
      if (!(slug in RARITIES) || stock[key].some(f => f.slug === slug)) continue;
      const p = PRICES[slug];
      const beli = Number(m[2].replace(/,/g, '')) || (p ? p[0] : 0);
      stock[key].push(makeItem(m[1], null, beli ? fmtNum(beli) : '?', p ? fmtNum(p[1]) : '', CALC_URL));
    }
  }
  const fm = text.match(/Feed updated:?\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)\s*UTC/i);
  if (fm) stock.meta.normal.feedAt = stock.meta.mirage.feedAt = toUtcMs(fm[1], fm[2]);
  return stock;
}

let retryDelay = 2000;
// Solo Vulcan por defecto: los respaldos mostraban stock distinto al real. Para activarlos: FUENTES_RESPALDO=1
// Orden por defecto: Vulcan (el mas fiel, pero bloquea servidores en la nube) y despues bloxfruitscalc.com (lectura directa).
// Cambiar el orden o dejar una sola: variable FUENTES, por ejemplo FUENTES=calc  o  FUENTES=calc,vulcan
const AVAILABLE = { vulcan: [VULCAN_URL, parseVulcanStock], calc: [CALC_URL, parseCalcStock], wiki: [STOCK_URL, parseWikiStock], fruityblox: [BACKUP_URL, parseEmbeddedStock] };
const SOURCES = (process.env.FUENTES || 'vulcan,calc').split(',').map(x => AVAILABLE[x.trim().toLowerCase()]).filter(Boolean);
if (!SOURCES.length) SOURCES.push(AVAILABLE.vulcan, AVAILABLE.calc);
if (process.env.FUENTES_RESPALDO === '1') SOURCES.push(AVAILABLE.wiki, AVAILABLE.fruityblox);
let lastError = '';
const errText = err => { const e = err.errors?.[0] || err; return e.response ? `HTTP ${e.response.status}` : (e.code || e.message); };

// Si el sitio bloquea al servidor directamente (403/429...), se reintenta a traves de Jina Reader (r.jina.ai),
// un servicio gratuito que abre la pagina desde sus propios servidores y devuelve su texto.
// Desactivar: LECTOR_RESPALDO=0. Clave opcional para mas limite: JINA_API_KEY.
const READER_URL = process.env.LECTOR_URL || 'https://r.jina.ai/';
const READER_ON = process.env.LECTOR_RESPALDO === '1';   // Jina solo si lo activas: LECTOR_RESPALDO=1 (y JINA_API_KEY)
const blockedUntil = {};   // host -> ms hasta el que no se reintenta la via directa
let lastVia = 'directa';

const diag = {};   // diagnostico por sitio (se ve en /api/debug)
const jinaKey = () => (process.env.JINA_API_KEY || '').trim().replace(/^Bearer\s+/i, '');
const shortErr = err => { const e = err.errors?.[0] || err; return e.response ? `HTTP ${e.response.status}` : (e.code || e.message); };

async function fetchDirect(url) {
  // Si no responde en 2,5 s, lanza una segunda peticion en paralelo y gana la primera que conteste.
  const attempt = () => http.get(url, { timeout: 8000, headers: { Connection: 'close', Referer: `${new URL(url).origin}/` } });
  const { data } = await Promise.any([attempt(), new Promise(r => setTimeout(r, 2500)).then(attempt)]);
  return data;
}
async function fetchReader(url) {
  const headers = { Accept: 'text/plain', 'x-no-cache': 'true', 'x-retain-images': 'none' };
  if (jinaKey()) headers.Authorization = `Bearer ${jinaKey()}`;
  const { data } = await http.get(READER_URL + url, { timeout: 25000, headers, responseType: 'text', transformResponse: r => r });
  return data;
}

async function readSource(url, parse) {
  const host = new URL(url).host;
  const d = diag[host] = diag[host] || {};
  const reasons = [];
  const hasFruit = p => p.normal.length || p.mirage.length;
  const build = (data, via) => {
    const parsed = parse(data);
    parsed.via = via;
    for (const key of ['normal', 'mirage']) parsed[key] = parsed[key].filter(f => !HIDDEN.has(f.slug));
    return parsed;
  };
  d.at = Date.now();

  // 1) Via directa. Si un sitio bloquea (401/403/429/503) no se vuelve a probar en 5 min; otros fallos, 20 s; "sin frutas", 2 min.
  if (!(blockedUntil[host] > Date.now())) {
    let blockMs = 20_000;
    try {
      const data = await fetchDirect(url);
      d.sample = String(data).slice(0, 4000);
      const parsed = build(data, 'directa');
      if (hasFruit(parsed)) { d.direct = 'ok'; return parsed; }
      d.direct = 'respondio pero sin frutas'; blockMs = 120_000;
      reasons.push('directa: respondio pero sin frutas (pagina de proteccion, cambio de diseno o contenido cargado con JavaScript)');
    } catch (err) {
      d.direct = shortErr(err);
      if ([401, 403, 429, 503].includes((err.errors?.[0] || err).response?.status)) blockMs = 5 * 60_000;
      reasons.push(`directa: ${shortErr(err)}`);
    }
    blockedUntil[host] = Date.now() + blockMs;
  } else {
    reasons.push('directa: omitida (fallo hace poco)');
  }

  // 2) Lector (Jina): solo si lo activaste con LECTOR_RESPALDO=1
  if (!READER_ON) throw new Error(reasons.join(' / '));
  try {
    const data = await fetchReader(url);
    d.readerSample = String(data).slice(0, 4000);
    const parsed = build(data, 'lector');
    if (hasFruit(parsed)) { d.reader = 'ok'; return parsed; }
    d.reader = 'respondio pero sin frutas';
    reasons.push('lector: respondio pero no se reconocieron frutas (mira /api/debug)');
  } catch (err) {
    d.reader = shortErr(err);
    const st = err.response?.status;
    const hint = st === 401 || st === 403 ? (jinaKey() ? ' - la clave de Jina fue rechazada' : ' - falta JINA_API_KEY') : st === 429 ? ' - limite de Jina alcanzado' : '';
    reasons.push(`lector: ${shortErr(err)}${hint}`);
  }
  throw new Error(reasons.join(' / '));
}

// Una seccion es "fresca" si el wiki dice que termina en el proximo reinicio esperado.
// Devuelve true / false / null (null = la fuente no informa la hora, no se puede comprobar).
function sectionFresh(parsed, key, now = Date.now()) {
  const m = parsed.meta?.[key] || {};
  // Vulcan: si dice que cambio hace MAS tiempo del que lleva la ventana actual, todavia no detecto el stock nuevo.
  if (m.changedAgoMs != null) return m.changedAgoMs <= (now - windowStart(key, now)) + 120_000;
  if (m.feedAt) return m.feedAt >= windowStart(key, now) - 30_000;   // bloxfruitscalc: el feed se actualizo despues de empezar la ventana
  if (!m.resetsAt) return null;   // sin hora no se puede comprobar
  return Math.abs(m.resetsAt - windowEnd(key, now)) < 60_000;
}
const slugSet = list => (list || []).map(f => f.slug).sort().join(',');

async function fetchStock() {
  let nextIn = STOCK_INTERVAL;
  let sleepUntil = null;
  let chosen = null, usedUrl = '', staleSeen = null, staleUrl = '';
  for (const [url, parse] of SOURCES) {
    try {
      const parsed = await readSource(url, parse);
      const now = Date.now();
      const fresh = { normal: sectionFresh(parsed, 'normal', now), mirage: sectionFresh(parsed, 'mirage', now) };
      if (fresh.normal === false || fresh.mirage === false) {
        // El wiki todavia muestra el stock anterior: se prueba la siguiente fuente.
        console.warn(`[Stock ${new URL(url).hostname}] desactualizado (el reinicio publicado no coincide con el esperado)`);
        if (!staleSeen) { staleSeen = parsed; staleUrl = url; }
        continue;
      }
      // Fuente de respaldo sin hora: solo se acepta si trae algo distinto al stock vencido.
      if (staleSeen && fresh.normal === null && fresh.mirage === null
          && slugSet(parsed.normal) === slugSet(staleSeen.normal) && slugSet(parsed.mirage) === slugSet(staleSeen.mirage)) continue;
      chosen = parsed; usedUrl = url; lastVia = parsed.via || 'directa'; break;
    } catch (err) { lastError = `${new URL(url).hostname}: ${err.message && !err.errors ? err.message : errText(err)}`; console.error(`[Stock ${new URL(url).hostname}]`, err.errors?.[0]?.message || err.message); }
  }

  if (chosen) {
    lastError = '';
    const now = Date.now();
    const meta = {};
    for (const key of ['normal', 'mirage']) {
      meta[key] = { resetsAt: chosen.meta?.[key]?.resetsAt || windowEnd(key, now), verified: sectionFresh(chosen, key, now) === true, fetchedAt: now };
    }
    if (chosen.via === 'lector' && meta.normal.verified && meta.mirage.verified) sleepUntil = Math.min(meta.normal.resetsAt, meta.mirage.resetsAt) + 5_000;
    cachedStock = { ...cachedStock, normal: chosen.normal, mirage: chosen.mirage, meta, recordedAt: chosen.recordedAt || null, updatedAt: now, source: usedUrl, via: chosen.via || 'directa' };
    try { fs.writeFileSync(CACHE_FILE, JSON.stringify(cachedStock)); } catch {}
    retryDelay = 2000;
    // Deja listos los iconos del stock actual para que carguen al instante (en la nube el disco empieza vacio).
    for (const f of [...chosen.normal, ...chosen.mirage]) getFruitImage(f.slug).catch(() => {});
    console.log(`[OK] Stock (${new URL(usedUrl).hostname}): ${chosen.normal.length} normal, ${chosen.mirage.length} Mirage`);
  } else {
    // Ninguna fuente tiene el stock vigente. No se presenta el viejo como si fuera real:
    // se marca como desactualizado y se reintenta pronto.
    if (staleSeen) {
      const now = Date.now();
      const meta = {};
      for (const key of ['normal', 'mirage']) {
        meta[key] = { resetsAt: staleSeen.meta?.[key]?.resetsAt || 0, verified: false, fetchedAt: now };
      }
      cachedStock = { ...cachedStock, normal: staleSeen.normal, mirage: staleSeen.mirage, meta, recordedAt: staleSeen.recordedAt || null, updatedAt: now, source: staleUrl };
    }
    nextIn = Math.min(retryDelay, FAST_INTERVAL);
    retryDelay = Math.min(retryDelay * 2, 30000);
  }
  if (chosen && usedUrl === CALC_URL) nextIn = 30_000;
  // Revisa mas seguido justo despues de un reinicio (los primeros 3 min) o mientras el stock este vencido.
  const sinceBoundary = Date.now() - windowStart('mirage');
  if (!chosen || sinceBoundary < 180_000) nextIn = Math.min(nextIn, FAST_INTERVAL);
  if (lastVia === 'lector') {
    // El lector gratuito tiene limite de uso: si el stock ya esta verificado, no se consulta hasta el proximo reinicio.
    nextIn = sleepUntil ? Math.max(sleepUntil - Date.now(), 10_000) : Math.max(nextIn, 15_000);
    if (sleepUntil) console.log(`[Ahorro] Stock verificado via lector; proxima revision en ${Math.round(nextIn / 60000)} min (justo despues del reinicio).`);
  }
  setTimeout(fetchStock, nextIn);
}

const { findLocal, downloadFruit } = require('./imagenes');
const imageRequests2 = new Map();

// Primero busca la imagen en images/fruits; si no está, la descarga y la guarda ahí.
async function getFruitImage(slug) {
  const local = findLocal(slug);
  if (local) return local;
  if (imageRequests2.has(slug)) return imageRequests2.get(slug);
  const request = downloadFruit(slug).finally(() => imageRequests2.delete(slug));
  imageRequests2.set(slug, request);
  return request;
}

app.get('/api/fruit-image/:slug', async (req, res) => {
  try {
    const slug = String(req.params.slug || '').toLowerCase();
    if (!/^[a-z0-9-]+$/.test(slug)) return res.sendStatus(400);
    const image = await getFruitImage(slug);
    res.set({ 'Content-Type': image.contentType, 'Cache-Control': 'public, max-age=86400', 'X-Content-Type-Options': 'nosniff' });
    res.sendFile(image.file);
  } catch (err) {
    console.error(`[Imagen ${req.params.slug}]`, err.message);
    res.status(404).send('Imagen de fruta no disponible');
  }
});

app.get('/api/stock', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const now = Date.now();
  const status = {};
  for (const key of ['normal', 'mirage']) {
    const m = cachedStock.meta?.[key] || {};
    // Vencido si ya paso la hora de reinicio de lo que tenemos guardado.
    const expired = !m.resetsAt || now >= m.resetsAt + 5_000;
    status[key] = { stale: expired || m.verified === false && m.resetsAt < windowEnd(key, now) - 60_000, verified: !!m.verified, resetsAt: m.resetsAt || null };
  }
  res.json({ ...cachedStock, status, error: lastError || null, serverTime: now, loading: !cachedStock.normal.length && !cachedStock.mirage.length });
});
app.get('/api/debug', (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const k = jinaKey();
  res.json({
    jinaKey: { configured: !!k, length: k.length, startsWithJina: k.startsWith('jina_') },
    readerEnabled: READER_ON, readerUrl: READER_URL, vulcanUrl: VULCAN_URL,
    sources: SOURCES.map(([u]) => u), lastVia, lastSource: cachedStock.source, lastError: lastError || null, diag, blockedUntil, node: process.version, serverTime: Date.now(),
    stockCounts: { normal: cachedStock.normal.length, mirage: cachedStock.mirage.length }
  });
});
app.get('/api/health', (_req, res) => res.json({ ok: true, stockUpdatedAt: cachedStock.updatedAt }));

const START_PORT = Number(process.env.PORT) || 3000;
function start(port, attemptsLeft = 10) {
  const server = app.listen(port, () => {
    console.log(`R Store listo en http://localhost:${port}`);
    if (port !== START_PORT) console.log(`(El puerto ${START_PORT} estaba ocupado, probablemente R Store ya esta abierto en otra ventana.)`);
  });
  server.on('error', err => {
    if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
      console.log(`El puerto ${port} esta ocupado, probando el ${port + 1}...`);
      start(port + 1, attemptsLeft - 1);
    } else {
      console.error('[Servidor]', err.message);
      process.exit(1);
    }
  });
}
if (require.main === module) {
  console.log(`[Config] Fuentes: ${SOURCES.map(([u]) => new URL(u).hostname).join(' > ')}`);
  console.log(`[Config] JINA_API_KEY: ${jinaKey() ? `presente (${jinaKey().length} caracteres${jinaKey().startsWith('jina_') ? '' : ', OJO: no empieza con jina_'})` : 'NO configurada'} | lector ${READER_ON ? 'activado' : 'desactivado'}`);
  fetchStock(); start(START_PORT);
}
module.exports = { parseVulcanStock, parseWikiStock, parseEmbeddedStock, parseCalcStock, sectionFresh, windowEnd };
