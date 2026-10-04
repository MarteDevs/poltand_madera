const CatalogoService = require('../services/catalogo.service');

const viajesService = new CatalogoService(
    'viajes',
    [{ tabla: 'ingresos', columna: 'viaje_id' }],
    { ordenPor: 'id ASC', columnas: 'id, nombre, estado, created_at' }
);

const getViajes = async (req, res, next) => {
    try {
        const rows = await viajesService.getAll(req.query.estado);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const crearViaje = async (req, res, next) => {
    try {
        const { nombre } = req.body;
        if (!nombre) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const resultado = await viajesService.crear(nombre);
        if (resultado.status === 200) {
            return res.status(200).json({
                mensaje: 'El viaje existía como desactivado y ha sido reactivado automáticamente',
                id: resultado.body.id,
                reactivado: true
            });
        }
        if (resultado.status === 400) {
            return res.status(400).json({ mensaje: 'Ya existe un viaje activo con ese nombre' });
        }
        res.status(201).json({ mensaje: 'Viaje creado exitosamente', id: resultado.body.id });
    } catch (error) {
        next(error);
    }
};

const actualizarViaje = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { nombre } = req.body;
        if (!nombre) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const actualizado = await viajesService.actualizar(id, nombre);
        if (!actualizado) return res.status(404).json({ mensaje: 'Viaje no encontrado' });
        res.json({ mensaje: 'Viaje actualizado correctamente' });
    } catch (error) {
        next(error);
    }
};

const desactivarViaje = async (req, res, next) => {
    try {
        const { id } = req.params;
        const resultado = await viajesService.desactivar(id);
        if (resultado === null) return res.status(404).json({ mensaje: 'Viaje no encontrado' });

        if (!resultado.borrado_fisico) {
            return res.json({
                mensaje: 'Viaje desactivado (conservado en el historial por tener ingresos asociados)',
                borrado_fisico: false
            });
        }
        return res.json({
            mensaje: 'Viaje eliminado permanentemente (no tenía registros asociados)',
            borrado_fisico: true
        });
    } catch (error) {
        next(error);
    }
};

const reactivarViaje = async (req, res, next) => {
    try {
        const { id } = req.params;
        const reactivado = await viajesService.reactivar(id);
        if (!reactivado) return res.status(404).json({ mensaje: 'Viaje no encontrado' });
        res.json({ mensaje: 'Viaje reactivado correctamente' });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getViajes,
    crearViaje,
    actualizarViaje,
    desactivarViaje,
    reactivarViaje
};
