import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';

/// Ancho máximo del contenido en pantallas anchas (en celular ocupa todo el ancho).
const double anchoMaximo = 920;

/// Centra y limita el ancho del contenido de una pantalla.
class ContenidoCentrado extends StatelessWidget {
  const ContenidoCentrado({super.key, required this.child});

  final Widget child;

  @override
  Widget build(BuildContext context) => Align(
        alignment: Alignment.topCenter,
        child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: anchoMaximo), child: child),
      );
}

class CargandoVista extends StatelessWidget {
  const CargandoVista({super.key, this.mensaje});

  final String? mensaje;

  @override
  Widget build(BuildContext context) => Center(
        child: Column(mainAxisSize: MainAxisSize.min, children: [
          const CircularProgressIndicator(),
          if (mensaje != null) ...[const SizedBox(height: 12), Text(mensaje!)],
        ]),
      );
}

/// Muestra un error de la API tal como viene: el paso y la causa (nunca un "Error" genérico).
class ErrorVista extends StatelessWidget {
  const ErrorVista({super.key, required this.error, this.onReintentar});

  final Object error;
  final VoidCallback? onReintentar;

  @override
  Widget build(BuildContext context) {
    final e = ApiError.desde(error);
    final tema = Theme.of(context);
    return Center(
      child: Padding(
        padding: const EdgeInsets.all(24),
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxWidth: 460),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            FaIcon(FontAwesomeIcons.triangleExclamation, size: 36, color: tema.colorScheme.error),
            const SizedBox(height: 12),
            Text('No pude completar: ${e.paso}', style: tema.textTheme.titleMedium, textAlign: TextAlign.center),
            const SizedBox(height: 8),
            Text(e.causa, textAlign: TextAlign.center),
            if (onReintentar != null) ...[
              const SizedBox(height: 16),
              FilledButton.icon(onPressed: onReintentar, icon: const FaIcon(FontAwesomeIcons.rotateRight, size: 14), label: const Text('Reintentar')),
            ],
          ]),
        ),
      ),
    );
  }
}

/// Un error dentro de un formulario: paso y causa tal cual los dio la API.
class ErrorBanner extends StatelessWidget {
  const ErrorBanner({super.key, required this.error});

  final ApiError error;

  @override
  Widget build(BuildContext context) {
    final esquema = Theme.of(context).colorScheme;
    return Container(
      width: double.infinity,
      padding: const EdgeInsets.all(12),
      decoration: BoxDecoration(color: esquema.errorContainer, borderRadius: BorderRadius.circular(12)),
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        FaIcon(FontAwesomeIcons.circleExclamation, size: 16, color: esquema.onErrorContainer),
        const SizedBox(width: 10),
        Expanded(
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(error.paso, style: TextStyle(fontWeight: FontWeight.w700, color: esquema.onErrorContainer)),
            const SizedBox(height: 2),
            Text(error.causa, style: TextStyle(color: esquema.onErrorContainer)),
          ]),
        ),
      ]),
    );
  }
}

class VacioVista extends StatelessWidget {
  const VacioVista({super.key, required this.icono, required this.texto});

  final FaIconData icono;
  final String texto;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(32),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            FaIcon(icono, size: 36, color: Theme.of(context).colorScheme.outline),
            const SizedBox(height: 12),
            Text(texto, textAlign: TextAlign.center),
          ]),
        ),
      );
}

class TituloSeccion extends StatelessWidget {
  const TituloSeccion(this.texto, {super.key, this.extra});

  final String texto;
  final Widget? extra;

  @override
  Widget build(BuildContext context) => Padding(
        padding: const EdgeInsets.fromLTRB(4, 20, 4, 8),
        child: Row(children: [
          Expanded(child: Text(texto, style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700))),
          ?extra,
        ]),
      );
}

/// Un dato con su etiqueta, para las tarjetas de totales.
class DatoGrande extends StatelessWidget {
  const DatoGrande({super.key, required this.etiqueta, required this.valor, this.color, this.icono});

  final String etiqueta;
  final String valor;
  final Color? color;
  final FaIconData? icono;

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return Card(
      child: Padding(
        padding: const EdgeInsets.all(16),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(children: [
            if (icono != null) ...[FaIcon(icono, size: 14, color: color ?? tema.colorScheme.outline), const SizedBox(width: 8)],
            Text(etiqueta, style: tema.textTheme.labelLarge),
          ]),
          const SizedBox(height: 6),
          Text(valor, style: tema.textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w700, color: color)),
        ]),
      ),
    );
  }
}

/// Muestra un aviso breve abajo.
void avisar(BuildContext context, String texto) {
  ScaffoldMessenger.of(context)
    ..hideCurrentSnackBar()
    ..showSnackBar(SnackBar(content: Text(texto)));
}
