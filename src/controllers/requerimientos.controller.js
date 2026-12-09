const requerimientosService = require('../services/requerimientos.service');
const parseoIAService = require('../services/parseoIA.service');
const pool = require('../config/db');

const crearRequerimiento = async (req, res, next) => {
    try {
        const { fecha, mina_id, supervisor_id, tipo_pago, detalles } = req.body;
        if (!detalles || detalles.length === 0) {
            return res.status(400).json({ mensaje: 'El requerimiento debe tener al menos un artículo.' });
        }
        const result = await requerimientosService.crear({ fecha, mina_id, supervisor_id, tipo_pago, detalles });
        res.status(201).json({
            mensaje: 'Requerimiento creado con éxito',
            codigo_req: result.codigo
        });
    } catch (error) {
        if (error.code === 'ER_NO_REFERENCED_ROW_2') {
            return res.status(400).json({ mensaje: 'Mina, supervisor, artículo o proveedor no válido.' });
        }
        next(error);
    }
};

const getSiguienteCodigo = async (req, res, next) => {
    const conexion = await pool.getConnection();
    try {
        const { fecha } = req.query;
        const codigo = await requerimientosService.generarCodigo(conexion, fecha);
        res.json({ codigo });
    } catch (error) {
        next(error);
    } finally {
        conexion.release();
    }
};

const getHistorial = async (req, res, next) => {
    try {
        const rows = await requerimientosService.getHistorial();
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const getDetalles = async (req, res, next) => {
    try {
        const { id } = req.params;
        const rows = await requerimientosService.getDetalles(id);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const getHistorialDetallado = async (req, res, next) => {
    try {
        const rows = await requerimientosService.getHistorialDetallado();
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const actualizarRequerimiento = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { fecha, mina_id, supervisor_id, tipo_pago, detalles } = req.body;
        
        if (!detalles || detalles.length === 0) {
            return res.status(400).json({ mensaje: 'El requerimiento debe tener al menos un artículo.' });
        }

        await requerimientosService.update(id, { fecha, mina_id, supervisor_id, tipo_pago, detalles });
        res.json({ mensaje: 'Requerimiento actualizado con éxito' });
    } catch (error) {
        if (error.code === 'ER_NO_REFERENCED_ROW_2') {
            return res.status(400).json({ mensaje: 'Mina, supervisor, artículo o proveedor no válido.' });
        }
        next(error);
    }
};

const eliminarRequerimiento = async (req, res, next) => {
    try {
        const { id } = req.params;
        await requerimientosService.delete(id);
        res.json({ mensaje: 'Requerimiento eliminado con éxito' });
    } catch (error) {
        next(error);
    }
};

const forzarCierreRequerimiento = async (req, res, next) => {
    try {
        const { id } = req.params;
        await requerimientosService.forzarCierre(id);
        res.json({ mensaje: 'Requerimiento cerrado exitosamente' });
    } catch (error) {
        next(error);
    }
};

const parsearMensajeIA = async (req, res, next) => {
    try {
        const texto = typeof req.body.texto === 'string' ? req.body.texto.trim() : req.body.texto;
        const { imagen_base64 } = req.body;

        if (!texto && !imagen_base64) {
            return res.status(400).json({ mensaje: 'Debes enviar "texto" o "imagen_base64".' });
        }

        if (imagen_base64) {
            const tamanioBytes = Buffer.byteLength(imagen_base64, 'base64');
            if (tamanioBytes > 8 * 1024 * 1024) {
                return res.status(400).json({ mensaje: 'La imagen supera el tamaño máximo permitido (8MB).' });
            }
        }

        const resultado = await parseoIAService.parsear({ texto, imagenBase64: imagen_base64 });
        res.json(resultado);
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ mensaje: error.message });
        }
        next(error);
    }
};

module.exports = {
    crearRequerimiento,
    getHistorial,
    getDetalles,
    getHistorialDetallado,
    actualizarRequerimiento,
    eliminarRequerimiento,
    getSiguienteCodigo,
    forzarCierreRequerimiento,
    parsearMensajeIA
};