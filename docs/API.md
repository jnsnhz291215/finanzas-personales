# API REST `/api/v1`

API JSON para la app (Flutter). Usa las mismas funciones de dominio que el bot de Telegram, que sigue funcionando igual. Nada de esto pasa por Gemini.

## Cómo se enciende

Es un servidor Express aparte de la web antigua y **está apagado por defecto**. Variables (ver `.env.example`):

| Variable | Para qué |
|---|---|
| `API_HABILITADA=true` | Enciende la API. Sin ella no hay puerto ni Express. |
| `API_HOST` / `API_PORT` | Dónde escucha (por defecto `127.0.0.1:3010`). Para usarla desde otro equipo, `0.0.0.0` o la IP del equipo. |
| `APP_JWT_SECRET` | Secreto de firma de los tokens (mínimo 32 caracteres). **Sin él, toda la API responde 503** y el bot sigue funcionando. |
| `APP_ORIGENES` | Orígenes de navegador permitidos por CORS (coma). Vacío = ninguno. |
| `APP_REDES_PERMITIDAS` | Redes (CIDR, coma) desde las que se acepta. Por defecto `192.168.0.0/24`, `100.64.0.0/10` (Tailscale), localhost y el IPv6 de Tailscale. |

## La app web, bajo el mismo origen

El mismo servidor sirve la app Flutter ya compilada (`app/build/web`) en `/`, junto a la API: la app web usa su propio origen como `API_BASE`, así que no necesita CORS.
En producción llega por Tailscale (`tailscale serve` publica el puerto de la API con HTTPS en un dominio `*.ts.net`), por ejemplo
`https://basaltodebian.<tu-tailnet>.ts.net/`. Reglas:

- Los archivos estáticos pasan por **la misma restricción de red** que `/api/v1` (red local, Tailscale o localhost, y nunca `cf-connecting-ip`). Ojo: `tailscale serve`
  llega al servidor desde `127.0.0.1`, que es una red permitida; por eso importa que ningún proxy público (como el túnel de Cloudflare) apunte a este puerto: aunque lo
  hiciera, el header `cf-connecting-ip` lo rechaza.
- Las rutas de la app (`/movimientos`, `/cuotas`...) caen en `index.html`; `/api/` nunca. Un archivo con extensión que no existe responde 404.
- Caché: `index.html`, `flutter_service_worker.js` y `manifest.json` (y `flutter_bootstrap.js`, `version.json`) nunca se guardan; un archivo con hash en el nombre se guarda
  un año; el resto se revalida con ETag.
- Si `app/build/web` no existe, `/` responde una página que dice «La app aún no está compilada, usa /update» (HTTP 503) y la API sigue funcionando.
- La compilación la hace el servidor: ver «Compilar la app en el servidor» en `app/README.md`.

## Seguridad

- **Red.** Todo `/api/v1` solo acepta conexiones cuya IP de socket esté en `APP_REDES_PERMITIDAS` (no se confía en `X-Forwarded-For`). Cualquier request con el header `cf-connecting-ip` (el túnel de Cloudflare) se rechaza siempre. Los rechazos quedan en el log (IP enmascarada, sin datos sensibles):

  ```http
  HTTP/1.1 403
  { "error": { "paso": "red", "causa": "Solo accesible desde la red local o Tailscale" } }
  ```

- **Token.** Todas las rutas excepto `/auth/*` y `/salud` exigen `Authorization: Bearer <access_token>`. El access token dura 15 minutos y vale mientras su sesión siga abierta (cerrarla con `/sesiones` en Telegram lo corta de inmediato).
- **Límite.** `/auth/solicitar-codigo` y `/auth/verificar`: 5 intentos cada 15 minutos por IP (después, `429` con `Retry-After`).
- **Datos sensibles.** Las tarjetas salen solo con sus últimos 4 dígitos (`ultimos4`); los RUT salen como `12.***.***-9`; los números largos de las descripciones, como `****8263`.

## Errores

Siempre JSON con la forma `{ "error": { "paso", "causa" } }`: `paso` dice qué se estaba haciendo y `causa` por qué falló, en español.

```json
{ "error": { "paso": "movimientos", "causa": "monto debe ser un número mayor que 0" } }
```

Estados: `400` solicitud inválida · `401` falta o venció el token / la sesión · `403` red no permitida · `404` no existe · `409` conflicto (por ejemplo, un abono repetido) · `429` demasiados intentos · `503` API sin configurar o Telegram no disponible · `500` error interno (con su causa).

## Login sin contraseña

Se pide un código, llega **solo al chat de Telegram autorizado**, y se canjea por tokens.

### `POST /api/v1/auth/solicitar-codigo`

Genera un código de 6 dígitos (válido 5 minutos, de un solo uso) y lo manda por el bot.

```bash
curl -X POST http://192.168.0.10:3010/api/v1/auth/solicitar-codigo
```
```json
{ "ok": true, "expira_en_seg": 300, "mensaje": "Te mandé un código de 6 dígitos por Telegram" }
```

### `POST /api/v1/auth/verificar`

```bash
curl -X POST http://192.168.0.10:3010/api/v1/auth/verificar \
  -H 'Content-Type: application/json' -d '{ "codigo": "123456", "dispositivo": "iPhone de Juan" }'
```
```json
{
  "access_token": "eyJhbGciOiJIUzI1NiIs...",
  "refresh_token": "u3Qk...",
  "token_type": "Bearer",
  "expira_en_seg": 900,
  "refresh_expira_en_seg": 2592000,
  "sesion_id": 1
}
```

El refresh token (30 días) se guarda **hasheado** en la tabla `sesiones_app`; el servidor nunca lo conserva en claro. Un código incorrecto da `401 { "paso": "codigo", ... }`; tras 5 intentos fallidos con el mismo código, se anula.

### `POST /api/v1/auth/refrescar`

Cambia el refresh token por un access token nuevo **y un refresh token nuevo** (el anterior deja de servir).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/auth/refrescar \
  -H 'Content-Type: application/json' -d '{ "refresh_token": "u3Qk..." }'
```
```json
{ "access_token": "eyJ...", "refresh_token": "nuevo...", "token_type": "Bearer", "expira_en_seg": 900, "refresh_expira_en_seg": 2592000 }
```

### `POST /api/v1/auth/salir`

Cierra la sesión, con el access token (`Authorization`) o con `{ "refresh_token": "..." }`.

```json
{ "ok": true, "mensaje": "Sesión cerrada" }
```

Desde Telegram, `/sesiones` lista las sesiones abiertas (dispositivo, IP, último uso) y permite cerrarlas.

## Lectura

### `GET /api/v1/salud`

Sin token. Sirve para comprobar que la API responde.

```json
{ "ok": true, "version": "v1" }
```

### `GET /api/v1/resumen?mes=AAAA-MM`

Mes actual si no se indica `mes`. Ingresos y gastos no incluyen pagos de tarjeta ni transferencias propias.

```bash
curl -H "Authorization: Bearer $TOKEN" "http://192.168.0.10:3010/api/v1/resumen?mes=2026-11"
```
```json
{
  "mes": "2026-11",
  "ingresos": 0,
  "gastos": 12500,
  "saldo": -12500,
  "gastos_por_categoria": [{ "categoria": "Sin categoría", "total": 12500 }],
  "tarjetas": [{ "id": 1, "nombre": "Visa Valeska", "ultimos4": "8263", "usado": 12500, "cupo": null, "disponible": null, "porcentaje": null }],
  "plan": null
}
```

`plan` es el resumen del plan de ahorro del mes (el mismo del bot), o `null` si no está configurado.

Con una cuenta principal marcada, `ingresos` y `saldo` cuentan lo que entró en ella y en sus tarjetas de **débito** vinculadas (no en las de crédito).

`deudas` trae, como dos datos separados, `debes` (la suma de los saldos de los pagos por partes —cuotas fijas, abonos libres y préstamos que debes—) y `te_deben` (lo que otros te deben): `"deudas": { "debes": 760000, "te_deben": 100000 }`.

Con cuenta principal, `ingresos` y el `saldo` (ingresos menos gastos) cuentan solo lo que entra en ella. `otros_abonos` es lo que entró en el resto y `cuenta_principal` es `{ "id", "nombre" }`. Sin principal, el cálculo es el de siempre y `aviso_principal` dice «Marca tu cuenta principal para calcular tu saldo». Los traspasos no cuentan como ingreso. `ahorro` es `{ "saldo", "variacion", "rendimiento", "sin_datos" }`: si todavía no hay ancla, `sin_datos` es true y `saldo` es null (no es un cero). `plan.ahorroReal` y `plan.variacionAhorro` usan ese saldo.

### `GET /api/v1/movimientos`

Paginado y con filtros: `desde`, `hasta` (AAAA-MM-DD), `categoria_id` (o `ninguna`), `cuenta_id`, `tipo` (`cargo`|`abono`), `tipo_movimiento`, `q` (texto en la descripción), `pagina` (desde 1) y `por_pagina` (máx. 100, por defecto 25).

```bash
curl -H "Authorization: Bearer $TOKEN" "http://192.168.0.10:3010/api/v1/movimientos?desde=2026-11-01&hasta=2026-11-30&por_pagina=5"
```
```json
{
  "pagina": 1, "por_pagina": 5, "total": 1, "paginas": 1,
  "movimientos": [{
    "id": 1, "fecha": "2026-11-05", "descripcion": "Compra a 12.***.***-9 con tarjeta ****8263", "monto": 12500,
    "tipo": "cargo", "tipo_movimiento": "compra", "categoria": null,
    "cuenta": { "id": 1, "nombre": "Visa Valeska", "tipo": "tarjeta_credito", "banco": "Banco de Chile", "titular": "Valeska Sanhueza", "ultimos4": "8263" },
    "cuenta_destino": null, "es_prestamo": false, "persona_prestamo": null, "compra_cuota_id": null, "numero_cuota": null, "tiene_comprobante": false,
    "traspaso_id": null, "estado_calce": null, "ahorro": null
  }]
}
```

### `GET /api/v1/movimientos/:id`

Un movimiento, con la misma forma: `{ "movimiento": { ... } }`. `404` si no existe.

### `GET /api/v1/cuotas`

**Pagos por partes**: todo lo que pagas en partes, con un campo `modalidad`:

- `cuota_fija`: compras en cuotas (con tarjeta o con alguien; activas y terminadas), con el **nombre mostrado** (`nombre`), el nombre real (`nombre_real`, el que empareja con las cartolas), sus grupos y totales por titular. `pagado` = el mayor entre los pagos vinculados y cuotas pagadas × cuota.
- `abono_libre`: lo que le debes a una persona y pagas con abonos de cualquier monto (por ejemplo «le debo 300 mil a mi mamá»; antes estaba en `/deudas`).

Lo que otros te deben (préstamos) **no** está aquí: sigue en `GET /deudas`. Los préstamos que debes (saldo a favor de otra persona) salen en `prestamos_que_debes`, solo de lectura.

```json
{
  "compras": [{
    "id": 1, "modalidad": "cuota_fija", "nombre": "Mac", "nombre_real": "Apple", "nombre_mostrar": "Mac", "acreedor": "Valeska",
    "monto_cuota": 202332, "total_cuotas": 12, "cuotas_pagadas": 7, "cuotas_restantes": 5,
    "pagado": 1416324, "se_debe": 1011660, "terminada": false, "grupo_id": 5, "fecha_inicio": null, "dia_pago": null
  }],
  "grupos": [{ "id": 5, "nombre": "Mac", "acreedor": "Valeska", "cuota_mensual": 224081, "pagado": 1568567, "se_debe": 1120405, "compras": [1, 2],
               "miembros": [{ "id": 1, "modalidad": "cuota_fija" }, { "id": 2, "modalidad": "cuota_fija" }] }],
  "titulares": [{ "titular": "Valeska", "pagado": 1568567, "se_debe": 1120405 }],
  "total": { "pagado": 1568567, "se_debe": 1120405 },
  "abonos_libres": [{
    "id": 1, "modalidad": "abono_libre", "nombre": "Préstamo del auto", "nombre_real": "Mamá", "nombre_mostrar": "Préstamo del auto", "acreedor": "Mamá",
    "total": 300000, "pagado": 80000, "saldo": 220000, "terminada": false,
    "progreso": { "tipo": "monto", "actual": 80000, "total": 300000, "porcentaje": 27 }, "proximo_pago": null, "grupo_id": null, "fecha_inicio": "2026-11-01", "ultimo_pago": "2026-11-20"
  }],
  "pagos": [ "las dos modalidades con la misma forma: primero las cuota_fija y después las abono_libre" ],
  "prestamos_que_debes": [{ "persona": "Ana", "saldo": 30000 }],
  "total_general": { "pagado": 1648567, "se_debe": 1370405 }
}
```

- `compras` y `total` son lo de siempre (solo cuotas fijas, ahora con `modalidad`); `abonos_libres`, `pagos`, `prestamos_que_debes` y `total_general` son nuevos.
- **Estado de cada cuota** (`cuotas_detalle`, y `de_cartola`/`cuenta_id` en cada compra): las compras que salen de una cartola de tarjeta de crédito traen una fila por cuota, `{ numero, estado, fecha_cargo, vencimiento, pago, anterior }`. `estado`: `pagada` (su cartola ya tiene el pago del total: `pago` = `{ fecha, movimiento_id, origen: "auto" | "manual" }`; las cuotas anteriores a la primera cartola cargada también, con `anterior: true`), `facturada_sin_vencer` (su cartola todavía no vence: no se da por pagada), `facturada_impaga` (su cartola ya venció y no hay pago registrado), `futura` o `sin_cartola` (está entre dos cuotas que sí aparecen, pero ninguna cartola cargada la trae). En una compra con el contador a mano solo hay `pagada` y `futura`. **`cuotas_pagadas` de una compra de cartola** (el contador x/N, la barra, `pagado` y `se_debe` salen de él, de una sola función) **= la cuota x/y más alta que traen las cartolas de esa compra** o, si fuera mayor, las cuotas con su pago encontrado. Si no coinciden se usa el x de la cartola y `nota_contador` lo explica («La cartola trae hasta la cuota 7/12, pero los pagos encontrados cubren 0: se usa la de la cartola»). Cada cuota conserva su estado en `cuotas_detalle`. El nombre (`nombre`) es la glosa limpia («Apple.com/cl»: sin «tasa int», porcentajes ni «cuota x/y»); la glosa original queda en `compras_cuotas.glosa_original` y la que calza con las cartolas en `alias_cartola`. «Corregir datos de cartolas» recalcula el contador y el nombre de las compras ya existentes.
- **Forma común** de cada elemento de `pagos`: `id`, `modalidad`, `nombre`, `nombre_real`, `nombre_mostrar`, `acreedor`, `total`, `pagado`, `saldo`, `terminada`, `progreso` (`{ tipo: "cuotas", actual: 7, total: 12, porcentaje }` o `{ tipo: "monto", ... }`), `proximo_pago` (`{ numero, monto, fecha }` en una cuota fija con cuotas por pagar; `null` en un abono libre), `grupo_id`, `fecha_inicio` y `ultimo_pago`. En una cuota fija `total` = `pagado` + `saldo`.
- **Nombre mostrado y grupos** valen para las dos modalidades: en un abono libre `nombre_mostrar` es el nombre que le pusiste a la deuda. Los grupos (`grupos_cuotas`) pueden incluir abonos libres: `miembros` trae `{ id, modalidad }` de cada uno (los ids de cuota fija y de abono libre son independientes, por eso va la modalidad).

### `POST /api/v1/cuotas`

Crea un pago por partes con abonos libres: `acreedor` (a quién le debes) y `total` obligatorios; `nombre` opcional. Responde `201` con `{ "pago": {...} }` (la forma común de arriba). Las cuotas fijas siguen creándose desde Telegram.

```bash
curl -X POST http://192.168.0.10:3010/api/v1/cuotas -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "acreedor": "mi mamá", "total": 300000, "nombre": "Préstamo del auto" }'
```

### `GET /api/v1/cuotas/:id/abonos`

Los abonos de un abono libre (`:id` es el de `abonos_libres`):

```json
{
  "deuda": { "tipo": "deuda_libre", "id": 1, "persona": "Mamá", "monto_total": 300000, "abonado": 50000, "pendiente": 250000 },
  "pago": { "id": 1, "modalidad": "abono_libre", "nombre": "Mamá", "total": 300000, "pagado": 50000, "saldo": 250000 },
  "abonos": [{ "id": 1, "monto": 50000, "fecha": "2026-11-20", "movimiento_id": 14, "con_comprobante": true }]
}
```

### `POST /api/v1/cuotas/:id/abonos`

Registra un abono a un abono libre. **La transferencia es el gasto** (un movimiento normal) y el abono solo la vincula al pago: sin `crear_transferencia` nunca crea un movimiento, así que no se cuenta doble en `/plan` ni en los gastos. Campos: `monto` (obligatorio), `fecha` (AAAA-MM-DD, hoy por defecto) y una de estas dos opciones: `movimiento_id` (liga una transferencia ya registrada) o `crear_transferencia: true` con `cuenta_id` (crea el gasto con la misma función del bot y lo liga, todo en una transacción). Responde `201` con `{ abono, deuda, pago }` (y `movimiento` si creó la transferencia).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/cuotas/1/abonos -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "monto": 50000, "crear_transferencia": true, "cuenta_id": 1 }'
```

Errores típicos: `404` si el pago, la cuenta o la transferencia no existen, `409` si está cerrado o esa transferencia ya está abonada, `400` si falta `cuenta_id` con `crear_transferencia`.

### `GET /api/v1/deudas`

**Solo lo que te deben** (préstamos que hiciste). Lo que tú debes (cuotas, abonos libres y préstamos que debes) está en `GET /cuotas`. Los campos `debes` y `total_debes` que traía esta respuesta ya no existen.

```json
{
  "te_deben": [{ "tipo": "prestamo", "persona": "Pedro", "saldo": 20000, "prestado": 50000, "pagado": 30000 }],
  "total_te_deben": 20000
}
```

### `GET /api/v1/deudas/:id/abonos` (obsoleto)

**Obsoleto**: usa `GET /cuotas/:id/abonos`. Se mantiene como alias por compatibilidad y responde lo mismo (el `:id` es el del abono libre). Lo mismo vale para `POST /deudas/:id/abonos`, que ahora es un alias de `POST /cuotas/:id/abonos`.

### `GET /api/v1/cuentas`

Las cuentas y tarjetas activas, de dos formas a la vez: `cuentas` (la lista plana, para selectores) y `agrupado` (por origen, cada tarjeta bajo su cuenta). Ver [Cuentas y tarjetas](#cuentas-y-tarjetas) para el modelo. `?incluir_inactivas=1` suma las desactivadas.

```bash
curl -H "Authorization: Bearer $TOKEN" http://192.168.0.10:3010/api/v1/cuentas
```
```json
{
  "cuentas": [
    { "id": 2, "nombre": "Cuenta RUT", "nombre_real": "Cuenta RUT", "nombre_mostrar": null, "tipo": "cuenta_vista", "clase": "cuenta", "banco": "Banco de Chile", "titular": null,
      "ultimos4": "4321", "origen": "manual", "activa": true, "predeterminada": false, "cuenta_vinculada_id": null, "movimientos": 12 },
    { "id": 1, "nombre": "Crédito Valeska ****8263", "nombre_real": "Crédito Valeska ****8263", "nombre_mostrar": null, "tipo": "tarjeta_credito", "clase": "tarjeta",
      "banco": "Banco de Chile", "titular": "Valeska", "ultimos4": "8263", "origen": "automatico", "activa": true, "predeterminada": false, "cuenta_vinculada_id": null,
      "movimientos": 31, "cuenta_vinculada": null, "vinculo_sugerido": null }
  ],
  "agrupado": {
    "manual": { "cuentas": [{ "id": 2, "nombre": "Cuenta RUT", "tarjetas": [] }], "sin_cuenta": [] },
    "automatico": { "cuentas": [], "sin_cuenta": [{ "id": 1, "nombre": "Crédito Valeska ****8263" }] }
  }
}
```

(Los ejemplos abrevian los campos repetidos de cada elemento.) `predeterminada` es la cuenta que se usa por defecto al registrar un gasto.

### `GET /api/v1/categorias`

```json
{ "categorias": [{ "id": 3, "nombre": "Comida" }, { "id": 4, "nombre": "Cuentas y Servicios" }] }
```

## Gastos fijos

Lo que pagas todos los meses (arriendo, Netflix, internet...), con su estado de cada mes. Usa la tabla `gastos_fijos` de siempre (la del plan de ahorro y de `/fijo` en Telegram), con tres columnas nuevas: `frecuencia` (`mensual` por defecto, o `bimestral`, `trimestral`, `semestral`, `anual`), `mes_inicio` (desde qué mes cuenta uno no mensual) y `monto_aproximado`. La **glosa de calce** es `palabras_clave` (en la API, `glosa`; si falta se usa el nombre). **Los pagos por partes no son gastos fijos**: no se mezclan, aunque se cobren todos los meses.

### `GET /api/v1/gastos-fijos?mes=AAAA-MM`

```json
{ "mes": "2026-11",
  "gastos": [{ "id": 3, "nombre": "Netflix", "monto": 9990, "monto_aproximado": true, "categoria_id": null, "categoria": null, "cuenta_id": 4, "cuenta": "Credito chile",
               "dia_pago": 5, "frecuencia": "mensual", "mes_inicio": null, "glosa": "netflix", "destinatario": null, "activo": true, "aplica": true,
               "estado": "cobrado", "fecha_esperada": "2026-11-05", "atrasado": false, "movimiento_id": 812, "fecha_cobro": "2026-11-05", "monto_cobrado": 9990, "cobro_distinto": null }],
  "totales": { "total": 359990, "cobrado": 9990, "pendiente": 350000, "cantidad": 2, "cobrados": 1, "pendientes": 1, "atrasados": 0 } }
```

- `estado`: `cobrado` (hay un cargo del mes con su glosa y un monto parecido —±10 % si es aproximado, ±2 % si no—, o uno marcado como su pago), `pendiente` (con `fecha_esperada` y `atrasado` si ya pasó), `pausado` o `no_aplica` (un gasto bimestral, trimestral... que no toca ese mes). `cobro_distinto` avisa de un cargo con la glosa pero con otro monto, que no se da por cobrado.
- `totales.total` = lo cobrado de verdad + lo pendiente; no cuenta lo pausado ni lo que no toca.

### `POST /api/v1/gastos-fijos`, `PATCH /api/v1/gastos-fijos/:id`, `DELETE /api/v1/gastos-fijos/:id`

Campos: `nombre` y `monto` (obligatorios al crear), `monto_aproximado`, `categoria_id`, `cuenta_id`, `dia_pago` (1 a 31), `frecuencia`, `mes_inicio` (1 a 12), `glosa`, `destinatario` (la persona a quien se le paga o se le transfiere, por ejemplo mamá) y `dato_clave` (el «dato clave a buscar», por ejemplo «Vivian»). `PATCH` cambia solo lo que mandes; `activo: false` lo **pausa** (deja de contar en el plan) y `activo: true` lo reactiva. `DELETE` lo **elimina** (los movimientos no se tocan). `POST` y `PATCH` responden `{ gasto }` con su estado del mes. `/api/plan-ahorro` y `/api/gastos-fijos` (las rutas antiguas) siguen igual.

### Persona y dato clave

- **Dato clave a buscar** (`dato_clave`, también en las compras en cuotas): texto opcional. Si tiene valor, al calzar pagos se buscan **primero** los movimientos cuya glosa o destinatario lo contenga (sin importar mayúsculas ni tildes) y solo después se usan las reglas de siempre (glosa y monto). Vacío, todo funciona como antes. En una compra en cuotas se edita con `PATCH /cuotas/:id` `{ "dato_clave": "Vivian" }` (vacío o `null` lo quita) y se ve en cada compra de `GET /cuotas`.
- **Persona** (`destinatario`): se usa para buscar el pago en las cartolas de la cuenta. Una transferencia a esa persona con un monto parecido (±10 %) da el gasto por cobrado. Si hay una transferencia a esa persona en el mes pero el monto **no** coincide (a veces va sumada con otras cosas), no se marca sola: queda la pregunta «Transferencia a Mamá por $24.000 en noviembre. ¿Incluye Telefonía ($9.990)?» (`motivo_codigo: "pago_fijo_persona"`) con **Sí**, **No** y **Sí, junto con otra cosa**, en `/pendientes` y en «Revisar en espera». Con Sí el gasto fijo de ese mes queda pagado con esa transferencia (entera); con «junto con otra cosa» (`accion: "aceptar_junto"` en `POST /cargas/en-espera/accion`) queda pagado por el monto del gasto y el resto de la transferencia sigue como gasto libre. Con No no se vuelve a preguntar por esa transferencia. Las preguntas se generan al terminar una carga, al importar una cartola y en Sincronizar (modo aplicar).

### Plan y resumen

- **Plan**: «Disponible para gastar» descuenta lo ya cobrado de los gastos fijos del mes más lo pendiente (las cuotas siguen contando como antes). `plan.fijos` trae además `cobrado` y `pendiente`.
- **Resumen**: `GET /resumen` trae `gastos_fijos` con los mismos totales del mes, para la tarjeta «Gastos fijos».

### Detección

Al terminar una carga o importar una cartola, si una glosa se repite en **3 o más meses seguidos** con un monto parecido (±10 %) y todavía no es un gasto fijo, queda una pregunta en espera (`motivo_codigo: "propuesta_fijo"`): «Netflix aparece todos los meses por ~$9.990, ¿lo marco como gasto fijo?». Aparece en `/pendientes` y en «Revisar en espera» (nunca entra en «Sí, todos»). **Sincronizar** en modo `aplicar` corre la misma detección sobre todo el historial y deja las preguntas nuevas (sin repetir las que ya están pendientes); en modo `revisar` solo salen en el informe, con la cantidad (`tipo: "gasto_fijo"`). Aceptar crea el gasto fijo (mensual, aproximado, con ese día); descartar guarda la glosa en `fijos_descartados` y no se vuelve a proponer. Las compras en cuotas (`x/y`) y Mercado Crédito nunca se proponen.

### Telegram

`/fijos` lista los gastos con su estado del mes y los totales; `/fijo arriendo 350 mil el 5` o la frase «fijo netflix 9990 día 5» agrega uno (con «dato Vivian» al final se le pone el dato clave; «lo pago a Mamá» fija la persona). Cada gasto se edita con «Editar» (monto, día, palabras clave, nombre, dato clave y a quién se le paga). En `/cuotas`, el botón «Dato clave» de cada compra fija su dato clave.

## Escritura básica

### `POST /api/v1/movimientos`

Crea un movimiento con los mismos pasos que el bot al pulsar Guardar. Campos: `cuenta_id` y `monto` (obligatorios), `descripcion` (obligatoria), `fecha` (AAAA-MM-DD; hoy en Chile por defecto), `tipo` (`cargo`|`abono`), `tipo_movimiento`, `categoria_id` (si falta, se aplican las reglas de autocategorización de siempre) y `cuenta_destino_id` (obligatoria en `pago_tarjeta` y `transferencia_propia`).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/movimientos -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "cuenta_id": 1, "descripcion": "Almuerzo", "monto": 5500, "fecha": "2026-11-26" }'
```
```json
{ "movimiento": { "id": 2, "fecha": "2026-11-26", "descripcion": "Almuerzo", "monto": 5500, "tipo": "cargo", "tipo_movimiento": "compra", "categoria": { "id": 3, "nombre": "Comida" }, "cuenta": { "id": 1, "nombre": "Visa Valeska", "ultimos4": "8263" } } }
```

Un depósito o retiro de ahorro trae `ahorro: { "tipo": "deposito" | "retiro" }`. Un traspaso ligado trae el mismo `traspaso_id` en los dos movimientos y `estado_calce: "ligado"`. `DELETE /movimientos/:id/traspaso` los desliga: no vuelven a proponerse como par, el cargo queda como compra y el abono como ingreso.

### `DELETE /api/v1/movimientos/:id`

Elimina el movimiento con el mismo efecto que en el bot: si era el pago de una cuota, el contador retrocede, el comprobante va a la papelera y queda un registro en el historial (`historial_id`).

```json
{ "ok": true, "eliminado": 2, "historial_id": 7 }
```

### `POST /api/v1/deudas/:id/abonos` (obsoleto)

**Obsoleto**: usa `POST /cuotas/:id/abonos` (misma lógica y mismos campos; este es solo un alias por compatibilidad). Registra un abono a una deuda con abonos libres. **La transferencia es el gasto** (un movimiento normal) y el abono solo la vincula a la deuda: este endpoint nunca crea un movimiento, así que no se cuenta doble en `/plan` ni en los gastos. Para ligarlo a la transferencia, crea primero el movimiento (`POST /movimientos`) y pasa su id en `movimiento_id`; sin él, el abono queda «sin transferencia ligada». Campos: `monto` (obligatorio), `fecha` y `movimiento_id` (opcionales).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/deudas/1/abonos -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "monto": 50000, "fecha": "2026-11-20", "movimiento_id": 14 }'
```
```json
{
  "abono": { "id": 1, "monto": 50000, "fecha": "2026-11-20", "movimiento_id": 14 },
  "deuda": { "tipo": "deuda_libre", "id": 1, "persona": "Mamá", "monto_total": 300000, "abonado": 50000, "pendiente": 250000, "ultimo_abono": "2026-11-20", "activa": true }
}
```

**Con la transferencia incluida.** Con `"crear_transferencia": true` (y `cuenta_id`, más `fecha` si no es hoy) la API crea ella misma el movimiento de gasto
—una transferencia a un tercero, con la misma función de alta del bot y las reglas de categoría— y lo liga al abono con `movimiento_id`, **todo en una transacción**: o se
guardan los dos o no se guarda ninguno. No se puede combinar con `movimiento_id`.

```bash
curl -X POST http://192.168.0.10:3010/api/v1/deudas/1/abonos -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "monto": 50000, "fecha": "2026-11-20", "crear_transferencia": true, "cuenta_id": 1 }'
```
```json
{
  "abono": { "id": 1, "monto": 50000, "fecha": "2026-11-20", "movimiento_id": 14 },
  "movimiento": { "id": 14, "fecha": "2026-11-20", "descripcion": "Transferencia a Mamá (abono a deuda)", "monto": 50000, "tipo": "cargo", "tipo_movimiento": "transferencia_terceros", "cuenta": { "id": 1, "nombre": "Visa Valeska", "ultimos4": "8263" } },
  "deuda": { "tipo": "deuda_libre", "id": 1, "persona": "Mamá", "monto_total": 300000, "abonado": 50000, "pendiente": 250000, "activa": true }
}
```

Errores típicos: `404` si la deuda, la cuenta o la transferencia no existen, `409` si la deuda está cerrada o esa transferencia ya está abonada, `400` si falta `cuenta_id` con `crear_transferencia`.

## Respaldos de ingresos

Liquidaciones de sueldo, comprobantes de abono y capturas de la app del banco, con lo que se pudo leer de cada uno y, si existe, el ingreso (movimiento) al que corresponden. Siempre queda visible el último sueldo y el último abono.

- **Lectura local, sin Gemini**: el texto del PDF o el OCR local (`tesseract.js` con el idioma español, ya incluido en `node_modules`: no hay que instalar nada en el servidor) sacan tipo, fecha, monto líquido, emisor (empleador) y período. Lo que no sale seguro queda vacío para completarlo a mano; si el OCR no puede leer una imagen, igual se guarda y se piden los datos.
- **Privacidad**: el RUT se guarda enmascarado (`12.***.***-9`) y de cualquier cuenta solo los últimos 4 dígitos. El texto leído nunca se guarda ni se registra.
- **Archivos**: en `Storage/respaldos_ingreso/AAAA/MM/` (por la fecha del respaldo). El hash del archivo evita guardar el mismo dos veces (`409`). Hasta 15 MB; `.pdf`, `.jpg`, `.jpeg`, `.png`.
- **Vínculo con un ingreso**: se propone el ingreso existente con el mismo monto y fecha a ±3 días (`ingresos_cercanos`); también se puede **crear** el ingreso con la misma función de dominio del bot. **Nunca se liga ni se crea solo.** Cuando después llega la cartola de ese mes, un respaldo sin ingreso se liga al abono que calce (mismo monto, ±3 días) sin duplicar nada.
- **Capturas**: una imagen solo vale como respaldo si la fecha del abono es del mes actual (America/Santiago). Si es de un mes cerrado la API responde `422` «Este abono es de [mes]. Para meses cerrados el respaldo es la cartola»; se puede guardar igual **ligada** al movimiento que vino en la cartola (`ligar_movimiento_id`). Al subir una captura la respuesta trae `aviso`: «Sube la captura antes de fin de mes.».
- **Borrado total**: el borrado total también borra estos respaldos y los incluye en su respaldo previo.

### `POST /api/v1/respaldos-ingreso/leer`

`multipart/form-data` con `archivo`. Lee el archivo y **no guarda nada**: devuelve lo detectado, los ingresos que calzan y, si es una captura de un mes cerrado, `rechazo`. Lo usa la app para mostrar el formulario con lo detectado.

```json
{ "detectado": { "tipo": "sueldo", "fecha": "2026-11-28", "monto": 1200000, "emisor": "Empresa Ejemplo SpA", "periodo": "2026-11", "rut": "76.***.***-7", "ultimos4_cuenta": "6789", "fuente": "pdf" },
  "ingresos_cercanos": [{ "id": 31, "fecha": "2026-11-27", "monto": 1200000, "descripcion": "ABONO SUELDO", "cuenta_id": 1 }],
  "rechazo": null, "aviso": null }
```

### `POST /api/v1/respaldos-ingreso`

`multipart/form-data` con `archivo` y los datos (todos opcionales: lo que falte se completa con lo detectado, pero `tipo`, `fecha` y `monto` tienen que quedar definidos): `tipo` (`sueldo`|`abono`|`otro`), `fecha` (AAAA-MM-DD), `monto`, `emisor`, `periodo` (AAAA-MM), `descripcion`, `cuenta_id`; y para el ingreso, `ligar_movimiento_id` (liga a uno existente) o `crear_ingreso=true` con `cuenta_id` (lo crea).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/respaldos-ingreso -H "Authorization: Bearer $TOKEN" \
  -F "archivo=@liquidacion-noviembre.pdf" -F "tipo=sueldo" -F "monto=1200000" -F "ligar_movimiento_id=31"
```

Responde `201` con `{ "respaldo": {...}, "aviso": null }`. Errores: `400` datos que faltan o inválidos, `409` archivo repetido (o ingreso que ya tiene respaldo), `413` pasa de 15 MB, `422` captura de un mes cerrado.

### `GET /api/v1/respaldos-ingreso`

Filtros `?tipo=sueldo` y `?anio=2026`. Del más reciente al más antiguo: `{ "respaldos": [{ "id", "tipo", "fecha", "monto", "emisor", "periodo", "descripcion", "cuenta_id", "movimiento_id", "nombre", "mime", "es_imagen", "rut", "ultimos4_cuenta", "origen", "creado", "archivo_url" }] }`.

### `GET /api/v1/respaldos-ingreso/:id`

`{ "respaldo": {...}, "ingresos_cercanos": [...] }` (los ingresos que podrían ligarse, si todavía no tiene uno).

### `PATCH /api/v1/respaldos-ingreso/:id`

Cambia `tipo`, `fecha`, `monto`, `emisor`, `periodo`, `descripcion`, `cuenta_id` y `movimiento_id` (`null` lo desliga). `POST /respaldos-ingreso/:id/ligar` con `{ "movimiento_id": 31 }` o `{ "crear_ingreso": true, "cuenta_id": 1 }` liga o crea el ingreso de un respaldo ya guardado.

### `DELETE /api/v1/respaldos-ingreso/:id`

Borra el registro **y el archivo**. El ingreso ligado, si lo hay, no se toca.

### `GET /api/v1/respaldos-ingreso/:id/archivo`

El archivo (PDF o imagen) con `Authorization: Bearer`. Para abrirlo fuera de la app (navegador o visor del sistema), que no puede mandar el token: `POST /respaldos-ingreso/:id/enlace` devuelve `{ "url": "/archivos/respaldo-ingreso/12?t=...", "expira_en_seg": 120 }` y esa URL (bajo `/api/v1`) sirve el archivo sin `Authorization` durante 2 minutos.

### `GET /api/v1/ingresos/ultimos`

```json
{ "sueldo": { "respaldo_id": 12, "monto": 1200000, "fecha": "2026-11-28", "emisor": "Empresa Ejemplo SpA", "periodo": "2026-11", "hace_dias": 3, "archivo_url": "/respaldos-ingreso/12/archivo" },
  "abono": null }
```

`sueldo` y `abono` son `null` si todavía no hay. `GET /resumen` trae además `ultimo_sueldo` con lo mismo.

### `POST /api/v1/ingresos/usar-ultimo-sueldo`

Fija el ingreso base del plan de ahorro con el último sueldo (`404` si no hay uno). Cuando el mes no tiene ingresos y hay un último sueldo, la alerta `sin_ingresos` de `plan.alertas` en `GET /resumen` agrega «¿Usar tu último sueldo ($X del D-M-AAAA) como ingreso base?» y trae `accion: { "tipo": "usar_ultimo_sueldo", "monto", "fecha" }`: la app muestra un botón que llama a este endpoint, y el bot lo ofrece en `/plan`.

### Telegram

Un archivo (PDF o foto) con el texto «sueldo», «liquidación» o «abono» (por ejemplo «sueldo noviembre») se lee con las mismas reglas y se guarda con confirmación por botones: **Guardar**, **Guardar y ligar al ingreso del D-M-AAAA** (si calza uno) o **Guardar y crear el ingreso**. Si no pudo leer el monto, lo pide por texto. `/sueldo` muestra el último sueldo y el último abono.

## Cargas

Subes cartolas (PDF o imagen) y un texto opcional desde la app; el servidor los analiza **en segundo plano** con el mismo análisis de archivos del bot (reglas locales primero; un PDF que no alcanza con reglas pasa por Gemini solo como texto enmascarado, nunca imágenes) y deja cada movimiento detectado **en espera**. No se guarda ningún movimiento hasta que lo aceptas en Telegram: al terminar el análisis el bot avisa y pregunta uno por uno (`/pendientes` retoma la revisión, `/cancelar` la detiene y deja lo que falta en espera).

- **Dos fases: subir primero, analizar después.** Primero se suben y guardan en el servidor **todos** los archivos (uno por petición, con progreso por archivo: `recibido` o error) y solo cuando todos están recibidos (`POST /cargas/:id/iniciar`) empieza el análisis, en el servidor, en segundo plano y **en cola**: una carga a la vez y, dentro de ella, de a 2 archivos (`CARGA_CONCURRENCIA`, máximo 6) para no saturar a Gemini, sin pedirle nada más al usuario. Cerrar la página después de «todos recibidos» no corta nada: el resultado queda en «Revisar en espera» y llega un aviso por Telegram (también si no hubo movimientos nuevos o falló); al volver a abrir Carga se ve el estado de la última carga. Si el servidor se reinicia, lo que estaba analizándose vuelve a la cola.
- **Estados de una carga**: `subiendo` → `en_cola` → `analizando` → `en_espera` → `resolviendo` → `terminada`; o `cancelada` / `error`. Estados de un archivo: `recibido`, `analizando`, `ok`, `repetido`, `ya_importada`, `escaneado`, `no_reconocido`, `ilegible`, `error`.
- **Límites**: hasta **30 archivos** por carga, 15 MB cada uno y **300 MB en total**, solo `.pdf`, `.jpg`, `.jpeg` y `.png`; el texto, 500 caracteres. Cada archivo llega en su propia petición (en memoria solo uno a la vez) y se guarda enseguida en `archivos/AAAA-MM/carga-N-...` del Storage; el análisis lo lee del disco cuando le toca. Con PM2 reiniciando a los 500 MB, 300 MB por carga cabe sin tener la carga entera en memoria.
- **Duplicados por contenido, no por nombre**: un archivo es duplicado solo si su contenido es idéntico (SHA-256) a otro de la carga (`repetido`, dice cuál) o a una cartola ya importada (`ya_importada`). «report-X.pdf», «report-X (1).pdf» y «(2)» son archivos distintos y se analizan; si dos archivos distintos traen los mismos movimientos, la deduplicación por movimiento ya existente se encarga (`motivo_codigo: duplicado`).
- **El texto de la carga indica la cuenta**: para los archivos que no traen su cuenta legible (o solo se dedujo por el banco) se busca por tipo (débito, crédito, corriente, vista, ahorro), banco o nombre y últimos 4, sin importar mayúsculas ni tildes: «debito falabella» da la tarjeta débito ····6958 de la corriente ····5796. Si el texto calza con más de una o con ninguna, queda **una sola pregunta para toda la carga** (`resumen.pregunta_cuenta`: en Telegram con botones, en la app con chips; se responde con `POST /cargas/:id/cuenta`), no una por movimiento.
- **«No reconocí los movimientos»**: `archivos[].causa` dice la causa exacta: PDF sin texto (escaneado), no se pudo abrir el PDF, formato desconocido (y qué banco o tipo creyó ver), Gemini con tiempo agotado o con error, Gemini sin configurar o lectura vacía. Un formato desconocido o un tiempo agotado se **reintenta una vez**. El log de PM2 deja una línea `[cargas/lectura]` con el extractor usado y las primeras 30 líneas del texto, con RUT, correos y números de cuenta o tarjeta enmascarados.
- **Reanalizar**: `POST /cargas/:id/reanalizar` (y el botón «Reanalizar» de la app) vuelve a analizar los archivos que siguen en Storage con estas reglas; lo que esperaba en esa carga se descarta y lo ya aceptado se queda. «Corregir datos de cartolas» lo hace sola con las cargas de los últimos 14 días que tenían archivos `repetido` o `ya_importada` analizados con las reglas anteriores.
- **Movimiento en espera**: `estado` `pendiente` | `aceptado` | `descartado` | `editado`, y `motivo_codigo` / `motivo` cuando conviene mirarlo: `duplicado` (ya hay uno igual), `sin_cuenta`, `categoria_incierta` o `cartola_sin_vencer`.
- **Cartolas adelantadas**: un estado de cuenta de tarjeta de crédito con facturación o vencimiento posterior a hoy, o del mes siguiente (zona America/Santiago), se trata como «facturada, no pagada»: nunca se avanza solo el contador de cuotas ni se marca pagada la cuota que trae. Sus cuotas salen con el motivo «Cartola sin vencer: pago no confirmado» y el bot pregunta («Sí, ya la pagué», «No, aún no» —queda en espera hasta el vencimiento y ese día se vuelve a preguntar una vez— o «Corregir: van … pagadas»). Lo mismo vale para una cartola enviada directo por Telegram.
- **Errores**: siempre `{ paso, causa }`; si falla un archivo, los demás siguen y cada uno trae su `paso` y `causa` corta en `archivos[]`.

### `POST /api/v1/cargas`

**Sin archivos** (JSON `{ "texto": "debito falabella" }` o multipart sin `archivos`): abre la carga (`subiendo`) y responde `201` con su `id` y los `limites`. Después `POST /cargas/:id/archivos` (multipart con UN archivo en `archivo`; reintentar el mismo archivo no lo duplica), y al final `POST /cargas/:id/iniciar` (`202`: «todos recibidos»). **Con `archivos`** (la forma antigua): `multipart/form-data` con `archivos` (hasta 30) y `texto` (opcional, por ejemplo `credito 8263`, igual que el texto que acompaña un archivo en Telegram); sube todo de una vez y la deja en cola (`201`).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/cargas -H "Authorization: Bearer $TOKEN" \
  -F "archivos=@cartola-nov.pdf" -F "archivos=@captura.png" -F "texto=credito 8263"
```
```json
{ "carga": { "id": 4, "origen": "app", "estado": "analizando", "creada": "2026-12-01T14:54:25.884Z", "texto": "credito ****8263",
  "archivos": [{ "nombre": "cartola-nov.pdf", "estado": "analizando" }], "resumen": null, "error": null } }
```

### `GET /api/v1/cargas`

Las últimas 30 cargas, con `resumen` (`movimientos`, `duplicados`, `sin_vencer`, `fallidos`) y `movimientos_por_estado` (`{ "pendiente": 11, "aceptado": 3 }`). La app refresca cada 3 segundos mientras alguna esté `subiendo`, `en_cola` o `analizando`.

### `GET /api/v1/cargas/:id`

La carga con sus movimientos en espera (solo lectura):

```json
{ "carga": { "id": 4, "estado": "en_espera", "resumen": { "movimientos": 14, "duplicados": 3, "sin_vencer": 1, "fallidos": 0 },
  "archivos": [{ "nombre": "cartola-nov.pdf", "estado": "ok", "banco": "Banco de Chile", "cantidad": 14 }],
  "movimientos": [{ "id": 31, "fecha": "2026-11-05", "monto": 12500, "tipo": "cargo", "descripcion": "UBER TRIP", "categoria": null, "cuenta": "Crédito Valeska",
    "cuota": { "numero": 3, "total": 12 }, "archivo": "cartola-nov.pdf", "estado": "pendiente", "motivo_codigo": "cartola_sin_vencer",
    "motivo": "Cartola sin vencer: pago no confirmado", "vence": "2026-12-10", "movimiento_id": null }] } }
```

### `GET /api/v1/cargas/en-espera`

Todo lo que está en espera en **todas** las cargas, en el orden de la revisión: primero los **grupos** más grandes (los movimientos con la misma glosa normalizada —sin números, fechas ni espacios extra—, la misma cuenta y el mismo sentido, de a dos o más), después las **dudas reales** (un monto, una fecha o una cuenta rara, un posible duplicado, o un flujo especial como un traspaso) y al final los sueltos (con categoría primero y sin categoría después).

```json
{ "items": [{ "grupo": true, "ids": [41, 44, 52], "n": 3, "total": 8565, "descripcion": "COMISION ADMINISTRACION MENSUAL", "fecha": "2026-08-10", "fecha_hasta": "2026-10-10",
              "tipo": "cargo", "cuenta_id": 4, "cuenta": "Credito chile", "categoria_id": null, "categoria": null, "duda": false, "motivo": null, "cuota": null }],
  "total_movimientos": 52 }
```

`items` es la lista completa. Además vienen las **dos secciones** de la revisión por bloques:

```json
{ "cuotas": [{ "clave": "4|apple store|12|20000", "nombre": "Apple store", "monto_cuota": 20000, "total_cuotas": 12, "cuenta_id": 4, "cuenta": "Falabella CMR",
               "ids": [61, 62], "n": 2, "facturadas": 4, "vencidas": 1, "faltantes": [3], "compra_id": null,
               "sin_vencer": [{ "numero": 4, "fecha": "2026-11-12", "vence": "2026-12-05" }],
               "pendientes": [{ "id": 61, "numero": 2, "fecha": "2026-10-12", "vence": "2026-11-05", "monto": 20000, "estado": "facturada_impaga" }],
               "linea": "Apple store, cuota de $20.000, 4 de 12 facturadas; la de noviembre está facturada pero todavía no vence, así que no se da por pagada; falta la cuota 3/12 (no aparece en ninguna cartola cargada)" }],
  "otros": [ "lo mismo que items, sin las cuotas: los cobros que no son una compra en cuotas" ] }
```

- **Compras en cuotas** (`cuotas`): los cargos de una tarjeta de crédito con patrón `x/y` sin otra duda, agrupados por comercio normalizado + valor de la cuota (±1 %) + total de cuotas. Cada cuota se clasifica con el **vencimiento de su cartola** (regla 4c): `facturadas` es la cuota más alta vista, `sin_vencer` las que su cartola aún no vence (no se dan por pagadas) y `faltantes` los números intermedios que no aparecen en ninguna cartola. Si la compra ya existe como pago por partes, se suman sus cuotas ya leídas. Confirmar crea o actualiza los pagos por partes (`aceptar` sobre `ids`).
- **Otros cobros** (`otros`): todo lo demás. «Sí, todos» acepta los que no tienen dudas, «Marcar cuáles no» descarta las marcadas y acepta el resto.

La app los muestra en dos secciones (Carga → «Revisar en espera»); en Telegram es `/pendientes`, en dos mensajes seguidos: el resumen de compras en cuotas (**Confirmar todas** / **Revisar una por una** / **Ninguna es mía**) y «¿Estos cobros son correctos? ¿Son tuyos?» (**Sí, todos** / **Revisar uno por uno** / **Marcar cuáles no**, con páginas de 30 líneas que se editan en el mismo mensaje). Lo que queda (dudas, traspasos, pagos de cartolas…) sigue uno por uno. Los dos leen el mismo estado: **lo que se resuelve en uno no se vuelve a preguntar en el otro**.

### `POST /api/v1/cargas/en-espera/accion`

Una acción sobre varios movimientos: `{ "accion": "aceptar" | "descartar" | "categoria" | "cuenta", "ids": [41, 44, 52], "categoria_id": 3, "cuenta_id": 4, "recordar": true }`. Solo toca los que siguen pendientes; los que ya se resolvieron se omiten. `buscar_pagos: true` (con `aceptar`, al confirmar compras en cuotas) busca además el pago de cada cartola de crédito y responde `pagos: { texto, pagos, cuotasPagadas, preguntas, impagas }`. `recordar` (con `categoria`) crea una **regla de categoría** (tabla `reglas_categoria`, la de siempre) con el texto fijo de la glosa, y las cargas siguientes la aplican solas. Responde `{ accion, procesados, omitidos: [{ id, razon }], reglas: [{ fragmento, categoria }] }`.

**Aceptar todos los que quedan sin dudas** (Telegram): una categoría faltante o incierta **no** es una duda; esos movimientos se aceptan como «Sin categoría». Solo son dudas los montos, fechas o cuentas inciertos y los posibles duplicados. Al terminar dice cuántos aceptó y cuántos quedan, con la razón de cada uno. La revisión de Telegram ocurre en un solo mensaje que se edita con un contador («Revisión · 12 de 52»).

### `POST /api/v1/cargas/:id/cancelar`

Detiene el análisis (o la revisión en Telegram, igual que `/cancelar`) y deja la carga `cancelada`, con lo que faltaba como `descartado`. `409` si ya estaba terminada o cancelada.

### Avisos y recordatorios en Telegram

Al terminar el análisis el bot manda «Se terminó de validar los archivos que subiste el D-M-AAAA a las HH:MM (hace X). ¿Quieres terminar el proceso ahora?» con **Sí, revisar ahora**, **Más tarde** y **Cerrar**. Con «Más tarde» la carga sigue en espera y, mientras queden pendientes, a las 20:00 (Santiago) vuelve el mismo aviso actualizado, una vez al día; el recordatorio se apaga desde el mismo mensaje. Con varias cargas en espera hay un solo mensaje que las lista, con un botón por carga. Si subes otra carga el mismo día, se actualiza el aviso anterior (si ya no se puede editar, se borra y se manda uno nuevo).

## Cuentas y tarjetas

Todo vive en una sola tabla. Una **tarjeta** es de tipo `tarjeta_credito` o `tarjeta_debito`; una **cuenta**, de `cuenta_corriente`, `cuenta_vista`, `cuenta_ahorro` (o `efectivo`, que no se crea ni se borra). Una tarjeta puede existir **sola** o estar **vinculada a una cuenta** (`cuenta_vinculada_id`); una cuenta puede tener **varias tarjetas**.

- **`origen`**: `manual` (la creaste tú con `/savecard`, la app o la API) o `automatico` (la creó el procesamiento de una cartola). Las que ya existían al agregar esta columna quedaron `automatico` solo si tienen cartolas importadas **y** un nombre puesto por el sistema («Crédito Valeska ****8263» o «Tarjeta de …»); el resto, `manual`.
- **Cartolas**: antes de crear nada buscan una cuenta o tarjeta existente (manual o automática) con el mismo **banco, tipo y últimos 4** y la reutilizan; solo si no existe crean una `automatico`. Si la cartola de una tarjeta trae el número de una cuenta que ya existe, el bot **sugiere** vincularlas (nunca las vincula solo).
- **Últimos 4**: siempre solo los 4 últimos dígitos (`ultimos4`, tanto para tarjetas como para cuentas); un número más largo se rechaza.
- **Nombres**: `nombre` es el que se muestra (el de `nombre_mostrar` si lo hay) y `nombre_real` el guardado. En una **automática**, mandar `nombre` cambia solo `nombre_mostrar` (el real sigue siendo el que puso la cartola).
- **Automáticas**: se pueden renombrar, cambiar de titular, vincular y desactivar, pero **no** cambiar `banco`, `tipo` ni `ultimos4` (`409`).

### `POST /api/v1/cuentas` y `POST /api/v1/tarjetas`

Alta manual. Campos: `nombre` y `tipo` (obligatorios; en `/cuentas` uno de los tipos de cuenta y en `/tarjetas`, de tarjeta), `banco`, `titular`, `ultimos4` y `nombre_mostrar` (opcionales) y, solo en tarjetas, `cuenta_id` para vincularla de una vez. `409` si ya existe una con el mismo banco, tipo y últimos 4 (la respuesta no trae la otra, pero su causa dice cuál es).

```bash
curl -X POST http://192.168.0.10:3010/api/v1/tarjetas -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{ "nombre": "Visa Juan", "tipo": "tarjeta_credito", "banco": "Banco de Chile", "ultimos4": "5678", "cuenta_id": 2 }'
```
```json
{ "tarjeta": { "id": 9, "nombre": "Visa Juan", "clase": "tarjeta", "tipo": "tarjeta_credito", "ultimos4": "5678", "origen": "manual", "activa": true, "cuenta_vinculada_id": 2 } }
```

Responde `201` con `{ "cuenta": {...} }` o `{ "tarjeta": {...} }`.

### `PATCH /api/v1/cuentas/:id` y `PATCH /api/v1/tarjetas/:id`

Cambia solo lo que mandes: `nombre`, `nombre_mostrar`, `banco`, `tipo` (dentro de su familia: una cuenta no se vuelve tarjeta), `titular`, `ultimos4`, `activa` (`true` reactiva una desactivada) y `es_principal`. Vacío (`""`) borra `titular`, `banco` o `nombre_mostrar`. Una automática solo acepta `nombre`, `nombre_mostrar`, `titular`, `activa` y `es_principal`. Solo una cuenta puede ser principal: al marcar una se desmarca la anterior. `409` si es una tarjeta, una cuenta de ahorro (`ahorro` o `cuenta_ahorro`) o el efectivo. `GET /cuentas` incluye `es_principal` e `historial_desde`. Responde `{ "cuenta": {...} }` o `{ "tarjeta": {...} }`.

### `DELETE /api/v1/cuentas/:id` y `DELETE /api/v1/tarjetas/:id`

**Lógico** (`activa = false`) si tiene movimientos o datos que dependen de ella (cartolas, gastos fijos, datos de transferencia); **real** si no tiene nada. Sus tarjetas quedan sin cuenta. La cuenta de efectivo no se borra (`409`).

```json
{ "ok": true, "id": 9, "accion": "desactivada", "mensaje": "Tiene movimientos o datos que dependen de ella: la desactivé y se conservan" }
```

`accion` es `desactivada` o `eliminada`.

### `GET /api/v1/tarjetas`

Solo las tarjetas, planas: `{ "tarjetas": [...] }`. Cada una trae `cuenta_vinculada` (`{ id, nombre, origen }` o `null`) y `vinculo_sugerido` (`{ cuenta_id, nombre }` o `null`: una cuenta que parece ser la suya por el número de cuenta que la tarjeta ya conoce; solo es una pista).

### `POST /api/v1/tarjetas/:id/vincular`

Cuerpo `{ "cuenta_id": 2 }`: vincula la tarjeta a esa cuenta (de cualquier origen; reemplaza el vínculo anterior). `400` si el destino es otra tarjeta, `404` si no existe, `409` si la cuenta está desactivada. Responde `{ "tarjeta": {...} }`.

### `DELETE /api/v1/tarjetas/:id/vincular`

Desvincula: la tarjeta queda sola, sin cuenta. Responde `{ "tarjeta": {...} }`.

### Cartolas de tarjeta de crédito y de la cuenta principal

- **Abonos y pagos de una tarjeta de crédito son `pago_tarjeta`, no ingresos**: en una cartola de tarjeta de crédito (Telegram o Carga) todo abono se guarda como `pago_tarjeta` y no cuenta en ingresos, saldo ni plan.
- **La tarjeta correcta**: si existe una tarjeta (manual o automática, aunque esté desactivada) con los mismos últimos 4 que trae la cartola, se usa esa; no se crea otra.
- **Compras en cuotas**: las que traen la cuota en la glosa (`01/06`, `CUOTA 3 DE 12`, `x/y`) o en la columna de cuotas se vuelven un **pago por partes** `cuota_fija` (descripción, valor de la cuota, total, cuota actual y tarjeta, en `compras_cuotas.cuenta_id`). La misma compra en varias cartolas es una sola fila que avanza; el movimiento queda ligado a ella (`compra_cuota_id`, `numero_cuota`). Si la cartola aún no vence, su cuota no cuenta como pagada.
- **Cuenta principal**: sus tarjetas de **débito** vinculadas cuentan como esa cuenta (ingresos, saldo y plan). Una tarjeta de **crédito** vinculada no: sus compras son gastos y sus pagos, `pago_tarjeta`.
- **Cuenta de crédito de una tarjeta** (tipo `cuenta_credito`): al procesar la cartola de una tarjeta de crédito se leen los datos de su cuenta (banco, últimos 4, titular, cupo total, cupo utilizado y disponible, fecha de facturación, vencimiento y monto facturado; quedan en `archivos_importados`). Si la tarjeta (calzada por sus últimos 4) no tiene cuenta, se crea una cuenta **automática** «Tarjeta de crédito Banco de Chile ····8263» y se vincula (`cuenta_vinculada_id`); una tarjeta manual sigue siendo manual, solo gana su cuenta. Nunca se duplica (se reutiliza una cuenta de crédito con el mismo banco y últimos 4), y si la tarjeta ya está vinculada a otra cuenta no se toca ese vínculo. Cada cartola nueva actualiza el cupo y los saldos usando siempre la más reciente por fecha de facturación. **Qué lee** (formato Banco de Chile): titular («NOMBRE DEL TITULAR»), fecha de facturación («FECHA ESTADO DE CUENTA»), período («PERÍODO FACTURADO»), vencimiento («PAGAR HASTA»), la fila «CUPO TOTAL» (no «CUPO TOTAL AVANCE EN EFECTIVO») con total, utilizado y disponible en ese orden, el **monto facturado = «MONTO TOTAL FACTURADO A PAGAR»** (nunca «MONTO FACTURADO A PAGAR (PERÍODO ANTERIOR)» ni sumas parciales) y el «MONTO MÍNIMO A PAGAR» (`monto_minimo`). Si el monto facturado no se puede leer queda `null` (no se inventa) y «Corregir datos de cartolas» y Sincronizar lo avisan. El facturado y el mínimo de la cuenta son los de la cartola más reciente. `GET /cuentas` la trae en la pestaña `automatico` con `credito: { cupo_total, cupo_utilizado, cupo_disponible, monto_facturado, fecha_facturacion, fecha_vencimiento }` y `tarjetas_de_otro_origen` (su tarjeta manual); la tarjeta trae `cuenta_vinculada` con el mismo `credito`. No tiene movimientos propios, no se ofrece para elegir en movimientos, no puede ser la cuenta principal y no cuenta para su saldo (solo la principal y sus tarjetas de débito vinculadas cuentan).
- **Corrección de lo ya cargado** (idempotente, dice cuántas filas cambió): la tarea «Corregir datos de cartolas» de `/mantenimiento` y Sincronizar en modo aplicar pasan cada cartola a la tarjeta con sus últimos 4, reclasifican como `pago_tarjeta` los abonos de tarjetas de crédito que quedaron como ingreso y crean los pagos por partes de las cuotas y la cuenta de crédito de cada tarjeta con cartolas (releyendo y **sobrescribiendo** el monto facturado, el cupo, las fechas y el mínimo de las cartolas de tarjeta que todavía no se leyeron con el lector actual —`archivos_importados.datos_version`—; deshacer la sincronización quita la cuenta creada).

## Ahorros

Reservas de Mercado Pago. El tipo de cuenta es `ahorro` (distinto de `cuenta_ahorro`, que sigue siendo la cuenta de ahorro de un banco) y la institución va en `banco`. Si no existen, la migración crea «Mercado Pago (disponible)» (`cuenta_vista`) y «Ahorro Mercado Pago (xdelol)» (`ahorro`), con `historial_desde` `2026-08-13`. Antes de esa fecha el saldo es «sin datos», no cero.

El saldo sale de depósitos y retiros y se corrige con una captura de la reserva o un saldo manual. La variación del mes es el saldo de hoy menos el del último día del mes anterior. El rendimiento estimado es esa variación, menos los depósitos del mes, más los retiros. «Disponible» y «Saldo del día» son de la cuenta disponible y se guardan en `saldos_dia` para conciliar. El nombre de la reserva y los de Juan están en `alias_ahorro`, no fijos en el código.

Los archivos quedan en `finanzas/ahorros/AAAA/MM/` dentro del storage. Una fila repetida (misma fecha, hora, monto y nombre) no se vuelve a guardar. Lo que el OCR no lee con seguridad queda en movimientos en espera (`/pendientes`).

### `GET /api/v1/ahorros`

`cuentas` (cada una con saldo, variación, rendimiento, historial e `historial_desde`), más el total `saldo`, `variacion`, `rendimiento`, `sin_datos`, `historial_desde`, `historial`, `capturas`, `movimientos` y `saldos`.

### `POST /api/v1/ahorros/capturas`

Multipart, campo `archivo` (jpg, jpeg o png, hasta 15 MB). Sin `confirmar` solo devuelve lo leído (`filas`, `saldos_dia`, `saldo_reserva`, `cuota_nueva`, `inseguras`, `duplicadas`) y no guarda nada. Con `confirmar=true` guarda. Si hay un pago de cuota de Mercado Pago sin pago por partes, `crear_cuota=true` y `cuotas_faltan` (contando este pago) lo crean. `409` si esa imagen ya estaba.

### `POST /api/v1/ahorros/saldos`

Saldo manual: `{ "cuenta_id"?, "fecha", "saldo", "nota"? }`. Sin `cuenta_id` usa la reserva de Mercado Pago.

### `PATCH` y `DELETE /api/v1/ahorros/saldos/:id`

`PATCH` cambia `fecha`, `saldo` y `nota`. `DELETE` borra el saldo.

### `PATCH` y `DELETE /api/v1/ahorros/movimientos/:id`

`PATCH` cambia `fecha`, `monto`, `tipo` (`deposito`, `retiro` o `rendimiento`) y `nota`. `DELETE` borra el movimiento de ahorro.

### `GET /api/v1/ahorros/:cuenta_id/archivo/:id`

La imagen de esa captura (o del saldo, si el id es de un saldo con archivo) de esa cuenta. Exige token.

### Telegram

Una foto con el texto «ahorro», «mercado pago» o «mp» (ejemplo: «ahorro mp») se lee con estas reglas y se confirma con **Guardar** y **Cancelar**. `/ahorros` muestra saldo, variación, historial desde y la última captura, con **Cerrar**. Si pasan más de 30 días sin captura, avisa una vez.

### Traspasos

Con cada cartola, captura, carga o movimiento se buscan pares del mismo monto, una salida y una entrada en cuentas propias distintas, a ±3 días hábiles (sábado y domingo no cuentan). Si la glosa nombra a Juan, su RUT, la otra institución o dice transferencia/traspaso, y hay un solo candidato claro, se ligan con `traspaso_id` y no cuentan como gasto ni ingreso. Si el destino es una cuenta de ahorro, el abono es además un depósito de ahorro. Con varios candidatos o una glosa poco clara queda en espera con el motivo «Posible traspaso entre tus cuentas» y Telegram pregunta **Sí es el mismo**, **No son distintos** y **Cerrar**. Si solo llegó un lado, queda `estado_calce: "pendiente"` y se vuelve a buscar; a los 15 días se pregunta una vez. Lo confirmado o rechazado no se vuelve a preguntar.

## Sincronizar

Vuelve a leer las cartolas, las capturas de Mercado Pago y los respaldos guardados, los compara con lo registrado y explica lo que no cuadra. No borra movimientos.

`revisar` (el modo por defecto) no cambia datos financieros: solo deja el informe. `aplicar` primero crea un respaldo como el del borrado total y después solo hace cambios reversibles: marca como duplicado el origen de menor calidad (cartola por encima de captura o texto), liga traspasos de alta confianza, recalcula contadores de cuotas que no superan el total, liga un abono con su única transferencia y, si la preferencia `pago_tarjeta_total` lo dice, marca la transferencia del total facturado como pago de esa tarjeta (no cuenta como gasto: las compras ya están en la cartola). La semilla es la tarjeta `8263` pagada desde la cuenta Falabella. Si el cargo tiene el monto exacto pero la glosa no parece una transferencia, o hay varios cargos de ese monto, queda una pregunta en `/pendientes` (Sí/No, o elegir uno o ninguno). Un No o Ninguno no se vuelve a proponer. Si el periodo o el vencimiento caen en un mes posterior al actual, no busca el pago: pregunta si saltarla hasta el primer día del mes de vencimiento. Sí la posterga y deshacer lo revierte. No busca el pago enseguida y no la marca pagada sin confirmación. Al releer un PDF, Sincronizar usa solo reglas locales: si no lo reconocen, el informe dice «no reconocido» con el archivo y la causa, y no llama a Gemini. La carga normal de archivos no cambia. Lo demás queda en espera para `/pendientes`. Cada cambio queda en `historial_cambios`.

Además corrige los datos de cartolas ya cargadas (ver «Cartolas de tarjeta de crédito y de la cuenta principal»): en modo `aplicar` hace la corrección y en `revisar` solo la cuenta; sus cambios se pueden deshacer. Para decir a quién pertenece cada archivo del storage busca en `archivos_importados` (cartolas), `cargas` (archivos subidos por Carga), `capturas_ahorro`, `respaldos_ingreso`, `saldos_ahorro` y `movimientos` (`importado_de` y `archivo_respaldo`) y el informe lo dice cuando algo queda «sin registro».

**Pago de cada cartola de crédito y cuotas**: cuando se calza el pago del total de una cartola (o ya estaba ligado, o lo confirmas en `/pendientes`), la cartola anota el movimiento de pago y su fecha (`archivos_importados.pago_movimiento_id`, `pago_fecha`, `pago_origen`; también guarda su `vencimiento`, `facturacion` y `total_facturado`) y **todas las cuotas facturadas en esa cartola quedan pagadas**; el contador de cada pago por partes de cartola se recalcula con eso. Una cartola vencida sin pago deja sus cuotas como **facturadas e impagas** y el informe trae un problema `cuota_impaga` por cartola (con sus compras). La misma búsqueda corre sola al terminar una carga y al confirmar las compras en cuotas. Deshacer devuelve el pago anotado y recalcula.

Una sola sincronización a la vez (`409` si ya hay otra). Corre en segundo plano.

### `POST /api/v1/sincronizar`

Cuerpo `{ "modo": "revisar" | "aplicar", "desde": "AAAA-MM-DD", "hasta": "AAAA-MM-DD" }`. `desde` y `hasta` son opcionales: sin ellos, todo el historial. Responde `202` al instante: `{ "id", "estado": "en_curso", "modo", "desde", "hasta" }`.

### `GET /api/v1/sincronizaciones` y `GET /api/v1/sincronizaciones/:id`

La lista trae fecha, modo, rango, estado y resumen. El detalle trae `problemas`: cada uno con `tipo`, `cuenta`, `fecha`, `monto`, `origen` (`cartola`, `captura`, `texto`, `manual` o `respaldo`), `archivo`, `mensaje`, `que_no_cuadra`, `por_que`, `accion_sugerida` y `estado` (`pendiente` o `aplicado`).

### `POST /api/v1/sincronizaciones/:id/deshacer`

Revierte lo aplicado (quita la marca de duplicado, desliga traspasos y abonos, devuelve contadores). No borra movimientos. `409` si no era una aplicada terminada o si ya estaba deshecha.

### La app

El botón **Sincronizar** solo pregunta «¿Sincronizar?» (Sí / No). Con Sí corre en modo `aplicar` sobre todo el historial (con el respaldo previo de siempre) y avisa, por ejemplo, «Sincronizado: 3 corregidos, 2 en Pendientes»; si quedaron cosas por revisar, el aviso trae **Ver** y abre el informe. La app ya no tiene Desde, Hasta ni el selector Revisar/Aplicar: el modo `revisar` con fechas queda en esta API y en `/sincronizar` de Telegram.

### Telegram

`/sincronizar` (o `/sync`) pregunta **Revisar**, **Aplicar** y **Cerrar**. Al terminar manda un resumen corto y **Ver detalle** muestra los problemas de a uno, con **Cerrar**.

## Sistema: borrado total

Borra **todos los datos** del sistema. Exige token y un código de confirmación que llega por Telegram, **distinto al del login**: 6 dígitos, vale 5 minutos, se usa una sola vez y se anula tras 5 intentos fallidos. También se puede lanzar desde Telegram con `/borrartodo`.

Qué hace `borrarTodo()` (la misma función para la API y el bot), en este orden:

1. **Respaldo completo** en `respaldos/borrado-AAAAMMDD-HHMMSS/` del storage (volcado de la base, copia de los archivos subidos y `contenido.json` con los conteos). Si falla, **no se borra nada** y el error dice el paso (`respaldo`) y la causa.
2. **Borrado de la base en una transacción**: movimientos, cuentas y tarjetas, cuotas y sus grupos, deudas y abonos, gastos fijos, reglas, categorías, cartolas importadas y sus cargos, datos de transferencia, historial, chat, botones temporales, saldos y movimientos de ahorro, capturas, alias, calces rechazados, preferencias, cartolas postergadas e informes de sincronización. No toca el esquema. Se conservan `usuario` (la credencial de la web antigua) y `plan_ahorro` (solo vuelve a sus valores por defecto). El respaldo previo incluye esas tablas (el volcado de la base) y los archivos de `finanzas/ahorros/`.
3. **Archivos subidos**: se vacía el storage salvo `respaldos/` (también `finanzas/ahorros/`) y se recrean las carpetas base.
4. **Sesiones de la app**: se cierran todas (incluida la que pidió el borrado).
5. **Semillas**: se recrean las categorías base, el plan de ahorro y, si faltan, las dos cuentas de Mercado Pago y los alias.

### `POST /api/v1/sistema/borrado/solicitar`

Manda el código por Telegram (con un aviso claro de que es para borrar todo). Límite: 3 pedidos por hora (`429` con `Retry-After`).

```json
{ "ok": true, "expira_en_seg": 300, "mensaje": "Te mandé un código de 6 dígitos por Telegram. Es distinto al del login." }
```

### `POST /api/v1/sistema/borrado/confirmar`

Cuerpo: `{ "codigo": "123456", "confirmacion": "BORRAR TODO" }` (la frase, exacta). Hace el borrado y responde el resumen. Errores: `400` frase distinta, `401` código incorrecto, vencido o ya usado, `409` ya hay un borrado en curso, `429` demasiados intentos (5 cada 15 minutos), `500` con `paso` `respaldo` (no se borró nada) o `borrado` (la transacción se deshizo).

```json
{
  "ok": true,
  "respaldo": { "ruta": "respaldos/borrado-20261201-113426", "tablas": { "movimientos": 120, "cuentas": 3 } },
  "tablas": { "abonos": 4, "movimientos": 120, "cuentas": 3, "categorias": 12 },
  "filas": 139,
  "archivos": 18,
  "archivosFallidos": 0,
  "sesionesCerradas": 2,
  "conservadas": ["usuario", "plan_ahorro"],
  "noClasificadas": [],
  "semillas": { "categorias": 11, "planAhorro": "valores por defecto" }
}
```

Cada intento y su resultado quedan en el registro de errores del bot (`/mantenimiento` → Últimos errores) sin el código ni datos sensibles. Tras un borrado, la app vuelve al login.

### Borrados parciales

El mismo flujo (`solicitar` + `confirmar`, código de Telegram, respaldo previo; si el respaldo falla no se borra nada) con un campo `tipo` en el cuerpo de las dos llamadas: `"todo"` (por defecto), `"movimientos"` o `"datos"`. Cada tipo tiene su código y su frase de confirmación.

- **`movimientos`** (frase `BORRAR MOVIMIENTOS`, Telegram `/borrarmovimientos`): borra `movimientos`, `movimientos_en_espera`, `calces_rechazados`, `cartolas_postergadas`, `sincronizaciones`, `mensajes_registro`, `historial_cambios` y la memoria de las cartolas ya importadas (`archivos_importados` y `cargos_cartola`, para poder subir de nuevo las mismas cartolas). Los traspasos viven en columnas de `movimientos` y se van con ellos. **Se conservan** los pagos por partes, las deudas, los ahorros, las cargas y los respaldos de ingreso; lo que apuntaba a un movimiento borrado (`abonos`, `respaldos_ingreso`, `movimientos_ahorro`) queda en `NULL` y los contadores de cuotas se recalculan (se descuentan los pagos borrados).
- **`datos`** (frase `BORRAR DATOS`, Telegram `/borrardatos`): todo lo anterior y además `cargas` (con sus archivos), `compras_cuotas` y `grupos_cuotas`, `deudas`, `abonos`, `respaldos_ingreso` (con sus archivos) y los ahorros (`capturas_ahorro` con sus archivos, `saldos_ahorro`, `movimientos_ahorro` y `saldos_dia`). **Se conservan** las cuentas y tarjetas con sus vínculos, la cuenta principal, `alias_ahorro`, `preferencias` (incluida `pago_tarjeta_total`), las categorías, las reglas de categoría, los gastos fijos, los datos de transferencia y las sesiones.

La respuesta de `confirmar` trae `tipo`, `filas`, `tablas` (las filas borradas por tabla), `archivos`, `referencias` (cuántas referencias quedaron en `NULL`), `cuotasRecalculadas`, `respaldo` y `conserva`. En la app están en Ajustes → Zona peligrosa; los parciales no cierran las sesiones.

### Restaurar un respaldo

No hay endpoint: se hace desde Telegram, `/mantenimiento` → **Restaurar respaldo**. Lista los 5 respaldos de borrado más recientes, pide confirmación y un código por Telegram, guarda antes un respaldo de lo actual (`respaldos/antes-de-restaurar-…`), restaura la base y los archivos y cierra las sesiones de la app.

### Alertas del plan de ahorro

En `GET /resumen`, `plan.alertas` es una lista de `{ "codigo", "nivel", "mensaje" }` con `nivel` `info`, `aviso` o `critica`. La app muestra solo el `mensaje`, con un icono según el nivel.
