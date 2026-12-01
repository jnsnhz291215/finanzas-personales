import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_client.dart';
import '../api/api_error.dart';
import '../api/modelos.dart';
import '../api/repositorio.dart';
import '../api/token_store.dart';
import '../formato.dart';

// ---------------------------------------------------------------------------
// Infraestructura
// ---------------------------------------------------------------------------

final tokenStoreProvider = Provider<TokenStore>((ref) => TokenStore());

final apiClientProvider = Provider<ApiClient>((ref) {
  return ApiClient(
    tokens: ref.watch(tokenStoreProvider),
    // Si no se pudo refrescar el token, se vuelve al login
    alPerderSesion: () => ref.read(authProvider.notifier).sesionPerdida(),
  );
});

final repositorioProvider = Provider<Repositorio>((ref) => Repositorio(ref.watch(apiClientProvider)));

// ---------------------------------------------------------------------------
// Sesión
// ---------------------------------------------------------------------------

enum EstadoAuth { cargando, sinSesion, conSesion }

class AuthNotifier extends Notifier<EstadoAuth> {
  @override
  EstadoAuth build() {
    Future.microtask(_cargar);
    return EstadoAuth.cargando;
  }

  Future<void> _cargar() async {
    final refresco = await ref.read(tokenStoreProvider).leerRefresco();
    state = refresco == null ? EstadoAuth.sinSesion : EstadoAuth.conSesion;
  }

  Future<void> iniciar(Tokens tokens) async {
    await ref.read(tokenStoreProvider).guardar(acceso: tokens.acceso, refresco: tokens.refresco);
    state = EstadoAuth.conSesion;
  }

  /// Cierra la sesión: avisa al servidor (si no se puede, igual se cierra aquí) y borra los tokens.
  Future<void> cerrar() async {
    try {
      await ref.read(repositorioProvider).salir();
    } catch (_) {
      // sin conexión o sesión ya cerrada: la sesión local se cierra igual
    }
    await ref.read(tokenStoreProvider).borrar();
    state = EstadoAuth.sinSesion;
  }

  /// Las sesiones ya se cerraron en el servidor (borrado total): solo se limpia la sesión local, sin llamar a la API.
  Future<void> cerrarLocal() async {
    await ref.read(tokenStoreProvider).borrar();
    state = EstadoAuth.sinSesion;
  }

  /// El refresco del token falló: la sesión local ya no sirve.
  void sesionPerdida() => state = EstadoAuth.sinSesion;
}

final authProvider = NotifierProvider<AuthNotifier, EstadoAuth>(AuthNotifier.new);

// ---------------------------------------------------------------------------
// Datos de lectura
// ---------------------------------------------------------------------------

/// El mes que se muestra en el resumen (el primer día del mes).
class MesNotifier extends Notifier<DateTime> {
  @override
  DateTime build() {
    final hoy = DateTime.now();
    return DateTime(hoy.year, hoy.month);
  }

  void elegir(DateTime mes) => state = DateTime(mes.year, mes.month);
  void anterior() => state = DateTime(state.year, state.month - 1);
  void siguiente() => state = DateTime(state.year, state.month + 1);
}

final mesProvider = NotifierProvider<MesNotifier, DateTime>(MesNotifier.new);

final resumenProvider = FutureProvider.autoDispose<Resumen>((ref) {
  final mes = ref.watch(mesProvider);
  return ref.watch(repositorioProvider).resumen(mesApi(mes));
});

final categoriasProvider = FutureProvider.autoDispose<List<Categoria>>((ref) => ref.watch(repositorioProvider).categorias());

final cuentasProvider = FutureProvider.autoDispose<List<Cuenta>>((ref) => ref.watch(repositorioProvider).cuentas());

final ultimosIngresosProvider = FutureProvider.autoDispose<UltimosIngresos>((ref) => ref.watch(repositorioProvider).ultimosIngresos());

final respaldosProvider = FutureProvider.autoDispose<List<RespaldoIngreso>>((ref) => ref.watch(repositorioProvider).respaldos());

final bytesRespaldoProvider = FutureProvider.autoDispose.family<List<int>, int>((ref, id) => ref.watch(repositorioProvider).bytesRespaldo(id));

final enEsperaProvider = FutureProvider.autoDispose<EnEspera>((ref) => ref.watch(repositorioProvider).enEspera());

final cargasProvider = FutureProvider.autoDispose<List<Carga>>((ref) => ref.watch(repositorioProvider).cargas());

final cargaDetalleProvider = FutureProvider.autoDispose.family<Carga, int>((ref, id) => ref.watch(repositorioProvider).carga(id));

final cuentasAgrupadasProvider = FutureProvider.autoDispose<CuentasAgrupadas>((ref) => ref.watch(repositorioProvider).cuentasAgrupadas());

final gastosFijosProvider = FutureProvider.autoDispose<GastosFijosMes>((ref) => ref.watch(repositorioProvider).gastosFijos());

final cuotasProvider = FutureProvider.autoDispose<Cuotas>((ref) => ref.watch(repositorioProvider).cuotas());

final deudasProvider = FutureProvider.autoDispose<Deudas>((ref) => ref.watch(repositorioProvider).deudas());

final abonosProvider = FutureProvider.autoDispose.family<List<Abono>, int>((ref, deudaId) => ref.watch(repositorioProvider).abonos(deudaId));

// ---------------------------------------------------------------------------
// Movimientos: lista paginada con scroll infinito
// ---------------------------------------------------------------------------

class MovimientosEstado {
  const MovimientosEstado({
    this.filtros = const FiltrosMovimientos(),
    this.items = const [],
    this.pagina = 0,
    this.hayMas = true,
    this.total = 0,
    this.cargando = false,
    this.error,
  });

  final FiltrosMovimientos filtros;
  final List<Movimiento> items;
  final int pagina;
  final bool hayMas;
  final int total;
  final bool cargando;
  final ApiError? error;

  MovimientosEstado copiar({
    FiltrosMovimientos? filtros,
    List<Movimiento>? items,
    int? pagina,
    bool? hayMas,
    int? total,
    bool? cargando,
    ApiError? error,
    bool sinError = false,
  }) =>
      MovimientosEstado(
        filtros: filtros ?? this.filtros,
        items: items ?? this.items,
        pagina: pagina ?? this.pagina,
        hayMas: hayMas ?? this.hayMas,
        total: total ?? this.total,
        cargando: cargando ?? this.cargando,
        error: sinError ? null : (error ?? this.error),
      );
}

class MovimientosNotifier extends Notifier<MovimientosEstado> {
  @override
  MovimientosEstado build() {
    Future.microtask(cargarMas);
    return const MovimientosEstado();
  }

  Repositorio get _repo => ref.read(repositorioProvider);

  /// Carga la página siguiente (la primera si todavía no hay ninguna).
  Future<void> cargarMas() async {
    if (state.cargando || !state.hayMas) return;
    final filtros = state.filtros;
    state = state.copiar(cargando: true, sinError: true);
    try {
      final p = await _repo.movimientos(pagina: state.pagina + 1, filtros: filtros);
      // Si mientras tanto cambiaron los filtros, esta respuesta ya no vale
      if (filtros != state.filtros) return;
      state = state.copiar(items: [...state.items, ...p.movimientos], pagina: p.pagina, hayMas: p.hayMas, total: p.total, cargando: false);
    } catch (e) {
      if (filtros != state.filtros) return;
      state = state.copiar(cargando: false, error: ApiError.desde(e));
    }
  }

  /// Vuelve a la primera página con los filtros dados.
  Future<void> aplicarFiltros(FiltrosMovimientos filtros) async {
    state = MovimientosEstado(filtros: filtros);
    await cargarMas();
  }

  Future<void> refrescar() => aplicarFiltros(state.filtros);

  /// Quita de la lista un movimiento ya eliminado.
  void quitar(int id) => state = state.copiar(items: state.items.where((m) => m.id != id).toList(), total: state.total > 0 ? state.total - 1 : 0);
}

final movimientosProvider = NotifierProvider.autoDispose<MovimientosNotifier, MovimientosEstado>(MovimientosNotifier.new);

final ahorrosProvider = FutureProvider.autoDispose<AhorrosVista>((ref) => ref.watch(repositorioProvider).ahorros());
