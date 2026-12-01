import 'package:material_ui/material_ui.dart';

/// El color base de la app (el verde de las finanzas); el resto de la paleta sale de él (Material 3).
const Color colorBase = Color(0xFF1F7A5C);

ThemeData temaFinanzas(Brightness brillo) {
  final esquema = ColorScheme.fromSeed(seedColor: colorBase, brightness: brillo);
  return ThemeData(
    useMaterial3: true,
    colorScheme: esquema,
    visualDensity: VisualDensity.adaptivePlatformDensity,
    cardTheme: CardThemeData(elevation: 0, color: esquema.surfaceContainerLow, shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(16))),
    inputDecorationTheme: const InputDecorationTheme(border: OutlineInputBorder()),
  );
}

/// Verde para lo que entra y rojo para lo que sale.
Color colorIngreso(BuildContext context) => Theme.of(context).brightness == Brightness.dark ? const Color(0xFF7BD8A8) : const Color(0xFF14663F);
Color colorGasto(BuildContext context) => Theme.of(context).colorScheme.error;
