import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmod, cp, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { test } from 'node:test';
import { conDirectorio, idMontaje } from '../lib/archivos.mjs';
import { crearRelevo } from '../lib/relevo.mjs';

const ejecutar = promisify(execFile);
const cli = fileURLToPath(new URL('../relevo.mjs', import.meta.url));
const incluidos = ['app.mjs', 'config/ejemplo.json', 'datos/estaciones.json'];
const mensajeDemo = 'Estaciones de Lumbre: Alba, Brasa, Ceniza (3 registros ficticios)\n';

async function temporal(t, prefijo) {
  const carpeta = await mkdtemp(prefijo);
  t.after(() => rm(carpeta, { recursive: true, force: true }));
  return realpath(carpeta);
}

async function preparar(t) {
  const local = await temporal(t, join(tmpdir(), 'relevo-local-'));
  const montaje = await temporal(t, '/dev/shm/relevo-usb-');
  const carpeta = join(local, 'demo');
  const estado = join(local, 'estado');
  await cp(new URL('../ejemplo', import.meta.url), carpeta, { recursive: true });
  const id = await conDirectorio(montaje, (_, directorio) => idMontaje(directorio));
  // Solo se simula la respuesta de findmnt. Las lecturas, escrituras y bloqueos son reales.
  const entrada = { target: montaje, id, uuid: 'D3E0-0001', 'vfs-options': 'rw', 'fs-options': 'rw' };
  const destino = { montaje, uuid: 'D3E0-0001', consultar: async () => [entrada] };
  const relevo = crearRelevo({ estado, destino });
  await relevo.registrar('demo', carpeta, incluidos);
  return { carpeta, destino, entrada, estado, local, montaje, relevo };
}

async function comprobarFallo(relevo, montaje, mensaje) {
  await assert.rejects(relevo.respaldo('demo'), mensaje);
  const estado = await relevo.estado('demo');
  assert.match(estado.inicio, /Z$/u);
  assert.match(estado.fin, /Z$/u);
  assert.equal(estado.resultado, 'fallo');
  assert.equal(estado.version, null);
  assert.match(estado.error, mensaje);
  assert.deepEqual(await readdir(montaje), []);
}

test('respalda dos versiones, restaura con lectura sola y arranca desde lo recuperado', async t => {
  const { carpeta, entrada, destino, local, relevo } = await preparar(t);
  await writeFile(join(carpeta, 'omitido.txt'), 'Este archivo no está declarado.\n');
  await chmod(join(carpeta, 'app.mjs'), 0o750);
  const primera = await relevo.respaldo('demo');
  await writeFile(join(carpeta, 'datos/estaciones.json'), '{"estaciones":["Versión nueva"]}\n');
  const segunda = await relevo.respaldo('demo');
  assert.notEqual(primera, segunda);
  assert.deepEqual(await relevo.versiones('demo'), [primera, segunda].sort());
  const estado = await relevo.estado('demo');
  assert.equal(estado.resultado, 'correcto');
  assert.equal(estado.version, segunda);
  assert.equal(estado.error, null);
  entrada['vfs-options'] = 'ro';
  const salida = join(local, 'restaurada');
  const recuperador = crearRelevo({ estado: join(local, 'estado-en-otra-máquina'), destino });
  assert.equal(await recuperador.restaurar('demo', primera, salida), salida);
  assert.equal((await stat(join(salida, 'app.mjs'))).mode & 0o777, 0o750);
  assert.deepEqual((await readdir(salida)).sort(), ['app.mjs', 'config', 'datos']);
  const { stdout } = await ejecutar(process.execPath, ['app.mjs'], { cwd: salida });
  assert.equal(stdout, mensajeDemo);
});

test('copia todos los bytes de archivos que abarcan varios bloques', async t => {
  const { carpeta, local, relevo } = await preparar(t);
  const datos = Buffer.alloc(200_000);
  for (let i = 0; i < datos.length; i++) datos[i] = i % 251;
  await writeFile(join(carpeta, 'prueba.bin'), datos);
  await relevo.registrar('binaria', carpeta, ['prueba.bin']);
  const version = await relevo.respaldo('binaria');
  const salida = join(local, 'restaurada');
  await relevo.restaurar('binaria', version, salida);
  assert.deepEqual(await readFile(join(salida, 'prueba.bin')), datos);
});

test('registra el fallo de una carpeta de destino común sin montaje activo', async t => {
  const { destino, estado, montaje } = await preparar(t);
  delete destino.consultar;
  await comprobarFallo(crearRelevo({ estado, destino }), montaje, /punto de montaje activo/u);
});

test('rechaza un destino sin UUID configurado antes de consultar o escribir', async t => {
  const { destino, estado, montaje } = await preparar(t);
  destino.uuid = undefined;
  destino.consultar = async () => assert.fail('La consulta requiere un UUID configurado');
  await comprobarFallo(crearRelevo({ estado, destino }), montaje, /Definí RELEVO_UUID/u);
});

test('registra el UUID incorrecto y no crea archivos en el destino', async t => {
  const { entrada, montaje, relevo } = await preparar(t);
  entrada.uuid = 'DEAD-BEEF';
  await comprobarFallo(relevo, montaje, /UUID incorrecto.*DEAD-BEEF/u);
});

test('rechaza solo lectura en el montaje o en el sistema de archivos', async t => {
  for (const opcion of ['vfs-options', 'fs-options']) {
    await t.test(opcion, async subtest => {
      const { entrada, montaje, relevo } = await preparar(subtest);
      entrada[opcion] = 'ro,nosuid';
      await comprobarFallo(relevo, montaje, /solo lectura/u);
    });
  }
});

test('protege un destino existente, incluso uno vacío o un enlace', async t => {
  const { local, relevo } = await preparar(t);
  const version = await relevo.respaldo('demo');
  const existente = join(local, 'existente');
  const vacia = join(local, 'vacia');
  const enlace = join(local, 'enlace');
  await mkdir(existente);
  await mkdir(vacia);
  await writeFile(join(existente, 'marcador.txt'), 'Conservar\n');
  await symlink(existente, enlace);
  for (const ruta of [existente, vacia, enlace, join(existente, 'marcador.txt')]) {
    await assert.rejects(relevo.restaurar('demo', version, ruta), /El destino ya existe/u);
  }
  assert.equal(await readFile(join(existente, 'marcador.txt'), 'utf8'), 'Conservar\n');
  assert.deepEqual(await readdir(vacia), []);
});

test('rechaza rutas escapadas y no publica una copia interrumpida por un enlace', async t => {
  const { carpeta, local, montaje, relevo } = await preparar(t);
  await writeFile(join(local, 'fuera.json'), 'Dato fuera de la app');
  await symlink(local, join(carpeta, 'enlace'));
  await assert.rejects(relevo.registrar('escape', carpeta, ['../fuera.json']), /Ruta relativa inválida/u);
  await assert.rejects(relevo.registrar('escape', carpeta, ['enlace/fuera.json']), /enlace\/fuera.json/u);
  await rm(join(carpeta, incluidos[2]));
  await symlink(join(local, 'fuera.json'), join(carpeta, incluidos[2]));
  await assert.rejects(relevo.respaldo('demo'), /datos\/estaciones.json/u);
  assert.equal((await relevo.estado('demo')).resultado, 'fallo');
  assert.deepEqual(await relevo.versiones('demo'), []);
  assert.deepEqual(await readdir(join(montaje, 'relevo', 'demo')), []);
});

test('detecta un respaldo alterado y limpia la restauración fallida', async t => {
  const { local, montaje, relevo } = await preparar(t);
  const version = await relevo.respaldo('demo');
  await writeFile(join(montaje, 'relevo', 'demo', version, 'archivos', incluidos[2]), '{}');
  const salida = join(local, 'restaurada');
  await assert.rejects(relevo.restaurar('demo', version, salida), /SHA-256 no coincide/u);
  await assert.rejects(stat(salida), { code: 'ENOENT' });
});

test('bloquea otro respaldo al mismo disco y oculta la etapa anterior a la publicación', async t => {
  const { carpeta, destino, estado, relevo } = await preparar(t);
  await relevo.registrar('otra', carpeta, incluidos);
  const { promise: suspendido, resolve: suspender } = diferida();
  const { promise: continuar, resolve: reanudar } = diferida();
  const consultar = destino.consultar;
  let lecturas = 0;
  const lento = crearRelevo({ estado, destino: { ...destino, consultar: async () => {
    if (++lecturas === 2) {
      suspender();
      await continuar;
    }
    return consultar();
  } } });
  const pendiente = lento.respaldo('demo');
  try {
    await Promise.race([suspendido, pendiente]);
    assert.equal((await relevo.estado('demo')).resultado, 'iniciado');
    assert.deepEqual(await relevo.versiones('demo'), []);
    await assert.rejects(relevo.respaldo('otra'), /Ya hay un respaldo en curso/u);
    assert.equal((await relevo.estado('otra')).resultado, 'fallo');
  } finally {
    reanudar();
    await pendiente;
  }
  assert.equal((await relevo.versiones('demo')).length, 1);
  await relevo.respaldo('otra');
});

function diferida() {
  let resolve;
  const promise = new Promise(liberar => { resolve = liberar; });
  return { promise, resolve };
}

test('la entrada pública registra la app y consulta un estado local aislado', async t => {
  const { carpeta, local } = await preparar(t);
  const env = { ...process.env, XDG_STATE_HOME: join(local, 'estado-cli') };
  await ejecutar(process.execPath, [cli, 'registrar', 'demo', carpeta, ...incluidos], { env });
  const { stdout } = await ejecutar(process.execPath, [cli, 'estado', 'demo'], { env });
  assert.equal(JSON.parse(stdout).resultado, 'sin intentos');
  await assert.rejects(ejecutar(process.execPath, [cli, 'registrar', 'demo', carpeta, ...incluidos], { env }),
    { code: 1, stderr: /ya está registrada/u });
});
