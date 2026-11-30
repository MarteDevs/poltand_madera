# Madera Poltand — Backend API

API REST que sostiene la gestión operativa de una empresa maderera: pedidos de compra a proveedores (requerimientos), ingresos de mercadería, catálogos, depósitos y reportes. Es el backend común para el [frontend web (Vue 3)](../frontend_madera) y la [app Android nativa](../MaderaApp).

## Stack

- **Node.js** + **Express 5**
- **MySQL** (`mysql2/promise`)
- **JWT** (`jsonwebtoken` + `bcrypt`) para autenticación
- **OpenAI API** (`gpt-4o-mini`) para el parseo asistido por IA de pedidos recibidos por WhatsApp
- **Winston** (logging) + **Morgan** (logging HTTP)
- **Helmet**, **CORS** restringido, **express-rate-limit**, **hpp** como capas de seguridad

## Arquitectura

MVC clásico en capas, sin ORM (SQL directo vía `mysql2`):

```
Request → routes → middleware (auth/validación) → controllers → services → MySQL
```

- **`routes/`** define los endpoints y qué middlewares aplica cada uno.
- **`middleware/`** autenticación (`verificarToken`, `esAdmin`), validación de body (`validarCamposRequeridos`, `validarDetalles`, `validarIdParam`), API key para rutas públicas, y manejo centralizado de errores.
- **`controllers/`** reciben el request, delegan la lógica al service correspondiente y arman la respuesta HTTP.
- **`services/`** concentran las queries y la lógica de negocio (transacciones, generación de códigos correlativos, reglas de cierre de pedidos, etc).

Ver también [`docs/01_arquitectura.md`](../docs/01_arquitectura.md) para la vista general de los tres componentes del sistema.

### Estructura de carpetas

```
backend/
├── src/
│   ├── app.js                 # bootstrap de Express, middlewares globales, montaje de rutas
│   ├── config/                 # conexión a MySQL (pool) y logger (winston)
│   ├── middleware/              # auth, validación, api key, manejo de errores
│   ├── routes/                  # un archivo por recurso
│   ├── controllers/             # un archivo por recurso
│   └── services/                # lógica de negocio + queries
└── database/                    # scripts .sql de referencia (dumps y migraciones manuales, no se versionan)
```

## Módulos del dominio

| Módulo | Qué resuelve |
|---|---|
| **Auth / Usuarios** | Login con JWT, roles (`Super Admin`, `Admin`, `Operador`) |
| **Catálogos** | Artículos (con precio por proveedor), minas, proveedores, supervisores, viajes, depósitos Ormasan |
| **Requerimientos** | Pedido de compra a un proveedor para una mina. Código correlativo autogenerado (`REQ-{mes}-{nro}`), detalle por artículo, estado (`PENDIENTE` / `PARCIAL` / `COMPLETADO` / `CANCELADO`) |
| **Ingresos** | Registro de mercadería efectivamente recibida contra uno o varios requerimientos pendientes |
| **Parseo de pedidos por IA** | El usuario comparte un mensaje o foto de WhatsApp desde la app Android; este endpoint lo convierte en un borrador estructurado (ver más abajo) |
| **Análisis** | Reportes agregados consumidos por el frontend |

## Endpoints principales

Todas las rutas (salvo login) requieren `Authorization: Bearer <token>`. Las de creación/edición/borrado además requieren rol admin.

| Recurso | Base | Notas |
|---|---|---|
| Autenticación | `POST /api/auth/login` | Rate-limit estricto (10 intentos / 15 min) |
| Artículos | `/api/articulos` | Incluye `precios-proveedores` (precio específico por proveedor) |
| Minas | `/api/minas` | |
| Proveedores | `/api/proveedores` | |
| Supervisores | `/api/supervisores` | |
| Viajes | `/api/viajes` | |
| Depósitos Ormasan | `/api/depositos-ormasan` (alias `/api/almacenes`) | |
| Usuarios | `/api/usuarios` | Solo admin |
| Requerimientos | `/api/requerimientos` | Historial, detalle, crear/editar, forzar cierre, **`POST /parsear-ia`** |
| Ingresos | `/api/ingresos` | Incluye pendientes por requerimiento y un endpoint público (`/public/detallado`) protegido por `x-api-key` |

Los catálogos (minas, proveedores, supervisores, viajes, depósitos) comparten el mismo patrón de borrado inteligente: lógico si el registro tiene historial asociado, físico si no (`CatalogoService` en `services/catalogo.service.js`).

## Feature: parseo de pedidos de WhatsApp con IA

Los pedidos de madera llegan hoy por WhatsApp como texto suelto (con errores/jerga local) o fotos de notas escritas a mano. En vez de tipearlos a mano:

1. Desde el celular, el usuario comparte el mensaje/foto de WhatsApp directamente a la app Android (share nativo de Android, sin tocar la API de WhatsApp ni el número).
2. La app manda ese contenido a `POST /api/requerimientos/parsear-ia`.
3. El backend arma un prompt con el catálogo real (artículos, minas, proveedores, supervisores) y se lo manda a OpenAI (`gpt-4o-mini`) pidiendo una salida JSON con schema forzado (`response_format: json_schema`).
4. **Post-validación obligatoria en el servidor** (`parseoIA.service.js`): cualquier id que el modelo devuelva se verifica contra el catálogo real antes de usarse. Si no matchea, se descarta y se devuelve el texto crudo en un campo `_sin_identificar` — el modelo nunca puede inventar un id.
5. La respuesta **precarga un formulario de confirmación**, nunca guarda nada directo: el usuario revisa, completa precios (que nunca vienen en el mensaje) y recién ahí confirma.

## Seguridad

- JWT para autenticación + rol admin para operaciones de escritura.
- Rate limiting global (1000 req/15min) y uno más estricto para login.
- Helmet, CORS restringido a una whitelist (`FRONTEND_URL`), protección contra HTTP Parameter Pollution.
- Rutas públicas (reportes) protegidas con `x-api-key`, **fail-closed**: si `REPORT_API_KEY` no está configurada, esas rutas rechazan todo en vez de caer a un valor por defecto.
- Validación de `detalles[]` (ids, cantidades y precios) en requerimientos tanto en backend como en el frontend — es la frontera por la que entran tanto los datos tipeados a mano como los que resuelve el parseo por IA.

## Variables de entorno

Copiar `.env.example` a `.env` y completar:

| Variable | Para qué |
|---|---|
| `PORT` | Puerto del servidor (default 3000) |
| `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD`, `DB_NAME` | Conexión a MySQL |
| `JWT_SECRET` | Clave para firmar los tokens de login |
| `NODE_ENV` | `development` / `production` |
| `FRONTEND_URL` | Dominio permitido por CORS (usar `*` solo en desarrollo local) |
| `REPORT_API_KEY` | Clave para las rutas públicas de reportes (`x-api-key`) |
| `OPENAI_API_KEY` | Clave de [platform.openai.com](https://platform.openai.com) para el parseo por IA |

## Instalación y uso

```bash
npm install
cp .env.example .env   # y completar los valores
npm run dev            # con nodemon
npm start               # producción
```

Requiere una base de datos MySQL con el esquema de `database/db_madera.sql` ya creada.

## Estado del proyecto

No hay suite de tests automatizados todavía — es la deuda técnica pendiente más visible del backend.
