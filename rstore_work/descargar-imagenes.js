// Descarga una sola vez todas las imágenes de frutas a images/fruits
const fs = require('fs');
const path = require('path');
const { DIR, SLUGS, findLocal, downloadFruit } = require('./imagenes');

(async () => {
  let ok = 0, fail = [];
  for (const slug of SLUGS) {
    if (findLocal(slug)) { ok++; continue; }
    try { await downloadFruit(slug); ok++; console.log(`[OK] ${slug}`); }
    catch (err) { fail.push(slug); console.log(`[FALLO] ${slug}: ${err.message}`); }
  }
  console.log(`\nImágenes locales: ${ok}/${SLUGS.length}`);
  if (fail.length) console.log(`Faltan: ${fail.join(', ')} (se intentarán de nuevo al abrir R Store)`);
  else fs.writeFileSync(path.join(DIR, '.descargado'), new Date().toISOString());
})();
