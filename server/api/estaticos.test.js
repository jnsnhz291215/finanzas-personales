import { cacheDeArchivo, PAGINA_SIN_APP } from './estaticos.js';
import { cambioEnApp, compilarApp, flutterBin, FLUTTER_BIN_POR_DEFECTO, ultimasLineas } from '../compilarApp.js';

describe('caché de la app compilada', () => {
  test('sin caché el index, el service worker y el manifest; largo con hash; el resto se revalida', () => {
    for (const f of ['/x/index.html', '/x/flutter_service_worker.js', '/x/manifest.json']) expect(cacheDeArchivo(f)).toContain('no-store');
    expect(cacheDeArchivo('/x/app.1a2b3c4d5e6f.js')).toBe('public, max-age=31536000, immutable');
    expect(cacheDeArchivo('/x/main.dart.js')).toBe('no-cache');
  });

  test('la página sin app dice qué hacer', () => {
    expect(PAGINA_SIN_APP).toContain('La app aún no está compilada, usa /update');
  });
});

describe('compilación de la app en el servidor', () => {
  test('solo se compila si cambió algo dentro de app/', () => {
    expect(cambioEnApp(['server/api/index.js', 'app/lib/main.dart'])).toBe(true);
    expect(cambioEnApp(['server/api/index.js', 'README.md', 'application.txt'])).toBe(false);
  });

  test('Flutter se busca en /home/basalto/flutter/bin salvo que se indique otra carpeta', () => {
    expect(flutterBin({})).toBe(FLUTTER_BIN_POR_DEFECTO);
    expect(FLUTTER_BIN_POR_DEFECTO).toBe('/home/basalto/flutter/bin');
    expect(flutterBin({ APP_FLUTTER_BIN: '/opt/flutter/bin' })).toBe('/opt/flutter/bin');
  });

  test('sin Flutter instalado se salta la compilación sin fallar', async () => {
    const r = await compilarApp({ env: { APP_FLUTTER_BIN: '/no/existe/flutter/bin' } });
    expect(r.estado).toBe('sin_flutter');
    expect(r.mensaje).toContain('salté la compilación');
  });

  test('la salida de flutter se resume sin secretos ni rutas', () => {
    const t = ultimasLineas('uno\n\n/Users/juan/app/lib/main.dart:3:5: Error: algo\nfin');
    expect(t).not.toContain('/Users');
    expect(t.split('\n').at(-1)).toBe('fin');
  });
});
