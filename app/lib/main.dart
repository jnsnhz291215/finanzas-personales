import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:material_ui/material_ui.dart';

import 'router.dart';
import 'tema.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Fechas y montos en español de Chile
  await initializeDateFormatting('es_CL');
  runApp(const ProviderScope(child: FinanzasApp()));
}

class FinanzasApp extends ConsumerWidget {
  const FinanzasApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    return MaterialApp.router(
      title: 'Finanzas',
      debugShowCheckedModeBanner: false,
      routerConfig: ref.watch(routerProvider),
      // Material 3, claro u oscuro según el sistema
      theme: temaFinanzas(Brightness.light),
      darkTheme: temaFinanzas(Brightness.dark),
      themeMode: ThemeMode.system,
      locale: const Locale('es', 'CL'),
      supportedLocales: const [Locale('es', 'CL'), Locale('es')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
    );
  }
}
