// Manejo de imágenes locales de frutas: images/fruits/<slug>.<ext>
const fs = require('fs');
const path = require('path');
const axios = require('axios');
const https = require('https');

const DIR = path.join(__dirname, 'images', 'fruits');
fs.mkdirSync(DIR, { recursive: true });

const EXTS = ['webp', 'png', 'jpg', 'jpeg', 'svg'];
const TYPES = { 'image/webp': 'webp', 'image/png': 'png', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' };
const MIME = { webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', svg: 'image/svg+xml' };

// Todas las frutas de Blox Fruits (slugs en minusculas)
const SLUGS = [
  'rocket','spin','blade','spring','bomb','smoke','spike','chop',
  'flame','falcon','ice','sand','dark','diamond',
  'light','rubber','barrier','ghost','magma',
  'quake','buddha','love','spider','sound','phoenix','portal','rumble','lightning','pain','blizzard','creation',
  'eagle','tiger','gravity','mammoth','t-rex','dough','shadow','venom','control','spirit','dragon','leopard','kitsune','yeti','gas','magnet'
];

const ALIASES = { ghost: 'revive', lightning: 'rumble' };
const cap = s => s.split('-').map(p => p ? p[0].toUpperCase() + p.slice(1) : '').join('-');
const SOURCES = [
  n => `https://vulcanvalues.com/img/items/${n.toLowerCase()}.webp`,
  n => `https://bloxfruitscalc.com/wp-content/uploads/2024/09/${cap(n)}_Icon.webp`,
  n => `https://bloxfruitswiki.org/live/stock/icons/${cap(n)}.webp`,
  n => `https://fruityblox.com/images/fruits/${n}.webp`,
  n => `https://blox-fruits.com/wp-content/uploads/2023/10/${cap(n)}-Fruit-Blox-Fruits.webp`
];

const http = axios.create({
  timeout: 18000,
  httpsAgent: new https.Agent({ keepAlive: false, family: 4 }),
  headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36', Referer: 'https://fruityblox.com/' }
});

function findLocal(slug) {
  for (const ext of EXTS) {
    const file = path.join(DIR, `${slug}.${ext}`);
    if (fs.existsSync(file)) return { file, contentType: MIME[ext] };
  }
  return null;
}

// Descarga una fruta y la guarda en images/fruits. Devuelve la ruta local.
async function downloadFruit(slug) {
  const name = ALIASES[slug] || slug;
  let lastError;
  for (const makeUrl of SOURCES) {
    try {
      const res = await http.get(makeUrl(name), { responseType: 'arraybuffer' });
      const type = String(res.headers['content-type'] || '').split(';')[0];
      if (!TYPES[type]) throw new Error(`Respuesta no válida: ${type}`);
      const file = path.join(DIR, `${slug}.${TYPES[type]}`);
      fs.writeFileSync(file, Buffer.from(res.data));
      return { file, contentType: type };
    } catch (err) { lastError = err; }
  }
  throw lastError || new Error('Imagen no encontrada');
}

module.exports = { DIR, SLUGS, findLocal, downloadFruit };
