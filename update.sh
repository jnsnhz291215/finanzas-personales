#!/usr/bin/env bash
# Actualiza la app en el servidor de punta a punta con un solo comando. Pasos, en orden y deteniéndose en el primer error:
#   1. git pull en main (si falla, dice si fueron cambios locales, un conflicto o la red)
#   2. npm ci solo si cambió package.json o package-lock.json
#   3. compilar la app Flutter web con la misma función que «Compilar app» de /mantenimiento (server/compilarApp.js) y dejarla donde la sirve el servidor
#   4. evitar la caché vieja (el servidor manda no-cache en index.html, flutter_service_worker.js y version.json; la versión de la app cambia en cada commit)
#   5. reiniciar PM2 y comprobar que quedó online y que el bot arrancó
#   6. esperar a que la API responda (máximo 60 s), comprobar la caché y mostrar las últimas líneas del log de PM2 (con las migraciones)
#   7. resumen: commit anterior → nuevo, si se compiló la app, versión mostrada y si el servidor quedó arriba
# Si un paso falla dice cuál, el comando y la causa.
#
# Uso:
#   bash update.sh                  hace todo (a mano, desde una terminal; funciona desde cualquier carpeta)
#   bash update.sh --sin-reinicio   verifica, descarga e instala, pero no toca PM2 ni compila (lo usa /update del bot, que compila él mismo
#                                   con la misma función y antes de reiniciar manda la prueba del cambio y el resumen)
#   bash update.sh --solo-reiniciar pm2 startOrReload + pm2 save + comprobación (lo usa /update del bot al final;
#                                   sirve también para el primer arranque)
#
# Variable opcional: ESPERA_PM2 (segundos entre las comprobaciones de PM2, 5 por defecto).
#
# No lee ni imprime el contenido del .env: solo comprueba que exista y toma la línea DB_ENGINE=.
# Sale con código distinto de 0 si algo falla.

set -Eeuo pipefail

PASO="Inicio"
falla() { echo "ERROR en el paso «$PASO»: $1"; exit 1; }
# Un fallo con el paso, el comando y la causa
falla_paso() {
  echo "ERROR en el paso «$PASO»"
  echo "  Comando: $1"
  echo "  Causa:   $2"
  exit 1
}
trap 'echo "ERROR en el paso «$PASO»: falló el comando «$BASH_COMMAND» (línea $LINENO de update.sh). Revisa los mensajes de arriba."' ERR
# Cada paso se imprime por nombre
paso() { PASO="$2"; echo; echo "== Paso $1 de 7: $2 =="; }

# 1. Siempre desde la carpeta del propio script (a mano o desde el bot, desde cualquier ruta)
PASO="Ubicar la carpeta del script"
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
export GIT_TERMINAL_PROMPT=0

MODO="${1:-todo}"
case "$MODO" in
  todo|--sin-reinicio|--solo-reiniciar) ;;
  *) echo "Uso: bash update.sh [--sin-reinicio | --solo-reiniciar]"; exit 2 ;;
esac

DEPS="no aplica"
ANTERIOR=""
NUEVO=""
APP="sin compilar en esta fase"
VERSION_APP=""
API_ARRIBA="no se comprobó en esta fase"

# ---------------------------------------------------------------------------
# PM2
# ---------------------------------------------------------------------------

# Nombre del proceso: el mismo que define ecosystem.config.cjs
nombre_pm2() {
  node -e "console.log(require('./ecosystem.config.cjs').apps[0].name)" 2>/dev/null
}

# "estado reinicios" del proceso en PM2 ("ausente 0" si no existe)
leer_estado_pm2() {
  { pm2 jlist 2>/dev/null || true; } | node -e '
    let d = "";
    process.stdin.on("data", c => { d += c; }).on("end", () => {
      let lista = [];
      try { lista = JSON.parse(d.slice(d.indexOf("["), d.lastIndexOf("]") + 1)); } catch {}
      const p = lista.find(x => x.name === process.argv[1]);
      console.log(p ? `${p.pm2_env.status} ${p.pm2_env.restart_time}` : "ausente 0");
    });' "$1"
}

# Falla mostrando las últimas 40 líneas de los logs del proceso
diagnosticar() {
  echo "ERROR: $1"
  echo "== Últimas 40 líneas de los logs de PM2 ($NOMBRE_PM2) =="
  pm2 logs "$NOMBRE_PM2" --lines 40 --nostream 2>&1 || true
  exit 1
}

# Inicia o reinicia SIEMPRE el proceso (haya o no cambios en git) y comprueba que quedó bien
reiniciar_pm2() {
  PASO="Reiniciar PM2"
  echo "== Reiniciando =="
  command -v pm2 >/dev/null 2>&1 || falla "PM2 no está en el PATH de este proceso: revisa el PATH o nvm."
  [ -f ecosystem.config.cjs ] || falla "No encuentro ecosystem.config.cjs en la raíz del repositorio."
  NOMBRE_PM2="$(nombre_pm2)" || falla "No pude leer el nombre del proceso en ecosystem.config.cjs."
  [ -n "$NOMBRE_PM2" ] || falla "ecosystem.config.cjs no define el nombre del proceso."
  mkdir -p logs

  # Si el script lo lanza la propia app (/update), hereda variables de PM2 que no deben pasar a --update-env
  unset pm_id pm_uptime restart_time unstable_restarts created_at exec_mode instances unique_id \
        axm_actions axm_monitor axm_options axm_dynamic vizion_running

  local est_antes rein_antes
  read -r est_antes rein_antes <<<"$(leer_estado_pm2 "$NOMBRE_PM2")"
  echo "[info] proceso $NOMBRE_PM2 antes: $est_antes, reinicios $rein_antes"

  # Marca de tiempo (con 5 s de margen) para leer solo los logs de este arranque
  local inicio
  inicio="$(date -d '5 seconds ago' +%Y-%m-%dT%H:%M:%S 2>/dev/null || date -v-5S +%Y-%m-%dT%H:%M:%S 2>/dev/null || date +%Y-%m-%dT%H:%M:%S)"

  pm2 startOrReload ecosystem.config.cjs --update-env || falla "pm2 startOrReload falló."
  pm2 save || falla "pm2 save falló."
  echo "[ok] PM2 recargado y guardado"

  PASO="Comprobar que PM2 esté online"
  local espera="${ESPERA_PM2:-5}" est1 rein1
  sleep "$espera"
  read -r est1 rein1 <<<"$(leer_estado_pm2 "$NOMBRE_PM2")"
  sleep "$espera"
  read -r EST_PM2 REIN_PM2 <<<"$(leer_estado_pm2 "$NOMBRE_PM2")"
  echo "[info] proceso $NOMBRE_PM2 ahora: $EST_PM2, reinicios $REIN_PM2"

  [ "$EST_PM2" = "online" ] || diagnosticar "El proceso no está online (estado: $EST_PM2)."
  if [ "$REIN_PM2" -gt "$rein1" ] || [ $((REIN_PM2 - rein_antes)) -gt 2 ]; then
    diagnosticar "El proceso se está reiniciando en bucle (reinicios: antes $rein_antes, ahora $REIN_PM2)."
  fi
  echo "[ok] PM2: online, sin reinicios en bucle"

  # Que el proceso esté online no basta: el bot debe haber arrancado (ver los logs de este arranque)
  PASO="Comprobar que el bot arrancó"
  local logs recientes evento
  logs="$(pm2 logs "$NOMBRE_PM2" --lines 150 --nostream 2>&1 || true)"
  recientes="$(printf '%s\n' "$logs" | awk -v t="$inicio" 'substr($0,1,19) >= t')"
  evento="$(printf '%s\n' "$recientes" | grep -E 'Bot de Telegram iniciado|Bot de Telegram deshabilitado|Error al iniciar bot de Telegram|No se pudo inicializar la base de datos' | tail -1 || true)"
  case "$evento" in
    *"Bot de Telegram iniciado"*)
      BOT="Bot en línea" ;;
    *"No se pudo inicializar la base de datos"*)
      diagnosticar "El proceso está online pero la base de datos no conecta (reintenta cada 30 s): revisa DB_HOST, DB_USER, DB_PASSWORD y DB_NAME." ;;
    *"deshabilitado"*)
      diagnosticar "El proceso está online pero el bot quedó deshabilitado: falta TELEGRAM_BOT_TOKEN (¿se cargó el .env de la raíz?)." ;;
    *"Error al iniciar"*)
      diagnosticar "El proceso está online pero el bot no pudo iniciar." ;;
    *)
      BOT="Proceso online, pero no pude confirmar en los logs que el bot arrancó (revisa: pm2 logs $NOMBRE_PM2)" ;;
  esac
}

resumen() {
  echo
  echo "== Paso 7 de 7: Resumen =="
  if [ -n "$ANTERIOR" ] && [ "$ANTERIOR" != "$NUEVO" ]; then
    echo "Commit:        ${ANTERIOR:0:7} → ${NUEVO:0:7}"
  else
    echo "Commit:        ${NUEVO:0:7} (sin cambios)"
  fi
  echo "Dependencias:  $DEPS"
  echo "App Flutter:   $APP"
  [ -z "$VERSION_APP" ] || echo "Versión app:   $VERSION_APP (commit ${NUEVO:0:7})"
  echo "Servidor:      $API_ARRIBA"
  if [ -n "${EST_PM2:-}" ]; then
    echo "PM2:           $EST_PM2, reinicios $REIN_PM2"
    echo "$BOT"
  else
    echo "PM2:           sin tocar en esta fase"
  fi
}

# ---------------------------------------------------------------------------
# Fase final del bot: solo reiniciar y comprobar
# ---------------------------------------------------------------------------

if [ "$MODO" = "--solo-reiniciar" ]; then
  NUEVO="$(git rev-parse HEAD 2>/dev/null || true)"
  reiniciar_pm2
  resumen
  exit 0
fi

# ---------------------------------------------------------------------------
# 2. Verificar herramientas y .env
# ---------------------------------------------------------------------------

PASO="Verificar herramientas"
echo "== Verificando =="
command -v git  >/dev/null 2>&1 || falla "No encuentro git: instálalo o agrégalo al PATH."
command -v node >/dev/null 2>&1 || falla "No encuentro node: revisa el PATH o nvm."
command -v npm  >/dev/null 2>&1 || falla "No encuentro npm: revisa el PATH o nvm."
command -v pm2  >/dev/null 2>&1 || falla "No encuentro pm2: instálalo (npm i -g pm2) o revisa el PATH."
echo "[ok] git  $(git --version | sed 's/^git version //')"
echo "[ok] node $(node --version)"
echo "[ok] npm  $(npm --version)"
echo "[ok] pm2  $(pm2 --version 2>/dev/null | tail -1)"

# tar solo avisa (lo usa /reset); mysqldump y mysql, también, y solo con MariaDB
revisar_herramienta() {
  if command -v "$1" >/dev/null 2>&1; then
    echo "[ok] $1 disponible"
  else
    echo "[aviso] el proceso no encuentra $1: /reset no podrá hacer o restaurar respaldos"
  fi
}
revisar_herramienta tar

# El .env debe existir en la raíz; solo se comprueba su existencia
PASO="Verificar el .env"
[ -f .env ] || falla "No existe el archivo .env en la raíz del repositorio (copia .env.example a .env y complétalo)."
echo "[ok] .env presente en la raíz"

# Motor de base de datos: del entorno; si no, solo la línea DB_ENGINE= del .env (sin cargar el .env
# ni mostrar ninguna otra variable); si no, sqlite.
PASO="Leer DB_ENGINE"
MOTOR_DB=""
ORIGEN_MOTOR=""
if [ -n "${DB_ENGINE:-}" ]; then
  MOTOR_DB="$DB_ENGINE"
  ORIGEN_MOTOR="entorno"
else
  LINEA_MOTOR="$(grep -E '^[[:space:]]*DB_ENGINE=' .env 2>/dev/null | tail -1 || true)"
  if [ -n "$LINEA_MOTOR" ]; then
    VALOR_MOTOR="${LINEA_MOTOR#*=}"
    VALOR_MOTOR="$(printf '%s' "$VALOR_MOTOR" | tr -d '\r' | sed -E "s/^[[:space:]]+//; s/[[:space:]]+#.*\$//; s/[[:space:]]+\$//; s/^\"(.*)\"\$/\\1/; s/^'(.*)'\$/\\1/")"
    if [ -n "$VALOR_MOTOR" ]; then
      MOTOR_DB="$VALOR_MOTOR"
      ORIGEN_MOTOR=".env"
    fi
  fi
  unset LINEA_MOTOR VALOR_MOTOR
fi
if [ -z "$MOTOR_DB" ]; then
  MOTOR_DB="sqlite"
  ORIGEN_MOTOR="por defecto"
  echo "[aviso] DB_ENGINE no definido en .env, se asume sqlite"
fi
MOTOR_DB="$(printf '%s' "$MOTOR_DB" | tr '[:upper:]' '[:lower:]')"
echo "[ok] motor de base de datos: $MOTOR_DB ($ORIGEN_MOTOR)"

if [ "$MOTOR_DB" = "mariadb" ] || [ "$MOTOR_DB" = "mysql" ]; then
  revisar_herramienta mysqldump
  revisar_herramienta mysql
else
  echo "mysqldump y mysql: no se revisan (DB_ENGINE=$MOTOR_DB)"
fi

PASO="Verificar el repositorio"
RAMA="$(git rev-parse --abbrev-ref HEAD 2>/dev/null)" || falla "No pude leer la rama: ¿esto es un repositorio git?"
[ "$RAMA" != "HEAD" ] || falla "El repositorio no está en ninguna rama (HEAD suelto)."
[ "$RAMA" = "main" ] || falla "El repositorio está en la rama «$RAMA», no en main: cambia a main (git checkout main) y vuelve a correr."
echo "[ok] rama $RAMA"

# El remoto debe responder en 20 segundos (si existe `timeout`)
if command -v timeout >/dev/null 2>&1; then
  REMOTO_OK=0; timeout 20 git ls-remote --heads origin >/dev/null 2>&1 || REMOTO_OK=$?
else
  REMOTO_OK=0; git ls-remote --heads origin >/dev/null 2>&1 || REMOTO_OK=$?
fi
[ "$REMOTO_OK" -eq 0 ] || falla "No hay acceso al repositorio remoto: falta la deploy key o no hay conexión."
echo "[ok] repositorio remoto responde"

# ---------------------------------------------------------------------------
# 3. Descargar los cambios
# ---------------------------------------------------------------------------

# git pull --ff-only con el diagnóstico de por qué falló: cambios locales, conflicto o red
hacer_pull() {
  local locales salida estado causa
  locales="$(git status --porcelain --untracked-files=no 2>/dev/null | head -5 | tr '\n' ';')"
  if [ -n "$locales" ]; then
    falla_paso "git pull --ff-only" "hay cambios locales sin guardar en el repositorio ($locales): guárdalos (git stash) o descártalos (git checkout -- .) y vuelve a correr"
  fi
  if salida="$(git pull --ff-only 2>&1)"; then
    printf '%s\n' "$salida" | tail -8
    return 0
  fi
  estado=$?
  printf '%s\n' "$salida" | tail -15
  case "$salida" in
    *CONFLICT*|*"Not possible to fast-forward"*|*"divergent branches"*|*"diverged"*|*"would be overwritten"*)
      causa="conflicto o historial divergente: el repositorio local tiene commits o cambios que no están en origin/main" ;;
    *"Could not resolve host"*|*"unable to access"*|*"Connection"*|*"timed out"*|*"Permission denied"*|*"Could not read from remote"*|*"early EOF"*)
      causa="sin red o sin acceso al repositorio remoto (revisa la conexión y la deploy key)" ;;
    *)
      causa="git devolvió el código $estado: $(printf '%s' "$salida" | tail -1)" ;;
  esac
  falla_paso "git pull --ff-only" "$causa"
}

paso 1 "Descargar cambios (git pull en main)"
ANTERIOR="$(git rev-parse HEAD)"
hacer_pull
NUEVO="$(git rev-parse HEAD)"

echo "hash anterior: ${ANTERIOR:0:7}"
echo "hash nuevo:    ${NUEVO:0:7}"

# ---------------------------------------------------------------------------
# 4. Dependencias: si cambiaron package.json/package-lock.json o si falta node_modules
# ---------------------------------------------------------------------------

paso 2 "Instalar dependencias (solo si cambió package.json o package-lock.json)"
INSTALAR=""
if [ ! -d node_modules ]; then
  INSTALAR="falta la carpeta node_modules"
elif [ "$ANTERIOR" != "$NUEVO" ]; then
  CAMBIADOS="$(git diff --name-only "$ANTERIOR" "$NUEVO")"
  if grep -qE '^(package\.json|package-lock\.json)$' <<<"$CAMBIADOS"; then
    INSTALAR="cambiaron package.json o package-lock.json"
  fi
fi

if [ -n "$INSTALAR" ]; then
  echo "== Instalando dependencias ($INSTALAR) =="
  if [ -f package-lock.json ]; then
    npm ci --omit=dev || falla_paso "npm ci --omit=dev" "npm ci falló (revisa los mensajes de arriba)"
  else
    npm install --omit=dev || falla_paso "npm install --omit=dev" "npm install falló (revisa los mensajes de arriba)"
  fi
  DEPS="instaladas ($INSTALAR)"
  echo "[ok] dependencias instaladas"
else
  DEPS="sin cambios"
  echo "Las dependencias no cambiaron."
fi

# ---------------------------------------------------------------------------
# 5. Migraciones: el proyecto no tiene un paso aparte; las tablas se crean o actualizan solas
#    (inicializarDB) cada vez que arranca la app
# ---------------------------------------------------------------------------

echo "Migraciones: automáticas al arrancar la app (no hay un paso aparte)."

if [ "$ANTERIOR" = "$NUEVO" ]; then
  echo "Ya estaba al día."
fi

# En dos fases, el bot decide: sin cambios no reinicia, y con cambios manda la prueba y reinicia después
if [ "$MODO" = "--sin-reinicio" ]; then
  resumen
  exit 0
fi

# ---------------------------------------------------------------------------
# Paso 3. Compilar la app Flutter web (la misma función de «Compilar app» de /mantenimiento y de /update: server/compilarApp.js)
# ---------------------------------------------------------------------------

paso 3 "Compilar la app Flutter web"
SALIDA_APP="$(mktemp)"
trap 'rm -f "$SALIDA_APP" "${SALIDA_API:-}"' EXIT
if ! node server/compilarAppCli.js 2>&1 | tee "$SALIDA_APP"; then
  falla_paso "node server/compilarAppCli.js (flutter build web)" "no se pudo compilar la app: $(grep -v '^@@' "$SALIDA_APP" | tail -1)"
fi
RESULTADO_APP="$(grep '^@@' "$SALIDA_APP" | tail -1 | cut -c3-)"
APP="$(printf '%s' "$RESULTADO_APP" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const j=JSON.parse(d);console.log(j.compilada?`sí, compilada en ${j.segundos} s`:"no hizo falta (ya estaba al día con este commit)")}catch{console.log("no se pudo leer el resultado")}})')"
echo "[ok] app: $APP"

# ---------------------------------------------------------------------------
# Paso 4. Evitar la caché vieja
# ---------------------------------------------------------------------------

paso 4 "Evitar la caché vieja del navegador"
node --input-type=module -e "
import { cacheDeArchivo } from './server/api/estaticos.js';
for (const f of ['index.html', 'flutter_service_worker.js', 'version.json']) console.log('  ' + f + ': Cache-Control ' + cacheDeArchivo(f));
" || falla_paso "node (server/api/estaticos.js)" "no pude leer la configuración de caché del servidor"
echo "[ok] el servidor manda no-cache en esos tres archivos; la versión de la app lleva el commit y cambia en cada commit (se comprueba contra el servidor en marcha en el paso 6)"

# ---------------------------------------------------------------------------
# Paso 5. Reiniciar PM2 SIEMPRE (aunque no haya cambios) y comprobar
# ---------------------------------------------------------------------------

paso 5 "Reiniciar PM2"
reiniciar_pm2

# ---------------------------------------------------------------------------
# Paso 6. Esperar a que la API responda y revisar los logs
# ---------------------------------------------------------------------------

paso 6 "Esperar a la API (máximo 60 s) y revisar el log de PM2"
# Los puertos de la API (API_PORT): el que PM2 le dio al proceso, el del entorno, solo la línea API_PORT= del .env (sin leer nada más) y los de siempre (3011 y 3010)
PUERTOS="$({ pm2 jlist 2>/dev/null || true; } | node -e '
  let d = "";
  process.stdin.on("data", c => { d += c; }).on("end", () => {
    let lista = [];
    try { lista = JSON.parse(d.slice(d.indexOf("["), d.lastIndexOf("]") + 1)); } catch {}
    const p = lista.find(x => x.name === process.argv[1]);
    console.log(p?.pm2_env?.API_PORT ?? "");
  });' "$NOMBRE_PM2")"
LINEA_PUERTO="$(grep -E '^[[:space:]]*API_PORT=' .env 2>/dev/null | tail -1 | tr -d '\r' | sed -E 's/^[^=]*=//; s/[^0-9].*$//' || true)"
LISTA_PUERTOS="$(printf '%s\n' "$PUERTOS" "${API_PORT:-}" "$LINEA_PUERTO" 3011 3010 | grep -E '^[0-9]+$' | awk '!v[$0]++' | paste -sd, -)"
SALIDA_API="$(mktemp)"
if ! node server/verificarServidor.js --puertos "$LISTA_PUERTOS" --espera 60 2>&1 | tee "$SALIDA_API"; then
  echo "== Últimas líneas del log de PM2 ($NOMBRE_PM2) =="
  pm2 logs "$NOMBRE_PM2" --lines 40 --nostream 2>&1 || true
  if grep -q 'no respondió' "$SALIDA_API"; then
    falla_paso "node server/verificarServidor.js --puertos $LISTA_PUERTOS --espera 60" "la API no respondió en 60 s (mira el log de PM2 de arriba)"
  fi
  falla_paso "node server/verificarServidor.js" "el servidor responde, pero index.html, flutter_service_worker.js o version.json no están en no-cache (o la app no se sirve): $(grep -E 'MAL|HTTP' "$SALIDA_API" | head -3 | tr '\n' ';')"
fi
echo "== Últimas líneas del log de PM2 ($NOMBRE_PM2), con las migraciones =="
pm2 logs "$NOMBRE_PM2" --lines 40 --nostream 2>&1 | tail -40 || true
DATOS_API="$(grep '^@@' "$SALIDA_API" | tail -1 | cut -c3-)"
campo_api() { printf '%s' "$DATOS_API" | node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{try{const v=JSON.parse(d)[process.argv[1]];console.log(v??"")}catch{console.log("")}})' "$1"; }
VERSION_APP="$(campo_api version)"
API_ARRIBA="sí (127.0.0.1:$(campo_api puerto), commit del servidor $(campo_api commitServidor))"

# ---------------------------------------------------------------------------
# 9. Resumen
# ---------------------------------------------------------------------------

PASO="Resumen"
resumen
