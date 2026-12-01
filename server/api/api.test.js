import { ipPermitida, parsearRedes, normalizarIp, enmascararIp, middlewareRed, interpretarCidr, REDES_POR_DEFECTO } from './red.js';
import { firmarJwt, verificarJwt, secretoConfigurado, hashToken, generarCodigo, generarRefreshToken } from './tokens.js';
import { enmascararTexto, enmascararRut, cuentaPublica } from './mascara.js';
import { crearLimitador } from './limite.js';
import { emitirCodigo, verificarCodigo, descartarCodigo } from './sesiones.js';
import { parsearOrigenes } from './index.js';

describe('red permitida', () => {
  const redes = parsearRedes('');

  test('por defecto: red local 192.168.0.0/24, Tailscale y localhost', () => {
    for (const ip of ['192.168.0.15', '100.64.0.1', '100.127.255.254', '127.0.0.1', '::1', '::ffff:192.168.0.5', 'fd7a:115c:a1e0:ab12::1']) {
      expect(ipPermitida(ip, redes)).toBe(true);
    }
  });

  test('rechaza lo demás, incluidas IP públicas y otras redes privadas', () => {
    for (const ip of ['8.8.8.8', '192.168.1.5', '10.0.0.4', '100.128.0.1', '172.16.0.9', '2001:db8::1', 'no-es-una-ip', '']) {
      expect(ipPermitida(ip, redes)).toBe(false);
    }
  });

  test('APP_REDES_PERMITIDAS reemplaza la lista y las entradas inválidas se ignoran', () => {
    const propias = parsearRedes('10.0.0.0/8, basura, 300.1.1.1/8');
    expect(ipPermitida('10.1.2.3', propias)).toBe(true);
    expect(ipPermitida('192.168.0.15', propias)).toBe(false);
    expect(parsearRedes('basura')).toHaveLength(REDES_POR_DEFECTO.length);
    expect(interpretarCidr('192.168.0.0/33')).toBeNull();
  });

  test('normaliza IPv4 mapeada en IPv6 y enmascara para el log', () => {
    expect(normalizarIp('::FFFF:192.168.0.5')).toBe('192.168.0.5');
    expect(enmascararIp('192.168.0.5')).toBe('192.168.0.x');
  });

  function simular(req, redes) {
    const log = [];
    const res = { codigo: null, cuerpo: null, status(c) { this.codigo = c; return this; }, json(j) { this.cuerpo = j; return this; } };
    let siguio = false;
    middlewareRed({ redes, log: (t) => log.push(t) })({ headers: {}, socket: { remoteAddress: '192.168.0.9' }, method: 'GET', baseUrl: '/api/v1', path: '/resumen', ...req }, res, () => { siguio = true; });
    return { res, siguio, log };
  }

  test('cf-connecting-ip se rechaza siempre, aunque la IP del socket sea de la red local', () => {
    const r = simular({ headers: { 'cf-connecting-ip': '203.0.113.9' } }, redes);
    expect(r.siguio).toBe(false);
    expect(r.res.codigo).toBe(403);
    expect(r.res.cuerpo).toEqual({ error: { paso: 'red', causa: 'Solo accesible desde la red local o Tailscale' } });
    expect(r.log[0]).toContain('cloudflare');
  });

  test('una IP fuera de la red se rechaza sin guardar la IP completa; X-Forwarded-For no cuenta', () => {
    const r = simular({ socket: { remoteAddress: '203.0.113.9' }, headers: { 'x-forwarded-for': '192.168.0.1' } }, redes);
    expect(r.res.codigo).toBe(403);
    expect(r.log[0]).toContain('203.0.113.x');
    expect(r.log[0]).not.toContain('203.0.113.9');
    expect(simular({}, redes).siguio).toBe(true);
  });
});

describe('tokens', () => {
  const secreto = 'x'.repeat(40);

  test('firma y verificación; vence; firma manipulada; algoritmo none', () => {
    const t = firmarJwt({ sub: 'app', sid: 3 }, secreto, 900, 1_000_000);
    expect(verificarJwt(t, secreto, 1_000_000 + 1000).payload).toMatchObject({ sub: 'app', sid: 3 });
    expect(verificarJwt(t, secreto, 1_000_000 + 901_000)).toEqual({ ok: false, motivo: 'expirado' });
    expect(verificarJwt(t, 'otro-secreto'.repeat(5)).motivo).toBe('firma');
    expect(verificarJwt(`${t.split('.')[0]}.${t.split('.')[1]}.AAAA`, secreto).motivo).toBe('firma');
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"exp":99999999999}').toString('base64url')}.`;
    expect(verificarJwt(none, secreto).ok).toBe(false);
  });

  test('sin APP_JWT_SECRET (o corto) la API no se configura', () => {
    expect(secretoConfigurado({}).ok).toBe(false);
    expect(secretoConfigurado({ APP_JWT_SECRET: 'corto' }).ok).toBe(false);
    expect(secretoConfigurado({ APP_JWT_SECRET: secreto }).ok).toBe(true);
  });

  test('el refresh token se guarda hasheado y el código tiene 6 dígitos', () => {
    const r = generarRefreshToken();
    expect(hashToken(r)).toHaveLength(64);
    expect(hashToken(r)).not.toBe(r);
    expect(generarCodigo()).toMatch(/^\d{6}$/);
  });
});

describe('código de acceso', () => {
  test('un solo uso, vence a los 5 minutos y se anula tras 5 errores', () => {
    const c = emitirCodigo(1000);
    expect(verificarCodigo(c, 1000 + 60_000)).toEqual({ ok: true });
    expect(verificarCodigo(c, 1000 + 60_000).motivo).toBe('sin_codigo');

    const d = emitirCodigo(1000);
    expect(verificarCodigo(d, 1000 + 301_000).motivo).toBe('vencido');

    const e = emitirCodigo(1000);
    const malo = e === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) expect(verificarCodigo(malo, 2000).motivo).toBe('incorrecto');
    expect(verificarCodigo(malo, 2000).motivo).toBe('agotado');
    expect(verificarCodigo(e, 2000).motivo).toBe('sin_codigo');
    descartarCodigo();
  });
});

describe('límite de intentos', () => {
  test('5 intentos cada 15 minutos por IP', () => {
    const l = crearLimitador({ max: 5, ventanaMs: 15 * 60 * 1000 });
    for (let i = 0; i < 5; i++) expect(l.intentar('1.1.1.1', 1000).ok).toBe(true);
    expect(l.intentar('1.1.1.1', 2000).ok).toBe(false);
    expect(l.intentar('2.2.2.2', 2000).ok).toBe(true);
    expect(l.intentar('1.1.1.1', 1000 + 16 * 60 * 1000).ok).toBe(true);
  });
});

describe('datos sensibles', () => {
  test('RUT enmascarado y números largos solo con los últimos 4 dígitos', () => {
    expect(enmascararTexto('Transfer a 12.345.678-9 desde 4111 1111 1111 8263')).toBe('Transfer a 12.***.***-9 desde ****8263');
    expect(enmascararRut('12.345.678-k')).toBe('12.***.***-K');
    expect(cuentaPublica({ id: 1, nombre: 'Visa', tipo: 'tarjeta_credito', ultimos4: '8263' }).ultimos4).toBe('8263');
    expect(cuentaPublica({ id: 1, nombre: 'Visa', ultimos4: '4111111111118263' }).ultimos4).toBe('8263');
  });
});

describe('CORS', () => {
  test('la lista de orígenes sale de APP_ORIGENES', () => {
    expect(parsearOrigenes('http://localhost:8080/, https://app.ejemplo.cl')).toEqual(['http://localhost:8080', 'https://app.ejemplo.cl']);
    expect(parsearOrigenes('')).toEqual([]);
  });
});
