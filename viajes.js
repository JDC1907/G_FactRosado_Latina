// Viajes (chofer / placa) desde Syspro.
//
//   POST {SYSPRO_VIAJES_URL}  {"apiKey": "...", "fechaInicio": "YYYY-MM-DD", "fechaFin": "YYYY-MM-DD"}
//   -> [ { pedido, numero (nº de viaje), factura ("0765973"), cliente, customerPoNumber (OC),
//          fechaPedido, fechaViaje, fechaDespacho, transportista, placa, direccionPedido, empresa, ... } ]
//
// La API ya devuelve solo el cliente que corresponde (El Rosado, código 280): aquí no se filtra nada por cliente.
// Cruce con la API de facturas: empresa + número de factura sin ceros a la izquierda
// ("0765973" == "000000000765973").

const str = (v) => (v == null ? '' : String(v).trim());
const soloFecha = (v) => (str(v).match(/^\d{4}-\d{2}-\d{2}/) || [''])[0];

export const viajesUrl = () => process.env.SYSPRO_VIAJES_URL
  || String(process.env.SYSPRO_API_URL || '').replace(/\/facturas\/?$/i, '/viajes');

// Clave común factura <-> viaje <-> impresiones
export function claveFactura(empresa, factura) {
  const n = str(factura).replace(/\D/g, '');
  if (!n || !/[1-9]/.test(n)) return null;
  return `${str(empresa).toLowerCase()}|${BigInt(n).toString()}`;
}

// Devuelve { ok, filas } con todas las filas que entrega la API, o { ok:false, error }.
export async function consultarViajes(fechaInicioIso, fechaFinIso) {
  const url = viajesUrl();
  if (!url) return { ok: false, error: 'SYSPRO_VIAJES_URL no configurada' };
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ apiKey: process.env.SYSPRO_API_KEY, fechaInicio: fechaInicioIso, fechaFin: fechaFinIso }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!r.ok) return { ok: false, error: `API de viajes respondió ${r.status}` };
    const data = await r.json();
    if (!Array.isArray(data)) return { ok: false, error: 'Formato inesperado en la API de viajes' };
    return { ok: true, filas: data.map(normalizarViaje) };
  } catch (e) {
    console.error('[viajes] sin conexión:', e.message);
    return { ok: false, error: 'No se pudo conectar con la API de viajes' };
  }
}

function normalizarViaje(r) {
  const dir = str(r.direccionPedido);
  return {
    numero: str(r.numero),
    cliente: str(r.cliente),
    codCliente: str(r.codCliente),
    transportista: str(r.transportista).replace(/\s+/g, ' '),
    placa: str(r.placa).toUpperCase(),
    fechaViaje: soloFecha(r.fechaViaje),
    fechaDespacho: soloFecha(r.fechaDespacho),
    fechaPedido: soloFecha(r.fechaPedido),
    pedido: str(r.pedido),
    empresa: str(r.empresa),
    factura: str(r.factura),
    ordenCompra: str(r.customerPoNumber),
    codTienda: (dir.match(/^\s*(\d+)\s*-/) || [])[1] || '',
    tienda: dir.replace(/^\s*\d+\s*-\s*/, ''),
    clave: claveFactura(r.empresa, r.factura),
  };
}

// Índice clave de factura -> lista de viajes (el más reciente primero).
// Una factura puede salir en 2 viajes (reasignada a otro chofer).
export function indexarViajes(filas) {
  const idx = new Map();
  for (const v of filas) {
    if (!v.clave) continue;
    if (!idx.has(v.clave)) idx.set(v.clave, []);
    const lista = idx.get(v.clave);
    if (!lista.some((x) => x.numero === v.numero)) lista.push(v);
  }
  for (const lista of idx.values()) {
    lista.sort((a, b) => b.fechaViaje.localeCompare(a.fechaViaje) || Number(b.numero) - Number(a.numero));
  }
  return idx;
}

// Datos del viaje que viajan con cada factura (sin repetir factura/OC)
export const resumenViaje = (v) => ({
  numero: v.numero, transportista: v.transportista, placa: v.placa,
  fechaViaje: v.fechaViaje, fechaDespacho: v.fechaDespacho,
});
