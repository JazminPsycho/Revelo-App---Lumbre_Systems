import { randomBytes } from 'node:crypto';
import {
  link, lstat, mkdir, mkdtemp, open, readdir, readFile, readlink, realpath, rename, rm,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { conArchivoDeclarado, conDirectorio, copiar, validarIncluidos } from './archivos.mjs';
import { conBloqueo, conCarpetaUSB, conVolumen, volumen } from './volumen.mjs';

const patronVersion = /^\d{4}-\d{2}-\d{2}T\d{6}-\d{3}Z-[a-f0-9]{12}$/u;
const manifiesto = 'manifiesto.json';

function validarNombre(nombre) {
  if (typeof nombre !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(nombre)) {
    throw new Error('Usá un nombre de 1 a 63 caracteres con minúsculas, números o guiones.');
  }
}

function idVersion(fecha) {
  return `${fecha.replaceAll(':', '').replace('.', '-')}-${randomBytes(6).toString('hex')}`;
}

async function guardarJSON(ruta, datos, { exclusiva = false } = {}) {
  const temporal = `${ruta}.${randomBytes(8).toString('hex')}.tmp`;
  const archivo = await open(temporal, 'wx', 0o600);
  try {
    try {
      await archivo.writeFile(`${JSON.stringify(datos, null, 2)}\n`);
      await archivo.sync();
    } finally {
      await archivo.close();
    }
    // El estado es local. link publica un registro nuevo sin reemplazar otro.
    if (exclusiva) await link(temporal, ruta);
    else await rename(temporal, ruta);
  } finally {
    await rm(temporal, { force: true });
  }
}

function estadoPorDefecto() {
  const xdg = process.env.XDG_STATE_HOME;
  return join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state'), 'relevo');
}

function leerJSON(ruta) {
  return readFile(ruta, 'utf8').then(JSON.parse);
}

function conApp(carpeta, operacion) {
  return conDirectorio(carpeta, async base => {
    if (await readlink(base) !== carpeta) throw new Error('La ruta registrada de la app cambió.');
    return operacion(base);
  });
}

async function leerManifiesto(base, nombre, version) {
  const datos = await conArchivoDeclarado(base, manifiesto, async archivo =>
    JSON.parse(await archivo.readFile('utf8')));
  if (datos?.formato !== 1 || datos.app !== nombre || datos.version !== version ||
      !Array.isArray(datos.archivos) || datos.archivos.some(entrada =>
        !entrada || typeof entrada.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(entrada.sha256) ||
        !Number.isInteger(entrada.modo) || entrada.modo < 0 || entrada.modo > 0o777)) {
    throw new Error('El manifiesto de la versión es inválido.');
  }
  validarIncluidos(datos.archivos.map(entrada => entrada.ruta));
  return datos;
}

export function crearRelevo({ estado = estadoPorDefecto(), destino = volumen } = {}) {
  const apps = join(estado, 'apps');
  const rutaApp = nombre => join(apps, `${nombre}.json`);
  const rutaIntentos = nombre => join(estado, 'intentos', nombre);

  async function leerApp(nombre) {
    validarNombre(nombre);
    try {
      const app = await leerJSON(rutaApp(nombre));
      if (app?.nombre !== nombre || typeof app.carpeta !== 'string' || !isAbsolute(app.carpeta)) {
        throw new Error('El registro local de la app es inválido.');
      }
      return { ...app, incluidos: validarIncluidos(app.incluidos) };
    } catch (error) {
      if (error.code === 'ENOENT') throw new Error(`La app ${nombre} no está registrada.`);
      throw error;
    }
  }

  function conRepositorio(usb, escritura, operacion) {
    return conCarpetaUSB(join(usb.base, 'relevo'), usb.id, escritura, operacion);
  }

  async function respaldar(app, version, inicio) {
    return conVolumen(destino, true, usb => conRepositorio(usb, true, repo =>
      conBloqueo(repo, () => conCarpetaUSB(join(repo, app.nombre), usb.id, true, async base => {
        const temporal = await mkdtemp(join(base, '.pendiente-'));
        try {
          const archivos = await conApp(app.carpeta, async origen => {
            const entradas = [];
            for (const ruta of app.incluidos) {
              entradas.push(await copiar(origen, ruta, join(temporal, 'archivos', ruta)));
            }
            return entradas;
          });
          await guardarJSON(join(temporal, manifiesto), {
            formato: 1, app: app.nombre, version, inicio, archivos,
          });
          await usb.verificar();
          await rename(temporal, join(base, version));
        } catch (error) {
          try {
            await rm(temporal, { recursive: true, force: true });
          } catch (limpieza) {
            throw new Error(`${error.message} También falló la limpieza de ${basename(temporal)}: ${limpieza.message}`, {
              cause: error,
            });
          }
          throw error;
        }
      })),
    ));
  }

  return {
    async registrar(nombre, carpeta, rutas) {
      validarNombre(nombre);
      const incluidos = validarIncluidos(rutas);
      const origen = await realpath(carpeta);
      await conApp(origen, async base => {
        for (const ruta of incluidos) await conArchivoDeclarado(base, ruta, () => {});
      });
      await mkdir(apps, { recursive: true, mode: 0o700 });
      try {
        await guardarJSON(rutaApp(nombre), { nombre, carpeta: origen, incluidos }, { exclusiva: true });
      } catch (error) {
        if (error.code === 'EEXIST') throw new Error(`La app ${nombre} ya está registrada.`);
        throw error;
      }
    },

    async respaldo(nombre) {
      const app = await leerApp(nombre);
      const inicio = new Date().toISOString();
      const version = idVersion(inicio);
      const directorio = rutaIntentos(nombre);
      await mkdir(directorio, { recursive: true, mode: 0o700 });
      const ruta = join(directorio, `${version}.json`);
      const intento = { inicio, fin: null, resultado: 'iniciado', version: null, error: null };
      await guardarJSON(ruta, intento, { exclusiva: true });
      try {
        await respaldar(app, version, inicio);
        intento.resultado = 'correcto';
        intento.version = version;
      } catch (error) {
        intento.error = error.message;
        intento.resultado = 'fallo';
      }
      intento.fin = new Date().toISOString();
      await guardarJSON(ruta, intento);
      if (intento.error) throw new Error(intento.error);
      return version;
    },

    async estado(nombre) {
      await leerApp(nombre);
      const directorio = rutaIntentos(nombre);
      const entradas = await readdir(directorio).catch(error => {
        if (error.code === 'ENOENT') return [];
        throw error;
      });
      const ultimo = entradas.filter(archivo => archivo.endsWith('.json') &&
        patronVersion.test(archivo.slice(0, -5))).sort().at(-1);
      if (!ultimo) return { inicio: null, fin: null, resultado: 'sin intentos', version: null, error: null };
      return leerJSON(join(directorio, ultimo));
    },

    async versiones(nombre) {
      validarNombre(nombre);
      try {
        return await conVolumen(destino, false, usb => conRepositorio(usb, false, repo =>
          conCarpetaUSB(join(repo, nombre), usb.id, false, async base => {
            const entradas = await readdir(base, { withFileTypes: true });
            return entradas.filter(entrada => entrada.isDirectory() &&
              patronVersion.test(entrada.name)).map(entrada => entrada.name).sort();
          }),
        ));
      } catch (error) {
        if (error.code === 'ENOENT') return [];
        throw error;
      }
    },

    async restaurar(nombre, version, destinoLocal) {
      validarNombre(nombre);
      if (!patronVersion.test(version)) throw new Error('El identificador de versión es inválido.');
      const ruta = resolve(destinoLocal);
      const padre = await realpath(dirname(ruta));
      return conVolumen(destino, false, usb => conRepositorio(usb, false, repo =>
        conCarpetaUSB(join(repo, nombre), usb.id, false, app =>
          conCarpetaUSB(join(app, version), usb.id, false, async versionBase => {
            const { archivos } = await leerManifiesto(versionBase, nombre, version);
            return conDirectorio(padre, async (base, directorio) => {
              if ((await directorio.stat()).dev === usb.dispositivo) {
                throw new Error('Elegí un destino de restauración fuera del disco de respaldo.');
              }
              const nueva = join(base, basename(ruta));
              try {
                await mkdir(nueva, { mode: 0o700 });
              } catch (error) {
                if (error.code === 'EEXIST') throw new Error(`El destino ya existe: ${ruta}.`);
                throw error;
              }
              const creada = await lstat(nueva);
              try {
                await conCarpetaUSB(join(versionBase, 'archivos'), usb.id, false, origen =>
                  conDirectorio(nueva, async salida => {
                    for (const entrada of archivos) {
                      await copiar(origen, entrada.ruta, join(salida, entrada.ruta), entrada);
                    }
                  }),
                );
              } catch (error) {
                const actual = await lstat(nueva).catch(fallo => {
                  if (fallo.code !== 'ENOENT') throw fallo;
                });
                if (actual?.ino === creada.ino && actual.dev === creada.dev) {
                  await rm(nueva, { recursive: true, force: true });
                }
                throw error;
              }
              return join(padre, basename(ruta));
            });
          }),
        ),
      ));
    },
  };
}
