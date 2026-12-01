import 'package:dio/dio.dart';

/// Un error de la API tal como viene: `{ "error": { "paso", "causa" } }`. Nunca un "Error" genérico: si no hubo respuesta
/// (sin conexión, tiempo agotado) el paso es `conexion` y la causa dice qué pasó.
class ApiError implements Exception {
  const ApiError({required this.paso, required this.causa, this.estado, this.reintentarEnSeg});

  final String paso;
  final String causa;

  /// Código HTTP (null si no hubo respuesta).
  final int? estado;

  /// Segundos que indica `Retry-After` en un 429.
  final int? reintentarEnSeg;

  bool get esSesionVencida => estado == 401;
  bool get esLimite => estado == 429;
  bool get esRed => estado == 403 && paso == 'red';

  @override
  String toString() => '$paso: $causa';

  /// Interpreta cualquier error que salga de una llamada a la API.
  static ApiError desde(Object error) {
    if (error is ApiError) return error;
    if (error is DioException) {
      final respuesta = error.response;
      final datos = respuesta?.data;
      if (datos is Map && datos['error'] is Map) {
        final e = datos['error'] as Map;
        return ApiError(
          paso: '${e['paso'] ?? 'api'}',
          causa: (e['causa'] ?? 'La API respondió con un error sin detalle (HTTP ${respuesta?.statusCode})').toString(),
          estado: respuesta?.statusCode,
          reintentarEnSeg: int.tryParse(respuesta?.headers.value('retry-after') ?? ''),
        );
      }
      if (respuesta != null) {
        return ApiError(
          paso: 'respuesta',
          causa: 'La API respondió HTTP ${respuesta.statusCode} sin el formato esperado; revisa que API_BASE apunte a la API de Finanzas',
          estado: respuesta.statusCode,
        );
      }
      switch (error.type) {
        case DioExceptionType.connectionTimeout:
        case DioExceptionType.sendTimeout:
        case DioExceptionType.receiveTimeout:
          return const ApiError(paso: 'conexion', causa: 'La API no respondió a tiempo. ¿Estás en la red local o en Tailscale?');
        case DioExceptionType.connectionError:
          return const ApiError(
            paso: 'conexion',
            causa: 'No pude conectar con la API. Revisa que estés en la red local o en Tailscale y que el servidor esté encendido.',
          );
        case DioExceptionType.badCertificate:
          return const ApiError(paso: 'conexion', causa: 'El certificado de la API no es válido.');
        case DioExceptionType.cancel:
          return const ApiError(paso: 'conexion', causa: 'La solicitud se canceló.');
        default:
          return ApiError(paso: 'conexion', causa: 'Falló la conexión con la API (${error.type.name}).');
      }
    }
    return ApiError(paso: 'app', causa: 'Falló algo dentro de la app: $error');
  }
}
