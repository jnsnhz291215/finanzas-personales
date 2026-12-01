import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:go_router/go_router.dart';
import 'package:material_ui/material_ui.dart';

/// A partir de este ancho la navegación pasa de la barra de abajo (celular) a un rail a la izquierda (escritorio y tablet).
const double anchoParaRail = 720;

class _Destino {
  const _Destino(this.icono, this.etiqueta);
  final FaIconData icono;
  final String etiqueta;
}

const _destinos = [
  _Destino(FontAwesomeIcons.chartPie, 'Resumen'),
  _Destino(FontAwesomeIcons.receipt, 'Movimientos'),
  _Destino(FontAwesomeIcons.creditCard, 'Cuotas'),
  _Destino(FontAwesomeIcons.handHoldingDollar, 'Deudas'),
  _Destino(FontAwesomeIcons.wallet, 'Cuentas'),
  _Destino(FontAwesomeIcons.gear, 'Ajustes'),
];

/// Contenedor de las pantallas principales: barra de navegación abajo en celular y navigation rail a la izquierda en pantallas anchas.
class ShellApp extends StatelessWidget {
  const ShellApp({super.key, required this.shell});

  final StatefulNavigationShell shell;

  void _ir(int i) => shell.goBranch(i, initialLocation: i == shell.currentIndex);

  @override
  Widget build(BuildContext context) {
    final ancho = MediaQuery.sizeOf(context).width;
    if (ancho >= anchoParaRail) {
      return Scaffold(
        body: Row(children: [
          NavigationRail(
            selectedIndex: shell.currentIndex,
            onDestinationSelected: _ir,
            labelType: NavigationRailLabelType.all,
            destinations: [
              for (final d in _destinos)
                NavigationRailDestination(icon: FaIcon(d.icono, size: 20), label: Text(d.etiqueta)),
            ],
          ),
          const VerticalDivider(width: 1),
          Expanded(child: shell),
        ]),
      );
    }
    return Scaffold(
      body: shell,
      bottomNavigationBar: NavigationBar(
        selectedIndex: shell.currentIndex,
        onDestinationSelected: _ir,
        destinations: [
          for (final d in _destinos) NavigationDestination(icon: FaIcon(d.icono, size: 20), label: d.etiqueta),
        ],
      ),
    );
  }
}
