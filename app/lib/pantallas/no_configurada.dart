import 'package:font_awesome_flutter/font_awesome_flutter.dart';
import 'package:material_ui/material_ui.dart';

/// Se muestra cuando la app se compiló sin --dart-define=API_BASE.
class PantallaNoConfigurada extends StatelessWidget {
  const PantallaNoConfigurada({super.key});

  @override
  Widget build(BuildContext context) {
    final tema = Theme.of(context);
    return Scaffold(
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 520),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              FaIcon(FontAwesomeIcons.plugCircleExclamation, size: 44, color: tema.colorScheme.error),
              const SizedBox(height: 16),
              Text('La app no está configurada', style: tema.textTheme.headlineSmall, textAlign: TextAlign.center),
              const SizedBox(height: 12),
              const Text(
                'Falta la dirección de la API de Finanzas (API_BASE). Se define al correr o compilar la app, por ejemplo:',
                textAlign: TextAlign.center,
              ),
              const SizedBox(height: 12),
              Container(
                width: double.infinity,
                padding: const EdgeInsets.all(12),
                decoration: BoxDecoration(color: tema.colorScheme.surfaceContainerHighest, borderRadius: BorderRadius.circular(12)),
                child: const SelectableText(
                  'flutter run -d chrome --dart-define=API_BASE=http://192.168.0.10:3010',
                  style: TextStyle(fontFamily: 'monospace'),
                ),
              ),
              const SizedBox(height: 12),
              const Text(
                'La dirección es la del servidor de la API, sin /api/v1, y solo se llega desde la red local o Tailscale. Más detalles en app/README.md.',
                textAlign: TextAlign.center,
              ),
            ]),
          ),
        ),
      ),
    );
  }
}
