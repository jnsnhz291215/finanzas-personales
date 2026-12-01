import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../config.dart';
import '../estado/proveedores.dart';
import '../ui/widgets.dart';

final _versionProvider = FutureProvider<String>((ref) async {
  final info = await PackageInfo.fromPlatform();
  return info.buildNumber.isEmpty ? info.version : '${info.version}+${info.buildNumber}';
});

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
    return Scaffold(
      appBar: AppBar(title: const Text('Ajustes')),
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
