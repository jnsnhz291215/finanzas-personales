import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Guarda los tokens con flutter_secure_storage (en web usa su implementación web; en móvil y escritorio, el almacén seguro del sistema).
class TokenStore {
  TokenStore({FlutterSecureStorage? almacen}) : _almacen = almacen ?? const FlutterSecureStorage();

  final FlutterSecureStorage _almacen;

  static const _claveAcceso = 'access_token';
  static const _claveRefresco = 'refresh_token';

  Future<String?> leerAcceso() => _almacen.read(key: _claveAcceso);
  Future<String?> leerRefresco() => _almacen.read(key: _claveRefresco);

  Future<void> guardar({required String acceso, required String refresco}) async {
    await _almacen.write(key: _claveAcceso, value: acceso);
    await _almacen.write(key: _claveRefresco, value: refresco);
  }

  Future<void> borrar() async {
    await _almacen.delete(key: _claveAcceso);
    await _almacen.delete(key: _claveRefresco);
  }
}
