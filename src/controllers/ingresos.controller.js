const db = require('../config/db');

// ==============================================================================
// FUNCIÓN HELPER: Recalcular estado del requerimiento
// ==============================================================================
async function recalcularEstadoRequerimiento(conexion, requerimiento_id) {
    // 1. Verificar si el requerimiento fue cerrado manualmente
    const [reqs] = await conexion.query('SELECT is_cerrado FROM requerimientos WHERE id = ?', [requerimiento_id]);
    if (reqs.length > 0 && reqs[0].is_cerrado === 1) {
        await conexion.query(`UPDATE requerimientos SET estado = 'COMPLETADO' WHERE id = ?`, [requerimiento_id]);
        return;
    }

    const [faltantes] = await conexion.query(`
        SELECT (rd.cantidad - COALESCE(SUM(ind.cantidad_entregada), 0)) AS faltante
        FROM requerimientos_detalle rd
        LEFT JOIN ingresos_detalle ind ON ind.requerimiento_detalle_id = rd.id
        WHERE rd.requerimiento_id = ?
        GROUP BY rd.id,
                rd.cantidad
        HAVING faltante > 0
    `, [requerimiento_id]);

    if (faltantes.length === 0) {
        await conexion.query(`UPDATE requerimientos SET estado = 'COMPLETADO' WHERE id = ?`, [requerimiento_id]);
    } else {
        const [entregas] = await conexion.query(`
            SELECT COALESCE(SUM(ind.cantidad_entregada), 0) AS total_entregado
            FROM requerimientos_detalle rd
            LEFT JOIN ingresos_detalle ind ON ind.requerimiento_detalle_id = rd.id
            WHERE rd.requerimiento_id = ?
        `, [requerimiento_id]);

        if (entregas[0].total_entregado > 0) {
            await conexion.query(`UPDATE requerimientos SET estado = 'PARCIAL' WHERE id = ?`, [requerimiento_id]);
        } else {
            await conexion.query(`UPDATE requerimientos SET estado = 'PENDIENTE' WHERE id = ?`, [requerimiento_id]);
        }
    }
}

// ==============================================================================
// 1. OBTENER FALTANTES (Para mostrar en la pantalla de "Registrar Ingreso" en Vue)
// ==============================================================================
const getRequerimientosPendientes = async (req, res, next) => {
    try {
        // Esta consulta es magia pura: Suma todo lo entregado y resta el total del pedido
        const query = `
            SELECT 
                rd.id AS requerimiento_detalle_id,
                DATE_FORMAT(r.fecha, '%Y-%m-%d') AS fecha,
                r.codigo_req,
                m.nombre AS mina,
                a.nombre AS articulo,
                p.nombre AS proveedor,
                rd.cantidad AS pedido,
                COALESCE(SUM(ind.cantidad_entregada), 0) AS entregado,
                (rd.cantidad - COALESCE(SUM(ind.cantidad_entregada), 0)) AS faltante
            FROM requerimientos_detalle rd
            JOIN requerimientos r ON rd.requerimiento_id = r.id
            JOIN minas m ON r.mina_id = m.id
            JOIN articulos a ON rd.articulo_id = a.id
            JOIN proveedores p ON rd.proveedor_id = p.id
            LEFT JOIN ingresos_detalle ind ON ind.requerimiento_detalle_id = rd.id
            WHERE r.estado IN ('PENDIENTE', 'PARCIAL')
            GROUP BY 
                rd.id,
                r.fecha, 
                r.codigo_req, 
                m.nombre,
                a.nombre, 
                p.nombre, 
                rd.cantidad
            HAVING faltante > 0
            ORDER BY r.codigo_req DESC, rd.id ASC;
        `;
        
        const [rows] = await db.query(query);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

// ==============================================================================
// 2. CREAR EL INGRESO (Y actualizar estado automáticamente)
// ==============================================================================
// Calcula el siguiente correlativo del día buscando el máximo real entre los
// códigos existentes (no contando filas: un DELETE de un ingreso de en medio
// del día no debe poder reciclar un correlativo ya usado por otro ingreso).
// FOR UPDATE bloquea esas filas hasta el commit/rollback de la transacción
// llamante para serializar inserciones concurrentes del mismo día.
async function siguienteCorrelativoIngreso(conexion, prefijoDia) {
    const [codigosHoy] = await conexion.query(
        `SELECT codigo_ingreso FROM ingresos WHERE codigo_ingreso LIKE ? FOR UPDATE`,
        [`${prefijoDia}%`]
    );
    let maxCorrelativo = 0;
    for (const row of codigosHoy) {
        const partes = row.codigo_ingreso.split('-');
        const posible = parseInt(partes[partes.length - 1], 10);
        if (!isNaN(posible) && posible > maxCorrelativo) {
            maxCorrelativo = posible;
        }
    }
    return (maxCorrelativo + 1).toString().padStart(3, '0');
}

const crearIngreso = async (req, res, next) => {
    let { fecha, viaje, viaje_id, vale, observacion, detalles, tipo_pago } = req.body;

    if (!detalles || detalles.length === 0) {
        return res.status(400).json({ mensaje: 'El ingreso debe tener al menos un artículo entregado.' });
    }

    // Regla de negocio: DEPÓSITO y DIRECTO no tienen número de viaje
    if (tipo_pago === 'DEPOSITO' || tipo_pago === 'DIRECTO') {
        viaje = null;
        viaje_id = null;
    }

    const fechaActual = new Date(fecha);
    const anioMesDia = `${fechaActual.getFullYear()}${(fechaActual.getMonth() + 1).toString().padStart(2, '0')}${fechaActual.getDate().toString().padStart(2, '0')}`;
    const prefijoTipo = (tipo_pago === 'DEPOSITO') ? 'DEP' : (tipo_pago === 'DIRECTO' ? 'DIR' : null);
    const viajeLimpio = prefijoTipo || (viaje ? viaje.replace(/\s+/g, '-').toUpperCase() : 'SV'); // SV = Sin Viaje
    const prefijoDia = `ENT-${anioMesDia}-`;

    const MAX_INTENTOS = 3;
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
        const conexion = await db.getConnection();
        try {
            await conexion.beginTransaction(); // 🛡️ Iniciamos transacción

            // 1. Generar Código de Ingreso (Ej: ENT-20260403-V123-003)
            const correlativo = await siguienteCorrelativoIngreso(conexion, prefijoDia);
            const codigo_ingreso = `${prefijoDia}${viajeLimpio}-${correlativo}`;

            // 2. Insertar CABECERA del ingreso
            const [resCabecera] = await conexion.query(
                `INSERT INTO ingresos (codigo_ingreso, fecha, viaje, viaje_id, vale, observacion, tipo_pago)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [codigo_ingreso, fecha, viaje || null, viaje_id || null, vale, observacion, tipo_pago || null]
            );
            const ingreso_id = resCabecera.insertId;

            // 3. Insertar DETALLES de la entrega
            for (const item of detalles) {
                if (item.requerimiento_detalle_id) {
                    // ITEM NORMAL (Con Requerimiento)
                    await conexion.query(
                        `INSERT INTO ingresos_detalle (ingreso_id, requerimiento_detalle_id, cantidad_entregada, es_extra)
                         VALUES (?, ?, ?, 0)`,
                        [ingreso_id, item.requerimiento_detalle_id, item.cantidad_entregada]
                    );
                } else {
                    // ITEM EXTRA (Sin Requerimiento)
                    await conexion.query(
                        `INSERT INTO ingresos_detalle
                         (ingreso_id, articulo_id, proveedor_id, mina_id, cantidad_entregada, precio_proveedor, precio_mina, es_extra)
                         VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
                        [
                            ingreso_id,
                            item.articulo_id,
                            item.proveedor_id,
                            item.mina_id,
                            item.cantidad_entregada,
                            item.precio_proveedor,
                            item.precio_mina
                        ]
                    );
                }
            }

            // ======================================================================
            // 4. MAGIA: ACTUALIZAR ESTADO DEL REQUERIMIENTO (¿Ya se completó?)
            // ======================================================================

            // A. Extraemos solo los IDs de los detalles de requerimiento REALES (no nulos)
            const reqDetIds = detalles
                .map(d => d.requerimiento_detalle_id)
                .filter(id => id != null);

            if (reqDetIds.length > 0) {
                // B. Buscamos a qué "Cabeceras de Requerimiento" pertenecen esos detalles
                const [reqsAfectados] = await conexion.query(
                    `SELECT DISTINCT requerimiento_id FROM requerimientos_detalle WHERE id IN (?)`,
                    [reqDetIds]
                );

                // C. Por cada requerimiento afectado, verificamos si aún tiene faltantes
                for (const r of reqsAfectados) {
                    await recalcularEstadoRequerimiento(conexion, r.requerimiento_id);
                }
            }

            await conexion.commit(); // ✅ Confirmamos transacción

            return res.status(201).json({
                mensaje: 'Ingreso registrado correctamente. Faltantes y estados actualizados.',
                codigo_ingreso: codigo_ingreso
            });

        } catch (error) {
            await conexion.rollback(); // ❌ Revertimos si hay error
            // Dos requests concurrentes pudieron generar el mismo codigo_ingreso
            // (requiere UNIQUE KEY en esa columna): reintentamos con un nuevo
            // correlativo en vez de fallar la petición del usuario.
            const esDuplicadoDeCodigo = error.code === 'ER_DUP_ENTRY' && /codigo_ingreso/i.test(error.message || '');
            if (esDuplicadoDeCodigo && intento < MAX_INTENTOS) {
                continue;
            }
            return next(error);
        } finally {
            conexion.release();
        }
    }
};

// ==============================================================================
// 3. HISTORIAL DE INGRESOS (Lista de todos los viajes registrados)
// ==============================================================================
const getHistorialIngresos = async (req, res, next) => {
    try {
        const query = `
            SELECT 
                i.id,
                i.codigo_ingreso,
                DATE_FORMAT(i.fecha, '%Y-%m-%d') AS fecha,
                i.viaje,
                i.vale,
                i.observacion,
                COUNT(ind.id) AS total_items,
                COALESCE(SUM(ind.cantidad_entregada), 0) AS total_entregado,
                COALESCE(SUM(ind.cantidad_entregada * COALESCE(rd.precio_proveedor, ind.precio_proveedor)), 0) AS total_proveedor,
                COALESCE(SUM(ind.cantidad_entregada * COALESCE(rd.precio_mina, ind.precio_mina)), 0) AS total_mina,
                (
                    SELECT GROUP_CONCAT(DISTINCT m_name ORDER BY m_name SEPARATOR ', ')
                    FROM (
                        SELECT m.nombre AS m_name
                        FROM ingresos_detalle id2
                        JOIN requerimientos_detalle rd ON rd.id = id2.requerimiento_detalle_id
                        JOIN requerimientos r ON r.id = rd.requerimiento_id
                        JOIN minas m ON m.id = r.mina_id
                        WHERE id2.ingreso_id = i.id AND id2.es_extra = 0
                        UNION
                        SELECT me.nombre AS m_name
                        FROM ingresos_detalle id3
                        JOIN minas me ON me.id = id3.mina_id
                        WHERE id3.ingreso_id = i.id AND id3.es_extra = 1
                    ) AS all_minas
                ) AS minas,
                (
                    SELECT GROUP_CONCAT(DISTINCT p_name ORDER BY p_name SEPARATOR ', ')
                    FROM (
                        SELECT p.nombre AS p_name
                        FROM ingresos_detalle id4
                        JOIN requerimientos_detalle rd2 ON rd2.id = id4.requerimiento_detalle_id
                        JOIN proveedores p ON p.id = rd2.proveedor_id
                        WHERE id4.ingreso_id = i.id AND id4.es_extra = 0
                        UNION
                        SELECT pe.nombre AS p_name
                        FROM ingresos_detalle id5
                        JOIN proveedores pe ON pe.id = id5.proveedor_id
                        WHERE id5.ingreso_id = i.id AND id5.es_extra = 1
                    ) AS all_provs
                ) AS proveedores,
                COALESCE(i.tipo_pago, MAX(req.tipo_pago)) AS tipo_pago
            FROM ingresos i
            LEFT JOIN ingresos_detalle ind ON ind.ingreso_id = i.id
            LEFT JOIN requerimientos_detalle rd ON rd.id = ind.requerimiento_detalle_id
            LEFT JOIN requerimientos req ON req.id = rd.requerimiento_id
            GROUP BY i.id, i.codigo_ingreso, i.fecha, i.viaje, i.vale, i.observacion
            ORDER BY i.fecha DESC, i.id DESC
        `;
        const [rows] = await db.query(query);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

// ==============================================================================
// 4. DETALLE DE UN INGRESO ESPECÍFICO (Qué artículos llegaron en ese viaje)
// ==============================================================================
const getDetalleIngreso = async (req, res, next) => {
    try {
        const { id } = req.params;
        const query = `
            SELECT
                ind.id,
                ind.requerimiento_detalle_id,
                ind.articulo_id,
                ind.proveedor_id,
                ind.mina_id,
                COALESCE(r.codigo_req,
                'EXTRA') AS codigo_req,
                COALESCE(a.nombre, a_extra.nombre) AS articulo,
                COALESCE(p.nombre, p_extra.nombre) AS proveedor,
                ind.cantidad_entregada,
                COALESCE(rd.cantidad, 0) AS pedido,
                COALESCE(rd.precio_proveedor, ind.precio_proveedor) AS precio_proveedor,
                COALESCE(rd.precio_mina, ind.precio_mina) AS precio_mina,
                ind.es_extra,
                (SELECT COALESCE(SUM(cantidad_entregada), 0) FROM ingresos_detalle WHERE requerimiento_detalle_id = rd.id AND rd.id IS NOT NULL) AS entregado_total
            FROM ingresos_detalle ind
            LEFT JOIN requerimientos_detalle rd ON rd.id = ind.requerimiento_detalle_id
            LEFT JOIN requerimientos r ON r.id = rd.requerimiento_id
            LEFT JOIN articulos a ON a.id = rd.articulo_id
            LEFT JOIN proveedores p ON p.id = rd.proveedor_id
            LEFT JOIN articulos a_extra ON a_extra.id = ind.articulo_id
            LEFT JOIN proveedores p_extra ON p_extra.id = ind.proveedor_id
            WHERE ind.ingreso_id = ?
            ORDER BY ind.es_extra ASC, r.codigo_req ASC
        `;
        const [rows] = await db.query(query, [id]);
        if (rows.length === 0) {
            return res.status(404).json({ mensaje: 'Ingreso no encontrado o sin detalles' });
        }
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

// ==============================================================================
// 5. HISTORIAL DE INGRESOS DETALLADO (Para Excel)
// ==============================================================================
const getHistorialIngresosDetallado = async (req, res, next) => {
    try {
        const query = `
            SELECT 
                i.codigo_ingreso,
                DATE_FORMAT(i.fecha, '%Y-%m-%d') AS fecha_ingreso,
                i.viaje,
                i.vale,
                COALESCE(i.tipo_pago, r.tipo_pago) AS tipo_pago,
                i.observacion,
                COALESCE(r.codigo_req,
                'EXTRA') AS codigo_req,
                COALESCE(m.nombre, m_extra.nombre) AS mina,
                COALESCE(a.nombre, a_extra.nombre) AS articulo,
                COALESCE(p.nombre, p_extra.nombre) AS proveedor,
                COALESCE(rd.precio_proveedor, ind.precio_proveedor) AS precio_proveedor,
                COALESCE(rd.precio_mina, ind.precio_mina) AS precio_mina,
                COALESCE(rd.cantidad, 0) AS pedido,
                ind.cantidad_entregada,
                ind.es_extra,
                (SELECT COALESCE(SUM(cantidad_entregada), 0) FROM ingresos_detalle WHERE requerimiento_detalle_id = rd.id AND rd.id IS NOT NULL) AS entregado_total,
                (COALESCE(rd.cantidad, 0) - (SELECT COALESCE(SUM(cantidad_entregada), 0) FROM ingresos_detalle WHERE requerimiento_detalle_id = rd.id AND rd.id IS NOT NULL)) AS faltante
            FROM ingresos i
            JOIN ingresos_detalle ind ON ind.ingreso_id = i.id
            LEFT JOIN requerimientos_detalle rd ON rd.id = ind.requerimiento_detalle_id
            LEFT JOIN requerimientos r ON r.id = rd.requerimiento_id
            LEFT JOIN minas m ON m.id = r.mina_id
            LEFT JOIN articulos a ON a.id = rd.articulo_id
            LEFT JOIN proveedores p ON p.id = rd.proveedor_id
            LEFT JOIN minas m_extra ON m_extra.id = ind.mina_id
            LEFT JOIN articulos a_extra ON a_extra.id = ind.articulo_id
            LEFT JOIN proveedores p_extra ON p_extra.id = ind.proveedor_id
            ORDER BY i.fecha DESC, i.id DESC, r.codigo_req ASC
        `;
        const [rows] = await db.query(query);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

// ==============================================================================
// 6. ELIMINAR INGRESO
// ==============================================================================
const eliminarIngreso = async (req, res, next) => {
    const conexion = await db.getConnection();
    try {
        const { id } = req.params;

        await conexion.beginTransaction();

        // 1. Identificar requerimientos afectados ANTES de borrar el ingreso
        const [reqsAfectados] = await conexion.query(`
            SELECT DISTINCT rd.requerimiento_id 
            FROM ingresos_detalle ind
            JOIN requerimientos_detalle rd ON ind.requerimiento_detalle_id = rd.id
            WHERE ind.ingreso_id = ?
        `, [id]);

        // 2. Eliminar el ingreso (los detalles se borran en cascada por la FK)
        const [result] = await conexion.query('DELETE FROM ingresos WHERE id = ?', [id]);
        
        if (result.affectedRows === 0) {
            await conexion.rollback();
            return res.status(404).json({ mensaje: 'Ingreso no encontrado' });
        }

        // 3. Recalcular el estado de los requerimientos afectados
        if (reqsAfectados.length > 0) {
            for (const r of reqsAfectados) {
                await recalcularEstadoRequerimiento(conexion, r.requerimiento_id);
            }
        }

        await conexion.commit();
        res.json({ mensaje: 'Ingreso eliminado correctamente. Saldos actualizados.' });

    } catch (error) {
        await conexion.rollback();
        next(error);
    } finally {
        conexion.release();
    }
};

// ==============================================================================
// 7. ACTUALIZAR (EDITAR) INGRESO
// ==============================================================================
const actualizarIngreso = async (req, res, next) => {
    const conexion = await db.getConnection();
    try {
        const { id } = req.params;
        let { fecha, viaje, viaje_id, vale, observacion, detalles, tipo_pago } = req.body;

        if (!detalles || detalles.length === 0) {
            return res.status(400).json({ mensaje: 'El ingreso debe tener al menos un artículo entregado.' });
        }

        // Regla de negocio: DEPÓSITO y DIRECTO no tienen número de viaje
        if (tipo_pago === 'DEPOSITO' || tipo_pago === 'DIRECTO') {
            viaje = null;
            viaje_id = null;
        }

        await conexion.beginTransaction();

        // 1. Obtener requerimientos afectados por los detalles ACTUALES (antes de borrar)
        const [reqsAfectadosViejos] = await conexion.query(`
            SELECT DISTINCT rd.requerimiento_id 
            FROM ingresos_detalle ind
            JOIN requerimientos_detalle rd ON ind.requerimiento_detalle_id = rd.id
            WHERE ind.ingreso_id = ?
        `, [id]);

        // 2. Actualizar cabecera
        await conexion.query(
            `UPDATE ingresos SET fecha = ?, viaje = ?, viaje_id = ?, vale = ?, observacion = ?, tipo_pago = ? WHERE id = ?`,
            [fecha, viaje || null, viaje_id || null, vale, observacion, tipo_pago || null, id]
        );

        // 3. Borrar detalles actuales (lo más fácil para reconstruir todo con o sin extras)
        await conexion.query(`DELETE FROM ingresos_detalle WHERE ingreso_id = ?`, [id]);

        // 4. Insertar los NUEVOS detalles
        for (const item of detalles) {
            if (item.requerimiento_detalle_id) {
                // Normal
                await conexion.query(
                    `INSERT INTO ingresos_detalle (ingreso_id, requerimiento_detalle_id, cantidad_entregada, es_extra) 
                     VALUES (?, ?, ?, 0)`,
                    [id, item.requerimiento_detalle_id, item.cantidad_entregada]
                );
            } else {
                // Extra
                await conexion.query(
                    `INSERT INTO ingresos_detalle 
                     (ingreso_id, articulo_id, proveedor_id, mina_id, cantidad_entregada, precio_proveedor, precio_mina, es_extra) 
                     VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
                    [
                        id, 
                        item.articulo_id, 
                        item.proveedor_id, 
                        item.mina_id, 
                        item.cantidad_entregada, 
                        item.precio_proveedor, 
                        item.precio_mina
                    ]
                );
            }
        }

        // 5. Obtener requerimientos afectados por los NUEVOS detalles
        const reqDetIdsNuevos = detalles.map(d => d.requerimiento_detalle_id).filter(i => i != null);
        let reqsAfectadosNuevos = [];
        if (reqDetIdsNuevos.length > 0) {
            const [rows] = await conexion.query(
                `SELECT DISTINCT requerimiento_id FROM requerimientos_detalle WHERE id IN (?)`, 
                [reqDetIdsNuevos]
            );
            reqsAfectadosNuevos = rows;
        }

        // 6. Unir todos los IDs de requerimientos afectados (viejos y nuevos) para recalcular
        const todosLosReqs = new Set([
            ...reqsAfectadosViejos.map(r => r.requerimiento_id),
            ...reqsAfectadosNuevos.map(r => r.requerimiento_id)
        ]);

        // 7. Recalcular estado de cada requerimiento afectado
        for (const reqId of todosLosReqs) {
            await recalcularEstadoRequerimiento(conexion, reqId);
        }

        await conexion.commit();
        res.json({ mensaje: 'Ingreso actualizado correctamente. Saldos recalculados.' });

    } catch (error) {
        await conexion.rollback();
        next(error);
    } finally {
        conexion.release();
    }
};

module.exports = {
    getRequerimientosPendientes,
    crearIngreso,
    getHistorialIngresos,
    getDetalleIngreso,
    getHistorialIngresosDetallado,
    eliminarIngreso,
    actualizarIngreso
};