/**
 * El texto de una carga («debito falabella», «credito 8263») dice de qué cuenta o tarjeta son los archivos que no traen su propia cuenta legible. Se busca por tipo
 * (débito, crédito, corriente, vista, ahorro), por banco o nombre, y por los últimos 4, sin importar mayúsculas ni tildes. Funciones puras (no tocan la base).
 *
 *   elegirCuentaPorTexto('debito falabella', cuentas) -> { estado: 'unica', cuenta, candidatos: [cuenta] }
 *   estados: 'unica' (una sola) · 'ambigua' (más de una) · 'ninguna' · 'sin_texto' (no dice nada útil)
 */

const norm = (t) => String(t ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

// Palabra del texto -> tipo de la tabla cuentas
const TIPOS = {
  debito: 'tarjeta_debito',
  credito: 'tarjeta_credito',
  corriente: 'cuenta_corriente', cte: 'cuenta_corriente',
  vista: 'cuenta_vista', rut: 'cuenta_vista',
  ahorro: 'cuenta_ahorro', ahorros: 'cuenta_ahorro'
};

// Palabras que no identifican nada
const VACIAS = new Set([
  'de', 'del', 'la', 'el', 'los', 'las', 'mi', 'mis', 'cuenta', 'cuentas', 'tarjeta', 'tarjetas', 'banco', 'cartola', 'cartolas', 'es', 'son', 'este', 'esta', 'estos', 'estas',
  'para', 'con', 'una', 'un', 'y', 'e', 'en', 'a', 'al', 'por', 'numero', 'nro', 'terminada', 'terminadas', 'termina', 'ultimos', 'digitos'
]);

/** Lo que dice el texto: { tipos: Set, digitos: [4 dígitos], palabras: [banco, nombre...] } */
export function leerTextoDeCarga(texto) {
  const partes = norm(texto).replace(/[^a-z0-9ñ ]+/g, ' ').split(/\s+/).filter(Boolean);
  const tipos = new Set();
  const digitos = [];
  const palabras = [];
  for (const p of partes) {
    if (TIPOS[p]) tipos.add(TIPOS[p]);
    else if (/^\d{4,19}$/.test(p)) digitos.push(p.slice(-4));
    else if (!VACIAS.has(p) && p.length >= 3) palabras.push(p);
  }
  return { tipos, digitos, palabras };
}

/**
 * `cuentas`: filas con { id, nombre, nombre_mostrar?, banco, tipo, ultimos4, ultimos4_cuenta, titular }. Calza cuando cumple TODO lo que dice el texto: el tipo (si lo dice), los
 * últimos 4 de la tarjeta o de la cuenta (si los dice) y cada palabra dentro de su nombre, banco o titular.
 */
export function elegirCuentaPorTexto(texto, cuentas) {
  const { tipos, digitos, palabras } = leerTextoDeCarga(texto);
  if (tipos.size === 0 && digitos.length === 0 && palabras.length === 0) return { estado: 'sin_texto', cuenta: null, candidatos: [] };
  const candidatos = cuentas.filter((c) => {
    if (tipos.size > 0 && !tipos.has(c.tipo)) return false;
    if (digitos.length > 0 && !digitos.some((d) => c.ultimos4 === d || c.ultimos4_cuenta === d)) return false;
    const pajar = norm(`${c.nombre} ${c.nombre_mostrar ?? ''} ${c.banco ?? ''} ${c.titular ?? ''}`);
    return palabras.every((p) => pajar.includes(p));
  });
  if (candidatos.length === 1) return { estado: 'unica', cuenta: candidatos[0], candidatos };
  return { estado: candidatos.length === 0 ? 'ninguna' : 'ambigua', cuenta: null, candidatos };
}
