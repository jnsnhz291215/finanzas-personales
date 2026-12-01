import 'package:flutter/foundation.dart' show kIsWeb;

/// Configuración de la app. La URL base de la API viene de `--dart-define=API_BASE=...`:
///
/// - En **web**, si no se define, se usa el mismo origen desde el que se cargó la app (`Uri.base.origin`): el servidor sirve la app y la API juntas.
/// - En las demás plataformas (Android, macOS, Windows) no hay valor por defecto: sin API_BASE la app muestra una pantalla que lo explica.
///
/// Ejemplo: flutter run -d chrome --dart-define=API_BASE=http://192.168.0.10:3010
const String _apiBaseCrudo = String.fromEnvironment('API_BASE');

/// La URL base sin barras finales (vacía si no se configuró y no es web).
String get apiBase {
  final definida = _apiBaseCrudo.trim().replaceAll(RegExp(r'/+$'), '');
  if (definida.isNotEmpty) return definida;
  return kIsWeb ? Uri.base.origin : '';
}

/// El commit de git con que se compiló esta app (`--dart-define=APP_COMMIT=...`, lo pone update.sh al compilar). Vacío si se compiló a mano sin definirlo.
const String appCommit = String.fromEnvironment('APP_COMMIT');

/// ¿Hay una URL de la API (definida o, en web, el mismo origen)?
bool get apiConfigurada => apiBase.isNotEmpty;

/// Prefijo de la versión de la API.
const String prefijoApi = '/api/v1';
