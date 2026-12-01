const express = require('express');
const cors = require('cors');
const morgan = require('morgan');
const logger = require('./config/logger');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const hpp = require('hpp');
require('dotenv').config();

// Inicializar express
const app = express();

// Confiar en el proxy (Ej: Nginx) para que express-rate-limit funcione correctamente con la cabecera X-Forwarded-For
app.set('trust proxy', 1);

// =====================================
// 🛡️ SEGURIDAD BASE (Producción)
// =====================================

// 1. Helmet (Configura cabeceras seguras)
app.use(helmet());

// 2. Configuración Estricta de CORS
const dominiosPermitidos = [
    process.env.FRONTEND_URL, // Ej: https://poltand.duckdns.org
    'http://localhost:5173',  // Local de Vite (Desarrollo)
    'http://localhost:5174',  // Local de Vite (Desarrollo) alterno
    'http://127.0.0.1:5173'
].filter(Boolean); // filtra los undefined si front_url no existe

app.use(cors({
    origin: function (origin, callback) {
        // Permitir peticiones sin origin (ej. postman o mobile apps locales) solo en desarrollo o para el mismo servidor
        if (!origin || dominiosPermitidos.indexOf(origin) !== -1) {
            callback(null, true);
        } else {
            logger.warn(`CORS blocked origin: ${origin}`);
            callback(new Error('Bloqueado por CORS: Acceso denegado a este dominio.'));
        }
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    credentials: true // Si vas a manejar cookies (opcional pero seguro)
}));

// 3. Limitador de peticiones Global (Anti-DDoS)
const limitadorGlobal = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos
    max: 1000, // Límite de 1000 peticiones por IP en 15 mins
    message: { mensaje: 'Demasiadas peticiones desde esta IP, por favor intente de nuevo en 15 minutos.' }
});
app.use('/api/', limitadorGlobal); // Aplicarlo solo a nuestras rutas API

// Middlewares (Configuraciones base)
app.use(morgan('combined', { stream: logger.stream })); // Winston HTTP logging

// Límite de body ampliado solo para el endpoint que recibe fotos en base64
// (el límite global de abajo es 100kb, insuficiente para una imagen)
app.use('/api/requerimientos/parsear-ia', express.json({ limit: '12mb' }));

app.use(express.json()); // Permite recibir datos en formato JSON

// 4. Prevenir HTTP Parameter Pollution (Debe ir después del body-parser/express.json)
app.use(hpp());

// Importar la base de datos para probarla
const db = require('./config/db');

// Ruta de prueba para saber si el servidor responde
app.get('/api/test', (req, res) => {
    res.json({ mensaje: '¡El backend de Madera Poltand está funcionando a la perfección!' });
});

// =====================================
// 🛡️ SEGURIDAD EN AUTENTICACIÓN
// =====================================
// Limitador estricto para rutas de auth (Anti Fuerza-Bruta de Login)
const limitadorLogin = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutos de bloqueo
    max: 10, // Bloquear después de 10 intentos fallidos/exitosos
    message: { mensaje: 'Demasiados intentos de inicio de sesión. Espere 15 minutos antes de volver a intentarlo.' }
});

//CONEXION AND LOGIN
app.use('/api/auth/login', limitadorLogin); // Protegemos específicamente el endpoint de login y registro
app.use('/api/auth', require('./routes/auth.routes'));

// Catálogos separados
app.use('/api/articulos', require('./routes/articulos.routes'));
app.use('/api/minas', require('./routes/minas.routes'));
app.use('/api/proveedores', require('./routes/proveedores.routes'));
app.use('/api/supervisores', require('./routes/supervisores.routes'));
app.use('/api/viajes', require('./routes/viajes.routes'));
app.use('/api/depositos-ormasan', require('./routes/depositosOrmasan.routes'));
app.use('/api/almacenes', require('./routes/depositosOrmasan.routes'));
app.use('/api/usuarios', require('./routes/usuarios.routes'));

// OPERACIONES
// RUTAS DE REQUERIMIENTOS (Protegidas)
app.use('/api/requerimientos', require('./routes/requerimientos.routes'));

// RUTAS DE INGRESOS (Protegidas)
app.use('/api/ingresos', require('./routes/ingresos.routes'));

// LICENCIAS MULTI-PROGRAMA (Control de PCs / HWID)
app.use('/api/licencias', require('./routes/licencias.routes'));

// =====================================
// 🛡️ MANEJO DE ERRORES (Al final)
// =====================================
const { errorHandler } = require('./middleware/error.middleware');
app.use(errorHandler);
// ...
// Encender el servidor
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    logger.info(`🚀 Server running on http://localhost:${PORT}`);
    logger.info(`📋 Environment: ${process.env.NODE_ENV || 'development'}`);
});
