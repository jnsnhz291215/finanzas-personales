import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import 'config.dart';
import 'estado/proveedores.dart';
import 'pantallas/ahorros.dart';
import 'pantallas/ajustes.dart';
import 'pantallas/carga.dart';
import 'pantallas/cuentas_tarjetas.dart';
import 'pantallas/cuotas.dart';
import 'pantallas/deudas.dart';
import 'pantallas/gastos_fijos.dart';
import 'pantallas/login.dart';
import 'pantallas/movimientos.dart';
import 'pantallas/no_configurada.dart';
import 'pantallas/resumen.dart';
import 'pantallas/respaldos.dart';
import 'ui/shell.dart';
import 'ui/widgets.dart';

const _rutasLibres = {'/login', '/cargando', '/sin-configurar'};

final routerProvider = Provider<GoRouter>((ref) {
  // go_router vuelve a evaluar el redirect cuando cambia la sesión
  final cambios = ValueNotifier<int>(0);
  ref.listen(authProvider, (_, _) => cambios.value++);
  ref.onDispose(cambios.dispose);

  return GoRouter(
    initialLocation: '/resumen',
    refreshListenable: cambios,
    redirect: (context, state) {
      final ruta = state.matchedLocation;
      // Sin API_BASE no se puede hacer nada más que explicarlo
      if (!apiConfigurada) return ruta == '/sin-configurar' ? null : '/sin-configurar';

      final auth = ref.read(authProvider);
      if (auth == EstadoAuth.cargando) return ruta == '/cargando' ? null : '/cargando';
      if (auth == EstadoAuth.sinSesion) return ruta == '/login' ? null : '/login';
      // Con sesión no se vuelve al login ni a las pantallas de arranque
      return _rutasLibres.contains(ruta) ? '/resumen' : null;
    },
    routes: [
      GoRoute(path: '/sin-configurar', builder: (_, _) => const PantallaNoConfigurada()),
      GoRoute(path: '/cargando', builder: (_, _) => const Scaffold(body: CargandoVista(mensaje: 'Abriendo la app...'))),
      GoRoute(path: '/login', builder: (_, _) => const PantallaLogin()),
      StatefulShellRoute.indexedStack(
        builder: (context, state, shell) => ShellApp(shell: shell),
        branches: [
          StatefulShellBranch(routes: [GoRoute(path: '/resumen', builder: (_, _) => const PantallaResumen())]),
          StatefulShellBranch(routes: [GoRoute(path: '/movimientos', builder: (_, _) => const PantallaMovimientos())]),
          StatefulShellBranch(routes: [GoRoute(path: '/ahorros', builder: (_, _) => const PantallaAhorros())]),
          StatefulShellBranch(routes: [GoRoute(path: '/cuotas', builder: (_, _) => const PantallaCuotas())]),
          StatefulShellBranch(routes: [GoRoute(path: '/gastos-fijos', builder: (_, _) => const PantallaGastosFijos())]),
          StatefulShellBranch(routes: [GoRoute(path: '/deudas', builder: (_, _) => const PantallaDeudas())]),
          StatefulShellBranch(routes: [GoRoute(path: '/cuentas', builder: (_, _) => const PantallaCuentasTarjetas())]),
          StatefulShellBranch(routes: [GoRoute(path: '/carga', builder: (_, _) => const PantallaCarga())]),
          StatefulShellBranch(routes: [GoRoute(path: '/respaldos', builder: (_, _) => const PantallaRespaldos())]),
          StatefulShellBranch(routes: [GoRoute(path: '/ajustes', builder: (_, _) => const PantallaAjustes())]),
        ],
      ),
    ],
  );
});
