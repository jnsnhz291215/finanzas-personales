# Finanzas (app Flutter)

App de Finanzas para web (PWA instalable), y lista para compilar a Android, macOS y Windows sin cambiar código. Consume la API REST `/api/v1` del servidor
(ver [`../docs/API.md`](../docs/API.md)); el bot de Telegram sigue siendo el canal principal y no cambia.

- Material 3, claro u oscuro según el sistema. Navegación según el ancho: barra superior con las secciones desde 900 px y, en celular y tablet, un AppBar con menú y un Drawer.
- Estado con Riverpod, navegación con go_router, cliente HTTP con Dio, tokens en `flutter_secure_storage`, montos en CLP (`intl`, `es_CL`) e iconos de
  Font Awesome.
- Pantallas: login (código por Telegram), resumen del mes, movimientos (scroll infinito, filtros, alta y borrado), pagos por partes (en cuotas y abonos libres, con progreso, nombre mostrado y grupos),
  deudas (solo lo que te deben), carga (chat para subir cartolas y texto, con arrastrar y soltar en escritorio), respaldos de ingresos (último sueldo y abono, lista por mes, subir con lo detectado para confirmar), cuentas y tarjetas (pestañas Manual y Automático, con alta, edición, vínculos y desactivación) y ajustes
  (cerrar sesión, versión y la zona peligrosa para borrar todos los datos).

## Requisitos

- Flutter estable reciente (se creó con 3.50) y, para cada plataforma, su toolchain (`flutter doctor`).
- La API encendida en el servidor: `API_HABILITADA=true`, `APP_JWT_SECRET`, `API_HOST` alcanzable, etc. (ver `../docs/API.md`).
- Estar en la **red local o en Tailscale**: la API rechaza cualquier otra conexión.

## Configuración: `API_BASE`

La dirección de la API se pasa al correr o compilar con `--dart-define=API_BASE=...` (la URL del servidor, **sin** `/api/v1`).

- **Web:** si no se define, la app usa el **mismo origen** desde el que se cargó (`Uri.base.origin`). Es lo que pasa en producción: el servidor sirve la app y la API juntas
  (ver más abajo), así que no hay nada que configurar ni CORS. Solo en desarrollo (`flutter run`) hace falta `API_BASE`, porque la app se sirve desde otro puerto.
- **Android, macOS y Windows:** no hay valor por defecto; si falta, la app muestra una pantalla que dice que no está configurada. Para el servidor de producción, la URL de
  Tailscale (por ejemplo `https://basaltodebian.<tu-tailnet>.ts.net`).

```bash
--dart-define=API_BASE=http://192.168.0.10:3010
```

## En producción: el servidor compila y sirve la app

El servidor compila la app web y la sirve bajo el mismo origen que la API. Se entra por la URL de Tailscale que publica `tailscale serve` (HTTPS, dominio `*.ts.net`), por
ejemplo `https://basaltodebian.<tu-tailnet>.ts.net/`; solo se llega desde la red local o Tailscale.

### Compilar la app en el servidor

- **Con `/update`** (Telegram): después del pull y antes de reiniciar PM2, si cambió algo dentro de `app/` desde el commit anterior (o si falta `app/build/web`), ejecuta
  `flutter pub get` y `flutter build web --release` dentro de `app/`, con el `PATH` de `/home/basalto/flutter/bin` (se puede cambiar con `APP_FLUTTER_BIN`). Compila en una carpeta
  temporal (`app/build/web.tmp`) y **solo si termina bien** reemplaza `app/build/web`, así una compilación fallida nunca deja la app rota. Timeout de 10 minutos. Si falla, `/update`
  avisa el paso y la causa y deja la versión anterior; si Flutter no está instalado, salta la compilación y lo informa, sin fallar el update.
- **A mano**, desde Telegram con `/mantenimiento`: **Compilar app** (fuerza la compilación, con confirmación) y **Versión de Flutter** (muestra `flutter --version`).
- Para compilar sin Telegram, en el servidor: `cd app && flutter build web --release` (sin `--dart-define`: en web usa el mismo origen).

La API sirve `app/build/web` en `/` con fallback a `index.html` para las rutas de la app, sin caché para `index.html`, `flutter_service_worker.js` y `manifest.json` (ver `../docs/API.md`).

## Desarrollo

```bash
cd app
flutter pub get
flutter run -d chrome --dart-define=API_BASE=http://192.168.0.10:3010
```

Para entrar: **Enviar código a Telegram**, escribe los 6 dígitos que te llegan al bot (se envían solos al completarlos). Las sesiones abiertas se ven y se
cierran desde Telegram con `/sesiones`.

Si la app corre en el navegador desde `http://localhost`, agrega ese origen a `APP_ORIGENES` en el servidor (por ejemplo `http://localhost:8080`; con
`flutter run -d chrome` puedes fijar el puerto con `--web-port=8080`). Un navegador **no** deja que una página `https://` llame a una API `http://` (contenido
mixto): para producción web, sirve la app por `http://` en la red local/Tailscale o pon la API detrás de https.

## Compilar

```bash
# Web (PWA) para producción
flutter build web --release --dart-define=API_BASE=http://192.168.0.10:3010
# Queda en app/build/web: se sirve con cualquier servidor estático (por ejemplo: python3 -m http.server 8080 -d build/web)

# Las otras plataformas (el mismo código)
flutter build apk --release --dart-define=API_BASE=http://192.168.0.10:3010
flutter build macos --release --dart-define=API_BASE=http://192.168.0.10:3010
flutter build windows --release --dart-define=API_BASE=http://192.168.0.10:3010
```

La PWA usa el service worker por defecto de Flutter y su manifest (`web/manifest.json`, nombre «Finanzas»); los iconos de `web/icons/` son placeholders simples
(una «F» blanca sobre verde) y se pueden cambiar por unos definitivos. En el navegador, «Instalar app» la deja como aplicación.

Notas de plataforma (ya configuradas): Android declara el permiso de Internet y permite HTTP sin TLS (la API se usa por red local o Tailscale); macOS tiene el
permiso de red de salida y permite HTTP sin TLS.

## Estructura

```
lib/
  main.dart, router.dart, tema.dart, config.dart, formato.dart
  api/       cliente HTTP (interceptor con refresco de token), errores { paso, causa }, modelos y repositorio
  estado/    proveedores de Riverpod (sesión, mes, movimientos con paginación, cuotas, deudas)
  pantallas/ login, resumen, movimientos (+ formulario), cuotas, deudas, cuentas y tarjetas, ajustes (+ borrado total) y «no configurada»
  ui/        shell responsive y widgets comunes
```

## Dudas y límites actuales de la API

Lo que a la app le falta del backend (no se implementó aquí):

- **No se puede deshacer una eliminación desde la API** (el historial existe, pero el deshacer solo se hace desde Telegram); por eso la app avisa antes de borrar.
- **No hay endpoints para crear cuotas fijas, renombrar o agrupar pagos por partes ni cerrar un abono libre** (sí para crear un abono libre y registrar abonos): el resto sigue siendo de Telegram.
- **La API no lista los pagos de cada compra en cuotas**, así que no se puede mostrar su detalle.
