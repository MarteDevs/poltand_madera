const express = require('express');
const router = express.Router();
const rateLimit = require('express-rate-limit');
const licenciasController = require('../controllers/licencias.controller');
const { verificarToken, esAdmin } = require('../middleware/auth.middleware');
const { validarIdParam } = require('../middleware/validator.middleware');

const limitadorPublico = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 60,
    message: { autorizado: false, estado: 'RATE_LIMIT', mensaje: 'Demasiadas consultas de verificación. Espera unos minutos.' }
});

// Rutas públicas para que las aplicaciones cliente consulten y soliciten acceso
router.post('/verificar', limitadorPublico, licenciasController.verificarLicencia);
router.post('/solicitar', limitadorPublico, licenciasController.solicitarAcceso);

// Rutas administrativas (requieren JWT de Administrador en el VPS)
router.get('/', verificarToken, esAdmin, licenciasController.listarLicencias);
router.put('/:id/estado', verificarToken, esAdmin, validarIdParam, licenciasController.actualizarEstadoLicencia);
router.delete('/:id', verificarToken, esAdmin, validarIdParam, licenciasController.eliminarLicencia);

module.exports = router;
