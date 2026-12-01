/**
 * Compila la app Flutter web desde la terminal con la MISMA función que «Compilar app» de /mantenimiento y que /update (compilarApp.js): update.sh la usa.
 *
 *   node server/compilarAppCli.js            compila solo si hace falta (no hay build o no es la del commit actual)
 *   node server/compilarAppCli.js --forzar   compila siempre
 *
 * Código de salida: 0 compilada o ya al día; 1 error o sin Flutter; 2 ya hay otra compilación en curso. Nunca imprime secretos.
 */

import { compilarApp, buildAlDia, commitActual, commitDeLaApp } from './compilarApp.js';

const forzar = process.argv.includes('--forzar');

if (!forzar && await buildAlDia()) {
  console.log(`La app ya está compilada con el commit actual (${await commitActual()}): no hace falta compilar.`);
  console.log('@@{"compilada":false,"alDia":true}');
  process.exit(0);
}

const antes = await commitDeLaApp();
console.log(`Compilando la app (flutter pub get y flutter build web; puede tardar varios minutos). App anterior: ${antes ?? 'sin compilar'}; commit actual: ${await commitActual() ?? 'desconocido'}.`);
const r = await compilarApp();
if (r.estado === 'compilada') {
  console.log(`App compilada en ${r.segundos} s. Versión ${r.version}, commit ${r.commit ?? 'desconocido'}.`);
  console.log(`@@${JSON.stringify({ compilada: true, alDia: true, segundos: r.segundos, version: r.version, commit: r.commit })}`);
  process.exit(0);
}
console.error(r.mensaje ?? 'No se pudo compilar la app.');
if (r.detalle) console.error(r.detalle);
console.log(`@@${JSON.stringify({ compilada: false, alDia: false, estado: r.estado })}`);
process.exit(r.estado === 'en_curso' ? 2 : 1);
