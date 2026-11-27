import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const flagsDirectorio = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const flagsLectura = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

export function validarIncluidos(rutas) {
  if (!Array.isArray(rutas) || rutas.length === 0) {
    throw new Error('Indicá al menos un archivo para incluir.');
  }
  for (const ruta of rutas) {
    if (typeof ruta !== 'string' || /[\\\x00-\x1f\x7f]/u.test(ruta) ||
        ruta.split('/').some(p => p === '' || p === '.' || p === '..')) {
      throw new Error(`Ruta relativa inválida: ${JSON.stringify(ruta)}.`);
    }
  }
  if (new Set(rutas).size !== rutas.length) {
    throw new Error('Hay archivos declarados más de una vez.');
  }
  const ordenadas = [...rutas].sort();
  const declaradas = new Set(ordenadas);
  for (const ruta of ordenadas) {
    for (let padre = dirname(ruta); padre !== '.'; padre = dirname(padre)) {
      if (declaradas.has(padre)) {
        throw new Error(`La ruta ${ruta} pasa por otro archivo declarado: ${padre}.`);
      }
    }
  }
  return ordenadas;
}

export async function conDirectorio(ruta, operacion) {
  const directorio = await open(ruta, flagsDirectorio);
  try {
    // Ancla los accesos al directorio abierto aunque cambie su ruta visible.
    return await operacion(`/proc/self/fd/${directorio.fd}`, directorio);
  } finally {
    await directorio.close();
  }
}

export async function idMontaje(directorio) {
  const datos = await readFile(`/proc/self/fdinfo/${directorio.fd}`, 'utf8');
  const id = /^mnt_id:\s*(\d+)$/m.exec(datos)?.[1];
  if (!id) throw new Error('No se pudo identificar el montaje del directorio abierto.');
  return Number(id);
}

async function conArchivo(base, partes, operacion) {
  const [nombre, ...resto] = partes;
  const ruta = join(base, nombre);
  if (resto.length) {
    return conDirectorio(ruta, subdir => conArchivo(subdir, resto, operacion));
  }
  const archivo = await open(ruta, flagsLectura);
  try {
    const stat = await archivo.stat({ bigint: true });
    if (!stat.isFile()) throw new Error('Se esperaba un archivo regular.');
    return await operacion(archivo, stat);
  } finally {
    await archivo.close();
  }
}

export async function conArchivoDeclarado(base, ruta, operacion) {
  try {
    return await conArchivo(base, ruta.split('/'), operacion);
  } catch (error) {
    throw new Error(`${ruta}: ${error.message}`, { cause: error });
  }
}

export async function copiar(base, ruta, destino, esperado) {
  return conArchivoDeclarado(base, ruta, async (origen, antes) => {
    await mkdir(dirname(destino), { recursive: true, mode: 0o700 });
    const salida = await open(destino, 'wx', 0o600);
    try {
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(64 * 1024);
      for (;;) {
        const { bytesRead } = await origen.read(buffer, 0, buffer.length, null);
        if (bytesRead === 0) break;
        const fragmento = buffer.subarray(0, bytesRead);
        hash.update(fragmento);
        await salida.writeFile(fragmento);
      }
      const despues = await origen.stat({ bigint: true });
      if (antes.size !== despues.size || antes.mtimeNs !== despues.mtimeNs ||
          antes.ctimeNs !== despues.ctimeNs) {
        throw new Error('El archivo cambió durante la copia.');
      }
      const sha256 = hash.digest('hex');
      if (esperado) {
        if (sha256 !== esperado.sha256) throw new Error('La suma SHA-256 no coincide.');
        await salida.chmod(esperado.modo);
      }
      await salida.sync();
      return { ruta, sha256, modo: Number(antes.mode & 0o777n) };
    } finally {
      await salida.close();
    }
  });
}
