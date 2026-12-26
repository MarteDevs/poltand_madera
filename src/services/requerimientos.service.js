const pool = require('../config/db');

const errorDeNegocio = (mensaje, statusCode = 400) => Object.assign(new Error(mensaje), { statusCode });

class RequerimientosService {
    /**
     * Genera un código de requerimiento secuencial para el mes actual
     * Formato: REQ-{mes}-{correlativo}
     */
    async generarCodigo(conexion, fechaInput) {
        const fechaObj = new Date(fechaInput || Date.now());
        const mesActual = fechaObj.getMonth() + 1;

        const prefix = `REQ-${mesActual}-`;

        // FOR UPDATE: bloquea las filas con ese prefijo hasta el commit/rollback de la
        // transacción llamante, serializando a los requests concurrentes que generan
        // código para el mismo mes (evita que dos lean el mismo "último correlativo").
        const [rows] = await conexion.query(
            `SELECT codigo_req FROM requerimientos
             WHERE codigo_req LIKE ?
             ORDER BY LENGTH(codigo_req) DESC, codigo_req DESC LIMIT 1
             FOR UPDATE`,
            [`${prefix}%`]
        );
        
        let siguienteCorrelativo = 1;
        if (rows.length > 0) {
            const ultimoCodigo = rows[0].codigo_req;
            const partes = ultimoCodigo.split('-');
            if (partes.length === 3) {
                const ultimoNumero = parseInt(partes[2], 10);
                if (!isNaN(ultimoNumero)) {
                    siguienteCorrelativo = ultimoNumero + 1;
                }
            }
        }
        
        const correlativo = siguienteCorrelativo.toString().padStart(3, '0');
        return `${prefix}${correlativo}`;
    }

    /**
     * Crea un nuevo requerimiento con sus detalles en una transacción
     */
    async crear(data) {
        const MAX_INTENTOS = 3;
        for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
            const conexion = await pool.getConnection();
            try {
                await conexion.beginTransaction();

                const { fecha, mina_id, supervisor_id, tipo_pago, detalles } = data;
                const codigo_req = await this.generarCodigo(conexion, fecha);

                // 1. Insertar cabecera
                const [result] = await conexion.query(
                    `INSERT INTO requerimientos (codigo_req, fecha, mina_id, supervisor_id, tipo_pago, estado)
                     VALUES (?, ?, ?, ?, ?, 'PENDIENTE')`,
                    [codigo_req, fecha, mina_id, supervisor_id, tipo_pago || null]
                );

                const requerimiento_id = result.insertId;

                // 2. Insertar detalles
                for (const d of detalles) {
                    await conexion.query(
                        `INSERT INTO requerimientos_detalle
                         (requerimiento_id, articulo_id, proveedor_id, cantidad, precio_proveedor, precio_mina)
                         VALUES (?, ?, ?, ?, ?, ?)`,
                        [requerimiento_id, d.articulo_id, d.proveedor_id, d.cantidad, d.precio_proveedor, d.precio_mina]
                    );
                }

                await conexion.commit();
                return { success: true, codigo: codigo_req };
            } catch (error) {
                await conexion.rollback();
                // Si dos requests concurrentes generaron el mismo codigo_req (requiere
                // UNIQUE KEY en esa columna), reintentamos con un nuevo correlativo en
                // vez de fallar la petición del usuario.
                const esDuplicadoDeCodigo = error.code === 'ER_DUP_ENTRY' && /codigo_req/i.test(error.message || '');
                if (esDuplicadoDeCodigo && intento < MAX_INTENTOS) {
                    continue;
                }
                throw error;
            } finally {
                conexion.release();
            }
        }
    }

    async getDetalles(id) {
        const [rows] = await pool.query(`
            SELECT
                rd.id,
                a.nombre AS articulo,
                p.nombre AS proveedor,
                rd.cantidad AS pedido,
                rd.precio_proveedor,
                rd.precio_mina,
                rd.articulo_id,
                rd.proveedor_id,
                COALESCE(SUM(ind.cantidad_entregada), 0) AS entregado,
                (rd.cantidad - COALESCE(SUM(ind.cantidad_entregada), 0)) AS faltante
            FROM requerimientos_detalle rd
            JOIN articulos a ON rd.articulo_id = a.id
            JOIN proveedores p ON rd.proveedor_id = p.id
            LEFT JOIN ingresos_detalle ind ON ind.requerimiento_detalle_id = rd.id
            WHERE rd.requerimiento_id = ?
            GROUP BY rd.id, a.nombre, p.nombre, rd.cantidad, rd.precio_proveedor, rd.precio_mina
        `, [id]);
        return rows;
    }

    async getHistorialDetallado() {
        const [rows] = await pool.query(`
            SELECT
                r.codigo_req,
                DATE_FORMAT(r.fecha, '%Y-%m-%d') as fecha,
                m.nombre AS mina,
                COALESCE(s.nombre, 'Sin asignar') AS supervisor,
                r.tipo_pago,
                r.estado,
                a.nombre AS articulo,
                p.nombre AS proveedor,
                rd.cantidad AS pedido,
                COALESCE(SUM(ind.cantidad_entregada), 0) AS entregado,
                (rd.cantidad - COALESCE(SUM(ind.cantidad_entregada), 0)) AS faltante,
                rd.precio_proveedor,
                rd.precio_mina,
                (rd.cantidad * rd.precio_proveedor) AS total_proveedor_linea,
                (rd.cantidad * rd.precio_mina) AS total_mina_linea
            FROM requerimientos r
            JOIN minas m ON r.mina_id = m.id
            LEFT JOIN supervisor s ON r.supervisor_id = s.id
            JOIN requerimientos_detalle rd ON rd.requerimiento_id = r.id
            JOIN articulos a ON rd.articulo_id = a.id
            JOIN proveedores p ON rd.proveedor_id = p.id
            LEFT JOIN ingresos_detalle ind ON ind.requerimiento_detalle_id = rd.id
            GROUP BY
                r.id, r.codigo_req, r.fecha, m.nombre, s.nombre, r.tipo_pago, r.estado,
                rd.id, a.nombre, p.nombre, rd.cantidad, rd.precio_proveedor, rd.precio_mina
            ORDER BY r.fecha DESC, r.codigo_req DESC, a.nombre ASC
        `);
        return rows;
    }

    async getHistorial() {
        const [rows] = await pool.query(`
            SELECT 
                r.id, r.codigo_req, DATE_FORMAT(r.fecha, '%Y-%m-%d') as fecha, 
                m.nombre as mina, s.nombre as supervisor, r.tipo_pago, r.estado,
                SUM(rd.cantidad * rd.precio_proveedor) as total_proveedor,
                SUM(rd.cantidad * rd.precio_mina) as total_mina,
                GROUP_CONCAT(DISTINCT p.nombre ORDER BY p.nombre SEPARATOR ', ') as proveedores
            FROM requerimientos r
            JOIN minas m ON r.mina_id = m.id
            LEFT JOIN supervisor s ON r.supervisor_id = s.id
            JOIN requerimientos_detalle rd ON r.id = rd.requerimiento_id
            JOIN proveedores p ON rd.proveedor_id = p.id
            GROUP BY r.id
            ORDER BY r.id DESC
        `);
        return rows;
    }

    async delete(id) {
        const conexion = await pool.getConnection();
        try {
            await conexion.beginTransaction();

            // Bloqueo: que no entre un ingreso entre la comprobación y el borrado
            await conexion.query('SELECT id FROM requerimientos WHERE id = ? FOR UPDATE', [id]);

            // Verificar si tiene ingresos
            const [ingresos] = await conexion.query(
                `SELECT COUNT(*) as total FROM ingresos_detalle id 
                 JOIN requerimientos_detalle rd ON id.requerimiento_detalle_id = rd.id 
                 WHERE rd.requerimiento_id = ?`,
                [id]
            );

            if (ingresos[0].total > 0) {
                throw errorDeNegocio('No se puede eliminar un requerimiento que ya tiene ingresos registrados.');
            }

            await conexion.query('DELETE FROM requerimientos WHERE id = ?', [id]);
            
            await conexion.commit();
            return { success: true };
        } catch (error) {
            await conexion.rollback();
            throw error;
        } finally {
            conexion.release();
        }
    }

    async update(id, data) {
        const conexion = await pool.getConnection();
        try {
            await conexion.beginTransaction();

            const { fecha, mina_id, supervisor_id, tipo_pago, detalles } = data;

            // Mismo bloqueo que los ingresos: lo entregado no cambia mientras se edita
            const [[requerimiento]] = await conexion.query(
                'SELECT is_cerrado FROM requerimientos WHERE id = ? FOR UPDATE', [id]
            );
            if (!requerimiento) {
                throw errorDeNegocio('Requerimiento no encontrado', 404);
            }

            // 1. Obtener detalles actuales con lo entregado para validar
            const [detallesActuales] = await conexion.query(`
                SELECT rd.id, rd.articulo_id, rd.cantidad as pedido, 
                       COALESCE(SUM(ind.cantidad_entregada), 0) as entregado
                FROM requerimientos_detalle rd
                LEFT JOIN ingresos_detalle ind ON rd.id = ind.requerimiento_detalle_id
                WHERE rd.requerimiento_id = ?
                GROUP BY rd.id
            `, [id]);

            // 2. Validar que no se eliminen items con entregas o se reduzca cantidad bajo lo entregado
            const idsEnData = detalles.filter(d => d.id).map(d => d.id);
            
            for (const actual of detallesActuales) {
                const itemData = detalles.find(d => d.id === actual.id);
                
                // Si el item ya no está en el nuevo set y tiene entregas -> Error
                if (!itemData && actual.entregado > 0) {
                    throw errorDeNegocio(`No se puede eliminar el artículo ID ${actual.articulo_id} porque ya tiene entregas registradas.`);
                }
                
                // Bajar la cantidad por debajo de lo entregado -> Error. Si ya se entregó más
                // de lo pedido (es normal), se permite conservar o subir la cantidad actual.
                if (itemData && itemData.cantidad < Math.min(actual.entregado, actual.pedido)) {
                    throw errorDeNegocio(`La nueva cantidad para el artículo ID ${actual.articulo_id} no puede ser menor a lo ya entregado (${actual.entregado}).`);
                }
            }

            // 3. Actualizar cabecera
            await conexion.query(
                `UPDATE requerimientos SET fecha = ?, mina_id = ?, supervisor_id = ?, tipo_pago = ? WHERE id = ?`,
                [fecha, mina_id, supervisor_id, tipo_pago || null, id]
            );

            // 4. Procesar detalles
            // a. Eliminar detalles que ya no vienen (y que pasaron la validación de entregado=0)
            if (idsEnData.length > 0) {
                await conexion.query(
                    `DELETE FROM requerimientos_detalle WHERE requerimiento_id = ? AND id NOT IN (?)`,
                    [id, idsEnData]
                );
            } else {
                // Si mandan lista vacía (validación previa en controller debería evitar esto, pero por si acaso)
                await conexion.query(`DELETE FROM requerimientos_detalle WHERE requerimiento_id = ?`, [id]);
            }

            // b. Actualizar o Insertar
            for (const d of detalles) {
                if (d.id) {
                    // Update
                    await conexion.query(
                        `UPDATE requerimientos_detalle SET 
                         articulo_id = ?, proveedor_id = ?, cantidad = ?, precio_proveedor = ?, precio_mina = ?
                         WHERE id = ? AND requerimiento_id = ?`,
                        [d.articulo_id, d.proveedor_id, d.cantidad, d.precio_proveedor, d.precio_mina, d.id, id]
                    );
                } else {
                    // Insert (Nuevo item extra)
                    await conexion.query(
                        `INSERT INTO requerimientos_detalle 
                         (requerimiento_id, articulo_id, proveedor_id, cantidad, precio_proveedor, precio_mina)
                         VALUES (?, ?, ?, ?, ?, ?)`,
                        [id, d.articulo_id, d.proveedor_id, d.cantidad, d.precio_proveedor, d.precio_mina]
                    );
                }
            }

            // 5. Recalcular estado final del requerimiento
            const [finalStats] = await conexion.query(`
                SELECT 
                    rd.cantidad as pedido,
                    COALESCE(SUM(id.cantidad_entregada), 0) as entregado
                FROM requerimientos_detalle rd
                LEFT JOIN ingresos_detalle id ON rd.id = id.requerimiento_detalle_id
                WHERE rd.requerimiento_id = ?
                GROUP BY rd.id
            `, [id]);

            let nuevoEstado = requerimiento.is_cerrado ? 'COMPLETADO' : 'PENDIENTE';
            const totalEntregado = finalStats.reduce((acc, curr) => acc + parseFloat(curr.entregado), 0);
            
            if (!requerimiento.is_cerrado && totalEntregado > 0) {
                const todoCompletado = finalStats.every(f => parseFloat(f.entregado) >= parseFloat(f.pedido));
                nuevoEstado = todoCompletado ? 'COMPLETADO' : 'PARCIAL';
            }

            await conexion.query(`UPDATE requerimientos SET estado = ? WHERE id = ?`, [nuevoEstado, id]);

            await conexion.commit();
            return { success: true };
        } catch (error) {
            await conexion.rollback();
            throw error;
        } finally {
            conexion.release();
        }
    }
    
    async forzarCierre(id) {
        const [result] = await pool.query(
            `UPDATE requerimientos SET is_cerrado = 1, estado = 'COMPLETADO' WHERE id = ?`,
            [id]
        );
        if (result.affectedRows === 0) {
            throw errorDeNegocio('Requerimiento no encontrado', 404);
        }
        return { success: true };
    }
}

module.exports = new RequerimientosService();
