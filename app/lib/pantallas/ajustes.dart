import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../config.dart';
import '../estado/proveedores.dart';
import '../ui/shell.dart';
import '../ui/widgets.dart';
import 'borrado_total.dart';

final _versionProvider = FutureProvider<String>((ref) async {
  final info = await PackageInfo.fromPlatform();
  return info.buildNumber.isEmpty ? info.version : '${info.version}+${info.buildNumber}';
});

/// El commit del servidor, para compararlo con el de esta app.
final _commitServidorProvider = FutureProvider.autoDispose<String?>((ref) => ref.watch(repositorioProvider).commitDelServidor());

class PantallaAjustes extends ConsumerWidget {
  const PantallaAjustes({super.key});

  Future<void> _cerrarSesion(BuildContext context, WidgetRef ref) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('Cerrar sesión'),
        content: const Text('Se cierra la sesión de este dispositivo. Para volver a entrar necesitas un código nuevo de Telegram.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Cancelar')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Cerrar sesión')),
        ],
      ),
    );
    if (ok == true) await ref.read(authProvider.notifier).cerrar();
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final version = ref.watch(_versionProvider);
    final commitServidor = ref.watch(_commitServidorProvider);
    final delServidor = commitServidor.value;
    // La app y el servidor tienen que ser del mismo commit: si no, el navegador tiene guardada una versión vieja de la app
    final desactualizada = delServidor != null && appCommit.isNotEmpty && !delServidor.startsWith(appCommit) && !appCommit.startsWith(delServidor);
    return Scaffold(
      appBar: appBarSeccion(context, 'Ajustes'),
      body: ContenidoCentrado(
        child: ListView(padding: const EdgeInsets.all(16), children: [
          Card(
            child: Column(children: [
              ListTile(
                leading: const FaIcon(FontAwesomeIcons.circleInfo, size: 18),
                title: const Text('Versión de la app'),
                subtitle: Text(version.when(data: (v) => v, loading: () => 'Leyendo...', error: (_, _) => 'No se pudo leer la versión')),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const FaIcon(FontAwesomeIcons.codeCommit, size: 18),
                title: const Text('Commit de la app'),
                subtitle: Text(appCommit.isEmpty ? 'desconocido (compilada sin APP_COMMIT)' : appCommit),
              ),
              const Divider(height: 1),
              ListTile(
                leading: const FaIcon(FontAwesomeIcons.codeBranch, size: 18),
                title: const Text('Commit del servidor'),
                subtitle: Text(commitServidor.when(data: (c) => c ?? 'desconocido', loading: () => 'Leyendo...', error: (_, _) => 'No se pudo leer')),
              ),
              if (desactualizada) ...[
                const Divider(height: 1),
                ListTile(
                  leading: FaIcon(FontAwesomeIcons.triangleExclamation, size: 18, color: Theme.of(context).colorScheme.error),
                  title: Text('La app está desactualizada, recarga', style: TextStyle(color: Theme.of(context).colorScheme.error, fontWeight: FontWeight.w700)),
                  subtitle: const Text('Recarga la página (Ctrl+Shift+R o Cmd+Shift+R) para cargar la versión nueva.'),
                ),
              ],
              const Divider(height: 1),
              ListTile(
                leading: const FaIcon(FontAwesomeIcons.server, size: 18),
                title: const Text('Servidor'),
                subtitle: Text(apiBase),
              ),
            ]),
          ),
          const SizedBox(height: 16),
          FilledButton.tonalIcon(
            onPressed: () => _cerrarSesion(context, ref),
            icon: const FaIcon(FontAwesomeIcons.rightFromBracket, size: 16),
            label: const Text('Cerrar sesión'),
          ),
          const SizedBox(height: 24),
          const TituloSeccion('Zona peligrosa'),
          Card(
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(12),
              side: BorderSide(color: Theme.of(context).colorScheme.error.withValues(alpha: 0.5)),
            ),
            child: Padding(
              padding: const EdgeInsets.all(16),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Text('Borran datos del servidor. Antes se hace un respaldo y cada uno pide un código que llega por Telegram y una frase de confirmación.'),
                const SizedBox(height: 12),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  OutlinedButton.icon(
                    onPressed: () => mostrarBorrado(context, tipo: 'movimientos'),
                    icon: const FaIcon(FontAwesomeIcons.receipt, size: 16),
                    label: const Text('Borrar solo movimientos'),
                  ),
                  OutlinedButton.icon(
                    onPressed: () => mostrarBorrado(context, tipo: 'datos'),
                    icon: const FaIcon(FontAwesomeIcons.broom, size: 16),
                    label: const Text('Borrar datos (conservar cuentas y tarjetas)'),
                  ),
                  FilledButton.icon(
                    style: FilledButton.styleFrom(
                      backgroundColor: Theme.of(context).colorScheme.error,
                      foregroundColor: Theme.of(context).colorScheme.onError,
                    ),
                    onPressed: () => mostrarBorradoTotal(context),
                    icon: const FaIcon(FontAwesomeIcons.trashCan, size: 16),
                    label: const Text('Borrar todos los datos'),
                  ),
                ]),
              ]),
            ),
          ),
          const SizedBox(height: 12),
          Text(
            'Las sesiones abiertas también se ven y se cierran desde Telegram con /sesiones.',
            style: Theme.of(context).textTheme.bodySmall,
          ),
        ]),
      ),
    );
  }
}
