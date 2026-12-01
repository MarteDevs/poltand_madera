const db = require('../config/db');
const logger = require('../config/logger');

const ESTADOS_VALIDOS = ['PENDIENTE', 'ACTIVO', 'REVOCADO'];

const limpiarTexto = (val, maxLen = 120) => {
    if (val === null || val === undefined) return null;
    return String(val).trim().slice(0, maxLen) || null;
};

const hoyLocalYMD = () => {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
};

const validarFechaYMD = (val) => {
    if (val === null || val === undefined || val === '') {
        return { valid: true, value: null };
    }
    const str = String(val).trim();
    const match = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!match) return { valid: false, value: null };

    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    const fecha = new Date(Date.UTC(y, m - 1, d));
    const esValida =
        fecha.getUTCFullYear() === y &&
        fecha.getUTCMonth() + 1 === m &&
        fecha.getUTCDate() === d;

    return esValida ? { valid: true, value: str } : { valid: false, value: null };
};

/**
 * POST /api/licencias/verificar
 * Verifica si una PC (hwid) está autorizada para usar un programa específico (app_codigo).
 * Si la PC no existe aún, la registra automáticamente como PENDIENTE.
 */
exports.verificarLicencia = async (req, res, next) => {
    try {
        const app_codigo = limpiarTexto(req.body.app_codigo, 60);
        const hwid = limpiarTexto(req.body.hwid, 128);
        const nombre_pc = limpiarTexto(req.body.nombre_pc, 120);
        const clientIp = limpiarTexto(req.ip || req.headers['x-forwarded-for'], 45);

        if (!app_codigo || !hwid) {
            return res.status(400).json({
                autorizado: false,
                estado: 'INVALIDO',
                mensaje: 'Se requieren app_codigo y hwid.'
            });
        }

        const [rows] = await db.query(
            `SELECT id, estado, DATE_FORMAT(fecha_expiracion, '%Y-%m-%d') AS fecha_expiracion, usuario_solicitante
             FROM app_dispositivos_licencias
             WHERE app_codigo = ? AND hwid = ?`,
            [app_codigo, hwid]
        );

        if (rows.length === 0) {
            try {
                await db.query(
                    `INSERT INTO app_dispositivos_licencias (app_codigo, hwid, nombre_pc, estado, ultima_ip)
                     VALUES (?, ?, ?, 'PENDIENTE', ?)`,
                    [app_codigo, hwid, nombre_pc, clientIp]
                );
            } catch (insErr) {
                if (insErr.code !== 'ER_DUP_ENTRY') throw insErr;
            }
            return res.status(403).json({
                autorizado: false,
                estado: 'PENDIENTE',
                mensaje: 'Equipo no autorizado. Solicita acceso al administrador con tu código de equipo.'
            });
        }

        const reg = rows[0];

        if (reg.estado === 'REVOCADO') {
            await db.query(
                'UPDATE app_dispositivos_licencias SET ultima_ip = ? WHERE id = ?',
                [clientIp, reg.id]
            );
            return res.status(403).json({
                autorizado: false,
                estado: 'REVOCADO',
                mensaje: 'El acceso de este equipo fue revocado por el administrador.'
            });
        }

        if (reg.estado !== 'ACTIVO') {
            await db.query(
                'UPDATE app_dispositivos_licencias SET nombre_pc = COALESCE(?, nombre_pc), ultima_ip = ? WHERE id = ?',
                [nombre_pc, clientIp, reg.id]
            );
            return res.status(403).json({
                autorizado: false,
                estado: reg.estado,
                mensaje: 'Tu solicitud está pendiente de aprobación por el administrador.'
            });
        }

        if (reg.fecha_expiracion && reg.fecha_expiracion < hoyLocalYMD()) {
            return res.status(403).json({
                autorizado: false,
                estado: 'EXPIRADO',
                mensaje: 'La licencia de este equipo ha expirado. Contacta al administrador.'
            });
        }

        await db.query(
            'UPDATE app_dispositivos_licencias SET ultimo_acceso = NOW(), ultima_ip = ?, nombre_pc = COALESCE(?, nombre_pc) WHERE id = ?',
            [clientIp, nombre_pc, reg.id]
        );

        return res.json({
            autorizado: true,
            estado: 'ACTIVO',
            fecha_expiracion: reg.fecha_expiracion,
            mensaje: 'Acceso autorizado.'
        });
    } catch (error) {
        logger.error(`Error en verificarLicencia: ${error.message}`);
        next(error);
    }
};

/**
 * POST /api/licencias/solicitar
 * Permite al usuario enviar o actualizar su nombre/referencia al solicitar acceso.
 * Nunca sobreescribe un estado ACTIVO o REVOCADO a PENDIENTE.
 */
exports.solicitarAcceso = async (req, res, next) => {
    try {
        const app_codigo = limpiarTexto(req.body.app_codigo, 60);
        const hwid = limpiarTexto(req.body.hwid, 128);
        const nombre_pc = limpiarTexto(req.body.nombre_pc, 120);
        const usuario_solicitante = limpiarTexto(req.body.usuario_solicitante, 120);
        const clientIp = limpiarTexto(req.ip || req.headers['x-forwarded-for'], 45);

        if (!app_codigo || !hwid || !usuario_solicitante) {
            return res.status(400).json({
                mensaje: 'Se requieren app_codigo, hwid y usuario_solicitante.'
            });
        }

        let [rows] = await db.query(
            'SELECT id, estado FROM app_dispositivos_licencias WHERE app_codigo = ? AND hwid = ?',
            [app_codigo, hwid]
        );

        if (rows.length === 0) {
            try {
                await db.query(
                    `INSERT INTO app_dispositivos_licencias (app_codigo, hwid, nombre_pc, usuario_solicitante, estado, ultima_ip)
                     VALUES (?, ?, ?, ?, 'PENDIENTE', ?)`,
                    [app_codigo, hwid, nombre_pc, usuario_solicitante, clientIp]
                );
                return res.status(201).json({
                    estado: 'PENDIENTE',
                    mensaje: 'Solicitud enviada correctamente. Espera la aprobación del administrador.'
                });
            } catch (insErr) {
                if (insErr.code !== 'ER_DUP_ENTRY') throw insErr;
                [rows] = await db.query(
                    'SELECT id, estado FROM app_dispositivos_licencias WHERE app_codigo = ? AND hwid = ?',
                    [app_codigo, hwid]
                );
            }
        }

        const reg = rows[0];
        if (reg.estado === 'REVOCADO') {
            return res.status(403).json({
                estado: 'REVOCADO',
                mensaje: 'Este equipo fue revocado. Contacta directamente al administrador.'
            });
        }

        await db.query(
            'UPDATE app_dispositivos_licencias SET usuario_solicitante = ?, nombre_pc = COALESCE(?, nombre_pc), ultima_ip = ? WHERE id = ?',
            [usuario_solicitante, nombre_pc, clientIp, reg.id]
        );

        return res.json({
            estado: reg.estado,
            mensaje: reg.estado === 'ACTIVO'
                ? 'Este equipo ya se encuentra autorizado.'
                : 'Solicitud actualizada. Espera la aprobación del administrador.'
        });
    } catch (error) {
        logger.error(`Error en solicitarAcceso: ${error.message}`);
        next(error);
    }
};

/**
 * GET /api/licencias (Admin)
 * Lista todos los dispositivos registrados. Filtros opcionales: ?app_codigo=...&estado=...
 */
exports.listarLicencias = async (req, res, next) => {
    try {
        const { app_codigo, estado } = req.query;
        let query = `
            SELECT
                id, app_codigo, hwid, nombre_pc, usuario_solicitante,
                estado, notas,
                DATE_FORMAT(fecha_expiracion, '%Y-%m-%d') AS fecha_expiracion,
                ultimo_acceso, ultima_ip, created_at, updated_at
            FROM app_dispositivos_licencias
            WHERE 1=1
        `;
        const params = [];

        if (app_codigo) {
            query += ' AND app_codigo = ?';
            params.push(String(app_codigo).trim());
        }
        if (estado && ESTADOS_VALIDOS.includes(String(estado).toUpperCase())) {
            query += ' AND estado = ?';
            params.push(String(estado).toUpperCase());
        }

        query += ' ORDER BY FIELD(estado, "PENDIENTE", "ACTIVO", "REVOCADO"), updated_at DESC';
        const [rows] = await db.query(query, params);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

/**
 * PUT /api/licencias/:id/estado (Admin)
 * Aprueba (ACTIVO), revoca (REVOCADO) o deja pendiente (PENDIENTE) un dispositivo.
 */
exports.actualizarEstadoLicencia = async (req, res, next) => {
    try {
        const { id } = req.params;
        const estado = String(req.body.estado || '').toUpperCase().trim();
        const expCheck = validarFechaYMD(req.body.fecha_expiracion);
        const notas = req.body.notas !== undefined ? limpiarTexto(req.body.notas, 255) : undefined;

        if (!ESTADOS_VALIDOS.includes(estado)) {
            return res.status(400).json({ mensaje: `Estado inválido. Valores permitidos: ${ESTADOS_VALIDOS.join(', ')}` });
        }
        if (!expCheck.valid) {
            return res.status(400).json({ mensaje: 'Formato de fecha_expiracion inválido. Use YYYY-MM-DD.' });
        }
        const fecha_expiracion = expCheck.value;

        const [exist] = await db.query('SELECT id FROM app_dispositivos_licencias WHERE id = ?', [id]);
        if (exist.length === 0) {
            return res.status(404).json({ mensaje: 'Dispositivo no encontrado.' });
        }

        if (notas !== undefined) {
            await db.query(
                'UPDATE app_dispositivos_licencias SET estado = ?, fecha_expiracion = ?, notas = ? WHERE id = ?',
                [estado, fecha_expiracion, notas, id]
            );
        } else {
            await db.query(
                'UPDATE app_dispositivos_licencias SET estado = ?, fecha_expiracion = ? WHERE id = ?',
                [estado, fecha_expiracion, id]
            );
        }

        logger.info(`Licencia ID=${id} actualizada a estado=${estado} por admin=${req.usuario?.id}`);
        res.json({ mensaje: `Dispositivo actualizado a ${estado}.`, id: Number(id), estado });
    } catch (error) {
        next(error);
    }
};

/**
 * DELETE /api/licencias/:id (Admin)
 */
exports.eliminarLicencia = async (req, res, next) => {
    try {
        const { id } = req.params;
        const [result] = await db.query('DELETE FROM app_dispositivos_licencias WHERE id = ?', [id]);
        if (result.affectedRows === 0) {
            return res.status(404).json({ mensaje: 'Dispositivo no encontrado.' });
        }
        res.json({ mensaje: 'Registro eliminado.' });
    } catch (error) {
        next(error);
    }
};
