/**
 * Middleware para validación de datos de entrada
 */

/**
 * Valida que los campos requeridos estén presentes en el body
 * @param {string[]} campos 
 */
const validarCamposRequeridos = (campos) => (req, res, next) => {
    const faltantes = campos.filter(c => req.body[c] === undefined || req.body[c] === null || req.body[c] === '');
    
    if (faltantes.length > 0) {
        return res.status(400).json({
            mensaje: `Faltan campos obligatorios: ${faltantes.join(', ')}`
        });
    }
    next();
};

/**
 * Valida que el parámetro ID sea un número entero positivo
 */
const validarIdParam = (req, res, next) => {
    const id = parseInt(req.params.id);
    if (isNaN(id) || id <= 0) {
        return res.status(400).json({ mensaje: 'ID de recurso no válido' });
    }
    req.params.id = id; // Guardar como número
    next();
};

/**
 * Valida que `detalles` sea un array no vacío y que cada línea tenga
 * ids e importes numéricos válidos (frontera de confianza real: acá
 * entran tanto los datos tipeados a mano en la web como, a futuro,
 * los que resuelva el parseo por IA).
 */
const validarDetalles = (req, res, next) => {
    const { detalles } = req.body;

    if (!Array.isArray(detalles) || detalles.length === 0) {
        return res.status(400).json({ mensaje: 'El requerimiento debe tener al menos un artículo.' });
    }

    const esEnteroPositivo = (v) => Number.isInteger(v) && v > 0;
    // Number.isFinite (no solo typeof+isNaN) para rechazar Infinity: JSON
    // permite literales como 1e400 que JSON.parse convierte a Infinity, y
    // eso pasaba la validación para terminar rompiendo el INSERT en MySQL.
    const esNumeroPositivo = (v) => Number.isFinite(v) && v > 0;

    for (let i = 0; i < detalles.length; i++) {
        const d = detalles[i];
        if (!esEnteroPositivo(d.articulo_id)) {
            return res.status(400).json({ mensaje: `Línea ${i + 1}: articulo_id inválido.` });
        }
        if (!esEnteroPositivo(d.proveedor_id)) {
            return res.status(400).json({ mensaje: `Línea ${i + 1}: proveedor_id inválido.` });
        }
        if (!esNumeroPositivo(d.cantidad)) {
            return res.status(400).json({ mensaje: `Línea ${i + 1}: cantidad inválida.` });
        }
        if (!esNumeroPositivo(d.precio_proveedor)) {
            return res.status(400).json({ mensaje: `Línea ${i + 1}: precio_proveedor debe ser mayor a 0.` });
        }
        if (!esNumeroPositivo(d.precio_mina)) {
            return res.status(400).json({ mensaje: `Línea ${i + 1}: precio_mina debe ser mayor a 0.` });
        }
    }

    next();
};

// Máximo de una columna DECIMAL(10,2), en centésimas
const MAX_CENTESIMAS = 9999999999;

/**
 * Valida las líneas de un ingreso y normaliza `cantidad_entregada` a 2 decimales,
 * la misma escala que la columna.
 */
const validarCantidadesIngreso = (req, res, next) => {
    const { detalles } = req.body;

    if (!Array.isArray(detalles) || detalles.length === 0) {
        return res.status(400).json({ mensaje: 'El ingreso debe tener al menos un artículo entregado.' });
    }

    const aNumero = (v) => (typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) ? Number(v) : NaN;

    for (let i = 0; i < detalles.length; i++) {
        const d = detalles[i];
        const centesimas = Math.round(aNumero(d?.cantidad_entregada) * 100);
        if (!(centesimas > 0 && centesimas <= MAX_CENTESIMAS)) {
            return res.status(400).json({ mensaje: `Línea ${i + 1}: cantidad inválida.` });
        }
        d.cantidad_entregada = centesimas / 100;

        // Sin requerimiento_detalle_id es una línea extra
        const reqDetId = d.requerimiento_detalle_id;
        if (reqDetId !== undefined && reqDetId !== null && reqDetId !== '') {
            const id = aNumero(reqDetId);
            if (!Number.isSafeInteger(id) || id <= 0) {
                return res.status(400).json({ mensaje: `Línea ${i + 1}: requerimiento_detalle_id inválido.` });
            }
            d.requerimiento_detalle_id = id;
        }
    }

    next();
};

module.exports = {
    validarCamposRequeridos,
    validarIdParam,
    validarDetalles,
    validarCantidadesIngreso
};
