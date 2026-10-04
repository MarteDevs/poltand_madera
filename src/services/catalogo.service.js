const pool = require('../config/db');

/**
 * Servicio CRUD genérico para catálogos simples de una sola columna de
 * negocio (nombre) con borrado inteligente: lógico si el registro tiene
 * historial asociado, físico si no. Extraído de la duplicación casi
 * idéntica que existía entre proveedores, supervisores y viajes.
 *
 * Entidades con reglas propias (ej. minas, que además de nombre maneja
 * razon_social/ruc y compara nombres con igualdad exacta) se quedan con su
 * propio controller en vez de forzarlas aquí.
 */
class CatalogoService {
    /**
     * @param {string} tabla - nombre de la tabla en MySQL
     * @param {{tabla: string, columna: string}[]} referencias - tablas/columnas
     *   que, si tienen filas apuntando al registro, impiden el borrado físico
     * @param {{compararInsensible?: boolean, ordenPor?: string, columnas?: string}} [opciones]
     */
    constructor(tabla, referencias, opciones = {}) {
        this.tabla = tabla;
        this.referencias = referencias;
        this.compararInsensible = opciones.compararInsensible ?? true;
        this.ordenPor = opciones.ordenPor || 'nombre ASC';
        this.columnas = opciones.columnas || '*';
    }

    async getAll(estadoQuery) {
        const estado = (estadoQuery !== undefined && estadoQuery !== null && estadoQuery !== '')
            ? Number(estadoQuery) : 1;
        const [rows] = await pool.query(
            `SELECT ${this.columnas} FROM ${this.tabla} WHERE estado = ? ORDER BY ${this.ordenPor}`,
            [estado]
        );
        return rows;
    }

    /**
     * Crea el registro o, si ya existe desactivado con el mismo nombre, lo reactiva.
     * @returns {{status: 201|200|400, body: {id?: number}}}
     */
    async crear(nombre) {
        const nombreLimpio = (nombre || '').trim();
        const condicionNombre = this.compararInsensible ? 'LOWER(nombre) = LOWER(?)' : 'nombre = ?';

        const [existentes] = await pool.query(
            `SELECT id, estado FROM ${this.tabla} WHERE ${condicionNombre}`,
            [nombreLimpio]
        );

        if (existentes.length > 0) {
            const existente = existentes[0];
            if (existente.estado === 0) {
                await pool.query(`UPDATE ${this.tabla} SET estado = 1 WHERE id = ?`, [existente.id]);
                return { status: 200, body: { id: existente.id } };
            }
            return { status: 400, body: {} };
        }

        const [resultado] = await pool.query(
            `INSERT INTO ${this.tabla} (nombre) VALUES (?)`,
            [nombreLimpio]
        );
        return { status: 201, body: { id: resultado.insertId } };
    }

    async actualizar(id, nombre) {
        const [resultado] = await pool.query(
            `UPDATE ${this.tabla} SET nombre = ? WHERE id = ?`,
            [(nombre || '').trim(), id]
        );
        return resultado.affectedRows > 0;
    }

    /**
     * Borrado inteligente: null si no existe, si no {borrado_fisico: boolean}.
     */
    async desactivar(id) {
        const [existe] = await pool.query(`SELECT id FROM ${this.tabla} WHERE id = ?`, [id]);
        if (existe.length === 0) return null;

        let tieneReferencias = false;
        for (const ref of this.referencias) {
            const [[{ total }]] = await pool.query(
                `SELECT COUNT(*) as total FROM ${ref.tabla} WHERE ${ref.columna} = ?`,
                [id]
            );
            if (total > 0) {
                tieneReferencias = true;
                break;
            }
        }

        if (tieneReferencias) {
            await pool.query(`UPDATE ${this.tabla} SET estado = 0 WHERE id = ?`, [id]);
            return { borrado_fisico: false };
        }

        await pool.query(`DELETE FROM ${this.tabla} WHERE id = ?`, [id]);
        return { borrado_fisico: true };
    }

    async reactivar(id) {
        const [resultado] = await pool.query(`UPDATE ${this.tabla} SET estado = 1 WHERE id = ?`, [id]);
        return resultado.affectedRows > 0;
    }
}

module.exports = CatalogoService;
