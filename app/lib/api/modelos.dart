// Modelos de las respuestas de la API (ver docs/API.md). Todo se lee de forma tolerante: un campo que falte no rompe la pantalla.

num _num(Object? v) => v is num ? v : (num.tryParse('$v') ?? 0);
int _int(Object? v) => _num(v).toInt();
String? _txt(Object? v) => v == null ? null : '$v';
List<Map<String, dynamic>> _lista(Object? v) =>
    v is List ? v.whereType<Map>().map((e) => Map<String, dynamic>.from(e)).toList() : <Map<String, dynamic>>[];

class Cuenta {
  const Cuenta({required this.id, required this.nombre, this.tipo, this.banco, this.titular, this.ultimos4, this.predeterminada = false});

  final int id;
  final String nombre;
  final String? tipo;
  final String? banco;
  final String? titular;

  /// Una tarjeta se muestra solo con sus últimos 4 dígitos.
  final String? ultimos4;

  /// La cuenta que se usa por defecto al registrar un gasto.
  final bool predeterminada;

  factory Cuenta.fromJson(Map<String, dynamic> j) => Cuenta(
        id: _int(j['id']),
        nombre: _txt(j['nombre']) ?? 'Cuenta',
        tipo: _txt(j['tipo']),
        banco: _txt(j['banco']),
        titular: _txt(j['titular']),
        ultimos4: _txt(j['ultimos4']),
        predeterminada: j['predeterminada'] == true,
      );

  String get etiqueta => ultimos4 == null ? nombre : '$nombre ····$ultimos4';
}

class Categoria {
  const Categoria({required this.id, required this.nombre});

  final int id;
  final String nombre;

  factory Categoria.fromJson(Map<String, dynamic> j) => Categoria(id: _int(j['id']), nombre: _txt(j['nombre']) ?? '');
}

class GastoCategoria {
  const GastoCategoria({required this.categoria, required this.total});

  final String categoria;
  final num total;

  factory GastoCategoria.fromJson(Map<String, dynamic> j) => GastoCategoria(categoria: _txt(j['categoria']) ?? 'Sin categoría', total: _num(j['total']));
}

class Tarjeta {
  const Tarjeta({required this.nombre, this.ultimos4, required this.usado, this.cupo, this.disponible, this.porcentaje});

  final String nombre;
  final String? ultimos4;
  final num usado;
  final num? cupo;
  final num? disponible;
  final int? porcentaje;

  factory Tarjeta.fromJson(Map<String, dynamic> j) => Tarjeta(
        nombre: _txt(j['nombre']) ?? 'Tarjeta',
        ultimos4: _txt(j['ultimos4']),
        usado: _num(j['usado']),
        cupo: j['cupo'] == null ? null : _num(j['cupo']),
        disponible: j['disponible'] == null ? null : _num(j['disponible']),
        porcentaje: j['porcentaje'] == null ? null : _int(j['porcentaje']),
      );
}

/// Los gastos fijos de un mes: cada uno con su estado y los totales.
class GastosFijosMes {
  const GastosFijosMes({required this.mes, required this.gastos, required this.total, required this.cobrado, required this.pendiente});

  final String mes;
  final List<GastoFijo> gastos;

  /// Lo que se cobra en el mes (lo ya cobrado más lo pendiente), lo cobrado y lo pendiente.
  final num total;
  final num cobrado;
  final num pendiente;

  factory GastosFijosMes.fromJson(Map<String, dynamic> j) {
    final t = j['totales'] is Map ? Map<String, dynamic>.from(j['totales'] as Map) : const <String, dynamic>{};
    return GastosFijosMes(
      mes: _txt(j['mes']) ?? '',
      gastos: _lista(j['gastos']).map(GastoFijo.fromJson).toList(),
      total: _num(t['total']),
      cobrado: _num(t['cobrado']),
      pendiente: _num(t['pendiente']),
    );
  }
}

/// Un gasto fijo (arriendo, Netflix...) con su estado del mes. Los pagos por partes no son gastos fijos.
class GastoFijo {
  const GastoFijo({
    required this.id,
    required this.nombre,
    required this.monto,
    required this.montoAproximado,
    required this.frecuencia,
    required this.activo,
    required this.estado,
    this.categoriaId,
    this.categoria,
    this.cuentaId,
    this.cuenta,
    this.diaPago,
    this.mesInicio,
    this.glosa,
    this.destinatario,
    this.datoClave,
    this.fechaEsperada,
    this.atrasado = false,
    this.fechaCobro,
    this.montoCobrado,
    this.cobroDistinto,
  });

  final int id;
  final String nombre;
  final num monto;
  final bool montoAproximado;
  final String frecuencia;
  final bool activo;

  /// 'cobrado' | 'pendiente' | 'pausado' | 'no_aplica'
  final String estado;
  final int? categoriaId;
  final String? categoria;
  final int? cuentaId;
  final String? cuenta;
  final int? diaPago;
  final int? mesInicio;

  /// La glosa con que se reconoce en las cartolas (opcional).
  final String? glosa;

  /// La persona a quien se le paga o se le transfiere (opcional).
  final String? destinatario;

  /// «Dato clave a buscar»: con él se buscan primero sus pagos en las cartolas (opcional).
  final String? datoClave;
  final String? fechaEsperada;
  final bool atrasado;
  final String? fechaCobro;
  final num? montoCobrado;

  /// Hay un cobro con su glosa pero con otro monto: no se da por cobrado.
  final num? cobroDistinto;

  factory GastoFijo.fromJson(Map<String, dynamic> j) => GastoFijo(
        id: _int(j['id']),
        nombre: _txt(j['nombre']) ?? '',
        monto: _num(j['monto']),
        montoAproximado: j['monto_aproximado'] == true,
        frecuencia: _txt(j['frecuencia']) ?? 'mensual',
        activo: j['activo'] != false,
        estado: _txt(j['estado']) ?? 'pendiente',
        categoriaId: j['categoria_id'] == null ? null : _int(j['categoria_id']),
        categoria: _txt(j['categoria']),
        cuentaId: j['cuenta_id'] == null ? null : _int(j['cuenta_id']),
        cuenta: _txt(j['cuenta']),
        diaPago: j['dia_pago'] == null ? null : _int(j['dia_pago']),
        mesInicio: j['mes_inicio'] == null ? null : _int(j['mes_inicio']),
        glosa: _txt(j['glosa']),
        destinatario: _txt(j['destinatario']),
        datoClave: _txt(j['dato_clave']),
        fechaEsperada: _txt(j['fecha_esperada']),
        atrasado: j['atrasado'] == true,
        fechaCobro: _txt(j['fecha_cobro']),
        montoCobrado: j['monto_cobrado'] == null ? null : _num(j['monto_cobrado']),
        cobroDistinto: j['cobro_distinto'] is Map ? _num((j['cobro_distinto'] as Map)['monto']) : null,
      );
}

class Resumen {
  const Resumen({
    required this.mes,
    required this.ingresos,
    required this.gastos,
    required this.saldo,
    required this.gastosPorCategoria,
    required this.tarjetas,
    this.plan,
    this.gastosFijos,
    this.ultimoSueldo,
    this.totalDebes,
    this.totalTeDeben,
    this.avisoPrincipal,
    this.cuentaPrincipal,
    this.otrosAbonos,
    this.ahorroTotal,
    this.ahorroSinDatos = false,
    this.muestraAhorro = false,
  });

  final String mes;
  final num ingresos;
  final num gastos;
  final num saldo;
  final List<GastoCategoria> gastosPorCategoria;
  final List<Tarjeta> tarjetas;

  /// El resumen del plan de ahorro del mes tal como lo entrega la API (null si no está configurado).
  final Map<String, dynamic>? plan;

  /// Los gastos fijos del mes: total (cobrado + pendiente), cobrado y pendiente (null si la API no los trae).
  final Map<String, dynamic>? gastosFijos;

  /// El último sueldo guardado (null si todavía no hay).
  final UltimoIngreso? ultimoSueldo;

  /// Lo que debes (saldos de los pagos por partes) y lo que te deben, como dos datos separados (null si la API no los trae).
  final num? totalDebes;
  final num? totalTeDeben;
  final String? avisoPrincipal;
  final String? cuentaPrincipal;
  final num? otrosAbonos;
  final num? ahorroTotal;
  final bool ahorroSinDatos;
  final bool muestraAhorro;

  factory Resumen.fromJson(Map<String, dynamic> j) => Resumen(
        mes: _txt(j['mes']) ?? '',
        ingresos: _num(j['ingresos']),
        gastos: _num(j['gastos']),
        saldo: _num(j['saldo']),
        gastosPorCategoria: _lista(j['gastos_por_categoria']).map(GastoCategoria.fromJson).toList(),
        tarjetas: _lista(j['tarjetas']).map(Tarjeta.fromJson).toList(),
        plan: j['plan'] is Map ? Map<String, dynamic>.from(j['plan'] as Map) : null,
        gastosFijos: j['gastos_fijos'] is Map ? Map<String, dynamic>.from(j['gastos_fijos'] as Map) : null,
        ultimoSueldo: UltimoIngreso.desde(j['ultimo_sueldo']),
        totalDebes: j['deudas'] is Map ? _num((j['deudas'] as Map)['debes']) : null,
        totalTeDeben: j['deudas'] is Map ? _num((j['deudas'] as Map)['te_deben']) : null,
        avisoPrincipal: _txt(j['aviso_principal']),
        cuentaPrincipal: j['cuenta_principal'] is Map ? _txt((j['cuenta_principal'] as Map)['nombre']) : null,
        otrosAbonos: j['otros_abonos'] == null ? null : _num(j['otros_abonos']),
        ahorroTotal: j['ahorro'] is Map && (j['ahorro'] as Map)['sin_datos'] != true ? _num((j['ahorro'] as Map)['saldo']) : null,
        ahorroSinDatos: j['ahorro'] is Map && (j['ahorro'] as Map)['sin_datos'] == true,
        muestraAhorro: j['ahorro'] is Map,
      );
}

class Movimiento {
  const Movimiento({
    required this.id,
    required this.fecha,
    required this.descripcion,
    required this.monto,
    required this.tipo,
    required this.tipoMovimiento,
    this.categoria,
    this.cuenta,
    this.cuentaDestino,
    this.tieneComprobante = false,
    this.esPrestamo = false,
    this.traspasoId,
    this.ahorroTipo,
  });

  final int id;
  final String fecha; // AAAA-MM-DD
  final String descripcion;
  final num monto;
  final String tipo; // cargo | abono
  final String tipoMovimiento;
  final Categoria? categoria;
  final Cuenta? cuenta;
  final Cuenta? cuentaDestino;
  final bool tieneComprobante;
  final bool esPrestamo;
  final String? traspasoId;
  final String? ahorroTipo;

  bool get esCargo => tipo == 'cargo';

  factory Movimiento.fromJson(Map<String, dynamic> j) => Movimiento(
        id: _int(j['id']),
        fecha: _txt(j['fecha']) ?? '',
        descripcion: _txt(j['descripcion']) ?? '',
        monto: _num(j['monto']),
        tipo: _txt(j['tipo']) ?? 'cargo',
        tipoMovimiento: _txt(j['tipo_movimiento']) ?? 'compra',
        categoria: j['categoria'] is Map ? Categoria.fromJson(Map<String, dynamic>.from(j['categoria'] as Map)) : null,
        cuenta: j['cuenta'] is Map ? Cuenta.fromJson(Map<String, dynamic>.from(j['cuenta'] as Map)) : null,
        cuentaDestino: j['cuenta_destino'] is Map ? Cuenta.fromJson(Map<String, dynamic>.from(j['cuenta_destino'] as Map)) : null,
        tieneComprobante: j['tiene_comprobante'] == true,
        esPrestamo: j['es_prestamo'] == true,
        traspasoId: _txt(j['traspaso_id']),
        ahorroTipo: j['ahorro'] is Map ? _txt((j['ahorro'] as Map)['tipo']) : null,
      );
}

class PaginaMovimientos {
  const PaginaMovimientos({required this.pagina, required this.paginas, required this.total, required this.movimientos});

  final int pagina;
  final int paginas;
  final int total;
  final List<Movimiento> movimientos;

  bool get hayMas => pagina < paginas;

  factory PaginaMovimientos.fromJson(Map<String, dynamic> j) => PaginaMovimientos(
        pagina: _int(j['pagina']),
        paginas: _int(j['paginas']),
        total: _int(j['total']),
        movimientos: _lista(j['movimientos']).map(Movimiento.fromJson).toList(),
      );
}

class Compra {
  const Compra({
    required this.id,
    required this.nombre,
    required this.nombreReal,
    required this.acreedor,
    required this.montoCuota,
    required this.totalCuotas,
    required this.cuotasPagadas,
    required this.pagado,
    required this.seDebe,
    required this.terminada,
    this.grupoId,
    this.deCartola = false,
    this.cuotasDetalle = const [],
    this.datoClave,
    this.notaContador,
  });

  final int id;

  /// Cuando la cuota x/y de la cartola y los pagos encontrados no coinciden: se usa la de la cartola y esta nota lo explica.
  final String? notaContador;

  /// «Dato clave a buscar» (por ejemplo «Vivian»): al calzar pagos se buscan primero los movimientos cuya glosa o destinatario lo contenga.
  final String? datoClave;

  /// ¿Sale de las cartolas de una tarjeta de crédito? Entonces cada cuota tiene su estado y el contador sigue los pagos encontrados.
  final bool deCartola;

  /// El estado de cada cuota: pagada, facturada sin vencer, facturada impaga, futura o sin cartola.
  final List<CuotaDetalle> cuotasDetalle;

  /// El nombre con que se muestra (nombre_mostrar o, si no hay, el real).
  final String nombre;
  final String nombreReal;
  final String acreedor;
  final num montoCuota;
  final int totalCuotas;
  final int cuotasPagadas;
  final num pagado;
  final num seDebe;
  final bool terminada;
  final int? grupoId;

  bool get tieneOtroNombre => nombre.trim().toLowerCase() != nombreReal.trim().toLowerCase();
  double get progreso => totalCuotas <= 0 ? 0 : (cuotasPagadas / totalCuotas).clamp(0, 1).toDouble();

  factory Compra.fromJson(Map<String, dynamic> j) => Compra(
        id: _int(j['id']),
        nombre: _txt(j['nombre']) ?? '',
        nombreReal: _txt(j['nombre_real']) ?? _txt(j['nombre']) ?? '',
        acreedor: _txt(j['acreedor']) ?? '',
        montoCuota: _num(j['monto_cuota']),
        totalCuotas: _int(j['total_cuotas']),
        cuotasPagadas: _int(j['cuotas_pagadas']),
        pagado: _num(j['pagado']),
        seDebe: _num(j['se_debe']),
        terminada: j['terminada'] == true,
        grupoId: j['grupo_id'] == null ? null : _int(j['grupo_id']),
        deCartola: j['de_cartola'] == true,
        datoClave: _txt(j['dato_clave']),
        notaContador: _txt(j['nota_contador']),
        cuotasDetalle: _lista(j['cuotas_detalle']).map(CuotaDetalle.fromJson).toList(),
      );
}

/// El estado de una cuota de un pago por partes.
class CuotaDetalle {
  const CuotaDetalle({required this.numero, required this.estado, this.fechaCargo, this.vencimiento, this.pagoFecha, this.pagoMovimientoId, this.pagoOrigen, this.anterior = false});

  final int numero;

  /// 'pagada' | 'facturada_sin_vencer' | 'facturada_impaga' | 'futura' | 'sin_cartola'
  final String estado;
  final String? fechaCargo;
  final String? vencimiento;
  final String? pagoFecha;
  final int? pagoMovimientoId;
  final String? pagoOrigen;

  /// Se pagó antes de la primera cartola cargada.
  final bool anterior;

  String get etiqueta => switch (estado) {
        'pagada' => 'Pagada',
        'facturada_sin_vencer' => 'Facturada, sin vencer',
        'facturada_impaga' => 'Facturada, impaga',
        'sin_cartola' => 'Sin cartola',
        _ => 'Futura',
      };

  factory CuotaDetalle.fromJson(Map<String, dynamic> j) {
    final pago = j['pago'] is Map ? Map<String, dynamic>.from(j['pago'] as Map) : const <String, dynamic>{};
    return CuotaDetalle(
      numero: _int(j['numero']),
      estado: _txt(j['estado']) ?? 'futura',
      fechaCargo: _txt(j['fecha_cargo']),
      vencimiento: _txt(j['vencimiento']),
      pagoFecha: _txt(pago['fecha']),
      pagoMovimientoId: pago['movimiento_id'] == null ? null : _int(pago['movimiento_id']),
      pagoOrigen: _txt(pago['origen']),
      anterior: j['anterior'] == true,
    );
  }
}

class GrupoCuotas {
  const GrupoCuotas({
    required this.id,
    required this.nombre,
    required this.acreedor,
    required this.cuotaMensual,
    required this.pagado,
    required this.seDebe,
    required this.compras,
  });

  final int id;
  final String nombre;
  final String acreedor;
  final num cuotaMensual;
  final num pagado;
  final num seDebe;
  final List<int> compras;

  factory GrupoCuotas.fromJson(Map<String, dynamic> j) => GrupoCuotas(
        id: _int(j['id']),
        nombre: _txt(j['nombre']) ?? '',
        acreedor: _txt(j['acreedor']) ?? '',
        cuotaMensual: _num(j['cuota_mensual']),
        pagado: _num(j['pagado']),
        seDebe: _num(j['se_debe']),
        compras: j['compras'] is List ? (j['compras'] as List).map(_int).toList() : <int>[],
      );
}

class TitularCuotas {
  const TitularCuotas({required this.titular, required this.pagado, required this.seDebe});

  final String titular;
  final num pagado;
  final num seDebe;

  factory TitularCuotas.fromJson(Map<String, dynamic> j) => TitularCuotas(titular: _txt(j['titular']) ?? '', pagado: _num(j['pagado']), seDebe: _num(j['se_debe']));
}

class Cuotas {
  const Cuotas({
    required this.compras,
    required this.grupos,
    required this.titulares,
    required this.totalPagado,
    required this.totalSeDebe,
    this.abonosLibres = const [],
    this.prestamosQueDebes = const [],
    this.totalGeneralSeDebe = 0,
  });

  final List<Compra> compras;

  /// Los pagos por partes con abonos libres y los préstamos que debes.
  final List<PagoLibre> abonosLibres;
  final List<PrestamoQueDebes> prestamosQueDebes;

  /// Lo que se debe en total: cuotas fijas, abonos libres y préstamos que debes.
  final num totalGeneralSeDebe;
  final List<GrupoCuotas> grupos;
  final List<TitularCuotas> titulares;
  final num totalPagado;
  final num totalSeDebe;

  factory Cuotas.fromJson(Map<String, dynamic> j) {
    final total = j['total'] is Map ? Map<String, dynamic>.from(j['total'] as Map) : <String, dynamic>{};
    return Cuotas(
      compras: _lista(j['compras']).map(Compra.fromJson).toList(),
      grupos: _lista(j['grupos']).map(GrupoCuotas.fromJson).toList(),
      titulares: _lista(j['titulares']).map(TitularCuotas.fromJson).toList(),
      totalPagado: _num(total['pagado']),
      totalSeDebe: _num(total['se_debe']),
      abonosLibres: _lista(j['abonos_libres']).map(PagoLibre.fromJson).toList(),
      prestamosQueDebes: _lista(j['prestamos_que_debes']).map(PrestamoQueDebes.fromJson).toList(),
      totalGeneralSeDebe: _num((j['total_general'] is Map ? (j['total_general'] as Map)['se_debe'] : null) ?? total['se_debe']),
    );
  }
}

/// Algo que te deben (un préstamo que hiciste).
class TeDeben {
  const TeDeben({required this.persona, required this.saldo, required this.prestado, required this.pagado});

  final String persona;
  final num saldo;
  final num prestado;
  final num pagado;

  factory TeDeben.fromJson(Map<String, dynamic> j) =>
      TeDeben(persona: _txt(j['persona']) ?? '', saldo: _num(j['saldo']), prestado: _num(j['prestado']), pagado: _num(j['pagado']));
}

/// Un pago por partes con abonos libres (por ejemplo «le debo 300 mil a mi mamá»): lo que debes, con sus abonos. Viene de `abonos_libres` de GET /cuotas.
class PagoLibre {
  const PagoLibre({
    required this.id,
    required this.persona,
    this.descripcion,
    required this.montoTotal,
    required this.abonado,
    required this.pendiente,
    this.ultimoAbono,
    this.terminada = false,
  });

  final int id;

  /// A quién se le debe.
  final String persona;

  /// El nombre con que lo llamas (nombre_mostrar), si le pusiste uno.
  final String? descripcion;
  final num montoTotal;
  final num abonado;
  final num pendiente;
  final String? ultimoAbono;
  final bool terminada;

  double get progreso => montoTotal <= 0 ? 0.0 : (abonado / montoTotal).clamp(0, 1).toDouble();

  factory PagoLibre.fromJson(Map<String, dynamic> j) => PagoLibre(
        id: _int(j['id']),
        persona: _txt(j['acreedor']) ?? _txt(j['nombre_real']) ?? '',
        descripcion: _txt(j['nombre_mostrar']),
        montoTotal: _num(j['total']),
        abonado: _num(j['pagado']),
        pendiente: _num(j['saldo']),
        ultimoAbono: _txt(j['ultimo_pago']),
        terminada: j['terminada'] == true,
      );
}

/// Un préstamo que debes (saldo a favor de otra persona): solo se muestra.
class PrestamoQueDebes {
  const PrestamoQueDebes({required this.persona, required this.saldo});

  final String persona;
  final num saldo;

  factory PrestamoQueDebes.fromJson(Map<String, dynamic> j) => PrestamoQueDebes(persona: _txt(j['persona']) ?? '', saldo: _num(j['saldo']));
}

/// Lo que te deben (préstamos que hiciste). Lo que tú debes está en [Cuotas] (Pagos por partes).
class Deudas {
  const Deudas({required this.teDeben, required this.totalTeDeben});

  final List<TeDeben> teDeben;
  final num totalTeDeben;

  factory Deudas.fromJson(Map<String, dynamic> j) => Deudas(
        teDeben: _lista(j['te_deben']).map(TeDeben.fromJson).toList(),
        totalTeDeben: _num(j['total_te_deben']),
      );
}

class Abono {
  const Abono({required this.id, required this.monto, required this.fecha, this.movimientoId, required this.conComprobante});

  final int id;
  final num monto;
  final String fecha;
  final int? movimientoId;
  final bool conComprobante;

  factory Abono.fromJson(Map<String, dynamic> j) => Abono(
        id: _int(j['id']),
        monto: _num(j['monto']),
        fecha: _txt(j['fecha']) ?? '',
        movimientoId: j['movimiento_id'] == null ? null : _int(j['movimiento_id']),
        conComprobante: j['con_comprobante'] == true,
      );
}

/// Los tokens que entrega el login y el refresco.
class Tokens {
  const Tokens({required this.acceso, required this.refresco});

  final String acceso;
  final String refresco;

  factory Tokens.fromJson(Map<String, dynamic> j) => Tokens(acceso: '${j['access_token']}', refresco: '${j['refresh_token']}');
}

// ---------------------------------------------------------------------------
// Cuentas y tarjetas
// ---------------------------------------------------------------------------

const tiposDeCuenta = {
  'cuenta_corriente': 'Cuenta corriente',
  'cuenta_vista': 'Cuenta vista',
  'cuenta_ahorro': 'Cuenta de ahorro',
  'ahorro': 'Ahorro',
};

const tiposDeTarjeta = {
  'tarjeta_credito': 'Tarjeta de crédito',
  'tarjeta_debito': 'Tarjeta de débito',
};

String etiquetaDeTipo(String? tipo) =>
    tiposDeCuenta[tipo] ?? tiposDeTarjeta[tipo] ?? (tipo == 'efectivo' ? 'Efectivo' : (tipo == 'cuenta_credito' ? 'Cuenta de crédito' : (tipo ?? '')));

/// El cupo y los saldos de la cartola más reciente de una cuenta de crédito.
class CreditoInfo {
  const CreditoInfo({this.cupoTotal, this.cupoUtilizado, this.cupoDisponible, this.montoFacturado, this.montoMinimo, this.fechaFacturacion, this.fechaVencimiento});

  final num? cupoTotal;
  final num? cupoUtilizado;
  final num? cupoDisponible;
  final num? montoFacturado;
  final num? montoMinimo;
  final String? fechaFacturacion;
  final String? fechaVencimiento;

  bool get vacio => cupoTotal == null && cupoUtilizado == null && cupoDisponible == null && montoFacturado == null;

  static CreditoInfo? desde(Object? j) {
    if (j is! Map) return null;
    num? n(Object? v) => v == null ? null : _num(v);
    return CreditoInfo(
      cupoTotal: n(j['cupo_total']),
      cupoUtilizado: n(j['cupo_utilizado']),
      cupoDisponible: n(j['cupo_disponible']),
      montoFacturado: n(j['monto_facturado']),
      montoMinimo: n(j['monto_minimo']),
      fechaFacturacion: _txt(j['fecha_facturacion']),
      fechaVencimiento: _txt(j['fecha_vencimiento']),
    );
  }
}

/// Una cuenta o una tarjeta de GET /cuentas. Una tarjeta puede estar sola o vinculada a una cuenta; una cuenta trae sus tarjetas en [tarjetas].
class CuentaItem {
  const CuentaItem({
    required this.id,
    required this.nombre,
    required this.nombreReal,
    required this.tipo,
    required this.esTarjeta,
    required this.origen,
    this.nombreMostrar,
    this.banco,
    this.titular,
    this.ultimos4,
    this.activa = true,
    this.cuentaVinculadaId,
    this.cuentaVinculadaNombre,
    this.sugeridaCuentaId,
    this.sugeridaCuentaNombre,
    this.movimientos = 0,
    this.tarjetas = const [],
    this.esPrincipal = false,
    this.historialDesde,
    this.credito,
    this.tarjetasDeOtroOrigen = const [],
  });

  final int id;

  /// Cupo y saldos (en una cuenta de crédito, o en la tarjeta vinculada a una).
  final CreditoInfo? credito;

  /// Las tarjetas vinculadas a esta cuenta que están en otra pestaña (por ejemplo una tarjeta manual con su cuenta de crédito automática).
  final List<String> tarjetasDeOtroOrigen;

  /// El nombre con que se muestra (el de mostrar si lo hay).
  final String nombre;
  final String nombreReal;
  final String? nombreMostrar;
  final String tipo;
  final bool esTarjeta;

  /// 'manual' (la creaste tú) o 'automatico' (la creó una cartola).
  final String origen;
  final String? banco;
  final String? titular;
  final String? ultimos4;
  final bool activa;
  final int? cuentaVinculadaId;
  final String? cuentaVinculadaNombre;

  /// Una cuenta que parece ser la de esta tarjeta (nunca se vincula sola).
  final int? sugeridaCuentaId;
  final String? sugeridaCuentaNombre;
  final int movimientos;
  final List<CuentaItem> tarjetas;
  final bool esPrincipal;
  final String? historialDesde;

  bool get esAutomatica => origen == 'automatico';

  String get etiqueta => ultimos4 == null ? nombre : '$nombre ····$ultimos4';

  factory CuentaItem.fromJson(Map<String, dynamic> j) {
    final vinculada = j['cuenta_vinculada'] is Map ? Map<String, dynamic>.from(j['cuenta_vinculada'] as Map) : null;
    final sugerida = j['vinculo_sugerido'] is Map ? Map<String, dynamic>.from(j['vinculo_sugerido'] as Map) : null;
    return CuentaItem(
      id: _int(j['id']),
      nombre: _txt(j['nombre']) ?? 'Sin nombre',
      nombreReal: _txt(j['nombre_real']) ?? _txt(j['nombre']) ?? 'Sin nombre',
      nombreMostrar: _txt(j['nombre_mostrar']),
      tipo: _txt(j['tipo']) ?? '',
      esTarjeta: j['clase'] == 'tarjeta',
      origen: j['origen'] == 'automatico' ? 'automatico' : 'manual',
      banco: _txt(j['banco']),
      titular: _txt(j['titular']),
      ultimos4: _txt(j['ultimos4']),
      activa: j['activa'] != false,
      cuentaVinculadaId: j['cuenta_vinculada_id'] == null ? null : _int(j['cuenta_vinculada_id']),
      cuentaVinculadaNombre: vinculada == null ? null : _txt(vinculada['nombre']),
      sugeridaCuentaId: sugerida == null ? null : _int(sugerida['cuenta_id']),
      sugeridaCuentaNombre: sugerida == null ? null : _txt(sugerida['nombre']),
      movimientos: _int(j['movimientos']),
      tarjetas: _lista(j['tarjetas']).map(CuentaItem.fromJson).toList(),
      esPrincipal: j['es_principal'] == true,
      historialDesde: _txt(j['historial_desde']),
      credito: CreditoInfo.desde(j['credito'] ?? vinculada?['credito']),
      tarjetasDeOtroOrigen: _lista(j['tarjetas_de_otro_origen']).map((t) => '${_txt(t['nombre']) ?? ''}${_txt(t['ultimos4']) == null ? '' : ' ····${_txt(t['ultimos4'])}'}').toList(),
    );
  }
}

/// Lo de un origen: cuentas con sus tarjetas y las tarjetas que no están bajo una cuenta de esta pestaña.
class GrupoOrigen {
  const GrupoOrigen({required this.cuentas, required this.sinCuenta});

  final List<CuentaItem> cuentas;
  final List<CuentaItem> sinCuenta;

  bool get vacio => cuentas.isEmpty && sinCuenta.isEmpty;

  factory GrupoOrigen.fromJson(Object? j) {
    final m = j is Map ? Map<String, dynamic>.from(j) : <String, dynamic>{};
    return GrupoOrigen(
      cuentas: _lista(m['cuentas']).map(CuentaItem.fromJson).toList(),
      sinCuenta: _lista(m['sin_cuenta']).map(CuentaItem.fromJson).toList(),
    );
  }
}

/// GET /cuentas completo: agrupado por origen y la lista de todas las cuentas (sin tarjetas) para elegir a cuál vincular.
class CuentasAgrupadas {
  const CuentasAgrupadas({required this.manual, required this.automatico, required this.cuentasParaVincular});

  final GrupoOrigen manual;
  final GrupoOrigen automatico;
  final List<CuentaItem> cuentasParaVincular;

  factory CuentasAgrupadas.fromJson(Map<String, dynamic> j) {
    final agrupado = j['agrupado'] is Map ? Map<String, dynamic>.from(j['agrupado'] as Map) : <String, dynamic>{};
    return CuentasAgrupadas(
      manual: GrupoOrigen.fromJson(agrupado['manual']),
      automatico: GrupoOrigen.fromJson(agrupado['automatico']),
      cuentasParaVincular: _lista(j['cuentas']).where((c) => c['clase'] == 'cuenta' && c['tipo'] != 'efectivo' && c['tipo'] != 'cuenta_credito').map(CuentaItem.fromJson).toList(),
    );
  }
}

// ---------------------------------------------------------------------------
// Cargas
// ---------------------------------------------------------------------------

/// Un movimiento detectado en una carga que todavía no se guarda: se resuelve en Telegram con /pendientes.
class MovimientoEspera {
  const MovimientoEspera({
    required this.id,
    required this.fecha,
    required this.monto,
    required this.tipo,
    required this.descripcion,
    required this.estado,
    this.categoria,
    this.cuenta,
    this.cuota,
    this.archivo,
    this.motivo,
    this.motivoCodigo,
  });

  final int id;
  final String fecha;
  final num monto;
  final String tipo;
  final String descripcion;

  /// 'pendiente' | 'aceptado' | 'descartado' | 'editado'.
  final String estado;
  final String? categoria;
  final String? cuenta;

  /// «3/12» si es una cuota.
  final String? cuota;
  final String? archivo;

  /// Por qué conviene mirarlo (posible duplicado, categoría incierta, cartola sin vencer...).
  final String? motivo;
  final String? motivoCodigo;

  factory MovimientoEspera.fromJson(Map<String, dynamic> j) {
    final c = j['cuota'] is Map ? Map<String, dynamic>.from(j['cuota'] as Map) : null;
    return MovimientoEspera(
      id: _int(j['id']),
      fecha: _txt(j['fecha']) ?? '',
      monto: _num(j['monto']),
      tipo: _txt(j['tipo']) ?? 'cargo',
      descripcion: _txt(j['descripcion']) ?? '',
      estado: _txt(j['estado']) ?? 'pendiente',
      categoria: _txt(j['categoria']),
      cuenta: _txt(j['cuenta']),
      cuota: c == null ? null : '${_int(c['numero'])}/${_int(c['total'])}',
      archivo: _txt(j['archivo']),
      motivo: _txt(j['motivo']),
      motivoCodigo: _txt(j['motivo_codigo']),
    );
  }
}

/// Un archivo de una carga con lo que se pudo leer (o por qué no).
class ArchivoCarga {
  const ArchivoCarga({required this.nombre, required this.estado, this.paso, this.causa, this.cantidad, this.bytes});

  final String nombre;

  /// 'recibido' (guardado en el servidor, esperando su turno) | 'analizando' | 'ok' | 'repetido' (contenido idéntico a otro de la carga) | 'ya_importada' |
  /// 'escaneado' | 'no_reconocido' | 'ilegible' | 'error'.
  final String estado;
  final String? paso;
  final String? causa;
  final int? cantidad;
  final int? bytes;

  bool get fallo => !['ok', 'analizando', 'recibido'].contains(estado);

  factory ArchivoCarga.fromJson(Map<String, dynamic> j) => ArchivoCarga(
        nombre: _txt(j['nombre']) ?? 'archivo',
        estado: _txt(j['estado']) ?? 'ok',
        paso: _txt(j['paso']),
        causa: _txt(j['causa']),
        cantidad: j['cantidad'] == null ? null : _int(j['cantidad']),
        bytes: j['bytes'] == null ? null : _int(j['bytes']),
      );
}

/// La pregunta única de una carga cuando su texto no calzó con una sola cuenta.
class PreguntaCuenta {
  const PreguntaCuenta({required this.texto, required this.estado, required this.candidatos});

  final String texto;

  /// 'ambigua' (calza con más de una) | 'ninguna'.
  final String estado;
  final List<({int id, String nombre})> candidatos;

  static PreguntaCuenta? desde(Object? j) {
    if (j is! Map) return null;
    return PreguntaCuenta(
      texto: _txt(j['texto']) ?? '',
      estado: _txt(j['estado']) ?? 'ninguna',
      candidatos: [for (final c in _lista(j['candidatos'])) (id: _int(c['id']), nombre: _txt(c['nombre']) ?? '')],
    );
  }
}

/// Una carga: lo que se subió y el estado del análisis. 'subiendo' | 'en_cola' | 'analizando' | 'en_espera' | 'resolviendo' | 'terminada' | 'cancelada' | 'error'.
class Carga {
  const Carga({
    required this.id,
    required this.estado,
    required this.creada,
    required this.archivos,
    this.texto,
    this.movimientos = 0,
    this.duplicados = 0,
    this.sinVencer = 0,
    this.porEstado = const {},
    this.errorPaso,
    this.errorCausa,
    this.lista,
    this.reanalizable = false,
    this.preguntaCuenta,
  });

  final int id;
  final String estado;
  final DateTime creada;

  /// Los archivos siguen en el servidor: se puede volver a analizar.
  final bool reanalizable;

  /// El texto de la carga no calzó con una sola cuenta: se elige una vez para toda la carga.
  final PreguntaCuenta? preguntaCuenta;
  final String? texto;
  final List<ArchivoCarga> archivos;
  final int movimientos;
  final int duplicados;
  final int sinVencer;

  /// Cuántos movimientos hay en cada estado (pendiente, aceptado...).
  final Map<String, int> porEstado;
  final String? errorPaso;
  final String? errorCausa;

  /// Los movimientos en espera (solo en el detalle).
  final List<MovimientoEspera>? lista;

  /// Todavía hay algo que hacer en el servidor (subiendo, esperando turno o analizando): la pantalla refresca sola.
  bool get analizando => ['subiendo', 'en_cola', 'analizando'].contains(estado);
  bool get enCola => estado == 'en_cola';
  bool get subiendo => estado == 'subiendo';

  factory Carga.fromJson(Map<String, dynamic> j) {
    final resumen = j['resumen'] is Map ? Map<String, dynamic>.from(j['resumen'] as Map) : <String, dynamic>{};
    final error = j['error'] is Map ? Map<String, dynamic>.from(j['error'] as Map) : null;
    final porEstado = j['movimientos_por_estado'] is Map
        ? (j['movimientos_por_estado'] as Map).map((k, v) => MapEntry('$k', _int(v)))
        : <String, int>{};
    return Carga(
      id: _int(j['id']),
      estado: _txt(j['estado']) ?? 'analizando',
      creada: DateTime.tryParse('${j['creada']}')?.toLocal() ?? DateTime.now(),
      texto: _txt(j['texto']),
      archivos: _lista(j['archivos']).map(ArchivoCarga.fromJson).toList(),
      movimientos: _int(resumen['movimientos']),
      duplicados: _int(resumen['duplicados']),
      sinVencer: _int(resumen['sin_vencer']),
      porEstado: porEstado,
      errorPaso: error == null ? null : _txt(error['paso']),
      errorCausa: error == null ? null : _txt(error['causa']),
      lista: j['movimientos'] is List ? _lista(j['movimientos']).map(MovimientoEspera.fromJson).toList() : null,
      reanalizable: j['reanalizable'] == true,
      preguntaCuenta: PreguntaCuenta.desde(resumen['pregunta_cuenta']),
    );
  }
}

/// Un archivo elegido para subir (nombre y contenido).
class ArchivoSubido {
  const ArchivoSubido({required this.nombre, required this.bytes});

  final String nombre;
  final List<int> bytes;
}

// ---------------------------------------------------------------------------
// Respaldos de ingresos
// ---------------------------------------------------------------------------

const tiposDeRespaldo = {'sueldo': 'Sueldo', 'abono': 'Abono', 'otro': 'Otro'};

/// Una liquidación de sueldo, un comprobante de abono o una captura de la app del banco.
class RespaldoIngreso {
  const RespaldoIngreso({
    required this.id,
    required this.tipo,
    required this.esImagen,
    this.fecha,
    this.monto,
    this.emisor,
    this.periodo,
    this.descripcion,
    this.cuentaId,
    this.movimientoId,
    this.nombre,
  });

  final int id;
  final String tipo;
  final String? fecha;
  final num? monto;
  final String? emisor;
  final String? periodo;
  final String? descripcion;
  final int? cuentaId;

  /// El ingreso (movimiento) al que está ligado, si lo hay.
  final int? movimientoId;
  final String? nombre;
  final bool esImagen;

  factory RespaldoIngreso.fromJson(Map<String, dynamic> j) => RespaldoIngreso(
        id: _int(j['id']),
        tipo: _txt(j['tipo']) ?? 'otro',
        fecha: _txt(j['fecha']),
        monto: j['monto'] == null ? null : _num(j['monto']),
        emisor: _txt(j['emisor']),
        periodo: _txt(j['periodo']),
        descripcion: _txt(j['descripcion']),
        cuentaId: j['cuenta_id'] == null ? null : _int(j['cuenta_id']),
        movimientoId: j['movimiento_id'] == null ? null : _int(j['movimiento_id']),
        nombre: _txt(j['nombre']),
        esImagen: j['es_imagen'] == true,
      );
}

/// El último sueldo o el último abono: monto, fecha, de quién y hace cuántos días.
class UltimoIngreso {
  const UltimoIngreso({required this.respaldoId, required this.monto, required this.fecha, required this.haceDias, this.emisor});

  final int respaldoId;
  final num monto;
  final String fecha;
  final int haceDias;
  final String? emisor;

  String get haceTexto => haceDias <= 0 ? 'hoy' : 'hace $haceDias ${haceDias == 1 ? 'día' : 'días'}';

  static UltimoIngreso? desde(Object? j) {
    if (j is! Map) return null;
    final m = Map<String, dynamic>.from(j);
    return UltimoIngreso(
      respaldoId: _int(m['respaldo_id']),
      monto: _num(m['monto']),
      fecha: _txt(m['fecha']) ?? '',
      haceDias: _int(m['hace_dias']),
      emisor: _txt(m['emisor']),
    );
  }
}

class UltimosIngresos {
  const UltimosIngresos({this.sueldo, this.abono});

  final UltimoIngreso? sueldo;
  final UltimoIngreso? abono;

  factory UltimosIngresos.fromJson(Map<String, dynamic> j) => UltimosIngresos(sueldo: UltimoIngreso.desde(j['sueldo']), abono: UltimoIngreso.desde(j['abono']));
}

/// Un ingreso ya registrado que podría ser el de un respaldo (mismo monto, fecha a ±3 días).
class IngresoCercano {
  const IngresoCercano({required this.id, required this.fecha, required this.descripcion});

  final int id;
  final String fecha;
  final String descripcion;

  factory IngresoCercano.fromJson(Map<String, dynamic> j) =>
      IngresoCercano(id: _int(j['id']), fecha: _txt(j['fecha']) ?? '', descripcion: _txt(j['descripcion']) ?? '');
}

/// Lo que se leyó de un archivo antes de guardarlo (lo que no salió seguro viene vacío).
class DeteccionRespaldo {
  const DeteccionRespaldo({this.tipo, this.fecha, this.monto, this.emisor, this.periodo, this.causa, this.cercanos = const [], this.rechazo, this.aviso});

  final String? tipo;
  final String? fecha;
  final num? monto;
  final String? emisor;
  final String? periodo;
  final String? causa;
  final List<IngresoCercano> cercanos;

  /// «Este abono es de [mes]. Para meses cerrados el respaldo es la cartola» (una captura de un mes cerrado).
  final String? rechazo;
  final String? aviso;

  factory DeteccionRespaldo.fromJson(Map<String, dynamic> j) {
    final d = j['detectado'] is Map ? Map<String, dynamic>.from(j['detectado'] as Map) : <String, dynamic>{};
    return DeteccionRespaldo(
      tipo: _txt(d['tipo']),
      fecha: _txt(d['fecha']),
      monto: d['monto'] == null ? null : _num(d['monto']),
      emisor: _txt(d['emisor']),
      periodo: _txt(d['periodo']),
      causa: _txt(d['causa']),
      cercanos: _lista(j['ingresos_cercanos']).map(IngresoCercano.fromJson).toList(),
      rechazo: _txt(j['rechazo']),
      aviso: _txt(j['aviso']),
    );
  }
}

class PuntoAhorro {
  const PuntoAhorro({required this.fecha, required this.saldo});
  final String fecha;
  final num saldo;
  factory PuntoAhorro.fromJson(Map<String, dynamic> j) => PuntoAhorro(fecha: _txt(j['fecha']) ?? '', saldo: _num(j['saldo']));
}

class FilaCaptura {
  const FilaCaptura({required this.nombre, this.etiqueta, this.monto, this.segura = true, this.duplicada = false});
  final String nombre;
  final String? etiqueta;
  final num? monto;
  final bool segura;
  final bool duplicada;
  factory FilaCaptura.fromJson(Map<String, dynamic> j) => FilaCaptura(
        nombre: _txt(j['nombre']) ?? '',
        etiqueta: _txt(j['etiqueta']),
        monto: j['monto'] == null ? null : _num(j['monto']),
        segura: j['segura'] != false,
        duplicada: j['duplicada'] == true,
      );
}

class VistaCaptura {
  const VistaCaptura({
    required this.tipo, required this.filas, this.saldoReserva, this.cuotaNueva = false, this.inseguras = 0, this.duplicadas = 0,
  });
  final String tipo;
  final num? saldoReserva;
  final bool cuotaNueva;
  final int inseguras;
  final int duplicadas;
  final List<FilaCaptura> filas;
  factory VistaCaptura.fromJson(Map<String, dynamic> j) => VistaCaptura(
        tipo: _txt(j['tipo']) ?? 'desconocido',
        saldoReserva: j['saldo_reserva'] == null ? null : _num(j['saldo_reserva']),
        cuotaNueva: j['cuota_nueva'] == true,
        inseguras: _int(j['inseguras']),
        duplicadas: _int(j['duplicadas']),
        filas: _lista(j['filas']).map(FilaCaptura.fromJson).toList(),
      );
}

class CapturaAhorro {
  const CapturaAhorro({required this.id, required this.cuentaId, required this.tipo, required this.fecha});
  final int id;
  final int cuentaId;
  final String tipo;
  final String fecha;
  factory CapturaAhorro.fromJson(Map<String, dynamic> j) => CapturaAhorro(
        id: _int(j['id']), cuentaId: _int(j['cuenta_id']), tipo: _txt(j['tipo']) ?? '', fecha: _txt(j['fecha']) ?? '',
      );
}

class AhorrosVista {
  const AhorrosVista({
    required this.saldo, required this.sinDatos, this.variacion, this.rendimiento, this.historialDesde,
    this.historial = const [], this.capturas = const [],
  });
  final num? saldo;
  final bool sinDatos;
  final num? variacion;
  final num? rendimiento;
  final String? historialDesde;
  final List<PuntoAhorro> historial;
  final List<CapturaAhorro> capturas;
  factory AhorrosVista.fromJson(Map<String, dynamic> j) => AhorrosVista(
        saldo: j['saldo'] == null ? null : _num(j['saldo']),
        sinDatos: j['sin_datos'] == true || j['saldo'] == null,
        variacion: j['variacion'] == null ? null : _num(j['variacion']),
        rendimiento: j['rendimiento'] == null ? null : _num(j['rendimiento']),
        historialDesde: _txt(j['historial_desde']),
        historial: _lista(j['historial']).map(PuntoAhorro.fromJson).toList(),
        capturas: _lista(j['capturas']).map(CapturaAhorro.fromJson).toList(),
      );
}

class ProblemaSync {
  const ProblemaSync({required this.mensaje, this.cuenta, this.estado, this.tipo, this.movimientoId, this.archivo});
  final String mensaje;
  final String? cuenta;
  final String? estado;
  final String? tipo;
  final int? movimientoId;
  final String? archivo;
  factory ProblemaSync.fromJson(Map<String, dynamic> j) => ProblemaSync(
        mensaje: _txt(j['mensaje']) ?? '',
        cuenta: _txt(j['cuenta']),
        estado: _txt(j['estado']),
        tipo: _txt(j['tipo']),
        movimientoId: j['movimiento_id'] == null ? null : _int(j['movimiento_id']),
        archivo: _txt(j['archivo']),
      );
}

class Sincronizacion {
  const Sincronizacion({
    required this.id, required this.fecha, required this.modo, required this.estado, this.desde, this.hasta,
    this.resumen = const {}, this.problemas = const [],
  });
  final int id;
  final String fecha;
  final String modo;
  final String estado;
  final String? desde;
  final String? hasta;
  final Map<String, dynamic> resumen;
  final List<ProblemaSync> problemas;

  bool get enCurso => estado == 'en_curso';
  int get abiertas => problemas.where((p) => p.estado != 'aplicado').length;

  factory Sincronizacion.fromJson(Map<String, dynamic> j) => Sincronizacion(
        id: _int(j['id']),
        fecha: _txt(j['fecha']) ?? '',
        modo: _txt(j['modo']) ?? 'revisar',
        estado: _txt(j['estado']) ?? '',
        desde: _txt(j['desde']),
        hasta: _txt(j['hasta']),
        resumen: j['resumen'] is Map ? Map<String, dynamic>.from(j['resumen'] as Map) : const {},
        problemas: _lista(j['problemas']).map(ProblemaSync.fromJson).toList(),
      );
}

/// Lo que espera revisión, en las dos secciones de «Revisar en espera».
class EnEspera {
  const EnEspera({required this.items, required this.cuotas, required this.otros});

  /// Todo, en el orden de siempre.
  final List<ItemEnEspera> items;

  /// Compras en cuotas: una por compra.
  final List<CompraEnEspera> cuotas;

  /// Otros cobros: todo lo que no es una cuota.
  final List<ItemEnEspera> otros;

  bool get vacio => items.isEmpty && cuotas.isEmpty;

  factory EnEspera.fromJson(Map<String, dynamic> j) => EnEspera(
        items: _lista(j['items']).map(ItemEnEspera.fromJson).toList(),
        cuotas: _lista(j['cuotas']).map(CompraEnEspera.fromJson).toList(),
        otros: _lista(j['otros']).map(ItemEnEspera.fromJson).toList(),
      );
}

/// Una cuota en espera de una compra.
class CuotaEnEspera {
  const CuotaEnEspera({required this.id, required this.numero, required this.fecha, required this.monto, this.vence, this.estado});

  final int id;
  final int numero;
  final String fecha;
  final String? vence;
  final num monto;
  final String? estado;

  factory CuotaEnEspera.fromJson(Map<String, dynamic> j) => CuotaEnEspera(
        id: _int(j['id']),
        numero: _int(j['numero']),
        fecha: _txt(j['fecha']) ?? '',
        vence: _txt(j['vence']),
        monto: _num(j['monto']),
        estado: _txt(j['estado']),
      );
}

/// Una compra en cuotas detectada en lo que está en espera (comercio + valor de la cuota + total de cuotas).
class CompraEnEspera {
  const CompraEnEspera({
    required this.clave,
    required this.nombre,
    required this.montoCuota,
    required this.totalCuotas,
    required this.ids,
    required this.facturadas,
    required this.linea,
    this.cuenta,
    this.faltantes = const [],
    this.sinVencer = 0,
    this.pendientes = const [],
  });

  final String clave;
  final String nombre;
  final num montoCuota;
  final int totalCuotas;
  final String? cuenta;
  final List<int> ids;
  final int facturadas;
  final List<int> faltantes;
  final int sinVencer;
  final List<CuotaEnEspera> pendientes;

  /// La frase lista: «Apple, cuota de $X, 7 de 12 facturadas; la de noviembre está facturada pero todavía no vence...»
  final String linea;

  factory CompraEnEspera.fromJson(Map<String, dynamic> j) => CompraEnEspera(
        clave: _txt(j['clave']) ?? '',
        nombre: _txt(j['nombre']) ?? '',
        montoCuota: _num(j['monto_cuota']),
        totalCuotas: _int(j['total_cuotas']),
        cuenta: _txt(j['cuenta']),
        ids: (j['ids'] is List ? (j['ids'] as List) : const []).map((e) => _int(e)).toList(),
        facturadas: _int(j['facturadas']),
        faltantes: (j['faltantes'] is List ? (j['faltantes'] as List) : const []).map((e) => _int(e)).toList(),
        sinVencer: j['sin_vencer'] is List ? (j['sin_vencer'] as List).length : 0,
        pendientes: _lista(j['pendientes']).map(CuotaEnEspera.fromJson).toList(),
        linea: _txt(j['linea']) ?? '',
      );
}

/// Un grupo (la misma glosa y cuenta) o un movimiento suelto de los que esperan revisión.
class ItemEnEspera {
  const ItemEnEspera({
    required this.ids,
    required this.n,
    required this.total,
    required this.descripcion,
    required this.fecha,
    required this.tipo,
    required this.duda,
    this.cuentaId,
    this.cuenta,
    this.categoriaId,
    this.categoria,
    this.motivo,
    this.fechaHasta,
    this.motivoCodigo,
    this.pregunta,
  });

  final List<int> ids;

  /// Por qué espera (por ejemplo 'pago_fijo_persona' o 'propuesta_fijo').
  final String? motivoCodigo;

  /// La pregunta completa de un posible gasto fijo («¿Incluye Telefonía ($9.990)?»).
  final String? pregunta;
  final int n;
  final num total;
  final String descripcion;
  final String fecha;
  final String? fechaHasta;
  final String tipo;
  final int? cuentaId;
  final String? cuenta;
  final int? categoriaId;
  final String? categoria;

  /// ¿Hay una duda real (monto, fecha o cuenta incierta, posible duplicado)? La categoría faltante no es una duda.
  final bool duda;
  final String? motivo;

  bool get esGrupo => n > 1;
  String get clave => ids.join(',');

  factory ItemEnEspera.fromJson(Map<String, dynamic> j) => ItemEnEspera(
        ids: (j['ids'] is List ? (j['ids'] as List) : const []).map((e) => _int(e)).toList(),
        n: _int(j['n']),
        total: _num(j['total']),
        descripcion: _txt(j['descripcion']) ?? '',
        fecha: _txt(j['fecha']) ?? '',
        fechaHasta: _txt(j['fecha_hasta']),
        tipo: _txt(j['tipo']) ?? 'cargo',
        cuentaId: j['cuenta_id'] == null ? null : _int(j['cuenta_id']),
        cuenta: _txt(j['cuenta']),
        categoriaId: j['categoria_id'] == null ? null : _int(j['categoria_id']),
        categoria: _txt(j['categoria']),
        duda: j['duda'] == true,
        motivo: _txt(j['motivo']),
        motivoCodigo: _txt(j['motivo_codigo']),
        pregunta: _txt(j['pregunta']),
      );
}
