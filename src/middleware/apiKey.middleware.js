const logger = require('../config/logger');

// Se calcula una sola vez al cargar el módulo, no en cada request.
const API_KEY_ESPERADA = process.env.REPORT_API_KEY;
if (!API_KEY_ESPERADA) {
    logger.warn('REPORT_API_KEY no está configurada: las rutas protegidas por API Key rechazarán todas las peticiones.');
}

const validarApiKey = (req, res, next) => {
    // Sin clave configurada, no hay nada válido que comparar: rechazar siempre (fail-closed).
    if (!API_KEY_ESPERADA) {
        return res.status(403).json({ mensaje: 'API Key no configurada en el servidor.' });
    }

    // Buscar la clave en la cabecera 'x-api-key'
    const apiKeyEnviada = req.header('x-api-key');

    if (!apiKeyEnviada) {
        return res.status(401).json({ mensaje: 'Acceso denegado. Se requiere API Key.' });
    }

    if (apiKeyEnviada !== API_KEY_ESPERADA) {
        return res.status(403).json({ mensaje: 'API Key inválida.' });
    }

    // Si la clave es correcta, permitir que pase al controlador
    next();
};

module.exports = { validarApiKey };
