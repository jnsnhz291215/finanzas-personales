/**
 * El commit con que arrancó este proceso del servidor (se lee una sola vez). La API lo entrega en /api/v1/salud y Ajustes lo compara con el commit con que se
 * compiló la app: si no coinciden, la app que ve el navegador es vieja.
 */

import { commitActual } from './compilarApp.js';

let promesa = null;

/** El commit corto del servidor ('desconocido' si no se pudo leer) */
export function commitDelServidor() {
  promesa ??= commitActual().then(c => c ?? 'desconocido').catch(() => 'desconocido');
  return promesa;
}

// Se lee al cargar el módulo: así es el commit del arranque y no el de un git pull posterior
commitDelServidor();
