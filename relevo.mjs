#!/usr/bin/env node
import { crearRelevo } from './lib/relevo.mjs';

const ayuda = `Relevo · Lumbre Systems

Uso:
  relevo registrar <app> <carpeta> <archivo-relativo> [<archivo-relativo> ...]
  relevo respaldo <app>
  relevo estado <app>
  relevo versiones <app>
  relevo restaurar <app> <versión> <carpeta-nueva>
  relevo --help`;

const [comando, ...args] = process.argv.slice(2);
const relevo = crearRelevo();
const comandos = new Map([
  ['registrar', { min: 3, max: Infinity, ejecutar: async ([nombre, carpeta, ...incluidos]) => {
    await relevo.registrar(nombre, carpeta, incluidos);
    return `App registrada: ${nombre}`;
  } }],
  ['respaldo', { min: 1, max: 1, ejecutar: ([nombre]) => relevo.respaldo(nombre) }],
  ['estado', { min: 1, max: 1, ejecutar: async ([nombre]) =>
    JSON.stringify(await relevo.estado(nombre), null, 2) }],
  ['versiones', { min: 1, max: 1, ejecutar: async ([nombre]) =>
    (await relevo.versiones(nombre)).join('\n') }],
  ['restaurar', { min: 3, max: 3, ejecutar: args => relevo.restaurar(...args) }],
]);

if (!comando || comando === '--help') {
  console.log(ayuda);
} else {
  const entrada = comandos.get(comando);
  if (!entrada || args.length < entrada.min || args.length > entrada.max) {
    console.error(ayuda);
    process.exitCode = 2;
  } else {
    try {
      const salida = await entrada.ejecutar(args);
      if (salida) console.log(salida);
    } catch (error) {
      console.error(`Relevo: ${error.message}`);
      process.exitCode = 1;
    }
  }
}
