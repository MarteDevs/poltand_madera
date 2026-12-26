const jwt = require('jsonwebtoken');
const db = require('../config/db');

// Middleware para verificar que el usuario tenga un token válido
const verificarToken = async (req, res, next) => {
    // Vue enviará el token en la cabecera: "Authorization: Bearer <token>"
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (!token) {
        return res.status(403).json({ mensaje: 'Se requiere un token de autenticación' });
    }

    let decodificado;
    try {
        decodificado = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
        return res.status(401).json({ mensaje: 'Token inválido o expirado' });
    }

    try {
        // El rol y el estado se leen de la base: desactivar o cambiar de rol surte efecto al instante
        const [[usuario]] = await db.query(
            'SELECT rol_id FROM usuarios WHERE id = ? AND estado = 1', [decodificado.id]
        );
        if (!usuario) {
            return res.status(401).json({ mensaje: 'Usuario inactivo. Inicia sesión de nuevo.' });
        }
        req.usuario = { ...decodificado, rol_id: usuario.rol_id };
    } catch (error) {
        return next(error);
    }
    next(); // ¡Puede pasar!
};

// Middleware para verificar si es SUPERADMIN (rol_id = 1) o ADMIN (rol_id = 2)
const esAdmin = (req, res, next) => {
    if (req.usuario.rol_id === 1 || req.usuario.rol_id === 2) {
        next();
    } else {
        return res.status(403).json({ mensaje: 'Acceso denegado: Se requieren permisos de Administrador' });
    }
};

module.exports = {
    verificarToken,
    esAdmin
};