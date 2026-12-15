// Guías de despacho consolidadas por tienda — Corporación El Rosado
// Backend: guarda la API key, consulta Syspro y normaliza las facturas.
import express from 'express';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { montarAuth } from './auth.js';
import { consultarViajes, indexarViajes, claveFactura, resumenViaje } from './viajes.js';
import { crearRegistro } from './impresiones.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

try { process.loadEnvFile(path.join(__dirname, '.env')); } catch { /* sin .env: usar variables del sistema */ }

const API_URL = process.env.SYSPRO_API_URL;
const API_KEY = process.env.SYSPRO_API_KEY;
const PORT = Number(process.env.PORT) || 3000;
// En IIS (HttpPlatformHandler) se usa HOST=127.0.0.1: solo IIS habla con Node. Sin HOST escucha en toda la red (uso local).
const HOST = process.env.HOST || undefined;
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
    claveAcceso: str(r.claveAcceso).replace(/\s/g, ''),
    fechaFactura: fechaFactura(r),
    codTienda,
    tienda: nombreApi || conf?.nombre || '',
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

// Clave de acceso SRI (49 dígitos): ddmmaaaa(8) tipo(2) RUC(13) ambiente(1) serie(6) secuencial(9) código(8) emisión(1) verificador(1)
function digitoMod11(s) {
  let t = 0, f = 2;
  for (let i = s.length - 1; i >= 0; i--) { t += Number(s[i]) * f; f = f === 7 ? 2 : f + 1; }
  const d = 11 - (t % 11);
  return d === 11 ? 0 : d === 10 ? 1 : d;
}
function alertasClave(f) {
  const c = f.claveAcceso;
  if (!c) return f.sinMontos ? [] : ['Sin clave de acceso'];
  if (!/^\d{49}$/.test(c)) return [`Clave de acceso con formato inválido (${c.length} caracteres)`];
  const a = [];
  if (digitoMod11(c.slice(0, 48)) !== Number(c[48])) a.push('Clave de acceso con dígito verificador incorrecto');
  if (c.slice(30, 39) !== f.factura.replace(/\D/g, '').slice(-9).padStart(9, '0')) a.push(`Clave de acceso no corresponde a la factura (secuencial ${c.slice(30, 39)})`);
  return a;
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
    a.push(...alertasClave(f));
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

const impresiones = crearRegistro(path.join(__dirname, 'data'));
await impresiones.cargar();

const sumarDias = (ymd, n) => { const d = new Date(`${ymdIso(ymd)}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10).replace(/-/g, ''); };
const difDias = (a, b) => (Date.parse(ymdIso(b)) - Date.parse(ymdIso(a))) / 864e5;
const empresaId = (e) => (empresasCfg.empresas.find((x) => x.id.toLowerCase() === String(e).trim().toLowerCase())?.id) || String(e).trim();

// Factura que está en un viaje pero no vino en la API de facturas (p. ej. día con error 500):
// se arma con los datos del viaje para que igual salga en la guía (sin montos).
function facturaDesdeViaje(v) {
  const conf = tiendas.get(v.codTienda);
  return {
    empresa: empresaId(v.empresa),
    ordenCompra: v.ordenCompra,
    factura: v.factura.replace(/\D/g, '').padStart(15, '0'),
    claveAcceso: '',
    fechaFactura: null,
    codTienda: v.codTienda,
    tienda: v.tienda || conf?.nombre || '',
    ruta: conf?.ruta || 'SIN RUTA',
    ordenRuta: conf ? conf.orden : 999999,
    bruto: null, descuento: null, neto: null, iva: null, total: null,
    items: null, unidades: null, bultos: null,
    sinMontos: true,
  };
}

// ---------- Viaje vigente de cada factura ----------
// Una factura que no alcanzó en un viaje se reubica en otro (otro día u otro chofer). En CADA consulta se revisan
// también los viajes de los días siguientes al rango (VIAJES_DIAS_REVISION, por defecto 10, sin pasar de hoy)
// para saber cuál es su último viaje, y se valida que los datos del viaje cuadren con los de la factura.
const idViaje = (v) => `${String(v.empresa).toLowerCase()}|${v.numero}`;
const dmyIso = (s) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}` : '');
const hoyYmd = () => { const d = new Date(); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`; };

function ventanaRevision(ff) {
  const dias = Number(process.env.VIAJES_DIAS_REVISION ?? 10);
  if (!(dias > 0)) return null;
  const ini = sumarDias(ff, 1);
  const fin = [sumarDias(ff, Math.min(dias, MAX_DIAS)), hoyYmd()].sort()[0];
  return ini <= fin ? [ini, fin] : null;
}

// Viajes que en la API tienen más de un chofer, placa o fecha con el mismo número
function viajesInconsistentes(filas) {
  const m = new Map();
  for (const v of filas) {
    if (!m.has(idViaje(v))) m.set(idViaje(v), new Set());
    m.get(idViaje(v)).add(`${v.transportista}|${v.placa}|${v.fechaViaje}`);
  }
  return new Set([...m].filter(([, s]) => s.size > 1).map(([k]) => k));
}

// lista: viajes de la factura, el vigente (último) primero
function alertasViaje(f, lista, inconsistentes) {
  if (!lista.length) return [];
  const v = lista[0];
  const a = [];
  if (lista.length > 1) {
    a.push(`Reubicada: sale en el viaje ${v.numero} (${v.transportista}, ${dmyIso(v.fechaViaje)}); antes estuvo en ${lista.slice(1).map((x) => `el viaje ${x.numero} (${x.transportista}, ${dmyIso(x.fechaViaje)})`).join(' y ')}`);
  }
  const dig = (s) => String(s || '').replace(/\D/g, '');
  if (dig(v.ordenCompra) && dig(f.ordenCompra) && dig(v.ordenCompra) !== dig(f.ordenCompra)) a.push(`La OC del viaje (${v.ordenCompra}) no coincide con la de la factura`);
  if (v.codTienda && f.codTienda && v.codTienda !== f.codTienda) a.push(`La tienda del viaje (${v.codTienda}) no coincide con la de la factura (${f.codTienda})`);
  if (v.fechaViaje && f.fechaFactura && v.fechaViaje < f.fechaFactura) a.push(`El viaje (${dmyIso(v.fechaViaje)}) es anterior a la factura (${dmyIso(f.fechaFactura)})`);
  if (inconsistentes.has(idViaje(v))) a.push(`El viaje ${v.numero} tiene más de un chofer, placa o fecha en la API de viajes`);
  return a;
}

// Nombre de cliente más frecuente en la respuesta de la API de viajes
function clienteDeViajes(viajes) {
  const c = new Map();
  for (const v of viajes?.ok ? viajes.filas : []) if (v.cliente) c.set(v.cliente, (c.get(v.cliente) || 0) + 1);
  return [...c].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '100kb' }));
montarAuth(app); // login: todo lo que sigue requiere sesión
app.use(express.static(path.join(__dirname, 'public')));
app.use('/vendor', express.static(path.join(__dirname, 'node_modules', 'jsbarcode', 'dist')));

app.get('/api/config', (_req, res) => {
  res.json({
    rutas: rutasCfg.rutas,
    empresas: empresasCfg.empresas,
    barcodeFormat: BARCODE_FORMAT,
    maxDias: MAX_DIAS,
  });
});

// modo 'factura': rango = fecha de emisión de la factura.
// modo 'viaje'  : rango = fecha del viaje; se traen las facturas de esos viajes aunque se hayan emitido antes.
app.post('/api/facturas', async (req, res) => {
  const b = req.body || {};
  const modo = b.modo === 'viaje' ? 'viaje' : 'factura';
  const fi = toApiDate(b.fechaInicio);
  const ff = toApiDate(b.fechaFin);

  if (!fi || !ff) return res.status(400).json({ error: 'Indique un rango de fechas válido.' });
  if (fi > ff) return res.status(400).json({ error: 'La fecha inicial es mayor que la final.' });
  if (difDias(fi, ff) > MAX_DIAS) return res.status(400).json({ error: `El rango máximo es de ${MAX_DIAS} días.` });

  // 1) Viajes: se consultan con EXACTAMENTE las fechas elegidas (igual que en Postman).
  //    No se agregan márgenes ni se filtra por cuenta propia: se usa lo que devuelve la API.
  let ventanaFact = [fi, ff];
  let viajes;
  if (modo === 'viaje') {
    viajes = await consultarViajes(ymdIso(fi), ymdIso(ff));
    if (!viajes.ok) return res.status(502).json({ error: viajes.error });
    const conFactura = viajes.filas.filter((v) => v.clave);
    if (!conFactura.length) {
      return res.json({
        modo, rango: { fechaInicio: fi, fechaFin: ff }, ventanaFacturas: null, consultado: new Date().toISOString(),
        diasConError: [], viajesError: null, camposDisponibles: {}, facturas: [],
        viajesSinFacturar: viajes.filas.length,
      });
    }
    // Para traer los montos: facturas desde el pedido más antiguo hasta el último viaje que devolvió la API
    let ini = conFactura.reduce((m, v) => (v.fechaPedido && v.fechaPedido < m ? v.fechaPedido : m), ymdIso(fi)).replace(/-/g, '');
    const fin = conFactura.reduce((m, v) => (v.fechaViaje > m ? v.fechaViaje : m), ymdIso(ff)).replace(/-/g, '');
    if (difDias(ini, fin) > MAX_DIAS) ini = sumarDias(fin, -MAX_DIAS);
    ventanaFact = [ini, fin];
  }

  // 2) Facturas DÍA POR DÍA (la fecha consultada es la fecha de emisión; un día con error no tumba los demás)
  //    y, en paralelo, los viajes de los días siguientes al rango para saber el último viaje de cada factura.
  const rev = ventanaRevision(ff);
  const [resultados, viajesFact, revision] = await Promise.all([
    mapLimit(diasEntre(...ventanaFact), 4, async (dia) => ({ dia, ...(await consultarSyspro(dia)) })),
    modo === 'factura' ? consultarViajes(ymdIso(fi), ymdIso(ff)) : null,
    rev ? consultarViajes(ymdIso(rev[0]), ymdIso(rev[1])) : null,
  ]);
  if (viajesFact) viajes = viajesFact;

  if (resultados.some((r) => r.status === 401)) {
    return res.status(502).json({ error: 'Syspro rechazó la API key (401). Revise SYSPRO_API_KEY en .env.' });
  }
  const errores = resultados.filter((r) => !r.ok);
  if (errores.length === resultados.length && modo === 'factura') {
    const e = errores[0];
    return res.status(502).json({ error: e.conexion ? 'No se pudo conectar con el servidor de Syspro. ¿Está conectado a la VPN?' : `Syspro respondió con error ${e.status}${e.detalle ? `: ${e.detalle}` : ''}` });
  }

  let facturas = resultados.filter((r) => r.ok).flatMap((r) =>
    r.data.map((x) => { const f = normalizar(x); if (!f.fechaFactura) f.fechaFactura = ymdIso(r.dia); return f; }));

  // 3) Cruce con viajes. El viaje vigente de una factura es el ÚLTIMO en que aparece (fecha de viaje y número),
  //    contando también los viajes posteriores al rango (revisión).
  const filasRango = viajes?.ok ? viajes.filas : [];
  const filasTodas = [...filasRango, ...(revision?.ok ? revision.filas : [])];
  const enRango = new Set(filasRango.map(idViaje));
  const idx = indexarViajes(filasTodas);
  const inconsistentes = viajesInconsistentes(filasTodas);
  const listas = new Map(); // factura -> viajes (el vigente primero)
  for (const f of facturas) {
    f.clave = claveFactura(f.empresa, f.factura);
    listas.set(f, idx.get(f.clave) || []);
  }
  const reubicadas = [];
  if (modo === 'viaje') {
    // Solo las facturas que estuvieron en algún viaje de las fechas elegidas
    facturas = facturas.filter((f) => listas.get(f).some((v) => enRango.has(idViaje(v))));
    // Facturas del viaje que la API de facturas no devolvió: se agregan con los datos del viaje
    const ya = new Set(facturas.map((f) => f.clave));
    for (const [clave, lista] of idx) {
      if (ya.has(clave) || !lista.some((v) => enRango.has(idViaje(v)))) continue;
      const f = facturaDesdeViaje(lista[0]);
      f.clave = clave;
      listas.set(f, lista);
      facturas.push(f);
      ya.add(clave);
    }
    // Las que después pasaron a un viaje posterior (fuera de las fechas elegidas) ya no van en estas guías:
    // se informan aparte y salen en la guía de su viaje nuevo.
    facturas = facturas.filter((f) => {
      const lista = listas.get(f);
      if (enRango.has(idViaje(lista[0]))) return true;
      reubicadas.push({
        empresa: f.empresa, factura: f.factura, ordenCompra: f.ordenCompra, codTienda: f.codTienda, tienda: f.tienda,
        de: resumenViaje(lista.find((v) => enRango.has(idViaje(v)))), a: resumenViaje(lista[0]),
      });
      return false;
    });
  }
  for (const f of facturas) f.viajes = listas.get(f).map(resumenViaje);

  // 4) Impresiones previas (solo aviso)
  for (const f of facturas) f.impresiones = impresiones.de(f.clave).map(({ id, fecha, usuario, guia }) => ({ id, fecha, usuario, guia }));

  validar(facturas);
  for (const f of facturas) {
    f.alertas.push(...alertasViaje(f, listas.get(f), inconsistentes));
    if (f.sinMontos) f.alertas.unshift('Sin montos: la API de facturas no la devolvió (datos tomados del viaje)');
  }

  res.json({
    modo,
    rango: { fechaInicio: fi, fechaFin: ff },
    ventanaFacturas: { fechaInicio: ventanaFact[0], fechaFin: ventanaFact[1] },
    consultado: new Date().toISOString(),
    diasConError: errores.map((e) => ({ fecha: ymdIso(e.dia), status: e.status, detalle: e.detalle })),
    viajesError: viajes && !viajes.ok ? viajes.error : null,
    // Revisión de viajes posteriores al rango (para saber el último viaje de cada factura)
    revision: rev ? { fechaInicio: rev[0], fechaFin: rev[1], error: revision.ok ? null : revision.error } : null,
    reubicadas,
    // Nombre del cliente tal como lo entrega la API de viajes (no se fija en el código)
    cliente: clienteDeViajes(viajes),
    camposDisponibles: {
      fechaFactura: facturas.some((f) => f.fechaFactura),
      items: facturas.some((f) => f.items != null),
      unidades: facturas.some((f) => f.unidades != null),
      bultos: facturas.some((f) => f.bultos != null),
    },
    facturas,
  });
});

// Registrar que unas guías se imprimieron (solo para el aviso de "ya impreso")
app.post('/api/impresiones', async (req, res) => {
  const items = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!items || !items.length || items.length > 3000) return res.status(400).json({ error: 'Lista de facturas inválida.' });
  const limpios = [];
  for (const it of items) {
    const clave = claveFactura(String(it?.empresa || '').slice(0, 30), String(it?.factura || '').slice(0, 30));
    if (clave) limpios.push({ clave, guia: String(it?.guia || '').slice(0, 40) });
  }
  if (!limpios.length) return res.status(400).json({ error: 'Lista de facturas inválida.' });
  const r = await impresiones.registrar(limpios, req.sesion.usuario);
  console.log(`[impresion] ${req.sesion.usuario} imprimió ${limpios.length} factura(s)`);
  res.json({ ...r, usuario: req.sesion.usuario });
});

// Deshacer el último registro (si la impresión se canceló o falló)
app.post('/api/impresiones/deshacer', async (req, res) => {
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x) => typeof x === 'string' && /^[a-f0-9]{16}$/.test(x)).slice(0, 3000) : [];
  if (!ids.length) return res.status(400).json({ error: 'Nada que deshacer.' });
  res.json({ quitadas: await impresiones.deshacer(ids) });
});

app.listen(PORT, HOST, () => {
  console.log(`Guías de despacho El Rosado listo en http://localhost:${PORT}`);
});
