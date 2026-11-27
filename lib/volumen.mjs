import { execFile, spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { conDirectorio, idMontaje } from './archivos.mjs';

const ejecutar = promisify(execFile);

export const volumen = Object.freeze({
  montaje: '/mnt/respaldo',
  uuid: process.env.RELEVO_UUID,
});

export async function leerMontajes(montaje) {
  try {
    const { stdout } = await ejecutar('findmnt', [
      '--kernel', '--list', '--json', '--nocanonicalize', '--mountpoint', montaje,
      '--output', 'TARGET,UUID,ID,VFS-OPTIONS,FS-OPTIONS',
    ]);
    return JSON.parse(stdout).filesystems;
  } catch (error) {
    if (error.code === 1 && !error.stdout && !error.stderr) return [];
    throw new Error(`No se pudo consultar el montaje con findmnt: ${error.message}`);
  }
}

export async function conVolumen(destino, escritura, operacion) {
  const { montaje, uuid, consultar = leerMontajes } = destino;
  if (typeof uuid !== 'string' || !/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/u.test(uuid)) {
    throw new Error('Definí RELEVO_UUID con el UUID del volumen de respaldo.');
  }
  const validar = async (id) => {
    const montajes = await consultar(montaje);
    const actual = montajes.find(entrada => entrada.target === montaje && entrada.id === id);
    if (!actual) throw new Error(`${montaje} no es un punto de montaje activo del volumen.`);
    if (actual.uuid?.toUpperCase() !== uuid.toUpperCase()) {
      throw new Error(`UUID incorrecto en ${montaje}: esperado ${uuid}, detectado ${actual.uuid ?? 'no disponible'}.`);
    }
    if (escritura) {
      const opciones = [actual['vfs-options'], actual['fs-options']];
      if (opciones.some(opcion => !opcion?.split(',').includes('rw') || opcion.split(',').includes('ro'))) {
        throw new Error(`El montaje ${montaje} está en solo lectura o no informa permiso de escritura.`);
      }
    }
  };

  try {
    return await conDirectorio(montaje, async (base, directorio) => {
      const id = await idMontaje(directorio);
      await validar(id);
      const verificar = () => conDirectorio(montaje, async (_, visible) => {
        if (await idMontaje(visible) !== id) throw new Error(`El montaje ${montaje} cambió durante la copia.`);
        await validar(id);
      });
      return operacion({ base, id, dispositivo: (await directorio.stat()).dev, verificar });
    });
  } catch (error) {
    if (error.code === 'ENOENT' && error.path === montaje) {
      throw new Error(`${montaje} no es un punto de montaje activo del volumen.`);
    }
    throw error;
  }
}

export async function conCarpetaUSB(ruta, id, crear, operacion) {
  if (crear) {
    try {
      await mkdir(ruta, { mode: 0o700 });
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
  }
  return conDirectorio(ruta, async (base, directorio) => {
    if (await idMontaje(directorio) !== id) throw new Error('La carpeta de respaldo está en otro montaje.');
    return operacion(base);
  });
}

export async function conBloqueo(base, operacion) {
  const ruta = join(base, '.lock');
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  const archivo = await open(ruta, flags, 0o600);
  try {
    if (!(await archivo.stat()).isFile()) throw new Error('El archivo de bloqueo no es regular.');
    const resultado = spawnSync('flock', ['--nonblock', '--conflict-exit-code', '75', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', archivo.fd], encoding: 'utf8',
    });
    if (resultado.status === 75) throw new Error('Ya hay un respaldo en curso en este disco.');
    if (resultado.error) throw resultado.error;
    if (resultado.status !== 0) throw new Error(`No se pudo bloquear el disco: ${resultado.stderr.trim()}.`);
    // flock hereda la misma descripción de archivo. El bloqueo vive hasta close().
    return await operacion();
  } finally {
    await archivo.close();
  }
}
