const CatalogoService = require('../services/catalogo.service');

const proveedoresService = new CatalogoService('proveedores', [
    { tabla: 'requerimientos_detalle', columna: 'proveedor_id' },
    { tabla: 'articulo_proveedores', columna: 'proveedor_id' }
]);

const getProveedores = async (req, res, next) => {
    try {
        const rows = await proveedoresService.getAll(req.query.estado);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const crearProveedor = async (req, res, next) => {
    try {
        const { nombre } = req.body;
        if (!nombre) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const resultado = await proveedoresService.crear(nombre);
        if (resultado.status === 200) {
            return res.status(200).json({
                mensaje: 'El proveedor existía como desactivado y ha sido reactivado automáticamente',
                id: resultado.body.id,
                reactivado: true
            });
        }
        if (resultado.status === 400) {
            return res.status(400).json({ mensaje: 'Ya existe un proveedor activo con ese nombre' });
        }
        res.status(201).json({ mensaje: 'Proveedor creado exitosamente', id: resultado.body.id });
    } catch (error) {
        next(error);
    }
};

const actualizarProveedor = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { nombre } = req.body;
        if (!nombre) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const actualizado = await proveedoresService.actualizar(id, nombre);
        if (!actualizado) return res.status(404).json({ mensaje: 'Proveedor no encontrado' });
        res.json({ mensaje: 'Proveedor actualizado correctamente' });
    } catch (error) {
        next(error);
    }
};

const desactivarProveedor = async (req, res, next) => {
    try {
        const { id } = req.params;
        const resultado = await proveedoresService.desactivar(id);
        if (resultado === null) return res.status(404).json({ mensaje: 'Proveedor no encontrado' });

        if (!resultado.borrado_fisico) {
            return res.json({
                mensaje: 'Proveedor desactivado (conservado en el historial por tener registros asociados)',
                borrado_fisico: false
            });
        }
        return res.json({
            mensaje: 'Proveedor eliminado permanentemente (no tenía registros asociados)',
            borrado_fisico: true
        });
    } catch (error) {
        next(error);
    }
};

const reactivarProveedor = async (req, res, next) => {
    try {
        const { id } = req.params;
        const reactivado = await proveedoresService.reactivar(id);
        if (!reactivado) return res.status(404).json({ mensaje: 'Proveedor no encontrado' });
        res.json({ mensaje: 'Proveedor reactivado correctamente' });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getProveedores,
    crearProveedor,
    actualizarProveedor,
    desactivarProveedor,
    reactivarProveedor
};
