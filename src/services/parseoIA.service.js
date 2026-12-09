const OpenAI = require('openai');
const pool = require('../config/db');
const logger = require('../config/logger');

const MODEL = 'gpt-4o-mini';
let client = null;

function getClient() {
    if (!client) {
        client = new OpenAI();
    }
    return client;
}

const nullable = (tipo) => ({ type: [tipo, 'null'] });

const SCHEMA = {
    type: 'object',
    properties: {
        fecha: nullable('string'),
        mina_id: nullable('integer'),
        mina_sin_identificar: nullable('string'),
        supervisor_id: nullable('integer'),
        supervisor_sin_identificar: nullable('string'),
        detalles: {
            type: 'array',
            items: {
                type: 'object',
                properties: {
                    articulo_id: nullable('integer'),
                    articulo_sin_identificar: nullable('string'),
                    cantidad: nullable('number')
                },
                required: ['articulo_id', 'articulo_sin_identificar', 'cantidad'],
                additionalProperties: false
            }
        }
    },
    required: ['fecha', 'mina_id', 'mina_sin_identificar', 'supervisor_id', 'supervisor_sin_identificar', 'detalles'],
    additionalProperties: false
};

async function obtenerCatalogoCompleto() {
    // El modelo nunca decide proveedor (ver construirPrompt), así que no hace
    // falta traerlo acá.
    const [[articulos], [minas], [supervisores]] = await Promise.all([
        pool.query('SELECT id, nombre FROM articulos WHERE estado = 1'),
        pool.query('SELECT id, nombre FROM minas WHERE estado = 1'),
        pool.query('SELECT id, nombre FROM supervisor WHERE estado = 1')
    ]);
    return { articulos, minas, supervisores };
}

function formatearCatalogo(catalogo) {
    const seccion = (nombre, filas) => `${nombre}:\n` + filas.map(f => `${f.id}: ${f.nombre}`).join('\n');
    return [
        seccion('ARTICULOS', catalogo.articulos),
        seccion('MINAS', catalogo.minas),
        seccion('SUPERVISORES', catalogo.supervisores)
    ].join('\n\n');
}

function construirPrompt(catalogoTexto, texto) {
    return `Eres un asistente que convierte pedidos de madera recibidos por WhatsApp (texto suelto, con errores de tipeo o jerga local, o una foto de una nota escrita a mano) en datos estructurados.

Catálogo real del sistema (usa SOLO estos ids, nunca inventes uno que no esté en la lista):
${catalogoTexto}

Reglas:
- Para cada artículo mencionado, buscá el id que mejor matchee por significado (se aceptan sinónimos y errores fonéticos, ej. "marcha antes" = "MARCHABANTES"). Si no hay ningún match razonable, dejá articulo_id en null y poné el texto tal cual en articulo_sin_identificar.
- El texto puede traer una línea de destinatario como "Es para <nombre>" en cualquier posición, que NO es un artículo. Usá ese nombre para buscar coincidencia en MINAS o en SUPERVISORES. Si no matchea ninguno, dejá ambos ids en null y poné el nombre en mina_sin_identificar o supervisor_sin_identificar (el que corresponda) — nunca inventes un id.
- Nunca devuelvas precios ni proveedor: ese dato no viene en estos mensajes.
- Si no hay fecha explícita en el texto, dejá fecha en null.

Mensaje a procesar:
"""
${texto || '(ver imagen adjunta)'}
"""`;
}

function postValidar(resultado, catalogo) {
    const idsMinas = new Set(catalogo.minas.map(m => m.id));
    const idsSupervisores = new Set(catalogo.supervisores.map(s => s.id));
    const idsArticulos = new Set(catalogo.articulos.map(a => a.id));

    const minaValida = idsMinas.has(resultado.mina_id);
    const supervisorValido = idsSupervisores.has(resultado.supervisor_id);

    const detalles = (resultado.detalles || []).map(d => {
        const articuloValido = idsArticulos.has(d.articulo_id);
        return {
            articulo_id: articuloValido ? d.articulo_id : null,
            articulo_sin_identificar: articuloValido ? null : (d.articulo_sin_identificar || null),
            cantidad: d.cantidad ?? null
        };
    });

    return {
        fecha: resultado.fecha || new Date().toISOString().slice(0, 10),
        mina_id: minaValida ? resultado.mina_id : null,
        mina_sin_identificar: minaValida ? null : (resultado.mina_sin_identificar || null),
        supervisor_id: supervisorValido ? resultado.supervisor_id : null,
        supervisor_sin_identificar: supervisorValido ? null : (resultado.supervisor_sin_identificar || null),
        detalles
    };
}

async function parsear({ texto, imagenBase64 }) {
    if (!process.env.OPENAI_API_KEY) {
        const error = new Error('El servicio de IA no está configurado (falta OPENAI_API_KEY).');
        error.statusCode = 503;
        throw error;
    }

    const catalogo = await obtenerCatalogoCompleto();
    const catalogoTexto = formatearCatalogo(catalogo);

    const content = [{ type: 'text', text: construirPrompt(catalogoTexto, texto) }];
    if (imagenBase64) {
        content.push({
            type: 'image_url',
            image_url: { url: `data:image/jpeg;base64,${imagenBase64}` }
        });
    }

    let response;
    try {
        response = await getClient().chat.completions.create({
            model: MODEL,
            max_completion_tokens: 2000,
            messages: [{ role: 'user', content }],
            response_format: {
                type: 'json_schema',
                json_schema: { name: 'requerimiento_parseado', schema: SCHEMA, strict: true }
            }
        });
    } catch (error) {
        logger.error(`Error llamando a OpenAI en parseoIA: ${error.message}`);
        const errorApi = new Error('No se pudo contactar el servicio de IA.');
        errorApi.statusCode = 502;
        throw errorApi;
    }

    const contenido = response.choices[0]?.message?.content;
    let resultado;
    try {
        resultado = JSON.parse(contenido);
    } catch {
        resultado = null;
    }
    if (!resultado) {
        const errorRespuesta = new Error('El servicio de IA no devolvió una respuesta válida (puede haber sido bloqueada por el filtro de contenido).');
        errorRespuesta.statusCode = 502;
        throw errorRespuesta;
    }

    return postValidar(resultado, catalogo);
}

module.exports = { parsear };
