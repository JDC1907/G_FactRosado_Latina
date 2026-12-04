// Registro de impresiones: qué facturas ya salieron impresas en una guía, cuándo y quién.
// Es solo un AVISO: nunca impide reimprimir (la hoja se puede dañar o perder).
//
// Archivo: data/impresiones.json  ->  { "<empresa>|<nº factura>": [ { id, fecha, usuario, guia } ] }
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import crypto from 'node:crypto';
import path from 'node:path';

const MAX_POR_FACTURA = 30;

export function crearRegistro(dir) {
  const archivo = path.join(dir, 'impresiones.json');
  let datos = {};
  let cola = Promise.resolve(); // escrituras en orden, una a la vez

  const cargar = async () => {
    try { datos = JSON.parse(await readFile(archivo, 'utf8')); } catch (e) {
      if (e.code !== 'ENOENT') console.error('[impresiones] no se pudo leer el archivo:', e.message);
      datos = {};
    }
  };
  const guardar = () => {
    cola = cola.then(async () => {
      await mkdir(dir, { recursive: true });
      const tmp = `${archivo}.tmp`;
      await writeFile(tmp, JSON.stringify(datos));
      await rename(tmp, archivo); // escritura atómica: nunca queda un archivo a medias
    }).catch((e) => console.error('[impresiones] no se pudo guardar:', e.message));
    return cola;
  };

  return {
    cargar,
    de: (clave) => (clave && datos[clave]) || [],

    // items: [{ clave, guia }]  ->  devuelve los ids creados (para "deshacer")
    async registrar(items, usuario) {
      const fecha = new Date().toISOString();
      const ids = [];
      for (const { clave, guia } of items) {
        const id = crypto.randomBytes(8).toString('hex');
        const lista = datos[clave] || (datos[clave] = []);
        lista.push({ id, fecha, usuario, guia });
        if (lista.length > MAX_POR_FACTURA) lista.splice(0, lista.length - MAX_POR_FACTURA);
        ids.push(id);
      }
      await guardar();
      return { ids, fecha };
    },

    async deshacer(ids) {
      const quitar = new Set(ids);
      let n = 0;
      for (const [clave, lista] of Object.entries(datos)) {
        const resto = lista.filter((x) => !quitar.has(x.id));
        n += lista.length - resto.length;
        if (resto.length) datos[clave] = resto; else delete datos[clave];
      }
      if (n) await guardar();
      return n;
    },
  };
}
