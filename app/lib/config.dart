/// Configuración de la app. La URL base de la API viene de `--dart-define=API_BASE=...` y NO tiene valor por defecto:
/// sin ella la app muestra una pantalla que lo explica.
///
/// Ejemplo: flutter run -d chrome --dart-define=API_BASE=http://192.168.0.10:3010
const String _apiBaseCrudo = String.fromEnvironment('API_BASE');

/// La URL base sin barras finales (vacía si no se configuró).
String get apiBase => _apiBaseCrudo.trim().replaceAll(RegExp(r'/+$'), '');

/// ¿Se configuró API_BASE?
bool get apiConfigurada => apiBase.isNotEmpty;

/// Prefijo de la versión de la API.
const String prefijoApi = '/api/v1';
