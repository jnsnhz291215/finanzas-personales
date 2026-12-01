/**
 * Archivos estáticos de la app compilada: qué Cache-Control lleva cada uno y la página que se muestra mientras la app no está compilada.
 */

import path from 'node:path';

// Archivos que nunca se guardan en caché: son los que cambian con cada compilación
const SIN_CACHE = new Set(['index.html', 'flutter_service_worker.js', 'manifest.json', 'flutter_bootstrap.js', 'version.json']);
// Un nombre con hash de contenido ("main.1a2b3c4d5e.js") no cambia nunca: se guarda por un año
const CON_HASH = /[.\-_][0-9a-f]{8,}\.[a-z0-9]+$/i;

/** Cache-Control de un archivo de la app: sin caché el index, el service worker y el manifest; largo con hash; el resto se revalida con ETag */
export function cacheDeArchivo(archivo) {
  const nombre = path.basename(String(archivo));
  if (SIN_CACHE.has(nombre)) return 'no-cache, no-store, must-revalidate';
  if (CON_HASH.test(nombre)) return 'public, max-age=31536000, immutable';
  return 'no-cache';
}

export const PAGINA_SIN_APP = `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Finanzas</title>
<style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#f5fbf7;color:#12352a}p{max-width:30rem;padding:1.5rem;text-align:center;font-size:1.1rem}</style></head>
<body><p>La app aún no está compilada, usa /update</p></body></html>`;
