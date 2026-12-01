/**
 * Espera a que la API responda y comprueba lo que update.sh promete: en qué puerto quedó, con qué commit, que index.html, flutter_service_worker.js y version.json
 * no queden en caché y qué versión de la app se está sirviendo.
 *
 *   node server/verificarServidor.js --puertos 3005,3011 [--espera 60]
 *
 * Código de salida: 0 todo bien; 1 la API no respondió a tiempo; 2 la API responde pero falta el no-cache. La última línea es @@{json} para el script.
 */

const argumentos = process.argv.slice(2);
const valor = (nombre, defecto) => {
  const i = argumentos.indexOf(nombre);
  return i >= 0 && argumentos[i + 1] ? argumentos[i + 1] : defecto;
};
const puertos = [...new Set(String(valor('--puertos', '3005')).split(',').map(p => Number(p)).filter(p => Number.isInteger(p) && p > 0 && p < 65536))];
const esperaMs = Math.max(1, Number(valor('--espera', '60'))) * 1000;

async function pedir(puerto, ruta, metodo = 'GET') {
  const control = new AbortController();
  const t = setTimeout(() => control.abort(), 3000);
  try {
    const r = await fetch(`http://127.0.0.1:${puerto}${ruta}`, { method: metodo, signal: control.signal });
    return { estado: r.status, cache: r.headers.get('cache-control') ?? '', texto: metodo === 'GET' ? await r.text() : '' };
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

const pausa = (ms) => new Promise(r => setTimeout(r, ms));
const limite = Date.now() + esperaMs;
let puerto = null;
let salud = null;
let intentos = 0;
while (Date.now() < limite && !salud) {
  for (const p of puertos) {
    const r = await pedir(p, '/api/v1/salud');
    if (r?.estado === 200) {
      try {
        const j = JSON.parse(r.texto);
        if (j.ok) {
          puerto = p;
          salud = j;
          break;
        }
      } catch { /* no era la API */ }
    }
  }
  if (!salud) {
    if (intentos++ % 5 === 0) console.log(`Esperando a que la API responda en 127.0.0.1:${puertos.join(' o ')}...`);
    await pausa(1000);
  }
}
if (!salud) {
  console.error(`La API no respondió en 127.0.0.1:${puertos.join(' ni ')} después de ${Math.round(esperaMs / 1000)} s.`);
  console.log(`@@${JSON.stringify({ arriba: false })}`);
  process.exit(1);
}
console.log(`La API responde en 127.0.0.1:${puerto} (commit del servidor ${salud.commit ?? 'desconocido'}).`);

// La app y su caché
let version = null;
let commitApp = null;
const malos = [];
for (const archivo of ['/index.html', '/flutter_service_worker.js', '/version.json']) {
  const r = await pedir(puerto, archivo);
  if (!r || r.estado !== 200) {
    console.log(`  ${archivo}: ${r ? `HTTP ${r.estado}` : 'sin respuesta'} (la app no está compilada o no se sirve)`);
    malos.push(archivo);
    continue;
  }
  const sinCache = /no-cache|no-store/i.test(r.cache);
  console.log(`  ${archivo}: Cache-Control «${r.cache || 'ninguno'}» ${sinCache ? '(sin caché)' : '(MAL: se podría guardar en caché)'}`);
  if (!sinCache) malos.push(archivo);
  if (archivo === '/version.json') {
    try {
      const j = JSON.parse(r.texto);
      version = `${j.version}${j.build_number ? `+${j.build_number}` : ''}`;
    } catch { /* se informa abajo */ }
  }
}
const commitTxt = await pedir(puerto, '/commit.txt');
if (commitTxt?.estado === 200 && /^[0-9a-f]{7,40}\s*$/.test(commitTxt.texto)) commitApp = commitTxt.texto.trim();
console.log(`Versión de la app que se sirve: ${version ?? 'no se pudo leer version.json'}${commitApp ? ` (commit ${commitApp})` : ''}.`);
console.log(`@@${JSON.stringify({ arriba: true, puerto, commitServidor: salud.commit ?? null, version, commitApp, sinCacheOk: malos.length === 0, archivosMalos: malos })}`);
process.exit(malos.length === 0 ? 0 : 2);
