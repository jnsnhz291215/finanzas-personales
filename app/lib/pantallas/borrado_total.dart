import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

import '../api/api_error.dart';
import '../estado/proveedores.dart';

const String _frase = 'BORRAR TODO';

/// Diálogo de «Borrar todos los datos»: explica qué se borra, pide el código que llega por Telegram y la frase exacta, muestra el resumen y
/// vuelve al login. El servidor hace un respaldo completo antes de borrar; si falla, no se borra nada.
Future<void> mostrarBorradoTotal(BuildContext context) {
  return showDialog<void>(context: context, barrierDismissible: false, builder: (_) => const _DialogoBorrado());
}

enum _Paso { aviso, codigo, resumen }

class _DialogoBorrado extends ConsumerStatefulWidget {
  const _DialogoBorrado();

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

  bool get _listo => _codigo.text.trim().length == 6 && _confirmacion.text.trim() == _frase;

  Future<void> _pedirCodigo() async {
    setState(() {
      _trabajando = true;
      _error = null;
    });
    try {
      await ref.read(repositorioProvider).solicitarBorrado();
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
      final r = await ref.read(repositorioProvider).confirmarBorrado(codigo: _codigo.text.trim(), confirmacion: _confirmacion.text.trim());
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
          title: const Text('Borrar todos los datos'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              const Text(
                'Se borran TODOS tus datos: movimientos, cuentas y tarjetas, cuotas, deudas, gastos fijos, reglas, categorías personalizadas, '
                'cartolas y comprobantes guardados. Se cierran todas las sesiones de la app.',
              ),
              const SizedBox(height: 12),
              const Text(
                'Antes de borrar se hace un respaldo completo en el servidor y se puede restaurar desde Telegram con /mantenimiento → Restaurar respaldo. '
                'Después se recrean las categorías base y el plan de ahorro.',
              ),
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
                decoration: const InputDecoration(labelText: 'Escribe $_frase'),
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
              child: Text(_trabajando ? 'Borrando...' : 'Borrar todo'),
            ),
          ],
        );
      case _Paso.resumen:
        final r = _resumen ?? const {};
        final respaldo = (r['respaldo'] is Map) ? (r['respaldo'] as Map)['ruta'] : null;
        final tablas = (r['tablas'] is Map) ? (r['tablas'] as Map).entries.where((e) => (e.value as num) > 0).toList() : const <MapEntry>[];
        return AlertDialog(
          icon: FaIcon(FontAwesomeIcons.circleCheck, color: tema.colorScheme.primary),
          title: const Text('Datos borrados'),
          content: SingleChildScrollView(
            child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text('Filas borradas: ${r['filas'] ?? 0}'),
              Text('Archivos borrados: ${r['archivos'] ?? 0}'),
              Text('Sesiones cerradas: ${r['sesionesCerradas'] ?? 0}'),
              if (tablas.isNotEmpty) ...[
                const SizedBox(height: 8),
                Text(tablas.map((e) => '${e.key}: ${e.value}').join(' · '), style: tema.textTheme.bodySmall),
              ],
              if (respaldo != null) ...[const SizedBox(height: 12), Text('Respaldo: $respaldo')],
              const SizedBox(height: 12),
              const Text('Se recrearon las categorías base y el plan de ahorro. Vuelves al inicio de sesión.'),
            ]),
          ),
          actions: [FilledButton(onPressed: _volverAlLogin, child: const Text('Ir al inicio de sesión'))],
        );
    }
  }
}
