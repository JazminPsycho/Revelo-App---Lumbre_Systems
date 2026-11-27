import { readFile } from 'node:fs/promises';

const leerJSON = async archivo => JSON.parse(await readFile(new URL(archivo, import.meta.url), 'utf8'));
const config = await leerJSON('./config/ejemplo.json');
const datos = await leerJSON('./datos/estaciones.json');

console.log(`${config.titulo}: ${datos.estaciones.join(', ')} (${datos.estaciones.length} registros ficticios)`);
