const express = require('express');
const router = express.Router();
const requerimientosController = require('../controllers/requerimientos.controller');

const { verificarToken, esAdmin } = require('../middleware/auth.middleware');
const { validarCamposRequeridos, validarIdParam, validarDetalles } = require('../middleware/validator.middleware');

const camposRequerimiento = ['fecha', 'mina_id', 'detalles'];

// POST: Crear un nuevo requerimiento
router.post('/', [verificarToken, esAdmin, validarCamposRequeridos(camposRequerimiento), validarDetalles], requerimientosController.crearRequerimiento);

// GET: Obtener historial de requerimientos
router.get('/historial', verificarToken, requerimientosController.getHistorial);

// GET: Obtener el siguiente código correlativo de requerimiento
router.get('/siguiente-codigo', verificarToken, requerimientosController.getSiguienteCodigo);

// GET: Obtener historial detallado de todos los requerimientos
router.get('/historial/detallado', verificarToken, requerimientosController.getHistorialDetallado);

// GET: Obtener detalles de un requerimiento específico
router.get('/:id/detalles', [verificarToken, validarIdParam], requerimientosController.getDetalles);

// PUT: Actualizar un requerimiento existente
router.put('/:id', [verificarToken, esAdmin, validarIdParam, validarCamposRequeridos(camposRequerimiento), validarDetalles], requerimientosController.actualizarRequerimiento);

// DELETE: Eliminar un requerimiento
router.delete('/:id', [verificarToken, esAdmin, validarIdParam], requerimientosController.eliminarRequerimiento);

// PUT: Forzar cierre (completado manual) de un requerimiento
router.put('/:id/forzar-cierre', [verificarToken, esAdmin, validarIdParam], requerimientosController.forzarCierreRequerimiento);

// POST: Parsear un mensaje/imagen de WhatsApp con IA (borrador, no guarda nada)
router.post('/parsear-ia', [verificarToken, esAdmin], requerimientosController.parsearMensajeIA);

module.exports = router;