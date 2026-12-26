const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { iniciar } = require('./entorno');

let db, pedir, parar;
before(async () => ({ db, pedir, parar } = await iniciar()));
after(() => parar?.());

const filas = async (sql, params) => (await db.query(sql, params))[0];

describe('usuarios: cuentas Super Admin', () => {
    let superAdmin, admin, n = 0;

    const crearFila = async (rol_id) => {
        const username = `u${++n}`;
        const [r] = await db.query(
            "INSERT INTO usuarios (nombre, username, password, rol_id) VALUES ('x', ?, 'hash-original', ?)",
            [username, rol_id]
        );
        return { id: r.insertId, rol_id, username };
    };
    const datos = (u, extra) => ({ nombre: 'x', username: u.username, rol_id: u.rol_id, ...extra });
    const nuevo = (rol_id) => ({ nombre: 'x', username: `n${++n}`, password: 'clave-de-prueba', rol_id });
    const leer = async (id) => (await filas('SELECT rol_id, password, estado FROM usuarios WHERE id = ?', [id]))[0];

    before(async () => {
        superAdmin = await crearFila(1);
        admin = await crearFila(2);
    });

    for (const rol of [1, '1']) {
        test(`un Admin no crea un Super Admin (rol_id ${JSON.stringify(rol)})`, async () => {
            const body = nuevo(rol);
            assert.equal((await pedir('POST', '/usuarios', body, admin)).estado, 403);
            assert.equal((await filas('SELECT id FROM usuarios WHERE username = ?', [body.username])).length, 0);
        });

        test(`un Admin no se asciende (rol_id ${JSON.stringify(rol)})`, async () => {
            const r = await pedir('PUT', `/usuarios/${admin.id}`, datos(admin, { rol_id: rol }), admin);
            assert.equal(r.estado, 403);
            assert.equal((await leer(admin.id)).rol_id, 2);
        });
    }

    test('un Admin no edita al Super Admin (clave ni rol)', async () => {
        for (const extra of [{ password: 'otra-clave' }, { rol_id: 3 }]) {
            const r = await pedir('PUT', `/usuarios/${superAdmin.id}`, datos(superAdmin, extra), admin);
            assert.equal(r.estado, 403);
        }
        assert.deepEqual(await leer(superAdmin.id), { rol_id: 1, password: 'hash-original', estado: 1 });
    });

    test('un Admin no desactiva al Super Admin', async () => {
        assert.equal((await pedir('DELETE', `/usuarios/${superAdmin.id}`, null, admin)).estado, 403);
        assert.equal((await leer(superAdmin.id)).estado, 1);
    });

    test('rol_id fuera de 1, 2 o 3 da 400', async () => {
        const otro = await crearFila(3);
        for (const rol of [4, -1, 'abc', '01', 1.5, true, [1]]) {
            assert.equal((await pedir('POST', '/usuarios', nuevo(rol), superAdmin)).estado, 400, JSON.stringify(rol));
            const r = await pedir('PUT', `/usuarios/${otro.id}`, datos(otro, { rol_id: rol }), superAdmin);
            assert.equal(r.estado, 400, JSON.stringify(rol));
        }
        assert.equal((await leer(otro.id)).rol_id, 3);
    });

    test('un Admin sigue creando, editando y desactivando cuentas 2 y 3', async () => {
        for (const rol of [2, '3']) {
            const r = await pedir('POST', '/usuarios', nuevo(rol), admin);
            assert.equal(r.estado, 201);
            const u = { id: r.cuerpo.id, username: `n${n}`, rol_id: rol };
            assert.equal((await pedir('PUT', `/usuarios/${u.id}`, datos(u, { rol_id: 2 }), admin)).estado, 200);
            assert.equal((await pedir('DELETE', `/usuarios/${u.id}`, null, admin)).estado, 200);
        }
    });

    test('un Super Admin gestiona cuentas Super Admin', async () => {
        const r = await pedir('POST', '/usuarios', nuevo(1), superAdmin);
        assert.equal(r.estado, 201);
        const u = { id: r.cuerpo.id, username: `n${n}`, rol_id: 1 };
        assert.equal((await pedir('PUT', `/usuarios/${u.id}`, datos(u), superAdmin)).estado, 200);
        assert.equal((await pedir('DELETE', `/usuarios/${u.id}`, null, superAdmin)).estado, 200);
    });
});

describe('ingresos: cantidades', () => {
    const admin = { id: 1, rol_id: 2 };

    // Un requerimiento con una línea por cantidad; devuelve los ids de las líneas
    const requerimiento = async (...cantidades) => {
        const [r] = await db.query('INSERT INTO requerimientos () VALUES ()');
        const lineas = [];
        for (const c of cantidades) {
            const [d] = await db.query(
                'INSERT INTO requerimientos_detalle (requerimiento_id, cantidad) VALUES (?, ?)', [r.insertId, c]
            );
            lineas.push(d.insertId);
        }
        return { id: r.insertId, lineas };
    };
    const linea = (requerimiento_detalle_id, cantidad_entregada) => ({ requerimiento_detalle_id, cantidad_entregada });
    const extra = (cantidad_entregada) =>
        ({ articulo_id: 1, proveedor_id: 1, mina_id: 1, precio_proveedor: 10, precio_mina: 15, cantidad_entregada });
    const cuerpo = (detalles, fecha = '2026-12-02') => ({ fecha, vale: '1', detalles });
    const post = (detalles, fecha) => pedir('POST', '/ingresos', cuerpo(detalles, fecha), admin);
    const put = (id, detalles) => pedir('PUT', `/ingresos/${id}`, cuerpo(detalles), admin);
    const ultimoIngreso = async () => (await filas('SELECT MAX(id) AS id FROM ingresos'))[0].id;
    const entregado = async (det) => Number((await filas(
        'SELECT COALESCE(SUM(cantidad_entregada), 0) AS t FROM ingresos_detalle WHERE requerimiento_detalle_id = ?', [det]
    ))[0].t);
    const estadoReq = async (id) => (await filas('SELECT estado FROM requerimientos WHERE id = ?', [id]))[0].estado;
    const rechaza = (r, texto) => {
        assert.equal(r.estado, 400, JSON.stringify(r.cuerpo));
        assert.match(r.cuerpo.mensaje, texto);
    };

    test('recorrido normal: parcial, completo, extras, editar y eliminar', async () => {
        const req = await requerimiento(10);
        const [det] = req.lineas;
        assert.equal((await post([linea(det, 4), extra(2)])).estado, 201);
        const primero = await ultimoIngreso();
        assert.equal(await estadoReq(req.id), 'PARCIAL');
        assert.equal((await post([linea(String(det), '6')])).estado, 201);
        const segundo = await ultimoIngreso();
        assert.equal(await estadoReq(req.id), 'COMPLETADO');
        assert.equal((await put(primero, [linea(det, 3), extra(5)])).estado, 200);
        assert.equal(await estadoReq(req.id), 'PARCIAL');
        assert.equal((await post([extra(1)])).estado, 201);
        for (const id of [primero, segundo]) {
            assert.equal((await pedir('DELETE', `/ingresos/${id}`, null, admin)).estado, 200);
        }
        assert.equal(await estadoReq(req.id), 'PENDIENTE');
    });

    test('POST rechaza cantidades no válidas e indica la línea', async () => {
        const { lineas: [det] } = await requerimiento(10);
        for (const mala of [-5, 0, 0.004, 'abc', '', null, true, [3], '1e400', 100000000]) {
            rechaza(await post([linea(det, mala)]), /Línea 1: cantidad inválida/);
        }
        rechaza(await post([linea(det, 1), extra(-2)]), /Línea 2: cantidad inválida/);
        rechaza(await post([null]), /Línea 1/);
        assert.equal(await entregado(det), 0);
    });

    test('se puede entregar más de lo pedido y el excedente queda contado', async () => {
        const req = await requerimiento(10);
        const [det] = req.lineas;
        assert.equal((await post([linea(det, 8)])).estado, 201);
        const id = await ultimoIngreso();
        assert.equal((await post([linea(det, 7.5)])).estado, 201);
        assert.equal(await entregado(det), 15.5);
        assert.equal(await estadoReq(req.id), 'COMPLETADO');
        assert.equal((await put(id, [linea(det, 9)])).estado, 200);
        assert.equal(await entregado(det), 16.5);
    });

    test('compara en centésimas: 0.1 + 0.2 completa un pedido de 0.3', async () => {
        const req = await requerimiento(0.3);
        const [det] = req.lineas;
        assert.equal((await post([linea(det, 0.1), linea(det, 0.2)])).estado, 201);
        assert.equal(await estadoReq(req.id), 'COMPLETADO');
    });

    test('requerimiento_detalle_id inexistente o no válido da 400', async () => {
        rechaza(await post([linea(999999, 1)]), /Línea 1: requerimiento_detalle_id no existe/);
        for (const id of [0, -1, 'abc', 1.5]) {
            rechaza(await post([linea(id, 1)]), /requerimiento_detalle_id inválido/);
        }
    });

    test('PUT rechaza cantidades negativas sin tocar lo guardado', async () => {
        const { lineas: [det] } = await requerimiento(10);
        await post([linea(det, 4)]);
        rechaza(await put(await ultimoIngreso(), [linea(det, -7)]), /cantidad inválida/);
        assert.equal(await entregado(det), 4);
    });

    test('dos ingresos simultáneos de líneas distintas dejan el requerimiento COMPLETADO', async () => {
        for (let ronda = 0; ronda < 5; ronda++) {
            const req = await requerimiento(5, 5);
            const r = await Promise.all(req.lineas.map(det => post([linea(det, 5)])));
            assert.deepEqual(r.map(x => x.estado), [201, 201], JSON.stringify(r));
            assert.equal(await estadoReq(req.id), 'COMPLETADO');
        }
    });

    test('dos ingresos de requerimientos distintos, primeros del día, se registran ambos', async () => {
        for (let ronda = 0; ronda < 5; ronda++) {
            const a = await requerimiento(5);
            const b = await requerimiento(5);
            const fecha = `2026-09-0${ronda + 1}`;
            const r = await Promise.all([a, b].map(x => post([linea(x.lineas[0], 5)], fecha)));
            assert.deepEqual(r.map(x => x.estado), [201, 201], JSON.stringify(r));
        }
    });
});

describe('sesión y edición de requerimientos', () => {
    const admin = { id: 0, rol_id: 2 };
    const crearUsuario = async (username, rol_id) => (await db.query(
        "INSERT INTO usuarios (nombre, username, password, rol_id) VALUES ('x', ?, 'h', ?)", [username, rol_id]
    ))[0].insertId;
    const crearReq = async ({ cantidad = 10, entregado = 0, is_cerrado = 0 } = {}) => {
        const [r] = await db.query('INSERT INTO requerimientos (is_cerrado, estado) VALUES (?, ?)',
            [is_cerrado, is_cerrado ? 'COMPLETADO' : 'PENDIENTE']);
        const [d] = await db.query('INSERT INTO requerimientos_detalle (requerimiento_id, cantidad) VALUES (?, ?)', [r.insertId, cantidad]);
        if (entregado) {
            const [i] = await db.query("INSERT INTO ingresos (codigo_ingreso, fecha) VALUES (UUID(), '2026-12-01')");
            await db.query('INSERT INTO ingresos_detalle (ingreso_id, requerimiento_detalle_id, cantidad_entregada) VALUES (?, ?, ?)', [i.insertId, d.insertId, entregado]);
        }
        return { id: r.insertId, det: d.insertId };
    };
    const editar = (req, cantidad) => pedir('PUT', `/requerimientos/${req.id}`, {
        fecha: '2026-12-01', mina_id: 1,
        detalles: [{ id: req.det, articulo_id: 1, proveedor_id: 1, cantidad, precio_proveedor: 1, precio_mina: 2 }]
    }, admin);
    const estado = async (id) => (await filas('SELECT estado FROM requerimientos WHERE id = ?', [id]))[0].estado;

    before(async () => { admin.id = await crearUsuario('admin-req', 2); });

    test('desactivar o cambiar el rol surte efecto con el token ya emitido', async () => {
        const token = { id: await crearUsuario('se-va', 1), rol_id: 1 };
        assert.equal((await pedir('GET', '/usuarios', null, token)).estado, 200);
        await db.query('UPDATE usuarios SET rol_id = 3 WHERE id = ?', [token.id]);
        assert.equal((await pedir('GET', '/usuarios', null, token)).estado, 403);
        await db.query('UPDATE usuarios SET rol_id = 1, estado = 0 WHERE id = ?', [token.id]);
        assert.equal((await pedir('GET', '/usuarios', null, token)).estado, 401);
    });

    test('editar un cierre forzado no lo reabre', async () => {
        const req = await crearReq({ entregado: 4, is_cerrado: 1 });
        assert.equal((await editar(req, 10)).estado, 200);
        assert.equal(await estado(req.id), 'COMPLETADO');
    });

    test('se edita un pedido que recibió de más; no se baja de lo entregado', async () => {
        const demas = await crearReq({ entregado: 15 });
        assert.equal((await editar(demas, 10)).estado, 200);
        assert.equal((await editar(demas, 9)).estado, 400);
        const parcial = await crearReq({ entregado: 6 });
        assert.equal((await editar(parcial, 7)).estado, 200);
        assert.equal(await estado(parcial.id), 'PARCIAL');
        const r = await editar(parcial, 5);
        assert.equal(r.estado, 400);
        assert.match(r.cuerpo.mensaje, /no puede ser menor a lo ya entregado/);
    });

    test('los errores de negocio explican el motivo', async () => {
        const r = await pedir('DELETE', `/requerimientos/${(await crearReq({ entregado: 1 })).id}`, null, admin);
        assert.equal(r.estado, 400);
        assert.match(r.cuerpo.mensaje, /ya tiene ingresos/);
        assert.equal((await pedir('PUT', '/requerimientos/999999/forzar-cierre', null, admin)).estado, 404);
        assert.equal((await editar({ id: 999999, det: 1 }, 1)).estado, 404);
    });
});
