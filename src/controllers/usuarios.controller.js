const db = require('../config/db');
const bcrypt = require('bcrypt');

const ROL_SUPERADMIN = 1;
// Se aceptan como número o texto; cualquier otra cosa (true, [1], "01") se rechaza
const ROLES_VALIDOS = [1, 2, 3, '1', '2', '3'];
const MENSAJE_SOLO_SUPERADMIN = 'Acceso denegado: solo un Super Admin puede crear, editar o desactivar cuentas Super Admin';

const getUsuarios = async (req, res, next) => {
    try {
        const [rows] = await db.query(`
            SELECT id, nombre, username, rol_id, estado
            FROM usuarios
            WHERE estado = 1
            ORDER BY id DESC
        `);
        res.json(rows);
    } catch (error) {
        next(error);
    }
};

const crearUsuario = async (req, res, next) => {
    try {
        const { nombre, username, password, rol_id } = req.body;

        if (!nombre || !username || !password || !rol_id) {
            return res.status(400).json({ mensaje: 'Todos los campos son obligatorios' });
        }
        if (!ROLES_VALIDOS.includes(rol_id)) {
            return res.status(400).json({ mensaje: 'rol_id inválido: debe ser 1, 2 o 3' });
        }
        if (Number(rol_id) === ROL_SUPERADMIN && req.usuario.rol_id !== ROL_SUPERADMIN) {
            return res.status(403).json({ mensaje: MENSAJE_SOLO_SUPERADMIN });
        }

        // Verificar si el usuario ya existe
        const [existentes] = await db.query('SELECT id FROM usuarios WHERE username = ?', [username]);
        if (existentes.length > 0) {
            return res.status(400).json({ mensaje: 'El nombre de usuario (username) ya está en uso' });
        }

        // Encriptar la contraseña (saltrounds = 10)
        const salt = await bcrypt.genSalt(10);
        const hashedPassword = await bcrypt.hash(password, salt);

        const [resultado] = await db.query(
            'INSERT INTO usuarios (nombre, username, password, rol_id, estado) VALUES (?, ?, ?, ?, 1)',
            [nombre, username, hashedPassword, rol_id]
        );

        res.status(201).json({
            mensaje: 'Usuario creado exitosamente',
            id: resultado.insertId
        });
    } catch (error) {
        next(error);
    }
};

const actualizarUsuario = async (req, res, next) => {
    try {
        const { id } = req.params;
        const { nombre, username, rol_id, password } = req.body;

        if (!nombre || !username || !rol_id) {
            return res.status(400).json({ mensaje: 'El nombre, username y rol son obligatorios' });
        }
        if (!ROLES_VALIDOS.includes(rol_id)) {
            return res.status(400).json({ mensaje: 'rol_id inválido: debe ser 1, 2 o 3' });
        }
        if (req.usuario.rol_id !== ROL_SUPERADMIN) {
            const [[actual]] = await db.query('SELECT rol_id FROM usuarios WHERE id = ?', [id]);
            if (Number(rol_id) === ROL_SUPERADMIN || actual?.rol_id === ROL_SUPERADMIN) {
                return res.status(403).json({ mensaje: MENSAJE_SOLO_SUPERADMIN });
            }
        }

        // Verificar si el nuevo username choca con el de otro usuario
        const [existentes] = await db.query('SELECT id FROM usuarios WHERE username = ? AND id != ?', [username, id]);
        if (existentes.length > 0) {
            return res.status(400).json({ mensaje: 'El nombre de usuario (username) ya está siendo usado por otra persona' });
        }

        let query = 'UPDATE usuarios SET nombre = ?, username = ?, rol_id = ?';
        let params = [nombre, username, rol_id];

        // Si mandaron contraseña, la encriptamos y la actualizamos también
        if (password && password.trim() !== '') {
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(password, salt);
            query += ', password = ?';
            params.push(hashedPassword);
        }

        query += ' WHERE id = ?';
        params.push(id);

        const [resultado] = await db.query(query, params);

        if (resultado.affectedRows === 0) {
            return res.status(404).json({ mensaje: 'Usuario no encontrado' });
        }

        res.json({ mensaje: 'Usuario actualizado exitosamente' });
    } catch (error) {
        next(error);
    }
};

// Borrado lógico (estado = 0). Se nombra "desactivar" -no "eliminar"- para no
// sugerir un borrado físico, a diferencia de requerimientos/ingresos donde
// "eliminar" sí es un DELETE real.
const desactivarUsuario = async (req, res, next) => {
    try {
        const { id } = req.params;

        // Validar que no se borre a sí mismo
        if (req.usuario.id == id) {
            return res.status(400).json({ mensaje: 'No puedes borrar tu propia cuenta' });
        }
        if (req.usuario.rol_id !== ROL_SUPERADMIN) {
            const [[actual]] = await db.query('SELECT rol_id FROM usuarios WHERE id = ?', [id]);
            if (actual?.rol_id === ROL_SUPERADMIN) {
                return res.status(403).json({ mensaje: MENSAJE_SOLO_SUPERADMIN });
            }
        }

        const [resultado] = await db.query('UPDATE usuarios SET estado = 0 WHERE id = ?', [id]);

        if (resultado.affectedRows === 0) {
            return res.status(404).json({ mensaje: 'Usuario no encontrado' });
        }

        res.json({ mensaje: 'Usuario desactivado exitosamente' });
    } catch (error) {
        next(error);
    }
};

module.exports = {
    getUsuarios,
    crearUsuario,
    actualizarUsuario,
    desactivarUsuario
};
