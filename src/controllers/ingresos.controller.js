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
// FUNCIONES HELPER: Bloqueos y validación de líneas
// ==============================================================================
// Se consulta antes de la transacción: una lectura normal dentro de ella fijaría
// una foto de los datos anterior a los bloqueos.
async function idsRequerimientos(conexion, detalles, ingreso_id = null) {
    const ids = detalles.map(d => d.requerimiento_detalle_id).filter(Boolean);
    const [rows] = await conexion.query(
        `SELECT requerimiento_id FROM requerimientos_detalle
         WHERE id IN (?)
            OR id IN (SELECT requerimiento_detalle_id FROM ingresos_detalle WHERE ingreso_id = ?)`,
        [ids.length ? ids : [0], ingreso_id]
    );
    return [...new Set(rows.map(r => r.requerimiento_id))];
}

// Siempre antes de tocar líneas o ingresos y en orden de id, para que el estado se calcule sin cruces
async function bloquearRequerimientos(conexion, ids) {
    if (ids.length === 0) return;
    await conexion.query('SELECT id FROM requerimientos WHERE id IN (?) ORDER BY id FOR UPDATE', [ids]);
}

// Entregar más de lo pedido es normal en el negocio: aquí solo se exige que la línea exista.
// Devuelve el mensaje de error, o null.
async function errorDeLineas(conexion, detalles) {
    const ids = detalles.map(d => d.requerimiento_detalle_id).filter(Boolean);
    if (ids.length === 0) return null;

    const [rows] = await conexion.query('SELECT id FROM requerimientos_detalle WHERE id IN (?)', [ids]);
    const existentes = new Set(rows.map(r => r.id));
    const i = detalles.findIndex(d => d.requerimiento_detalle_id && !existentes.has(d.requerimiento_detalle_id));
    return i === -1 ? null : `Línea ${i + 1}: requerimiento_detalle_id no existe.`;
}

// ==============================================================================
// 1. OBTENER FALTANTES (Para mostrar en la pantalla de "Registrar Ingreso" en Vue)
// ==============================================================================
const getRequerimientosPendientes = async (req, res, next) => {
    try {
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
// FUNCIÓN HELPER: Normalización de fecha y código seguro (evita años 0026 y desfase UTC)
// ==============================================================================
function normalizarFechaYCodigo(fechaInput) {
    if (!fechaInput) {
        const hoy = new Date();
        const y = hoy.getFullYear();
        const m = String(hoy.getMonth() + 1).padStart(2, '0');
        const d = String(hoy.getDate()).padStart(2, '0');
        return { fechaNormalizada: `${y}-${m}-${d}`, anioMesDia: `${y}${m}${d}` };
    }

    const str = String(fechaInput).trim();

    // 1. Caso: DD/MM/YYYY o DD-MM-YYYY (ej: 18/10/2026)
    const dmy4 = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
    if (dmy4) {
        const d = dmy4[1].padStart(2, '0');
        const m = dmy4[2].padStart(2, '0');
        const y = dmy4[3];
        return { fechaNormalizada: `${y}-${m}-${d}`, anioMesDia: `${y}${m}${d}` };
    }

    // 2. Caso: DD/MM/YY o DD-MM-YY (ej: 18/10/26 -> 2026-10-18)
    const dmy2 = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})$/);
    if (dmy2) {
        const d = dmy2[1].padStart(2, '0');
        const m = dmy2[2].padStart(2, '0');
        const y = `20${dmy2[3]}`;
        return { fechaNormalizada: `${y}-${m}-${d}`, anioMesDia: `${y}${m}${d}` };
    }

    // 3. Caso: 00YY-MM-DD o 0YYY-MM-DD (ej: 0026-10-18 cuando escriben 26 en el selector HTML5)
    const ymd00 = str.match(/^0{1,2}(\d{2})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (ymd00) {
        const y = `20${ymd00[1]}`;
        const m = ymd00[2].padStart(2, '0');
        const d = ymd00[3].padStart(2, '0');
        return { fechaNormalizada: `${y}-${m}-${d}`, anioMesDia: `${y}${m}${d}` };
    }

    // 4. Caso: YY-MM-DD (ej: 26-10-18)
    const ymd2 = str.match(/^(\d{2})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (ymd2) {
        const y = `20${ymd2[1]}`;
        const m = ymd2[2].padStart(2, '0');
        const d = ymd2[3].padStart(2, '0');
        return { fechaNormalizada: `${y}-${m}-${d}`, anioMesDia: `${y}${m}${d}` };
    }

    // 5. Caso estándar: YYYY-MM-DD (ej: 2026-10-18)
    const ymd4 = str.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (ymd4) {
        let y = parseInt(ymd4[1], 10);
        if (y < 100) y = 2000 + y;
        const m = ymd4[2].padStart(2, '0');
        const d = ymd4[3].padStart(2, '0');
        return { fechaNormalizada: `${y}-${m}-${d}`, anioMesDia: `${y}${m}${d}` };
    }

    // Fallback: extraer sólo dígitos
    const digits = str.replace(/\D/g, '');
    return { fechaNormalizada: str, anioMesDia: digits || '20260101' };
}

// ==============================================================================
// 2. CORRELATIVO DE INGRESO
// ==============================================================================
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

// ==============================================================================
// 3. CREAR EL INGRESO
// ==============================================================================
const crearIngreso = async (req, res, next) => {
    let { 
        fecha, viaje, viaje_id, vale, observacion, detalles, 
        tipo_pago,
        destino_tipo,
        deposito_ormasan_id,
        destino_proveedor_id
    } = req.body;

    // Normalización de Fecha y Código (evita años 0026 y desfases de zona horaria)
    const { fechaNormalizada, anioMesDia } = normalizarFechaYCodigo(fecha);
    fecha = fechaNormalizada;

    // Regla de Negocio de Destinos:
    destino_tipo = destino_tipo || 'MINA';

    if (destino_tipo === 'DEPOSITO_ORMASAN') {
        viaje = null;
        viaje_id = null;
        destino_proveedor_id = null;
    } else if (destino_tipo === 'DEPOSITO_PROVEEDOR') {
        viaje = null;
        viaje_id = null;
        deposito_ormasan_id = null;
    } else {
        // 'MINA' (Flujo Normal con Camión)
        destino_tipo = 'MINA';
        deposito_ormasan_id = null;
        destino_proveedor_id = null;
    }
    
    let prefijoViaje;
    if (destino_tipo === 'DEPOSITO_ORMASAN') {
        prefijoViaje = 'DEP-ORM';
    } else if (destino_tipo === 'DEPOSITO_PROVEEDOR') {
        prefijoViaje = 'DEP-PROV';
    } else if (tipo_pago === 'DIRECTO') {
        prefijoViaje = viaje ? `DIR-${viaje.replace(/\s+/g, '-').toUpperCase()}` : 'DIR';
    } else {
        prefijoViaje = viaje ? viaje.replace(/\s+/g, '-').toUpperCase() : 'SV';
    }
    const prefijoDia = `ENT-${anioMesDia}-`;

    const MAX_INTENTOS = 3;
    for (let intento = 1; intento <= MAX_INTENTOS; intento++) {
        const conexion = await db.getConnection();
        try {
            const reqIds = await idsRequerimientos(conexion, detalles);
            await conexion.beginTransaction();

            await bloquearRequerimientos(conexion, reqIds);
            const errorLineas = await errorDeLineas(conexion, detalles);
            if (errorLineas) {
                await conexion.rollback();
                return res.status(400).json({ mensaje: errorLineas });
            }

            // 1. Generar Código de Ingreso
            const correlativo = await siguienteCorrelativoIngreso(conexion, prefijoDia);
            const codigo_ingreso = `${prefijoDia}${prefijoViaje}-${correlativo}`;

            // 2. Insertar CABECERA del ingreso
            const [resCabecera] = await conexion.query(
                `INSERT INTO ingresos 
                 (codigo_ingreso, fecha, viaje, viaje_id, vale, observacion, tipo_pago, destino_tipo, deposito_ormasan_id, destino_proveedor_id)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    codigo_ingreso, 
                    fecha, 
                    viaje || null, 
                    viaje_id || null, 
                    vale, 
                    observacion, 
                    tipo_pago || null,
                    destino_tipo,
                    deposito_ormasan_id || null,
                    destino_proveedor_id || null
                ]
            );
            const ingreso_id = resCabecera.insertId;

            // 3. Insertar DETALLES de la entrega
            for (const item of detalles) {
                if (item.requerimiento_detalle_id) {
                    await conexion.query(
                        `INSERT INTO ingresos_detalle (ingreso_id, requerimiento_detalle_id, cantidad_entregada, es_extra)
                         VALUES (?, ?, ?, 0)`,
                        [ingreso_id, item.requerimiento_detalle_id, item.cantidad_entregada]
                    );
                } else {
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

            // 4. Actualizar Estado de Requerimientos
            const reqDetIds = detalles
                .map(d => d.requerimiento_detalle_id)
                .filter(id => id != null);

            if (reqDetIds.length > 0) {
                const [reqsAfectados] = await conexion.query(
                    `SELECT DISTINCT requerimiento_id FROM requerimientos_detalle WHERE id IN (?)`,
                    [reqDetIds]
                );

                for (const r of reqsAfectados) {
                    await recalcularEstadoRequerimiento(conexion, r.requerimiento_id);
                }
            }

            await conexion.commit();

            return res.status(201).json({
                mensaje: 'Ingreso registrado correctamente. Faltantes y estados actualizados.',
                codigo_ingreso: codigo_ingreso
            });

        } catch (error) {
            await conexion.rollback();
            const esDuplicadoDeCodigo = error.code === 'ER_DUP_ENTRY' && /codigo_ingreso/i.test(error.message || '');
            // Dos ingresos a la vez el primer registro del día pueden cruzarse en el correlativo
            if ((esDuplicadoDeCodigo || error.code === 'ER_LOCK_DEADLOCK') && intento < MAX_INTENTOS) {
                continue;
            }
            return next(error);
        } finally {
            conexion.release();
        }
    }
};

// ==============================================================================
// 4. HISTORIAL DE INGRESOS (Lista con Destino y Ordenamiento Optimizado)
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
                COALESCE(i.destino_tipo, 'MINA') AS destino_tipo,
                i.deposito_ormasan_id,
                i.destino_proveedor_id,
                dep_orm.nombre AS deposito_ormasan_nombre,
                p_dest.nombre AS destino_proveedor_nombre,
                CASE 
                    WHEN i.destino_tipo = 'DEPOSITO_ORMASAN' THEN CONCAT('DEP. ORMASAN', IF(dep_orm.nombre IS NOT NULL, CONCAT(': ', dep_orm.nombre), ''))
                    WHEN i.destino_tipo = 'DEPOSITO_PROVEEDOR' THEN CONCAT('DEP. PROV', IF(p_dest.nombre IS NOT NULL, CONCAT(': ', p_dest.nombre), ''))
                    WHEN i.destino_tipo = 'MINA' THEN 'A MINA'
                    WHEN i.tipo_pago = 'DEPOSITO' THEN 'DEPÓSITO'
                    ELSE 'A MINA'
                END AS destino_texto,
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
            LEFT JOIN depositos_ormasan dep_orm ON dep_orm.id = i.deposito_ormasan_id
            LEFT JOIN proveedores p_dest ON p_dest.id = i.destino_proveedor_id
            LEFT JOIN ingresos_detalle ind ON ind.ingreso_id = i.id
            LEFT JOIN requerimientos_detalle rd ON rd.id = ind.requerimiento_detalle_id
            LEFT JOIN requerimientos req ON req.id = rd.requerimiento_id
            GROUP BY 
                i.id, 
                i.codigo_ingreso, 
                i.fecha, 
                i.viaje, 
                i.vale, 
                i.observacion, 
                i.tipo_pago,
                i.destino_tipo,
                i.deposito_ormasan_id,
                i.destino_proveedor_id,
                dep_orm.nombre,
                p_dest.nombre
            ORDER BY 
                i.fecha DESC, 
                CAST(NULLIF(REGEXP_REPLACE(i.vale, '[^0-9]', ''), '') AS UNSIGNED) DESC, 
                i.id DESC
        `;
        const [rows] = await db.query(query);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

// ==============================================================================
// 5. DETALLE DE UN INGRESO ESPECÍFICO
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
                COALESCE(r.codigo_req, 'EXTRA') AS codigo_req,
                DATE_FORMAT(r.fecha, '%Y-%m-%d') AS fecha,
                m.nombre AS mina,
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
            LEFT JOIN minas m ON m.id = COALESCE(r.mina_id, ind.mina_id)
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
// 6. EXPORTAR DETALLE COMPLETO
// ==============================================================================
const getHistorialIngresosDetallado = async (req, res, next) => {
    try {
        const query = `
            SELECT 
                i.id AS ingreso_id,
                i.codigo_ingreso,
                DATE_FORMAT(i.fecha, '%Y-%m-%d') AS fecha,
                i.viaje,
                i.vale,
                i.observacion,
                COALESCE(i.destino_tipo, 'MINA') AS destino_tipo,
                i.tipo_pago,
                ind.id AS detalle_id,
                COALESCE(r.codigo_req, 'EXTRA') AS codigo_req,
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
// 7. ELIMINAR INGRESO
// ==============================================================================
const eliminarIngreso = async (req, res, next) => {
    const conexion = await db.getConnection();
    try {
        const { id } = req.params;

        const reqIds = await idsRequerimientos(conexion, [], id);
        await conexion.beginTransaction();
        await bloquearRequerimientos(conexion, reqIds);

        const [reqsAfectados] = await conexion.query(`
            SELECT DISTINCT rd.requerimiento_id 
            FROM ingresos_detalle ind
            JOIN requerimientos_detalle rd ON ind.requerimiento_detalle_id = rd.id
            WHERE ind.ingreso_id = ?
        `, [id]);

        const [result] = await conexion.query('DELETE FROM ingresos WHERE id = ?', [id]);
        
        if (result.affectedRows === 0) {
            await conexion.rollback();
            return res.status(404).json({ mensaje: 'Ingreso no encontrado' });
        }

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
// 8. ACTUALIZAR (EDITAR) INGRESO
// ==============================================================================
const actualizarIngreso = async (req, res, next) => {
    const conexion = await db.getConnection();
    try {
        const { id } = req.params;
        let { 
            fecha, viaje, viaje_id, vale, observacion, detalles, 
            tipo_pago,
            destino_tipo,
            deposito_ormasan_id,
            destino_proveedor_id
        } = req.body;

        // Normalización de fecha segura
        const { fechaNormalizada } = normalizarFechaYCodigo(fecha);
        fecha = fechaNormalizada;

        destino_tipo = destino_tipo || 'MINA';
        if (destino_tipo === 'DEPOSITO_ORMASAN') {
            viaje = null;
            viaje_id = null;
            destino_proveedor_id = null;
        } else if (destino_tipo === 'DEPOSITO_PROVEEDOR') {
            viaje = null;
            viaje_id = null;
            deposito_ormasan_id = null;
        } else {
            destino_tipo = 'MINA';
            deposito_ormasan_id = null;
            destino_proveedor_id = null;
        }

        const reqIds = await idsRequerimientos(conexion, detalles, id);
        await conexion.beginTransaction();

        await bloquearRequerimientos(conexion, reqIds);
        const errorLineas = await errorDeLineas(conexion, detalles);
        if (errorLineas) {
            await conexion.rollback();
            return res.status(400).json({ mensaje: errorLineas });
        }

        // 1. Obtener requerimientos afectados actuales
        const [reqsAfectadosViejos] = await conexion.query(`
            SELECT DISTINCT rd.requerimiento_id 
            FROM ingresos_detalle ind
            JOIN requerimientos_detalle rd ON ind.requerimiento_detalle_id = rd.id
            WHERE ind.ingreso_id = ?
        `, [id]);

        // 2. Actualizar cabecera
        await conexion.query(
            `UPDATE ingresos 
             SET fecha = ?, viaje = ?, viaje_id = ?, vale = ?, observacion = ?, tipo_pago = ?, destino_tipo = ?, deposito_ormasan_id = ?, destino_proveedor_id = ?
             WHERE id = ?`,
            [
                fecha, 
                viaje || null, 
                viaje_id || null, 
                vale, 
                observacion, 
                tipo_pago || null, 
                destino_tipo, 
                deposito_ormasan_id || null, 
                destino_proveedor_id || null, 
                id
            ]
        );

        // 3. Borrar detalles viejos
        await conexion.query(`DELETE FROM ingresos_detalle WHERE ingreso_id = ?`, [id]);

        // 4. Insertar detalles nuevos
        for (const item of detalles) {
            if (item.requerimiento_detalle_id) {
                await conexion.query(
                    `INSERT INTO ingresos_detalle (ingreso_id, requerimiento_detalle_id, cantidad_entregada, es_extra) 
                     VALUES (?, ?, ?, 0)`,
                    [id, item.requerimiento_detalle_id, item.cantidad_entregada]
                );
            } else {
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

        // 5. Obtener requerimientos afectados nuevos
        const reqDetIdsNuevos = detalles.map(d => d.requerimiento_detalle_id).filter(i => i != null);
        let reqsAfectadosNuevos = [];
        if (reqDetIdsNuevos.length > 0) {
            const [rows] = await conexion.query(
                `SELECT DISTINCT requerimiento_id FROM requerimientos_detalle WHERE id IN (?)`, 
                [reqDetIdsNuevos]
            );
            reqsAfectadosNuevos = rows;
        }

        // 6. Recalcular saldos
        const todosLosReqs = new Set([
            ...reqsAfectadosViejos.map(r => r.requerimiento_id),
            ...reqsAfectadosNuevos.map(r => r.requerimiento_id)
        ]);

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
