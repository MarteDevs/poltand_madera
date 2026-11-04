const express = require('express');
const router = express.Router();
const controller = require('../controllers/depositosOrmasan.controller');
const { verificarToken, esAdmin } = require('../middleware/auth.middleware');
const { validarCamposRequeridos, validarIdParam } = require('../middleware/validator.middleware');

// GET: Listar depósitos de Ormasan (cualquier usuario autenticado)
router.get('/', verificarToken, controller.getDepositosOrmasan);

// POST: Crear nuevo depósito de Ormasan (Solo administradores)
router.post('/', [verificarToken, esAdmin, validarCamposRequeridos(['nombre'])], controller.crearDepositoOrmasan);

// PUT: Editar depósito (Solo administradores)
router.put('/:id', [verificarToken, esAdmin, validarIdParam, validarCamposRequeridos(['nombre'])], controller.actualizarDepositoOrmasan);

// PUT: Reactivar depósito (Solo administradores)
router.put('/:id/reactivar', [verificarToken, esAdmin, validarIdParam], controller.reactivarDepositoOrmasan);

// DELETE: Desactivar o eliminar depósito (Solo administradores)
router.delete('/:id', [verificarToken, esAdmin, validarIdParam], controller.desactivarDepositoOrmasan);

module.exports = router;
