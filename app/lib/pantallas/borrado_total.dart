import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../estado/proveedores.dart';

/// Lo que cambia entre el borrado total y los dos parciales: la frase y los textos.
class _TipoBorrado {
  const _TipoBorrado(this.id, this.frase, this.titulo, this.explicacion, this.conserva, this.boton);

  final String id;
  final String frase;
  final String titulo;
  final String explicacion;
  final String conserva;
  final String boton;
}

const _tipos = {
  'todo': _TipoBorrado(
    'todo',
    'BORRAR TODO',
    'Borrar todos los datos',
    'Se borran TODOS tus datos: movimientos, cuentas y tarjetas, cuotas, deudas, gastos fijos, reglas, categorías personalizadas, cartolas y comprobantes guardados. Se cierran todas las sesiones de la app.',
    'Después se recrean las categorías base y el plan de ahorro.',
    'Borrar todo',
  ),
  'movimientos': _TipoBorrado(
    'movimientos',
    'BORRAR MOVIMIENTOS',
    'Borrar solo movimientos',
    'Se borran los movimientos y lo que depende de ellos: los que esperan revisión, los traspasos, los calces rechazados, las cartolas postergadas, las sincronizaciones y la memoria de las cartolas ya importadas (así se pueden subir de nuevo).',
    'Se conservan los pagos por partes, las deudas, los ahorros, las cargas, los respaldos de ingreso, las cuentas y las tarjetas. Lo que apuntaba a un movimiento borrado queda sin ligar y los contadores de cuotas se recalculan.',
    'Borrar movimientos',
  ),
  'datos': _TipoBorrado(
    'datos',
    'BORRAR DATOS',
    'Borrar datos (conservar cuentas y tarjetas)',
    'Se borra todo lo de los movimientos y además las cargas (con sus archivos), los pagos por partes, las deudas y abonos, los respaldos de ingreso y los ahorros (capturas, saldos y movimientos).',
    'Se conservan las cuentas y tarjetas con sus vínculos, la cuenta principal, los alias de ahorro, las preferencias, las categorías, las reglas de categoría y las sesiones.',
    'Borrar datos',
  ),
};

/// Diálogo de borrado: explica qué se borra y qué se conserva, pide el código que llega por Telegram y la frase exacta, y muestra cuántas filas se borraron por
/// tabla. El servidor hace un respaldo completo antes de borrar; si falla, no se borra nada. `tipo`: 'todo' (vuelve al login), 'movimientos' o 'datos'.
Future<void> mostrarBorrado(BuildContext context, {String tipo = 'todo'}) {
  return showDialog<void>(context: context, barrierDismissible: false, builder: (_) => _DialogoBorrado(tipo: _tipos[tipo]!));
}

Future<void> mostrarBorradoTotal(BuildContext context) => mostrarBorrado(context);

enum _Paso { aviso, codigo, resumen }

class _DialogoBorrado extends ConsumerStatefulWidget {
  const _DialogoBorrado({required this.tipo});

  final _TipoBorrado tipo;

  @override
  ConsumerState<_DialogoBorrado> createState() => _DialogoBorradoState();
}

class _DialogoBorradoState extends ConsumerState<_DialogoBorrado> {
  final _codigo = TextEditingController();
  final _confirmacion = TextEditingController();
  _Paso _paso = _Paso.aviso;
  bool _trabajando = false;
  String? _error;
  Map<String, dynamic>? _resumen;

  @override
  void dispose() {
    _codigo.dispose();
    _confirmacion.dispose();
    super.dispose();
  }

  bool get _listo => _codigo.text.trim().length == 6 && _confirmacion.text.trim() == widget.tipo.frase;

  Future<void> _pedirCodigo() async {
    setState(() {
      _trabajando = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).solicitarBorrado(tipo: widget.tipo.id);
      if (mounted) setState(() => _paso = _Paso.codigo);
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.desde(e).causa);
    } finally {
      if (mounted) setState(() => _trabajando = false);
    }
  }

  Future<void> _borrar() async {
    setState(() {
      _trabajando = true;
      _error = null;
    });
    try {
      final r = await ref.read(repositorioProvider).confirmarBorrado(codigo: _codigo.text.trim(), confirmacion: _confirmacion.text.trim(), tipo: widget.tipo.id);
      if (mounted) {
        setState(() {
          _resumen = r;
          _paso = _Paso.resumen;
        });
      }
    } catch (e) {
      if (mounted) setState(() => _error = ApiError.desde(e).causa);
    } finally {
      if (mounted) setState(() => _trabajando = false);
    }
  }

  /// Un borrado parcial: la sesión sigue; se recargan las pantallas con lo que cambió
  void _terminar() {
    ref.invalidate(resumenProvider);
    ref.invalidate(cuotasProvider);
    ref.invalidate(deudasProvider);
    ref.invalidate(cargasProvider);
    ref.invalidate(enEsperaProvider);
    ref.invalidate(respaldosProvider);
    ref.invalidate(cuentasAgrupadasProvider);
    Navigator.of(context).pop();
  }

  /// Las sesiones ya se cerraron en el servidor: se limpia la sesión local y el router lleva al login.
  Future<void> _volverAlLogin() async {
    Navigator.of(context).pop();
    await ref.read(authProvider.notifier).cerrarLocal();
  }

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    switch (_paso) {
      case _Paso.aviso:
        return AlertDialog(
          icon: FaIcon(FontAwesomeIcons.triangleExclamation, color: tema.colorScheme.error),
          title: Text(widget.tipo.titulo),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(widget.tipo.explicacion),
              const SizedBox(height: 12),
              Text('Antes de borrar se hace un respaldo completo en el servidor y se puede restaurar desde Telegram con /mantenimiento → Restaurar respaldo. ${widget.tipo.conserva}'),
              const SizedBox(height: 12),
              const Text('Para seguir te mando un código de 6 dígitos por Telegram (distinto al del login).'),
              if (_error != null) ...[const SizedBox(height: 12), Text(_error!, style: TextStyle(color: tema.colorScheme.error))],
            ]),
          ),
          actions: [
            TextButton(onPressed: _trabajando ? null : () => Navigator.of(context).pop(), child: const Text('Cancelar')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: tema.colorScheme.error, foregroundColor: tema.colorScheme.onError),
              onPressed: _trabajando ? null : _pedirCodigo,
              child: Text(_trabajando ? 'Enviando...' : 'Enviar código'),
            ),
          ],
        );
      case _Paso.codigo:
        return AlertDialog(
          icon: FaIcon(FontAwesomeIcons.triangleExclamation, color: tema.colorScheme.error),
          title: const Text('Confirmar el borrado'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text('Escribe el código que te llegó por Telegram (vale 5 minutos) y la frase para confirmar.'),
              const SizedBox(height: 12),
              TextField(
                controller: _codigo,
                keyboardType: TextInputType.number,
                maxLength: 6,
                inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                decoration: const InputDecoration(labelText: 'Código de 6 dígitos', counterText: ''),
                onChanged: (_) => setState(() {}),
              ),
              const SizedBox(height: 8),
              TextField(
                controller: _confirmacion,
                textCapitalization: TextCapitalization.characters,
                decoration: InputDecoration(labelText: 'Escribe ${widget.tipo.frase}'),
                onChanged: (_) => setState(() {}),
              ),
              if (_error != null) ...[const SizedBox(height: 12), Text(_error!, style: TextStyle(color: tema.colorScheme.error))],
            ]),
          ),
          actions: [
            TextButton(onPressed: _trabajando ? null : () => Navigator.of(context).pop(), child: const Text('Cancelar')),
            FilledButton(
              style: FilledButton.styleFrom(backgroundColor: tema.colorScheme.error, foregroundColor: tema.colorScheme.onError),
              onPressed: (_trabajando || !_listo) ? null : _borrar,
              child: Text(_trabajando ? 'Borrando...' : widget.tipo.boton),
            ),
          ],
        );
      case _Paso.resumen:
        final r = _resumen ?? const {};
        final total = widget.tipo.id == 'todo';
        final respaldo = (r['respaldo'] is Map) ? (r['respaldo'] as Map)['ruta'] : null;
        final tablas = (r['tablas'] is Map) ? (r['tablas'] as Map).entries.where((e) => (e.value as num) > 0).toList() : const <MapEntry>[];
        final referencias = (r['referencias'] is Map) ? (r['referencias'] as Map).entries.toList() : const <MapEntry>[];
        return AlertDialog(
          icon: FaIcon(FontAwesomeIcons.circleCheck, color: tema.colorScheme.primary),
          title: Text(total ? 'Datos borrados' : 'Borrado terminado'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Filas borradas: ${r['filas'] ?? 0}', style: const TextStyle(fontWeight: FontWeight.w700)),
              if (tablas.isEmpty) const Text('No había nada que borrar.'),
              for (final e in tablas) Text('${e.key}: ${e.value}'),
              if ((r['archivos'] ?? 0) != 0 || total) Text('Archivos borrados: ${r['archivos'] ?? 0}'),
              if (total) Text('Sesiones cerradas: ${r['sesionesCerradas'] ?? 0}'),
              if (referencias.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text('Quedaron sin ligar: ${referencias.map((e) => '${e.key}: ${e.value}').join(' · ')}', style: tema.textTheme.bodySmall),
              ],
              if ((r['cuotasRecalculadas'] ?? 0) != 0) Text('Contadores de cuotas recalculados: ${r['cuotasRecalculadas']}'),
              if (respaldo != null) ...[const SizedBox(height: 12), Text('Respaldo: $respaldo')],
              const SizedBox(height: 12),
              Text(total ? 'Se recrearon las categorías base y el plan de ahorro. Vuelves al inicio de sesión.' : 'Tu sesión sigue abierta.'),
            ]),
          ),
          actions: [
            FilledButton(
              onPressed: total ? _volverAlLogin : _terminar,
              child: Text(total ? 'Ir al inicio de sesión' : 'Listo'),
            ),
          ],
        );
    }
  }
}
