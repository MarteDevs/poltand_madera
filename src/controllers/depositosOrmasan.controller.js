const CatalogoService = require('../services/catalogo.service');

const depositosOrmasanService = new CatalogoService(
    'depositos_ormasan',
    [{ tabla: 'ingresos', columna: 'deposito_ormasan_id' }],
    { ordenPor: 'nombre ASC', columnas: 'id, nombre, estado, created_at' }
);

const getDepositosOrmasan = async (req, res, next) => {
    try {
        const rows = await depositosOrmasanService.getAll(req.query.estado);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const crearDepositoOrmasan = async (req, res, next) => {
    try {
        const { nombre } = req.body;
        if (!nombre || !nombre.trim()) return res.status(400).json({ mensaje: 'El nombre del depósito/cancha es obligatorio.' });

        const resultado = await depositosOrmasanService.crear(nombre);
        if (resultado.status === 200) {
            return res.status(200).json({
                mensaje: 'El depósito existía como desactivado y ha sido reactivado automáticamente',
                id: resultado.body.id,
                reactivado: true
            });
        }
        if (resultado.status === 400) {
            return res.status(400).json({ mensaje: 'Ya existe un depósito/cancha activo con ese nombre' });
        }
        res.status(201).json({ mensaje: 'Depósito de Ormasan creado exitosamente', id: resultado.body.id });
    } catch (error) {
        next(error);
    }
};

const actualizarDepositoOrmasan = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { nombre } = req.body;
        if (!nombre || !nombre.trim()) return res.status(400).json({ mensaje: 'El nombre es obligatorio.' });

        const actualizado = await depositosOrmasanService.actualizar(id, nombre);
        if (!actualizado) return res.status(404).json({ mensaje: 'Depósito no encontrado' });
        res.json({ mensaje: 'Depósito actualizado correctamente' });
    } catch (error) {
        next(error);
    }
};

const desactivarDepositoOrmasan = async (req, res, next) => {
    try {
        const { id } = req.params;
        const resultado = await depositosOrmasanService.desactivar(id);
        if (!resultado) return res.status(404).json({ mensaje: 'Depósito no encontrado' });

        if (resultado.eliminadoFisico) {
            return res.json({ mensaje: 'Depósito eliminado permanentemente (sin ingresos asociados).' });
        }
        res.json({ mensaje: 'Depósito desactivado correctamente (posee ingresos en historial).' });
    } catch (error) {
        next(error);
    }
};

const reactivarDepositoOrmasan = async (req, res, next) => {
    try {
        const { id } = req.params;
        const reactivado = await depositosOrmasanService.reactivar(id);
        if (!reactivado) return res.status(404).json({ mensaje: 'Depósito no encontrado' });
        res.json({ mensaje: 'Depósito reactivado correctamente' });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getDepositosOrmasan,
    crearDepositoOrmasan,
    actualizarDepositoOrmasan,
    desactivarDepositoOrmasan,
    reactivarDepositoOrmasan
};
