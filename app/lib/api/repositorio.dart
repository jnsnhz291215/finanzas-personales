import 'package:dio/dio.dart';

import '../config.dart';
import 'api_client.dart';
import 'modelos.dart';

/// Filtros de la lista de movimientos.
class FiltrosMovimientos {
  const FiltrosMovimientos({this.desde, this.hasta, this.categoriaId});

  final DateTime? desde;
  final DateTime? hasta;
  final int? categoriaId;

  bool get vacios => desde == null && hasta == null && categoriaId == null;

  FiltrosMovimientos copiar({DateTime? desde, DateTime? hasta, int? categoriaId, bool sinFechas = false, bool sinCategoria = false}) =>
      FiltrosMovimientos(
        desde: sinFechas ? null : (desde ?? this.desde),
        hasta: sinFechas ? null : (hasta ?? this.hasta),
        categoriaId: sinCategoria ? null : (categoriaId ?? this.categoriaId),
      );

  @override
  bool operator ==(Object other) => other is FiltrosMovimientos && other.desde == desde && other.hasta == hasta && other.categoriaId == categoriaId;

  @override
  int get hashCode => Object.hash(desde, hasta, categoriaId);
}

String fechaApi(DateTime f) => '${f.year.toString().padLeft(4, '0')}-${f.month.toString().padLeft(2, '0')}-${f.day.toString().padLeft(2, '0')}';

/// Todas las llamadas a la API, una función por endpoint de docs/API.md.
class Repositorio {
  Repositorio(this._api);

  final ApiClient _api;

  // Login sin contraseña
  Future<void> solicitarCodigo() async {
    await _api.post('/auth/solicitar-codigo', conAuth: false);
  }

  Future<Tokens> verificar(String codigo, {String? dispositivo}) async {
    final j = await _api.post('/auth/verificar', cuerpo: {'codigo': codigo, 'dispositivo': ?dispositivo}, conAuth: false);
    return Tokens.fromJson(j);
  }

  /// Cierra la sesión en el servidor (si falla, igual se cierra la local).
  Future<void> salir() async {
    await _api.post('/auth/salir');
  }

  // Borrado total (el código llega por Telegram y es distinto al del login)
  /// `tipo`: 'todo' (por defecto), 'movimientos' (solo los movimientos) o 'datos' (todo salvo cuentas y tarjetas).
  Future<void> solicitarBorrado({String tipo = 'todo'}) async {
    await _api.post('/sistema/borrado/solicitar', cuerpo: {'tipo': tipo});
  }

  Future<Map<String, dynamic>> confirmarBorrado({required String codigo, required String confirmacion, String tipo = 'todo'}) =>
      _api.post('/sistema/borrado/confirmar', cuerpo: {'codigo': codigo, 'confirmacion': confirmacion, 'tipo': tipo});

  // Lectura
  Future<Resumen> resumen(String mes) async => Resumen.fromJson(await _api.get('/resumen', consulta: {'mes': mes}));

  Future<PaginaMovimientos> movimientos({required int pagina, FiltrosMovimientos filtros = const FiltrosMovimientos(), int porPagina = 25}) async {
    final j = await _api.get('/movimientos', consulta: {
      'pagina': pagina,
      'por_pagina': porPagina,
      if (filtros.desde != null) 'desde': fechaApi(filtros.desde!),
      if (filtros.hasta != null) 'hasta': fechaApi(filtros.hasta!),
      if (filtros.categoriaId != null) 'categoria_id': filtros.categoriaId,
    });
    return PaginaMovimientos.fromJson(j);
  }

  Future<List<Categoria>> categorias() async {
    final j = await _api.get('/categorias');
    final lista = j['categorias'];
    return lista is List ? lista.whereType<Map>().map((e) => Categoria.fromJson(Map<String, dynamic>.from(e))).toList() : <Categoria>[];
  }

  Future<Cuotas> cuotas() async => Cuotas.fromJson(await _api.get('/cuotas'));

  Future<Deudas> deudas() async => Deudas.fromJson(await _api.get('/deudas'));

  Future<List<Abono>> abonos(int deudaId) async {
    final j = await _api.get('/cuotas/$deudaId/abonos');
    final lista = j['abonos'];
    return lista is List ? lista.whereType<Map>().map((e) => Abono.fromJson(Map<String, dynamic>.from(e))).toList() : <Abono>[];
  }

  // Escritura
  Future<Movimiento> crearMovimiento({
    required int cuentaId,
    required num monto,
    required String tipo,
    required String descripcion,
    required DateTime fecha,
    int? categoriaId,
  }) async {
    final j = await _api.post('/movimientos', cuerpo: {
      'cuenta_id': cuentaId,
      'monto': monto,
      'tipo': tipo,
      'descripcion': descripcion,
      'fecha': fechaApi(fecha),
      'categoria_id': ?categoriaId,
    });
    return Movimiento.fromJson(Map<String, dynamic>.from(j['movimiento'] as Map));
  }

  Future<void> eliminarMovimiento(int id) async {
    await _api.delete('/movimientos/$id');
  }

  /// Registra un abono. Con [crearTransferencia] la API crea también el movimiento de gasto en [cuentaId] y lo liga al abono (todo en una
  /// transacción); si no, se puede ligar a una transferencia ya registrada con [movimientoId].
  Future<void> registrarAbono(
    int deudaId, {
    required num monto,
    DateTime? fecha,
    bool crearTransferencia = false,
    int? cuentaId,
    int? movimientoId,
  }) async {
    await _api.post('/cuotas/$deudaId/abonos', cuerpo: {
      'monto': monto,
      if (fecha != null) 'fecha': fechaApi(fecha),
      if (crearTransferencia) 'crear_transferencia': true,
      if (crearTransferencia) 'cuenta_id': cuentaId,
      if (!crearTransferencia) 'movimiento_id': ?movimientoId,
    });
  }

  /// Crea un pago por partes con abonos libres («le debo 300 mil a mi mamá»).
  Future<void> crearAbonoLibre({required String acreedor, required num total, String? nombre}) async {
    await _api.post('/cuotas', cuerpo: {'acreedor': acreedor, 'total': total, 'nombre': ?nombre});
  }

  // Respaldos de ingresos
  Future<UltimosIngresos> ultimosIngresos() async => UltimosIngresos.fromJson(await _api.get('/ingresos/ultimos'));

  Future<List<RespaldoIngreso>> respaldos({String? tipo, int? anio}) async {
    final j = await _api.get('/respaldos-ingreso', consulta: {'tipo': ?tipo, 'anio': ?anio});
    final lista = j['respaldos'];
    return lista is List ? lista.whereType<Map>().map((e) => RespaldoIngreso.fromJson(Map<String, dynamic>.from(e))).toList() : <RespaldoIngreso>[];
  }

  /// Lee un archivo sin guardarlo: lo detectado y los ingresos que calzan.
  Future<DeteccionRespaldo> leerRespaldo(ArchivoSubido archivo) async {
    final form = FormData.fromMap({'archivo': MultipartFile.fromBytes(archivo.bytes, filename: archivo.nombre)});
    return DeteccionRespaldo.fromJson(await _api.post('/respaldos-ingreso/leer', cuerpo: form));
  }

  /// Guarda el respaldo con lo confirmado. [ligarA] liga a un ingreso existente; [crearIngreso] lo crea en [cuentaId] (nunca se crea solo).
  Future<String?> guardarRespaldo(ArchivoSubido archivo, {required Map<String, String> datos, int? ligarA, bool crearIngreso = false, int? cuentaId}) async {
    final form = FormData.fromMap({
      'archivo': MultipartFile.fromBytes(archivo.bytes, filename: archivo.nombre),
      ...datos,
      if (ligarA != null) 'ligar_movimiento_id': '$ligarA',
      if (crearIngreso) 'crear_ingreso': 'true',
      if (crearIngreso && cuentaId != null) 'cuenta_id': '$cuentaId',
    });
    final j = await _api.post('/respaldos-ingreso', cuerpo: form);
    return j['aviso'] is String ? j['aviso'] as String : null;
  }

  Future<void> editarRespaldo(int id, Map<String, dynamic> cambios) async {
    await _api.patch('/respaldos-ingreso/$id', cuerpo: cambios);
  }

  Future<void> borrarRespaldo(int id) async {
    await _api.delete('/respaldos-ingreso/$id');
  }

  Future<List<int>> bytesRespaldo(int id) => _api.getBytes('/respaldos-ingreso/$id/archivo');

  /// Un enlace firmado de 2 minutos para abrir el archivo en el navegador o el visor del sistema (URL completa).
  Future<String> enlaceRespaldo(int id) async {
    final j = await _api.post('/respaldos-ingreso/$id/enlace');
    return '$apiBase$prefijoApi${j['url']}';
  }

  /// Fija el ingreso base del plan de ahorro con el último sueldo.
  Future<void> usarUltimoSueldo() async {
    await _api.post('/ingresos/usar-ultimo-sueldo');
  }

  // Revisión en tabla de lo que está en espera (la misma de /pendientes en Telegram)
  Future<EnEspera> enEspera() async => EnEspera.fromJson(await _api.get('/cargas/en-espera'));

  /// Una acción sobre varios movimientos en espera: 'aceptar' | 'descartar' | 'categoria' | 'cuenta'. Devuelve cuántos se procesaron y cuántos se omitieron.
  Future<({int procesados, int omitidos, String? pagos})> accionEnEspera(String accion, List<int> ids, {int? categoriaId, int? cuentaId, bool recordar = false, bool buscarPagos = false}) async {
    final j = await _api.post('/cargas/en-espera/accion', cuerpo: {
      'accion': accion,
      'ids': ids,
      'categoria_id': ?categoriaId,
      'cuenta_id': ?cuentaId,
      if (recordar) 'recordar': true,
      if (buscarPagos) 'buscar_pagos': true,
    });
    final pagos = j['pagos'] is Map ? (j['pagos'] as Map)['texto'] : null;
    return (
      procesados: (j['procesados'] as num?)?.toInt() ?? 0,
      omitidos: j['omitidos'] is List ? (j['omitidos'] as List).length : 0,
      pagos: pagos is String && pagos.isNotEmpty ? pagos : null,
    );
  }

  /// El commit con que arrancó el servidor (público: /salud). null si no lo informa.
  Future<String?> commitDelServidor() async {
    final j = await _api.get('/salud');
    final c = j['commit'];
    return c is String && c.isNotEmpty && c != 'desconocido' ? c : null;
  }

  // Gastos fijos
  Future<GastosFijosMes> gastosFijos() async => GastosFijosMes.fromJson(await _api.get('/gastos-fijos'));

  Future<void> crearGastoFijo(Map<String, dynamic> datos) async {
    await _api.post('/gastos-fijos', cuerpo: datos);
  }

  Future<void> editarGastoFijo(int id, Map<String, dynamic> cambios) async {
    await _api.patch('/gastos-fijos/$id', cuerpo: cambios);
  }

  /// El «dato clave a buscar» de una compra en cuotas (vacío lo quita).
  Future<void> editarDatoClaveDeCuota(int id, String dato) async {
    await _api.patch('/cuotas/$id', cuerpo: {'dato_clave': dato});
  }

  Future<void> eliminarGastoFijo(int id) async {
    await _api.delete('/gastos-fijos/$id');
  }

  // Cargas
  Future<List<Carga>> cargas() async {
    final j = await _api.get('/cargas');
    final lista = j['cargas'];
    return lista is List ? lista.whereType<Map>().map((e) => Carga.fromJson(Map<String, dynamic>.from(e))).toList() : <Carga>[];
  }

  Future<Carga> carga(int id) async => Carga.fromJson(Map<String, dynamic>.from((await _api.get('/cargas/$id'))['carga'] as Map));

  /// Sube archivos y un texto opcional (por ejemplo «credito 8263»). Responde al instante: el análisis sigue en el servidor.
  Future<Carga> subirCarga({String texto = '', required List<ArchivoSubido> archivos}) async {
    final form = FormData.fromMap({
      if (texto.trim().isNotEmpty) 'texto': texto.trim(),
      'archivos': [for (final a in archivos) MultipartFile.fromBytes(a.bytes, filename: a.nombre)],
    });
    final j = await _api.post('/cargas', cuerpo: form);
    return Carga.fromJson(Map<String, dynamic>.from(j['carga'] as Map));
  }

  // Subir primero, analizar después: se abre la carga, se sube cada archivo (con su progreso) y solo con todos recibidos se inicia el análisis.
  /// Abre una carga («subiendo») con su texto opcional y devuelve su id.
  Future<int> abrirCarga({String texto = ''}) async {
    final j = await _api.post('/cargas', cuerpo: {if (texto.trim().isNotEmpty) 'texto': texto.trim()});
    return ((Map<String, dynamic>.from(j['carga'] as Map))['id'] as num).toInt();
  }

  /// Sube UN archivo a la carga; [alProgreso] avisa los bytes enviados y el total.
  Future<void> subirArchivoACarga(int cargaId, ArchivoSubido a, {void Function(int enviados, int total)? alProgreso}) async {
    final form = FormData.fromMap({'archivo': MultipartFile.fromBytes(a.bytes, filename: a.nombre)});
    await _api.post('/cargas/$cargaId/archivos', cuerpo: form, alEnviar: alProgreso);
  }

  /// «Todos recibidos»: el servidor empieza a analizar (en segundo plano) y avisa por Telegram al terminar.
  Future<void> iniciarCarga(int cargaId) async {
    await _api.post('/cargas/$cargaId/iniciar');
  }

  Future<void> reanalizarCarga(int cargaId) async {
    await _api.post('/cargas/$cargaId/reanalizar');
  }

  /// La respuesta a la pregunta única de la carga: de qué cuenta son los movimientos que quedaron sin cuenta.
  Future<int> asignarCuentaACarga(int cargaId, int cuentaId) async {
    final j = await _api.post('/cargas/$cargaId/cuenta', cuerpo: {'cuenta_id': cuentaId});
    return (j['asignados'] as num?)?.toInt() ?? 0;
  }

  Future<void> cancelarCarga(int id) async {
    await _api.post('/cargas/$id/cancelar');
  }

  // Cuentas y tarjetas
  /// Las cuentas y tarjetas activas agrupadas por origen (manual y automático), cada tarjeta bajo su cuenta.
  Future<CuentasAgrupadas> cuentasAgrupadas() async => CuentasAgrupadas.fromJson(await _api.get('/cuentas'));

  /// Alta manual de una cuenta o una tarjeta. [datos]: nombre, tipo, banco, titular, ultimos4, nombre_mostrar y, en una tarjeta, cuenta_id.
  Future<void> crearCuentaOTarjeta({required bool tarjeta, required Map<String, dynamic> datos}) async {
    await _api.post(tarjeta ? '/tarjetas' : '/cuentas', cuerpo: datos);
  }

  Future<void> editarCuentaOTarjeta(CuentaItem item, Map<String, dynamic> cambios) async {
    await _api.patch('${item.esTarjeta ? '/tarjetas' : '/cuentas'}/${item.id}', cuerpo: cambios);
  }

  /// Desactiva si tiene movimientos o datos que dependen de ella y la elimina si no. Devuelve 'desactivada' o 'eliminada'.
  Future<String> borrarCuentaOTarjeta(CuentaItem item) async {
    final j = await _api.delete('${item.esTarjeta ? '/tarjetas' : '/cuentas'}/${item.id}');
    return '${j['accion'] ?? ''}';
  }

  Future<void> vincularTarjeta(int tarjetaId, int cuentaId) async {
    await _api.post('/tarjetas/$tarjetaId/vincular', cuerpo: {'cuenta_id': cuentaId});
  }

  Future<void> desvincularTarjeta(int tarjetaId) async {
    await _api.delete('/tarjetas/$tarjetaId/vincular');
  }

  Future<void> marcarPrincipal(int id) async {
    await _api.patch('/cuentas/$id', cuerpo: {'es_principal': true});
  }

  Future<void> desligarTraspaso(int movimientoId) async {
    await _api.delete('/movimientos/$movimientoId/traspaso');
  }

  Future<AhorrosVista> ahorros() async => AhorrosVista.fromJson(await _api.get('/ahorros'));

  Future<VistaCaptura> leerCapturaAhorro(ArchivoSubido archivo) async {
    final form = FormData.fromMap({'archivo': MultipartFile.fromBytes(archivo.bytes, filename: archivo.nombre)});
    return VistaCaptura.fromJson(await _api.post('/ahorros/capturas', cuerpo: form));
  }

  Future<void> confirmarCapturaAhorro(ArchivoSubido archivo, {bool crearCuota = false, int? cuotasFaltan}) async {
    final form = FormData.fromMap({
      'archivo': MultipartFile.fromBytes(archivo.bytes, filename: archivo.nombre),
      'confirmar': 'true',
      if (crearCuota) 'crear_cuota': 'true',
      if (cuotasFaltan != null) 'cuotas_faltan': '$cuotasFaltan',
    });
    await _api.post('/ahorros/capturas', cuerpo: form);
  }

  Future<void> saldoManualAhorro({required String fecha, required num saldo, String? nota}) async {
    await _api.post('/ahorros/saldos', cuerpo: {'fecha': fecha, 'saldo': saldo, if (nota != null && nota.isNotEmpty) 'nota': nota});
  }

  Future<List<int>> bytesCaptura(int cuentaId, int id) => _api.getBytes('/ahorros/$cuentaId/archivo/$id');

  Future<Sincronizacion> iniciarSincronizacion({String modo = 'revisar', String? desde, String? hasta}) async {
    final j = await _api.post('/sincronizar', cuerpo: {
      'modo': modo,
      if (desde != null && desde.isNotEmpty) 'desde': desde,
      if (hasta != null && hasta.isNotEmpty) 'hasta': hasta,
    });
    return Sincronizacion.fromJson(j);
  }

  Future<List<Sincronizacion>> sincronizaciones() async {
    final j = await _api.get('/sincronizaciones');
    final lista = j['sincronizaciones'];
    return lista is List ? lista.whereType<Map>().map((e) => Sincronizacion.fromJson(Map<String, dynamic>.from(e))).toList() : <Sincronizacion>[];
  }

  Future<Sincronizacion> sincronizacion(int id) async {
    final j = await _api.get('/sincronizaciones/$id');
    return Sincronizacion.fromJson(Map<String, dynamic>.from(j['sincronizacion'] as Map));
  }

  Future<Sincronizacion> deshacerSincronizacion(int id) async {
    final j = await _api.post('/sincronizaciones/$id/deshacer');
    return Sincronizacion.fromJson(Map<String, dynamic>.from(j['sincronizacion'] as Map));
  }

  /// Las cuentas activas (GET /cuentas): id, nombre, tipo y sus últimos 4 dígitos.
  Future<List<Cuenta>> cuentas() async {
    final j = await _api.get('/cuentas');
    final lista = j['cuentas'];
    // La cuenta de crédito de una tarjeta no tiene movimientos propios: no se ofrece para elegir
    return lista is List ? lista.whereType<Map>().where((e) => e['tipo'] != 'cuenta_credito').map((e) => Cuenta.fromJson(Map<String, dynamic>.from(e))).toList() : <Cuenta>[];
  }
}
