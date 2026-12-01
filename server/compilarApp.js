/**
 * Compilación de la app Flutter (web) en el servidor, para que la API la sirva bajo el mismo origen. La usan /update (cuando cambió algo dentro de
 * app/ o falta app/build/web) y las tareas «Compilar app» y «Versión de Flutter» de /mantenimiento.
 *
 * Seguridad: solo se ejecutan `flutter pub get`, `flutter build web --release` y `flutter --version`, con argumentos fijos (execFile, nunca shell), con
 * el PATH de la carpeta de Flutter del servidor (por defecto /home/basalto/flutter/bin; se puede cambiar con APP_FLUTTER_BIN).
 *
 * Versión: cada compilación lleva el commit corto de git (`--dart-define=APP_COMMIT`, que Ajustes muestra y compara con el del servidor) y el número de
 * commits como número de compilación (`--build-number`, así «1.0.0+N» cambia en cada commit). El commit queda también en app/build/web/commit.txt.
 *
 * Para no dejar la app rota, se compila en una carpeta temporal (app/build/web.tmp) y solo si todo salió bien reemplaza a app/build/web. Si algo
 * falla, queda la versión anterior. Un solo proceso a la vez.
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import { constants as fsConstantes } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describirError, sanear } from './telegram/errores.js';

const RAIZ_REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CARPETA_APP = path.join(RAIZ_REPO, 'app');
export const CARPETA_BUILD = path.join(CARPETA_APP, 'build', 'web');
const CARPETA_TEMPORAL = path.join(CARPETA_APP, 'build', 'web.tmp');
const CARPETA_ANTERIOR = path.join(CARPETA_APP, 'build', 'web.anterior');

export const FLUTTER_BIN_POR_DEFECTO = '/home/basalto/flutter/bin';
const TIMEOUT_PUB_GET_MS = 5 * 60 * 1000;
export const TIMEOUT_BUILD_MS = 10 * 60 * 1000;
const TIMEOUT_VERSION_MS = 60 * 1000;

/** El commit corto (7) de HEAD y la cantidad de commits, con git y argumentos fijos. null si no se pudo leer. */
function git(argumentos) {
  return new Promise((resolver) => {
    execFile('git', argumentos, { cwd: RAIZ_REPO, timeout: 15000 }, (error, salida) => resolver(error ? null : String(salida).trim()));
  });
}
export const commitActual = async () => {
  const c = await git(['rev-parse', '--short=7', 'HEAD']);
  return c && /^[0-9a-f]{7,40}$/.test(c) ? c : null;
};
const cantidadDeCommits = async () => {
  const n = await git(['rev-list', '--count', 'HEAD']);
  return n && /^\d+$/.test(n) ? n : null;
};

/** El nombre de versión de pubspec.yaml (la parte antes del «+», por ejemplo 1.0.0) */
async function nombreDeVersion() {
  try {
    const texto = await fs.readFile(path.join(CARPETA_APP, 'pubspec.yaml'), 'utf8');
    return /^version:\s*([0-9]+(?:\.[0-9]+)*)/m.exec(texto)?.[1] ?? '1.0.0';
  } catch {
    return '1.0.0';
  }
}

/** El commit con que se compiló la app que se está sirviendo (app/build/web/commit.txt), o null */
export async function commitDeLaApp() {
  try {
    const c = (await fs.readFile(path.join(CARPETA_BUILD, 'commit.txt'), 'utf8')).trim();
    return /^[0-9a-f]{7,40}$/.test(c) ? c : null;
  } catch {
    return null;
  }
}

/** ¿La app compilada es la del commit actual? (si no hay build o no se puede leer el commit, no) */
export async function buildAlDia() {
  const [actual, compilado] = await Promise.all([commitActual(), commitDeLaApp()]);
  return Boolean(actual && compilado && actual === compilado);
}

export const flutterBin = (env = process.env) => String(env.APP_FLUTTER_BIN ?? '').trim() || FLUTTER_BIN_POR_DEFECTO;

/** ¿Algún archivo cambiado está dentro de app/? (`archivos`: rutas relativas del repo, como las da git diff --name-only) */
export const cambioEnApp = (archivos) => archivos.some(a => String(a).replace(/\\/g, '/').startsWith('app/'));

async function existe(ruta, modo = fsConstantes.F_OK) {
  try {
    await fs.access(ruta, modo);
    return true;
  } catch {
    return false;
  }
}

/** ¿Está instalado Flutter en el servidor (existe y se puede ejecutar)? */
export const flutterInstalado = (env = process.env) => existe(path.join(flutterBin(env), 'flutter'), fsConstantes.X_OK);

/** ¿Ya hay una app compilada que servir? */
export const existeBuild = () => existe(path.join(CARPETA_BUILD, 'index.html'));

/** Ejecuta flutter con argumentos fijos. Devuelve { ok, salida, timeout } y nunca lanza. */
function ejecutarFlutter(argumentos, { timeoutMs, env = process.env } = {}) {
  return new Promise((resolver) => {
    execFile(
      'flutter',
      argumentos,
      {
        cwd: CARPETA_APP,
        env: { ...process.env, PATH: `${flutterBin(env)}${path.delimiter}${process.env.PATH ?? ''}`, CI: 'true' },
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 20 * 1024 * 1024
      },
      (error, salida, errores) => {
        const texto = `${salida ?? ''}\n${errores ?? ''}`;
        if (!error) return resolver({ ok: true, salida: texto, timeout: false });
        resolver({ ok: false, salida: texto, timeout: Boolean(error.killed) || error.signal === 'SIGKILL', codigo: error.code, error });
      }
    );
  });
}

/** Las últimas líneas útiles de una salida, sin secretos ni rutas completas */
export function ultimasLineas(texto, n = 12) {
  return String(texto ?? '')
    .split('\n')
    .map(l => sanear(l).replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .slice(-n)
    .map(l => l.slice(0, 200))
    .join('\n');
}

/** `flutter --version` (para /mantenimiento). Devuelve { ok, lineas } o { ok: false, mensaje }. */
export async function versionFlutter(env = process.env) {
  if (!(await flutterInstalado(env))) {
    return { ok: false, mensaje: `Flutter no está instalado en ${sanear(flutterBin(env))}` };
  }
  const r = await ejecutarFlutter(['--version'], { timeoutMs: TIMEOUT_VERSION_MS, env });
  if (!r.ok) {
    const e = r.timeout ? Object.assign(new Error('tiempo agotado'), { name: 'TimeoutError' }) : new Error(ultimasLineas(r.salida, 1) || 'flutter --version falló');
    return { ok: false, mensaje: describirError(e, 'consultar', 'la versión de Flutter').plano };
  }
  return { ok: true, lineas: ultimasLineas(r.salida, 8).split('\n') };
}

let compilando = false;

/** ¿Hay una compilación en curso? */
export const compilacionEnCurso = () => compilando;

async function quitar(carpeta) {
  await fs.rm(carpeta, { recursive: true, force: true });
}

/**
 * Compila la app web y reemplaza app/build/web solo si terminó bien. Devuelve
 *   { estado: 'compilada', segundos }
 *   { estado: 'sin_flutter', mensaje }                      (se salta sin fallar)
 *   { estado: 'en_curso', mensaje }
 *   { estado: 'error', paso, causa, mensaje, detalle }      (mensaje: describirError en texto plano; queda la versión anterior)
 */
export async function compilarApp({ env = process.env } = {}) {
  if (compilando) return { estado: 'en_curso', mensaje: 'Ya hay una compilación de la app en curso.' };
  if (!(await flutterInstalado(env))) {
    return { estado: 'sin_flutter', mensaje: `Flutter no está instalado en ${sanear(flutterBin(env))}: salté la compilación de la app.` };
  }
  compilando = true;
  const inicio = Date.now();
  const fallo = (r, objeto) => {
    const causaTecnica = r.timeout
      ? Object.assign(new Error('tiempo agotado'), { name: 'TimeoutError' })
      : new Error(ultimasLineas(r.salida, 1) || 'sin detalle');
    const d = describirError(causaTecnica, 'compilar_app', objeto);
    return { estado: 'error', paso: 'compilar_app', causa: d.causa, mensaje: d.plano, detalle: r.timeout ? '' : ultimasLineas(r.salida) };
  };

  try {
    await fs.mkdir(path.dirname(CARPETA_TEMPORAL), { recursive: true });
    await quitar(CARPETA_TEMPORAL);

    const pub = await ejecutarFlutter(['pub', 'get'], { timeoutMs: TIMEOUT_PUB_GET_MS, env });
    if (!pub.ok) return fallo(pub, 'la app (flutter pub get)');

    // La versión: el commit y el número de commits (cambian en cada commit, así que la app mostrada cambia en cada compilación)
    const commit = await commitActual();
    const numero = await cantidadDeCommits();
    const argumentosBuild = ['build', 'web', '--release'];
    if (numero) argumentosBuild.push(`--build-number=${numero}`);
    if (commit) argumentosBuild.push(`--dart-define=APP_COMMIT=${commit}`);
    argumentosBuild.push('--output', CARPETA_TEMPORAL);
    const build = await ejecutarFlutter(argumentosBuild, { timeoutMs: TIMEOUT_BUILD_MS, env });
    if (!build.ok) {
      await quitar(CARPETA_TEMPORAL);
      return fallo(build, 'la app (flutter build web)');
    }
    if (!(await existe(path.join(CARPETA_TEMPORAL, 'index.html')))) {
      await quitar(CARPETA_TEMPORAL);
      return fallo({ ok: false, salida: 'la compilación terminó pero no dejó index.html', timeout: false }, 'la app (flutter build web)');
    }

    if (commit) await fs.writeFile(path.join(CARPETA_TEMPORAL, 'commit.txt'), `${commit}\n`);

    // Reemplazo: lo anterior se guarda aparte y vuelve si el cambio falla
    await quitar(CARPETA_ANTERIOR);
    const habiaAnterior = await existe(CARPETA_BUILD);
    if (habiaAnterior) await fs.rename(CARPETA_BUILD, CARPETA_ANTERIOR);
    try {
      await fs.rename(CARPETA_TEMPORAL, CARPETA_BUILD);
    } catch (error) {
      if (habiaAnterior) await fs.rename(CARPETA_ANTERIOR, CARPETA_BUILD).catch(() => {});
      const d = describirError(error, 'mover_archivo', 'la app compilada');
      return { estado: 'error', paso: 'mover_archivo', causa: d.causa, mensaje: d.plano, detalle: '' };
    }
    await quitar(CARPETA_ANTERIOR);
    return {
      estado: 'compilada', segundos: Math.round((Date.now() - inicio) / 1000), commit,
      version: `${await nombreDeVersion()}${numero ? `+${numero}` : ''}`
    };
  } catch (error) {
    await quitar(CARPETA_TEMPORAL).catch(() => {});
    const d = describirError(error, 'compilar_app', 'la app');
    return { estado: 'error', paso: 'compilar_app', causa: d.causa, mensaje: d.plano, detalle: '' };
  } finally {
    compilando = false;
  }
}
