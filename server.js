// Guías de despacho consolidadas por tienda — Corporación El Rosado
// Backend: guarda la API key, consulta Syspro y normaliza las facturas.
import express from 'express';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { montarAuth } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sin .env: usar variables del sistema */ }

const API_URL = process.env.SYSPRO_API_URL;
const API_KEY = process.env.SYSPRO_API_KEY;
const PORT = Number(process.env.PORT) || 3000;
const BARCODE_FORMAT = (process.env.BARCODE_FORMAT || 'CODE128').toUpperCase();
const MAX_DIAS = 62;

if (!API_URL || !API_KEY) {
  console.error('Falta SYSPRO_API_URL o SYSPRO_API_KEY. Copie .env.example a .env y complételo.');
  process.exit(1);
}

const readJson = async (f) => JSON.parse(await readFile(path.join(__dirname, 'config', f), 'utf8'));
const rutasCfg = await readJson('rutas.json');
const empresasCfg = await readJson('empresas.json');

// Índice código de tienda -> { ruta, nombre, orden }
const tiendas = new Map();
rutasCfg.rutas.forEach((r, ri) => r.tiendas.forEach((t, ti) => {
  tiendas.set(String(t.codigo), { ruta: r.ruta, nombre: t.nombre, orden: ri * 1000 + ti });
}));

const str = (v) => (v == null ? '' : String(v).trim());
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const optNum = (...vals) => { for (const v of vals) if (v != null && v !== '' && Number.isFinite(Number(v))) return Number(v); return null; };

// Acepta 'YYYY-MM-DD' o 'YYYYMMDD' y devuelve 'YYYYMMDD' (o null si es inválida)
function toApiDate(v) {
  const s = str(v).replace(/-/g, '');
  if (!/^\d{8}$/.test(s)) return null;
  const d = new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : s;
}

// Fecha de factura: la API actual no la envía; se toma el primer campo que exista.
function fechaFactura(r) {
  const v = r.fechaFactura ?? r.fechaEmision ?? r.fecha ?? r.invoiceDate ?? null;
  if (!v) return null;
  const s = str(v);
  if (/^\d{8}$/.test(s)) return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
  const m = s.match(/^(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : s;
}

function normalizar(r) {
  const codTienda = str(r.codTienda) || str(r.tienda).split('-')[0].trim();
  const conf = tiendas.get(codTienda);
  const nombreApi = str(r.tienda).replace(/^\s*\d+\s*-\s*/, '');
  return {
    empresa: str(r.empresa),
    ordenCompra: str(r.ordenCompra),
    factura: str(r.factura),
    fechaFactura: fechaFactura(r),
    codTienda,
    tienda: conf?.nombre || nombreApi,
    ruta: conf?.ruta || 'SIN RUTA',
    ordenRuta: conf ? conf.orden : 999999,
    bruto: num(r.bruto),
    descuento: num(r.descuento),
    neto: num(r.neto),
    iva: num(r.iva),
    total: num(r.total),
    // Campos opcionales: se muestran en la guía cuando la API los envíe.
    items: optNum(r.items, r.cantidadItems, r.lineas),
    unidades: optNum(r.unidades, r.cantidad, r.cantidadUnidades),
    bultos: optNum(r.bultos),
  };
}

// Reglas de cruce factura <-> orden de compra
function validar(facturas) {
  const porOC = new Map();
  for (const f of facturas) {
    if (!f.ordenCompra) continue;
    if (!porOC.has(f.ordenCompra)) porOC.set(f.ordenCompra, []);
    porOC.get(f.ordenCompra).push(f);
  }
  for (const f of facturas) {
    const a = [];
    if (!f.ordenCompra) a.push('Factura sin orden de compra');
    else {
      if (!/^\d+$/.test(f.ordenCompra)) a.push('OC con caracteres no numéricos');
      const mismas = porOC.get(f.ordenCompra);
      if (mismas.length > 1) a.push(`OC repetida en ${mismas.length} facturas`);
      if (mismas.some((o) => o.codTienda !== f.codTienda)) a.push('OC usada en otra tienda');
    }
    if (f.ruta === 'SIN RUTA') a.push('Tienda no está en ninguna ruta');
    f.alertas = a;
  }
  return facturas;
}

const ymdIso = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

// Lista de días 'YYYYMMDD' entre dos fechas (inclusive)
function diasEntre(fi, ff) {
  const out = [];
  const d = new Date(`${ymdIso(fi)}T00:00:00Z`);
  const fin = new Date(`${ymdIso(ff)}T00:00:00Z`);
  for (; d <= fin; d.setUTCDate(d.getUTCDate() + 1)) out.push(d.toISOString().slice(0, 10).replace(/-/g, ''));
  return out;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

// Una consulta a Syspro para un día. Nunca lanza excepción.
async function consultarSyspro(dia) {
  let resp;
  try {
    resp = await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: API_KEY, ordenCompra: '', factura: '', tienda: '', fechaInicio: dia, fechaFin: dia }),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    console.error(`[${dia}] Error de conexión con Syspro:`, e.message);
    return { ok: false, conexion: true, status: 0, detalle: 'Sin conexión con Syspro' };
  }
  let body = null;
  try { body = await resp.json(); } catch { /* respuesta no JSON */ }
  if (!resp.ok) {
    const detalle = body?.detail || body?.mensaje || body?.title || '';
    console.error(`[${dia}] Syspro ${resp.status}: ${detalle}`);
    return { ok: false, status: resp.status, detalle };
  }
  if (!Array.isArray(body)) return { ok: false, status: resp.status, detalle: 'Formato de respuesta inesperado' };
  return { ok: true, status: resp.status, data: body };
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
montarAuth(app); // login: todo lo que sigue requiere sesión
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor', express.static(path.join(__dirname, 'node_modules', 'jsbarcode', 'dist')));

app.get('/api/config', (_req, res) => {
  res.json({
    cliente: rutasCfg.cliente,
    rutas: rutasCfg.rutas,
    empresas: empresasCfg.empresas,
    barcodeFormat: BARCODE_FORMAT,
    maxDias: MAX_DIAS,
  });
});

app.post('/api/facturas', async (req, res) => {
  const b = req.body || {};
  const fi = toApiDate(b.fechaInicio);
  const ff = toApiDate(b.fechaFin);

  if (!fi || !ff) return res.status(400).json({ error: 'Indique un rango de fechas válido.' });
  if (fi > ff) return res.status(400).json({ error: 'La fecha inicial es mayor que la final.' });
  const dias = (Date.parse(`${ff.slice(0, 4)}-${ff.slice(4, 6)}-${ff.slice(6)}`) - Date.parse(`${fi.slice(0, 4)}-${fi.slice(4, 6)}-${fi.slice(6)}`)) / 864e5;
  if (dias > MAX_DIAS) return res.status(400).json({ error: `El rango máximo es de ${MAX_DIAS} días.` });

  // Se consulta DÍA POR DÍA:
  //  - la fecha consultada es la fecha de emisión de la factura (la API no la envía);
  //  - si la API falla en un día (p. ej. error 500 de SQL), los demás días igual se muestran.
  const resultados = await mapLimit(diasEntre(fi, ff), 4, async (dia) => ({ dia, ...(await consultarSyspro(dia)) }));

  if (resultados.some((r) => r.status === 401)) {
    return res.status(502).json({ error: 'Syspro rechazó la API key (401). Revise SYSPRO_API_KEY en .env.' });
  }
  const errores = resultados.filter((r) => !r.ok);
  if (errores.length === resultados.length) {
    const e = errores[0];
    return res.status(502).json({ error: e.conexion ? 'No se pudo conectar con el servidor de Syspro. ¿Está conectado a la VPN?' : `Syspro respondió con error ${e.status}${e.detalle ? `: ${e.detalle}` : ''}` });
  }

  const facturas = validar(resultados.filter((r) => r.ok).flatMap((r) =>
    r.data.map((x) => { const f = normalizar(x); if (!f.fechaFactura) f.fechaFactura = ymdIso(r.dia); return f; })));
  res.json({
    rango: { fechaInicio: fi, fechaFin: ff },
    consultado: new Date().toISOString(),
    diasConError: errores.map((e) => ({ fecha: ymdIso(e.dia), status: e.status, detalle: e.detalle })),
    camposDisponibles: {
      fechaFactura: facturas.some((f) => f.fechaFactura),
      items: facturas.some((f) => f.items != null),
      unidades: facturas.some((f) => f.unidades != null),
      bultos: facturas.some((f) => f.bultos != null),
    },
    facturas,
  });
});

app.listen(PORT, () => {
  console.log(`Guías de despacho El Rosado listo en http://localhost:${PORT}`);
});
