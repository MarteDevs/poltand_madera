const CatalogoService = require('../services/catalogo.service');

// Nota: la tabla real se llama "supervisor" (singular) a diferencia del resto
// de catálogos, que están en plural. Se mantiene tal cual para no requerir
// una migración de base de datos en este cambio.
const supervisoresService = new CatalogoService('supervisor', [
    { tabla: 'requerimientos', columna: 'supervisor_id' }
]);

const getSupervisores = async (req, res, next) => {
    try {
        const rows = await supervisoresService.getAll(req.query.estado);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const crearSupervisor = async (req, res, next) => {
    try {
        const { nombre } = req.body;
        if (!nombre) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const resultado = await supervisoresService.crear(nombre);
        if (resultado.status === 200) {
            return res.status(200).json({
                mensaje: 'El supervisor existía como desactivado y ha sido reactivado automáticamente',
                id: resultado.body.id,
                reactivado: true
            });
        }
        if (resultado.status === 400) {
            return res.status(400).json({ mensaje: 'Ya existe un supervisor activo con ese nombre' });
        }
        res.status(201).json({ mensaje: 'Supervisor creado exitosamente', id: resultado.body.id });
    } catch (error) {
        next(error);
    }
};

const actualizarSupervisor = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { nombre } = req.body;
        if (!nombre) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const actualizado = await supervisoresService.actualizar(id, nombre);
        if (!actualizado) return res.status(404).json({ mensaje: 'Supervisor no encontrado' });
        res.json({ mensaje: 'Supervisor actualizado correctamente' });
    } catch (error) {
        next(error);
    }
};

const desactivarSupervisor = async (req, res, next) => {
    try {
        const { id } = req.params;
        const resultado = await supervisoresService.desactivar(id);
        if (resultado === null) return res.status(404).json({ mensaje: 'Supervisor no encontrado' });

        if (!resultado.borrado_fisico) {
            return res.json({
                mensaje: 'Supervisor desactivado (conservado en el historial por tener requerimientos asociados)',
                borrado_fisico: false
            });
        }
        return res.json({
            mensaje: 'Supervisor eliminado permanentemente (no tenía registros asociados)',
            borrado_fisico: true
        });
    } catch (error) {
        next(error);
    }
};

const reactivarSupervisor = async (req, res, next) => {
    try {
        const { id } = req.params;
        const reactivado = await supervisoresService.reactivar(id);
        if (!reactivado) return res.status(404).json({ mensaje: 'Supervisor no encontrado' });
        res.json({ mensaje: 'Supervisor reactivado correctamente' });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getSupervisores,
    crearSupervisor,
    actualizarSupervisor,
    desactivarSupervisor,
    reactivarSupervisor
};
