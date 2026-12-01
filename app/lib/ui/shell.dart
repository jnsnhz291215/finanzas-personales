import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

import '../pantallas/sincronizar.dart';

/// Desde este ancho la navegación es una barra superior con las secciones; por debajo (celular y tablet), un AppBar con menú y un Drawer.
const double anchoEscritorio = 900;

class _Destino {
  const _Destino(this.icono, this.etiqueta);
  final FaIconData icono;
  final String etiqueta;
}

/// En el mismo orden que las ramas de router.dart. Ajustes (la última) va aparte: a la derecha en la barra y separada al final del Drawer.
const _destinos = [
  _Destino(FontAwesomeIcons.chartPie, 'Resumen'),
  _Destino(FontAwesomeIcons.receipt, 'Movimientos'),
  _Destino(FontAwesomeIcons.piggyBank, 'Ahorros'),
  _Destino(FontAwesomeIcons.coins, 'Pagos por partes'),
  _Destino(FontAwesomeIcons.calendarCheck, 'Gastos fijos'),
  _Destino(FontAwesomeIcons.handHoldingDollar, 'Deudas'),
  _Destino(FontAwesomeIcons.wallet, 'Cuentas'),
  _Destino(FontAwesomeIcons.fileArrowUp, 'Carga'),
  _Destino(FontAwesomeIcons.folderOpen, 'Respaldos'),
  _Destino(FontAwesomeIcons.gear, 'Ajustes'),
];

// Las mismas llaves en los dos diseños: al cambiar el ancho de la ventana el contenido (y el estado de cada pantalla) se reubica sin reconstruirse
final _claveScaffold = GlobalKey<ScaffoldState>();
final _claveCuerpo = GlobalKey();

/// El AppBar de cada sección: en celular y tablet lleva el botón que abre el menú; en escritorio la navegación está en la barra superior.
AppBar appBarSeccion(BuildContext context, String titulo, {PreferredSizeWidget? bottom, List<Widget>? actions}) {
  final angosto = MediaQuery.sizeOf(context).width < anchoEscritorio;
  return AppBar(
    title: Text(titulo),
    automaticallyImplyLeading: false,
    leading: angosto
        ? IconButton(
            tooltip: 'Menú',
            icon: const FaIcon(FontAwesomeIcons.bars, size: 18),
            onPressed: () => _claveScaffold.currentState?.openDrawer(),
          )
        : null,
    bottom: bottom,
    actions: actions,
  );
}

/// Contenedor de las pantallas principales: barra superior en escritorio y Drawer en celular y tablet.
class ShellApp extends StatelessWidget {
  const ShellApp({super.key, required this.shell});

  final StatefulNavigationShell shell;

  void _ir(int i) => shell.goBranch(i, initialLocation: i == shell.currentIndex);

  @override
  Widget build(BuildContext context) {
    final escritorio = MediaQuery.sizeOf(context).width >= anchoEscritorio;
    final cuerpo = KeyedSubtree(key: _claveCuerpo, child: shell);
    final ultimo = _destinos.length - 1;

    return Scaffold(
      key: _claveScaffold,
      drawer: escritorio
          ? null
          : NavigationDrawer(
              selectedIndex: shell.currentIndex,
              onDestinationSelected: (i) {
                Navigator.of(context).pop();
                _ir(i);
              },
              children: [
                const Padding(
                  padding: EdgeInsets.fromLTRB(28, 20, 16, 12),
                  child: Text('Finanzas', style: TextStyle(fontSize: 20, fontWeight: FontWeight.w700)),
                ),
                for (final d in _destinos.take(ultimo))
                  NavigationDrawerDestination(icon: FaIcon(d.icono, size: 18), label: Text(d.etiqueta)),
                const Padding(padding: EdgeInsets.fromLTRB(28, 8, 28, 8), child: Divider(height: 1)),
                Padding(
                  padding: const EdgeInsets.symmetric(horizontal: 12),
                  child: ListTile(
                    leading: const FaIcon(FontAwesomeIcons.arrowsRotate, size: 18),
                    title: const Text('Sincronizar'),
                    onTap: () {
                      Navigator.of(context).pop();
                      _abrirSincronizar(context);
                    },
                  ),
                ),
                NavigationDrawerDestination(icon: FaIcon(_destinos[ultimo].icono, size: 18), label: Text(_destinos[ultimo].etiqueta)),
              ],
            ),
      body: escritorio
          ? Column(children: [
              _BarraSuperior(actual: shell.currentIndex, alElegir: _ir),
              Expanded(child: cuerpo),
            ])
          : cuerpo,
    );
  }
}

class _BarraSuperior extends StatelessWidget {
  const _BarraSuperior({required this.actual, required this.alElegir});

  final int actual;
  final ValueChanged<int> alElegir;

  Widget _boton(BuildContext context, int i) {
    final d = _destinos[i];
    final activo = i == actual;
    final icono = FaIcon(d.icono, size: 15);
    final texto = Text(d.etiqueta);
    return Padding(
      padding: const EdgeInsets.symmetric(horizontal: 2),
      child: activo
          ? FilledButton.tonalIcon(onPressed: () => alElegir(i), icon: icono, label: texto)
          : TextButton.icon(onPressed: () => alElegir(i), icon: icono, label: texto),
    );
  }

  @override
  Widget build(BuildContext context) {
    final esquema = Theme.of(context).colorScheme;
    final ultimo = _destinos.length - 1;
    return Material(
      color: esquema.surface,
      elevation: 1,
      child: SafeArea(
        bottom: false,
        child: SizedBox(
          height: 56,
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 16),
            child: Row(children: [
              Text('Finanzas', style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
              const SizedBox(width: 16),
              // Con tantas secciones los botones pueden no caber: se desplazan, y Ajustes queda fijo a la derecha
              Expanded(
                child: SingleChildScrollView(
                  scrollDirection: Axis.horizontal,
                  child: Row(children: [for (var i = 0; i < ultimo; i++) _boton(context, i)]),
                ),
              ),
              IconButton(
                tooltip: 'Sincronizar',
                onPressed: () => _abrirSincronizar(context),
                icon: const FaIcon(FontAwesomeIcons.arrowsRotate, size: 16),
              ),
              _boton(context, ultimo),
            ]),
          ),
        ),
      ),
    );
  }
}

void _abrirSincronizar(BuildContext context) {
  confirmarYSincronizar(context);
}
