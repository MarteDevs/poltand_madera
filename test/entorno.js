// Entorno de pruebas: base desechable (TEST_DB_*) y servidor real como proceso hijo.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const mysql = require('mysql2/promise');
const jwt = require('jsonwebtoken');

const VARIABLES = ['TEST_DB_HOST', 'TEST_DB_PORT', 'TEST_DB_USER', 'TEST_DB_PASSWORD', 'TEST_DB_NAME'];
const faltan = VARIABLES.filter(v => !process.env[v]);
if (faltan.length) {
    throw new Error(`Faltan variables de la base de PRUEBA: ${faltan.join(', ')}. Ver test/README.md`);
}
const { TEST_DB_HOST, TEST_DB_PORT, TEST_DB_USER, TEST_DB_PASSWORD, TEST_DB_NAME } = process.env;
// Las pruebas borran tablas: solo base local y con nombre terminado en _test
if (TEST_DB_HOST !== '127.0.0.1' || !TEST_DB_NAME.endsWith('_test')) {
    throw new Error('Pruebas canceladas: TEST_DB_HOST debe ser 127.0.0.1 y TEST_DB_NAME terminar en _test');
}

const JWT_SECRET = 'secreto-falso-de-pruebas';

// Esquema mínimo con los mismos tipos que database/db_madera.sql y sus migraciones
const ESQUEMA = `
DROP TABLE IF EXISTS ingresos_detalle, ingresos, requerimientos_detalle, requerimientos, usuarios;
CREATE TABLE usuarios (
    id INT AUTO_INCREMENT PRIMARY KEY, nombre VARCHAR(100) NOT NULL, username VARCHAR(50) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL, rol_id INT NOT NULL, estado TINYINT(1) DEFAULT 1);
CREATE TABLE requerimientos (
    id INT AUTO_INCREMENT PRIMARY KEY, estado VARCHAR(20) DEFAULT 'PENDIENTE', is_cerrado TINYINT(1) DEFAULT 0,
    fecha DATE, mina_id INT, supervisor_id INT, tipo_pago VARCHAR(20));
CREATE TABLE requerimientos_detalle (
    id INT AUTO_INCREMENT PRIMARY KEY, requerimiento_id INT NOT NULL, cantidad DECIMAL(10,2) NOT NULL,
    articulo_id INT, proveedor_id INT, precio_proveedor DECIMAL(10,2), precio_mina DECIMAL(10,2),
    FOREIGN KEY (requerimiento_id) REFERENCES requerimientos (id));
CREATE TABLE ingresos (
    id INT AUTO_INCREMENT PRIMARY KEY, codigo_ingreso VARCHAR(50) NOT NULL UNIQUE, fecha DATE NOT NULL,
    viaje VARCHAR(50), viaje_id INT, vale VARCHAR(50), observacion TEXT, tipo_pago VARCHAR(20),
    destino_tipo VARCHAR(30), deposito_ormasan_id INT, destino_proveedor_id INT);
CREATE TABLE ingresos_detalle (
    id INT AUTO_INCREMENT PRIMARY KEY, ingreso_id INT NOT NULL, requerimiento_detalle_id INT,
    cantidad_entregada DECIMAL(10,2) NOT NULL, articulo_id INT, proveedor_id INT, mina_id INT,
    precio_proveedor DECIMAL(10,2), precio_mina DECIMAL(10,2), es_extra TINYINT(1) DEFAULT 0,
    FOREIGN KEY (ingreso_id) REFERENCES ingresos (id) ON DELETE CASCADE,
    FOREIGN KEY (requerimiento_detalle_id) REFERENCES requerimientos_detalle (id));
`;

const puertoLibre = () => new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
        const { port } = s.address();
        s.close(() => resolve(port));
    });
});

async function iniciar() {
    const db = await mysql.createConnection({
        host: TEST_DB_HOST, port: TEST_DB_PORT, user: TEST_DB_USER,
        password: TEST_DB_PASSWORD, database: TEST_DB_NAME, multipleStatements: true
    });
    await db.query(ESQUEMA);

    const puerto = await puertoLibre();
    // cwd vacío: así dotenv no encuentra (ni lee) ningún .env
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'madera-test-'));
    const salida = [];
    const servidor = spawn(process.execPath, [path.join(__dirname, '../src/app.js')], {
        cwd,
        env: {
            PATH: process.env.PATH, NODE_ENV: 'production', PORT: String(puerto), FRONTEND_URL: 'http://localhost:5173',
            DB_HOST: TEST_DB_HOST, DB_PORT: TEST_DB_PORT, DB_USER: TEST_DB_USER,
            DB_PASSWORD: TEST_DB_PASSWORD, DB_NAME: TEST_DB_NAME,
            JWT_SECRET, REPORT_API_KEY: 'api-key-falsa', OPENAI_API_KEY: 'openai-falsa'
        }
    });
    servidor.stdout.on('data', d => salida.push(d));
    servidor.stderr.on('data', d => salida.push(d));

    const base = `http://127.0.0.1:${puerto}/api`;
    const parar = async () => {
        if (servidor.exitCode === null) {
            servidor.kill();
            await new Promise(r => servidor.once('exit', r));
        }
        await db.end();
        fs.rmSync(cwd, { recursive: true, force: true });
    };

    for (let i = 0; ; i++) {
        try {
            if ((await fetch(`${base}/test`)).ok) break;
        } catch { /* aún no escucha */ }
        if (i === 100 || servidor.exitCode !== null) {
            await parar();
            throw new Error(`El servidor no arrancó:\n${Buffer.concat(salida)}`);
        }
        await new Promise(r => setTimeout(r, 100));
    }

    const pedir = async (metodo, ruta, cuerpo, usuario) => {
        const res = await fetch(base + ruta, {
            method: metodo,
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${jwt.sign(usuario, JWT_SECRET)}`
            },
            body: cuerpo && JSON.stringify(cuerpo),
            signal: AbortSignal.timeout(20000)
        });
        return { estado: res.status, cuerpo: await res.json() };
    };

    return { db, pedir, parar };
}

module.exports = { iniciar };
