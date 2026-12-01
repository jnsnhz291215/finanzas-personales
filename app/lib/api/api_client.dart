import 'package:dio/dio.dart';

import '../config.dart';
import 'api_error.dart';
import 'token_store.dart';

/// Marca una llamada que no lleva token ni intenta refrescar (login, refrescar, salir).
const _sinAuth = 'sinAuth';

/// Un solo cliente HTTP para toda la app.
///
/// - Agrega el access token a cada llamada.
/// - Ante un 401 refresca el token UNA vez (aunque varias llamadas fallen a la vez comparten el mismo refresco) y reintenta la llamada.
/// - Si el refresco falla, borra los tokens y avisa con [alPerderSesion] para volver al login.
class ApiClient {
  ApiClient({required this.tokens, required this.alPerderSesion, Dio? dio})
      : _dio = dio ?? Dio(_opciones()),
        _dioSinInterceptores = Dio(_opciones()) {
    _dio.interceptors.add(InterceptorsWrapper(onRequest: _alEnviar, onError: _alFallar));
  }

  final TokenStore tokens;
  final void Function() alPerderSesion;
  final Dio _dio;
  final Dio _dioSinInterceptores;

  Future<bool>? _refrescando;

  static BaseOptions _opciones() => BaseOptions(
        baseUrl: '$apiBase$prefijoApi',
        connectTimeout: const Duration(seconds: 10),
        receiveTimeout: const Duration(seconds: 20),
        sendTimeout: const Duration(seconds: 20),
        contentType: 'application/json',
        responseType: ResponseType.json,
        // Un 4xx/5xx llega como DioException con el cuerpo { error: { paso, causa } }
      );

  Future<void> _alEnviar(RequestOptions opciones, RequestInterceptorHandler handler) async {
    if (opciones.extra[_sinAuth] != true) {
      final acceso = await tokens.leerAcceso();
      if (acceso != null) opciones.headers['Authorization'] = 'Bearer $acceso';
    }
    handler.next(opciones);
  }

  Future<void> _alFallar(DioException error, ErrorInterceptorHandler handler) async {
    final peticion = error.requestOptions;
    final esDeAuth = peticion.extra[_sinAuth] == true;
    final yaReintentada = peticion.extra['reintentada'] == true;
    if (error.response?.statusCode != 401 || esDeAuth || yaReintentada) {
      return handler.next(error);
    }
    final refrescado = await _refrescar();
    if (!refrescado) return handler.next(error);
    try {
      peticion.extra['reintentada'] = true;
      final acceso = await tokens.leerAcceso();
      if (acceso != null) peticion.headers['Authorization'] = 'Bearer $acceso';
      handler.resolve(await _dio.fetch<dynamic>(peticion));
    } on DioException catch (e) {
      handler.next(e);
    }
  }

  /// Cambia el refresh token por tokens nuevos. true si funcionó; si no, borra la sesión local y avisa.
  Future<bool> _refrescar() {
    return _refrescando ??= () async {
      try {
        final refresco = await tokens.leerRefresco();
        if (refresco == null) throw const ApiError(paso: 'sesion', causa: 'No hay sesión guardada');
        final r = await _dioSinInterceptores.post<Map<String, dynamic>>(
          '/auth/refrescar',
          data: {'refresh_token': refresco},
        );
        final datos = r.data!;
        await tokens.guardar(acceso: datos['access_token'] as String, refresco: datos['refresh_token'] as String);
        return true;
      } catch (_) {
        await tokens.borrar();
        alPerderSesion();
        return false;
      } finally {
        _refrescando = null;
      }
    }();
  }

  /// Hace una llamada y devuelve el JSON; cualquier fallo sale como [ApiError] (con su paso y su causa).
  Future<Map<String, dynamic>> pedir(
    String metodo,
    String ruta, {
    Map<String, dynamic>? consulta,
    Object? cuerpo,
    bool conAuth = true,
    void Function(int enviados, int total)? alEnviar,
  }) async {
    try {
      final r = await _dio.request<Map<String, dynamic>>(
        ruta,
        queryParameters: consulta,
        data: cuerpo,
        onSendProgress: alEnviar,
        options: Options(method: metodo, extra: {if (!conAuth) _sinAuth: true}),
      );
      return r.data ?? <String, dynamic>{};
    } catch (e) {
      throw ApiError.desde(e);
    }
  }

  Future<Map<String, dynamic>> get(String ruta, {Map<String, dynamic>? consulta}) => pedir('GET', ruta, consulta: consulta);
  Future<Map<String, dynamic>> post(String ruta, {Object? cuerpo, bool conAuth = true, void Function(int enviados, int total)? alEnviar}) =>
      pedir('POST', ruta, cuerpo: cuerpo, conAuth: conAuth, alEnviar: alEnviar);
  /// Descarga un archivo (bytes) con el token, por ejemplo la vista previa de un respaldo.
  Future<List<int>> getBytes(String ruta) async {
    try {
      final r = await _dio.get<List<int>>(ruta, options: Options(responseType: ResponseType.bytes));
      return r.data ?? <int>[];
    } catch (e) {
      throw ApiError.desde(e);
    }
  }

  Future<Map<String, dynamic>> patch(String ruta, {Object? cuerpo}) => pedir('PATCH', ruta, cuerpo: cuerpo);
  Future<Map<String, dynamic>> delete(String ruta) => pedir('DELETE', ruta);
}
