'use strict';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' });
const fmt = (n) => money.format(n || 0);
const fmtN = (n) => (n == null ? '—' : money.format(n)); // montos que pueden faltar
const isoHoy = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };
const dmy = (iso) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : (iso || ''));
const dm = (iso) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
const fechaHora = (iso) => { const d = new Date(iso); return `${dmy(d.toLocaleDateString('en-CA'))} ${d.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false })}`; };
const choferKey = (v) => `${v.transportista}|${v.placa}`;

const st = {
  config: null,
  empresas: new Map(),
  data: null,        // respuesta de /api/facturas
  grupos: [],        // guías visibles
  sel: new Set(),    // claves de guías seleccionadas
  abiertos: new Set(),
  preview: [],       // guías en la vista de impresión
};

// ---------- Inicio ----------
init();

async function init() {
  $('#fi').value = isoHoy();
  $('#ff').value = isoHoy();
  try {
    const me = await api('/api/me');
    st.usuario = me;
    $('#usrNombre').textContent = `${me.nombre} (${me.usuario})`;
    st.config = await api('/api/config');
  } catch {
    setEstado('No se pudo cargar la configuración.', true);
    return;
  }
  st.config.empresas.forEach((e) => {
    st.empresas.set(e.id.toLowerCase(), e);
    $('#fEmpresa').insertAdjacentHTML('beforeend', `<option value="${esc(e.id)}">${esc(e.nombre)}</option>`);
  });
  [...st.config.rutas.map((r) => r.ruta), 'SIN RUTA'].forEach((r) =>
    $('#fRuta').insertAdjacentHTML('beforeend', `<option value="${esc(r)}">${esc(r)}</option>`));

  document.querySelectorAll('[data-rango]').forEach((b) => b.addEventListener('click', () => {
    const r = b.dataset.rango;
    if (r === 'hoy') { $('#fi').value = isoHoy(); $('#ff').value = isoHoy(); }
    if (r === 'ayer') { $('#fi').value = isoHoy(-1); $('#ff').value = isoHoy(-1); }
    if (r === '7') { $('#fi').value = isoHoy(-6); $('#ff').value = isoHoy(); }
  }));
  $('#fModo').addEventListener('change', () => {
    $('#lblDesde').textContent = $('#fModo').value === 'viaje' ? 'Viajes desde' : 'Facturas desde';
  });
  $('#btnConsultar').addEventListener('click', consultar);
  $('#btnSalir').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); location.replace('/login.html'); });
  ['#fEmpresa', '#fRuta', '#optSeparar', '#fViaje', '#fImpresion', '#fAgrupar'].forEach((s) => $(s).addEventListener('change', () => { st.sel.clear(); render(); }));
  $('#fChofer').addEventListener('change', () => { st.sel.clear(); poblarViajes(); render(); });
  $('#fTexto').addEventListener('input', debounce(render, 200));
  $('#selTodo').addEventListener('change', (e) => {
    st.grupos.forEach((g) => (e.target.checked ? st.sel.add(g.key) : st.sel.delete(g.key)));
    render();
  });
  $('#btnImprimir').addEventListener('click', () => abrirPreview(st.grupos.filter((g) => st.sel.has(g.key))));
  $('#btnCsv').addEventListener('click', exportarCsv);
  $('#btnVolver').addEventListener('click', cerrarPreview);
  $('#btnPrint').addEventListener('click', imprimir);
  $('#lista').addEventListener('click', onListaClick);
  $('#lista').addEventListener('change', onListaChange);
}

// fetch que manda al login si la sesión expiró
async function api(url, opts) {
  const r = await fetch(url, opts);
  if (r.status === 401) { location.replace('/login.html'); throw new Error('Sesión expirada'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Error ${r.status}`);
  return j;
}
const postJson = (url, body) => api(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function setEstado(msg, error = false) { const e = $('#estado'); e.textContent = msg; e.classList.toggle('error', error); }
function empresaDe(id) { return st.empresas.get(String(id).toLowerCase()) || { id, prefijo: String(id).slice(0, 3).toUpperCase(), nombre: String(id).toUpperCase(), logo: '' }; }

let toastTimer;
function toast(html, ms = 7000) {
  const t = $('#toast');
  t.innerHTML = html;
  t.hidden = false;
  t.classList.remove('sale');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.classList.add('sale'); setTimeout(() => (t.hidden = true), 300); }, ms);
}

// ---------- Consulta ----------
async function consultar() {
  const fi = $('#fi').value, ff = $('#ff').value;
  const modo = $('#fModo').value;
  if (!fi || !ff) return setEstado('Seleccione el rango de fechas.', true);
  const btn = $('#btnConsultar');
  btn.disabled = true;
  setEstado(modo === 'viaje' ? 'Consultando viajes y facturas en Syspro…' : 'Consultando facturas en Syspro…');
  try {
    const j = await postJson('/api/facturas', { modo, fechaInicio: fi, fechaFin: ff });
    st.data = j;
    // Si el servidor no envía el campo claveAcceso, sigue corriendo una versión anterior de server.js
    st.servidorSinClave = j.facturas.length > 0 && j.facturas.every((f) => f.claveAcceso === undefined);
    for (const f of j.facturas) f.claveAcceso ??= '';
    st.sel.clear();
    st.abiertos.clear();
    $('#fAgrupar').value = modo === 'viaje' ? 'viaje' : 'ruta';
    poblarChoferes();
    poblarViajes();
    const n = j.facturas.length;
    const errs = (j.diasConError || []).length;
    const nViajes = new Set(j.facturas.flatMap((f) => f.viajes.map((v) => v.numero))).size;
    const que = modo === 'viaje' ? `viajes del ${dmy(fi)}${fi !== ff ? ` al ${dmy(ff)}` : ''}` : `facturas del ${dmy(fi)}${fi !== ff ? ` al ${dmy(ff)}` : ''}`;
    setEstado(n
      ? `${n} facturas · ${nViajes} viaje(s) · ${new Date(j.consultado).toLocaleTimeString('es-EC')}${errs ? ` · ⚠ ${errs} día(s) con error en la API` : ''}`
      : `No hay ${que} para El Rosado${j.viajesSinFacturar ? ` (hay ${j.viajesSinFacturar} entrega(s) en viaje todavía sin factura)` : ''}.`, !n);
    if (st.servidorSinClave) setEstado('⚠ El servidor no envía la clave de acceso: está corriendo una versión anterior. Reinicie el servidor (en IIS: deploy\\actualizar.ps1).', true);
    ['#barraFiltros', '#kpis', '#acciones'].forEach((s) => ($(s).hidden = false));
    render({ animar: true });
  } catch (e) {
    setEstado(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

// Opciones de chofer / viaje a partir de los datos recibidos
function poblarChoferes() {
  const sel = $('#fChofer');
  const prev = sel.value;
  const cuenta = new Map();
  let sinViaje = 0;
  for (const f of st.data.facturas) {
    if (!f.viajes.length) { sinViaje++; continue; }
    for (const k of new Set(f.viajes.map(choferKey))) cuenta.set(k, (cuenta.get(k) || 0) + 1);
  }
  const ops = [...cuenta].sort((a, b) => a[0].localeCompare(b[0]));
  sel.innerHTML = '<option value="">Todos</option>'
    + ops.map(([k, n]) => { const [t, p] = k.split('|'); return `<option value="${esc(k)}">${esc(t)} · ${esc(p)} (${n})</option>`; }).join('')
    + (sinViaje ? `<option value="__sin__">Sin chofer asignado (${sinViaje})</option>` : '');
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : '';
}

function poblarViajes() {
  const sel = $('#fViaje');
  const prev = sel.value;
  const chofer = $('#fChofer').value;
  const viajes = new Map();
  let sinViaje = 0;
  for (const f of st.data.facturas) {
    if (!f.viajes.length) { sinViaje++; continue; }
    for (const v of f.viajes) {
      if (chofer && chofer !== '__sin__' && choferKey(v) !== chofer) continue;
      const x = viajes.get(v.numero) || { ...v, n: 0 };
      x.n++;
      viajes.set(v.numero, x);
    }
  }
  const ops = [...viajes.values()].sort((a, b) => a.fechaViaje.localeCompare(b.fechaViaje) || Number(a.numero) - Number(b.numero));
  sel.innerHTML = '<option value="">Todos</option>'
    + ops.map((v) => `<option value="${esc(v.numero)}">Nº ${esc(v.numero)} · ${dm(v.fechaViaje)} · ${esc(v.transportista)} (${v.n})</option>`).join('')
    + (sinViaje && !chofer ? `<option value="__sin__">Sin viaje (${sinViaje})</option>` : '');
  sel.value = [...sel.options].some((o) => o.value === prev) ? prev : '';
}

// ---------- Agrupación ----------
// Viaje con el que sale una factura según los filtros (una factura reasignada puede estar en 2 viajes)
function viajeDe(f, chofer, viaje) {
  if (!f.viajes.length) return null;
  if (viaje && viaje !== '__sin__') return f.viajes.find((v) => v.numero === viaje) || f.viajes[0];
  if (chofer && chofer !== '__sin__') return f.viajes.find((v) => choferKey(v) === chofer) || f.viajes[0];
  return f.viajes[0]; // el más reciente
}

function construirGrupos() {
  const emp = $('#fEmpresa').value.toLowerCase();
  const ruta = $('#fRuta').value;
  const chofer = $('#fChofer').value;
  const viaje = $('#fViaje').value;
  const imp = $('#fImpresion').value;
  const texto = $('#fTexto').value.trim().toUpperCase();
  const separar = $('#optSeparar').checked;

  const mapa = new Map();
  for (const f of st.data.facturas) {
    if (emp && f.empresa.toLowerCase() !== emp) continue;
    if (ruta && f.ruta !== ruta) continue;
    if (chofer === '__sin__' ? f.viajes.length : chofer && !f.viajes.some((v) => choferKey(v) === chofer)) continue;
    if (viaje === '__sin__' ? f.viajes.length : viaje && !f.viajes.some((v) => v.numero === viaje)) continue;
    const v = viajeDe(f, chofer, viaje);
    // Una guía = tienda (+ empresa) + viaje: cada camión lleva su propia hoja
    const key = `${separar ? `${f.empresa}|` : ''}${f.codTienda}|${v ? v.numero : '-'}`;
    let g = mapa.get(key);
    if (!g) {
      g = { key, codTienda: f.codTienda, tienda: f.tienda, ruta: f.ruta, ordenRuta: f.ordenRuta, viaje: v, empresas: new Set(), facturas: [] };
      mapa.set(key, g);
    }
    g.empresas.add(f.empresa);
    g.facturas.push(f);
  }

  let grupos = [...mapa.values()];
  if (texto) {
    grupos = grupos.filter((g) =>
      g.codTienda === texto || g.tienda.toUpperCase().includes(texto)
      || (g.viaje && (g.viaje.numero === texto || g.viaje.transportista.includes(texto) || g.viaje.placa.replace(/\s/g, '').includes(texto.replace(/\s/g, ''))))
      || g.facturas.some((f) => f.ordenCompra.includes(texto) || f.factura.includes(texto) || (texto.length >= 10 && f.claveAcceso.includes(texto))));
  }
  for (const g of grupos) {
    g.facturas.sort((a, b) => a.empresa.localeCompare(b.empresa) || a.factura.localeCompare(b.factura));
    g.empresas = [...g.empresas].sort();
    g.tot = g.facturas.reduce((t, f) => ({
      bruto: t.bruto + (f.bruto || 0), descuento: t.descuento + (f.descuento || 0), neto: t.neto + (f.neto || 0),
      iva: t.iva + (f.iva || 0), total: t.total + (f.total || 0),
      items: t.items + (f.items || 0), unidades: t.unidades + (f.unidades || 0), bultos: t.bultos + (f.bultos || 0),
    }), { bruto: 0, descuento: 0, neto: 0, iva: 0, total: 0, items: 0, unidades: 0, bultos: 0 });
    g.sinMontos = g.facturas.filter((f) => f.sinMontos).length;
    g.alertas = g.facturas.reduce((n, f) => n + (f.alertas.length ? 1 : 0), 0);
    const pref = g.empresas.length === 1 ? empresaDe(g.empresas[0]).prefijo : 'LI';
    g.numGuia = `${pref}-${g.codTienda}-${g.viaje ? `V${g.viaje.numero}` : st.data.rango.fechaFin}`;
    // Estado de impresión (solo aviso)
    const todas = g.facturas.flatMap((f) => f.impresiones);
    g.imp = {
      impresas: g.facturas.filter((f) => f.impresiones.length).length,
      veces: Math.max(0, ...g.facturas.map((f) => f.impresiones.length)),
      ultima: todas.sort((a, b) => b.fecha.localeCompare(a.fecha))[0] || null,
    };
    const fechas = g.facturas.map((f) => f.fechaFactura).filter(Boolean).sort();
    g.fechasFact = fechas.length ? [fechas[0], fechas[fechas.length - 1]] : null;
  }
  if (imp === 'pendiente') grupos = grupos.filter((g) => g.imp.impresas < g.facturas.length);
  if (imp === 'impresa') grupos = grupos.filter((g) => g.imp.impresas === g.facturas.length);

  const porViaje = $('#fAgrupar').value === 'viaje';
  grupos.sort((a, b) => {
    if (porViaje) {
      const va = a.viaje ? `${a.viaje.fechaViaje}|${a.viaje.numero.padStart(8, '0')}` : '~';
      const vb = b.viaje ? `${b.viaje.fechaViaje}|${b.viaje.numero.padStart(8, '0')}` : '~';
      if (va !== vb) return va.localeCompare(vb);
    }
    return a.ordenRuta - b.ordenRuta || a.empresas.join().localeCompare(b.empresas.join());
  });
  return grupos;
}

// Sección de la lista: por viaje (chofer) o por ruta
function seccionDe(g) {
  if ($('#fAgrupar').value === 'viaje') {
    return g.viaje
      ? { id: `V${g.viaje.numero}`, titulo: `Viaje Nº ${g.viaje.numero}`, sub: `🚚 ${g.viaje.transportista} · ${g.viaje.placa} · ${dmy(g.viaje.fechaViaje)}`, viaje: g.viaje }
      : { id: 'SIN', titulo: 'Sin viaje asignado', sub: 'Facturas que aún no están en un viaje', viaje: null };
  }
  return { id: g.ruta, titulo: g.ruta, sub: '', viaje: null };
}
function agruparSecciones(grupos) {
  const m = new Map();
  for (const g of grupos) {
    const s = seccionDe(g);
    if (!m.has(s.id)) m.set(s.id, { ...s, gs: [] });
    m.get(s.id).gs.push(g);
  }
  return [...m.values()];
}

function estadoImpresion(g) {
  if (!g.imp.impresas) return '';
  const u = g.imp.ultima;
  const quien = u ? `${fechaHora(u.fecha)} · ${esc(u.usuario)}` : '';
  if (g.imp.impresas === g.facturas.length) {
    return `<span class="impresa" title="Ya se imprimió: ${quien}">🖨 Impresa${g.imp.veces > 1 ? ` ${g.imp.veces}×` : ''}<small>${quien}</small></span>`;
  }
  return `<span class="impresa parcial" title="Hay facturas nuevas sin imprimir">🖨 ${g.imp.impresas}/${g.facturas.length} impresas</span>`;
}

// ---------- Render lista ----------
function render({ animar = false } = {}) {
  if (!st.data) return;
  st.grupos = construirGrupos();
  const texto = $('#fTexto').value.trim().toUpperCase();
  const c = st.data.camposDisponibles;
  const porViaje = $('#fAgrupar').value === 'viaje';

  // Avisos
  const avisos = [];
  const errs = st.data.diasConError || [];
  if (errs.length) {
    avisos.push(`<div class="aviso-error"><strong>⚠ La API de facturas falló en ${errs.length} día(s):</strong> ${errs.map((e) => `${dmy(e.fecha)} (error ${esc(e.status)}${e.detalle ? `: ${esc(e.detalle)}` : ''})`).join('; ')}. ${st.data.modo === 'viaje' ? 'Las facturas de esos días que están en un viaje <strong>se muestran sin montos</strong> (datos del viaje).' : 'Las facturas de esos días <strong>no aparecen</strong>.'} Reporte el error al responsable de la API.</div>`);
  }
  if (st.data.viajesError) avisos.push(`<div class="aviso-error"><strong>⚠ Viajes:</strong> ${esc(st.data.viajesError)}. No se pudo saber el chofer de las facturas.</div>`);
  const indulessSinViaje = st.data.facturas.some((f) => f.empresa.toLowerCase() === 'induless')
    && !st.data.facturas.some((f) => f.empresa.toLowerCase() === 'induless' && f.viajes.length);
  if (indulessSinViaje) avisos.push('<div>La API de viajes solo envía viajes de <strong>LATINA</strong>: las facturas de Induless aparecen como «Sin viaje».</div>');
  const av = $('#aviso');
  av.hidden = avisos.length === 0;
  av.innerHTML = avisos.join('');

  // KPIs
  const facts = st.grupos.flatMap((g) => g.facturas);
  const totalSel = st.grupos.filter((g) => st.sel.has(g.key));
  const nViajes = new Set(st.grupos.filter((g) => g.viaje).map((g) => g.viaje.numero)).size;
  $('#kpis').innerHTML = [
    ['Guías (hojas)', st.grupos.length],
    ['Facturas', facts.length],
    ['Viajes', nViajes],
    ['Monto total', fmt(facts.reduce((t, f) => t + (f.total || 0), 0))],
    ['Pendientes de imprimir', st.grupos.filter((g) => g.imp.impresas < g.facturas.length).length],
    ['Con alerta', facts.filter((f) => f.alertas.length).length],
  ].map(([k, v]) => `<div class="kpi"><span>${k}</span><strong>${v}</strong></div>`).join('');

  $('#contSel').textContent = `${totalSel.length} guía(s) seleccionada(s) · ${totalSel.reduce((n, g) => n + g.facturas.length, 0)} facturas`;
  $('#selTodo').checked = st.grupos.length > 0 && st.grupos.every((g) => st.sel.has(g.key));
  $('#btnImprimir').disabled = totalSel.length === 0;

  if (!st.grupos.length) {
    const r = st.data.rango;
    $('#lista').innerHTML = `<p class="vacio">${st.data.facturas.length ? 'No hay guías para los filtros seleccionados.'
      : `No hay ${st.data.modo === 'viaje' ? 'viajes con facturas de El Rosado' : 'facturas'} entre ${dmy(`${r.fechaInicio.slice(0, 4)}-${r.fechaInicio.slice(4, 6)}-${r.fechaInicio.slice(6)}`)} y ${dmy(`${r.fechaFin.slice(0, 4)}-${r.fechaFin.slice(4, 6)}-${r.fechaFin.slice(6)}`)}. Pruebe con otro rango de fechas.`}</p>`;
    return;
  }

  let html = '';
  let i = 0;
  for (const sec of agruparSecciones(st.grupos)) {
    const gs = sec.gs;
    const todos = gs.every((g) => st.sel.has(g.key));
    const nf = gs.reduce((n, g) => n + g.facturas.length, 0);
    const pend = gs.filter((g) => g.imp.impresas < g.facturas.length).length;
    html += `<section class="ruta${animar ? ' entra' : ''}${sec.viaje ? ' es-viaje' : ''}" style="--i:${Math.min(i++, 8)}">
      <header>
        <label class="check"><input type="checkbox" data-sec="${esc(sec.id)}" ${todos ? 'checked' : ''}> <strong>${esc(sec.titulo)}</strong></label>
        ${sec.sub ? `<span class="sec-sub">${esc(sec.sub)}</span>` : ''}
        <span class="sec-tot">${gs.length} guía(s) · ${nf} facturas · ${fmt(gs.reduce((t, g) => t + g.tot.total, 0))}${pend < gs.length ? ` · <b class="impresa-txt">${gs.length - pend} impresa(s)</b>` : ''}</span>
        <span class="espacio"></span>
        <button data-imprimir-sec="${esc(sec.id)}">${sec.viaje ? 'Imprimir viaje' : 'Imprimir todo'}</button>
      </header>
      <table class="tabla">
        <thead><tr><th></th><th>Cód.</th><th>Tienda</th><th>Empresa</th><th class="n">Facturas</th><th class="n">Total</th><th>Estado</th><th></th></tr></thead>
        <tbody>`;
    for (const g of gs) {
      const abierto = st.abiertos.has(g.key);
      const extra = porViaje
        ? `<small class="chofer">${esc(g.ruta)}</small>`
        : (g.viaje ? `<small class="chofer">🚚 ${esc(g.viaje.transportista)} · ${esc(g.viaje.placa)} · Viaje ${esc(g.viaje.numero)}</small>` : '<small class="chofer sin">Sin viaje</small>');
      html += `<tr class="${st.sel.has(g.key) ? 'sel' : ''}${g.imp.impresas === g.facturas.length ? ' ya-impresa' : ''}">
        <td><input type="checkbox" data-key="${esc(g.key)}" ${st.sel.has(g.key) ? 'checked' : ''}></td>
        <td>${esc(g.codTienda)}</td>
        <td class="tienda"><span class="cod-m">${esc(g.codTienda)} · </span>${esc(g.tienda)}${extra}</td>
        <td>${g.empresas.map((e) => `<span class="badge b-${esc(e.toLowerCase())}">${esc(empresaDe(e).nombre)}</span>`).join(' ')}</td>
        <td class="n">${g.facturas.length}</td>
        <td class="n">${fmt(g.tot.total)}${g.sinMontos ? '<sup title="Hay facturas sin montos">*</sup>' : ''}</td>
        <td><div class="estado-col">${estadoImpresion(g)}${g.alertas ? `<span class="alerta">⚠ ${g.alertas} con alerta</span>` : (g.imp.impresas ? '' : '<span class="ok">✓ Lista</span>')}</div></td>
        <td class="acc"><button data-toggle="${esc(g.key)}">${abierto ? 'Ocultar' : 'Detalle'}</button> <button data-guia="${esc(g.key)}">Guía</button></td>
      </tr>`;
      if (abierto) {
        html += `<tr class="detalle"><td></td><td colspan="7"><table class="sub">
          <thead><tr><th>Empresa</th>${c.fechaFactura ? '<th>Fecha</th>' : ''}<th>Factura</th><th>Orden de compra</th><th>Clave de acceso</th><th>Viaje</th><th class="n">Total</th><th>Impresa</th><th>Alertas</th></tr></thead><tbody>
          ${g.facturas.map((f) => {
            const hit = texto && (f.ordenCompra.includes(texto) || f.factura.includes(texto) || (texto.length >= 10 && f.claveAcceso.includes(texto)));
            const u = f.impresiones[f.impresiones.length - 1];
            return `<tr class="${hit ? 'hit' : ''}"><td>${esc(f.empresa)}</td>${c.fechaFactura ? `<td>${esc(dmy(f.fechaFactura))}</td>` : ''}<td>${esc(f.factura)}</td><td>${esc(f.ordenCompra)}</td>
              <td class="clave-txt">${esc(f.claveAcceso) || '—'}</td>
              <td>${f.viajes.map((v) => `${esc(v.numero)} · ${esc(v.transportista)}`).join('<br>') || '—'}</td>
              <td class="n">${fmtN(f.total)}</td>
              <td>${u ? `${f.impresiones.length}× · ${fechaHora(u.fecha)} · ${esc(u.usuario)}` : '—'}</td>
              <td class="alerta">${esc(f.alertas.join(' · '))}</td></tr>`;
          }).join('')}
          </tbody></table></td></tr>`;
      }
    }
    html += '</tbody></table></section>';
  }
  $('#lista').innerHTML = html;
}

function onListaClick(e) {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.toggle) {
    st.abiertos.has(b.dataset.toggle) ? st.abiertos.delete(b.dataset.toggle) : st.abiertos.add(b.dataset.toggle);
    render();
  } else if (b.dataset.guia) {
    abrirPreview(st.grupos.filter((g) => g.key === b.dataset.guia));
  } else if (b.dataset.imprimirSec) {
    abrirPreview(st.grupos.filter((g) => seccionDe(g).id === b.dataset.imprimirSec));
  }
}

function onListaChange(e) {
  const t = e.target;
  if (t.dataset.key) {
    t.checked ? st.sel.add(t.dataset.key) : st.sel.delete(t.dataset.key);
  } else if (t.dataset.sec) {
    st.grupos.filter((g) => seccionDe(g).id === t.dataset.sec).forEach((g) => (t.checked ? st.sel.add(g.key) : st.sel.delete(g.key)));
  } else return;
  render();
}

// ---------- Guías (impresión) ----------
function logosHtml(empresas) {
  return empresas.map((e) => { const x = empresaDe(e); return x.logo ? `<img src="${esc(x.logo)}" alt="${esc(x.nombre)}">` : `<strong>${esc(x.nombre)}</strong>`; }).join('');
}
const rangoTxt = (r) => (r ? `${dmy(r[0])}${r[0] !== r[1] ? ` al ${dmy(r[1])}` : ''}` : '—');

function guiaHtml(g) {
  const c = st.data.camposDisponibles;
  const v = g.viaje;
  const variasEmp = g.empresas.length > 1;
  const emitida = fechaHora(new Date().toISOString());
  const proveedor = g.empresas.map((e) => { const x = empresaDe(e); return `${esc(x.nombre)}${x.ruc ? ` · RUC ${esc(x.ruc)}` : ''}`; }).join('<br>');
  const reimpresion = g.imp.impresas > 0;

  const cols = [
    '<th class="c">#</th>',
    variasEmp ? '<th>Empresa</th>' : '',
    c.fechaFactura ? '<th>Fecha factura</th>' : '',
    '<th>Nº factura</th>',
    '<th class="c">Orden de compra</th>',
    c.items ? '<th class="n">Ítems</th>' : '',
    c.unidades ? '<th class="n">Unid.</th>' : '',
    '<th class="n">Subtotal</th>',
    '<th class="n">IVA</th>',
    '<th class="n">Total</th>',
    '<th class="c">Recibido</th>',
  ].join('');

  const nCols = (cols.match(/<th/g) || []).length;
  const filas = g.facturas.map((f, i) => `<tbody class="fac"><tr>
    <td class="c" rowspan="2">${i + 1}</td>
    ${variasEmp ? `<td>${esc(empresaDe(f.empresa).nombre)}</td>` : ''}
    ${c.fechaFactura ? `<td>${esc(dmy(f.fechaFactura)) || '—'}</td>` : ''}
    <td class="mono">${esc(f.factura)}</td>
    <td class="c bc-cell">${f.ordenCompra ? `<svg class="bc" data-v="${esc(f.ordenCompra)}"></svg>` : '<em>SIN OC</em>'}</td>
    ${c.items ? `<td class="n">${f.items ?? ''}</td>` : ''}
    ${c.unidades ? `<td class="n">${f.unidades ?? ''}</td>` : ''}
    <td class="n">${fmtN(f.neto)}</td>
    <td class="n">${fmtN(f.iva)}</td>
    <td class="n">${fmtN(f.total)}</td>
    <td class="c"><span class="box"></span></td>
  </tr>
  <tr class="clave"><td colspan="${nCols - 1}"><div class="clave-box"><span>Clave de acceso<br><small>factura ${esc(f.factura.replace(/^0+/, ''))}</small></span>${f.claveAcceso
    ? `<svg class="bc bc-clave" data-v="${esc(f.claveAcceso)}"></svg>`
    : `<em class="bc-error">SIN CLAVE DE ACCESO${st.servidorSinClave ? '<br><small>el servidor no está actualizado: reinícielo</small>' : ''}</em>`}</div></td></tr></tbody>`).join('');

  const spanEtiqueta = 3 + (variasEmp ? 1 : 0) + (c.fechaFactura ? 1 : 0);
  const totFila = `<tr class="tot">
    <td colspan="${spanEtiqueta}">TOTAL ${g.facturas.length} FACTURA(S)${g.sinMontos ? ` <small>(${g.sinMontos} sin montos)</small>` : ''}</td>
    ${c.items ? `<td class="n">${g.tot.items}</td>` : ''}
    ${c.unidades ? `<td class="n">${g.tot.unidades}</td>` : ''}
    <td class="n">${fmt(g.tot.neto)}</td><td class="n">${fmt(g.tot.iva)}</td><td class="n">${fmt(g.tot.total)}</td><td></td>
  </tr>`;

  return `<article class="hoja">
    <header class="g-head">
      <div class="g-logos">${logosHtml(g.empresas)}</div>
      <div class="g-titulo">
        <h2>GUÍA DE ENTREGA CONSOLIDADA</h2>
        <p>Facturas y órdenes de compra${st.data.cliente ? ` · ${esc(st.data.cliente)}` : ''}</p>
      </div>
      <div class="g-num">
        <span>Nº guía</span><strong>${esc(g.numGuia)}</strong>
        ${reimpresion ? '<em class="g-reimp">REIMPRESIÓN</em>' : ''}
      </div>
    </header>
    <div class="g-info">
      <div><span>Tienda</span><strong>${esc(g.codTienda)} - ${esc(g.tienda)}</strong></div>
      <div><span>Ruta</span><strong>${esc(g.ruta)}</strong></div>
      <div><span>Proveedor</span><strong>${proveedor}</strong></div>
      <div><span>Transportista</span><strong>${v ? esc(v.transportista) : '—'}</strong></div>
      <div><span>Placa · Viaje</span><strong>${v ? `${esc(v.placa)} · Nº ${esc(v.numero)}` : '—'}</strong></div>
      <div><span>Fecha de viaje</span><strong>${v ? dmy(v.fechaViaje) : '—'}</strong></div>
      <div><span>Facturas emitidas</span><strong>${rangoTxt(g.fechasFact)}</strong></div>
      <div><span>Emitida</span><strong>${esc(emitida)} · ${esc(st.usuario?.usuario || '')}</strong></div>
      <div><span>Facturas en esta guía</span><strong>${g.facturas.length}</strong></div>
    </div>
    <table class="g-tabla">
      <thead><tr>${cols}</tr></thead>
      ${filas}<tbody>${totFila}</tbody>
    </table>
    <div class="g-extra">
      <div><span>Bultos entregados:</span><i></i></div>
      <div class="crece"><span>Observaciones / novedades:</span><i></i></div>
    </div>
    <div class="g-firmas">
      <div><b>ENTREGADO POR (transportista)</b>
        <p>Nombre: ${v ? `<u>${esc(v.transportista)}</u>` : '<i></i>'}</p>
        <p>C.I.: <i></i> Placa: ${v ? `<u>${esc(v.placa)}</u>` : '<i></i>'}</p>
        <p class="firma">Firma</p></div>
      <div><b>RECIBIDO POR (tienda)</b><p>Nombre: <i></i></p><p>Fecha y hora: <i></i></p><p class="firma">Firma y sello</p></div>
    </div>
    <footer class="g-pie">Esta hoja reemplaza la entrega de ${g.facturas.length} factura(s) individuales. Las facturas electrónicas están disponibles en el SRI. Escanee el código de cada orden de compra y la clave de acceso de su factura para registrar la recepción.</footer>
  </article>`;
}

function hojaResumenHtml(sec, gs) {
  const emps = [...new Set(gs.flatMap((g) => g.empresas))].sort();
  const v = sec.viaje;
  const titulo = v ? `HOJA DE VIAJE Nº ${esc(v.numero)}` : `HOJA DE RUTA · ${esc(sec.titulo)}`;
  return `<article class="hoja hoja-ruta">
    <header class="g-head">
      <div class="g-logos">${logosHtml(emps)}</div>
      <div class="g-titulo"><h2>${titulo}</h2><p>${[st.data.cliente, v ? dmy(v.fechaViaje) : ''].filter(Boolean).map(esc).join(' · ')}</p></div>
      <div class="g-num"><span>Guías</span><strong>${gs.length}</strong></div>
    </header>
    <div class="g-info">
      <div><span>Transportista</span><strong${v ? '' : ' class="linea"'}>${v ? esc(v.transportista) : ''}</strong></div>
      <div><span>Placa</span><strong${v ? '' : ' class="linea"'}>${v ? esc(v.placa) : ''}</strong></div>
      <div><span>Hora de salida</span><strong class="linea"></strong></div>
    </div>
    <table class="g-tabla">
      <thead><tr><th class="c">#</th><th>Tienda</th><th>Ruta</th><th>Empresa</th><th>Nº guía</th><th class="n">Facturas</th><th class="n">Total</th><th>Hora llegada</th><th>Firma recibido</th></tr></thead>
      <tbody>${gs.map((g, i) => `<tr class="alto"><td class="c">${i + 1}</td><td>${esc(g.codTienda)} - ${esc(g.tienda)}</td><td>${esc(g.ruta)}</td><td>${g.empresas.map((e) => esc(empresaDe(e).nombre)).join(' / ')}</td><td class="mono">${esc(g.numGuia)}</td><td class="n">${g.facturas.length}</td><td class="n">${fmt(g.tot.total)}</td><td></td><td></td></tr>`).join('')}
      <tr class="tot"><td colspan="5">TOTAL</td><td class="n">${gs.reduce((n, g) => n + g.facturas.length, 0)}</td><td class="n">${fmt(gs.reduce((t, g) => t + g.tot.total, 0))}</td><td colspan="2"></td></tr></tbody>
    </table>
  </article>`;
}

function abrirPreview(grupos) {
  if (!grupos.length) return;
  st.preview = grupos;
  const conResumen = $('#optResumen').checked;
  let html = '';
  for (const sec of agruparSecciones(grupos)) {
    if (conResumen && sec.gs.length > 1) html += hojaResumenHtml(sec, sec.gs);
    html += sec.gs.map(guiaHtml).join('');
  }
  $('#hojas').innerHTML = html;

  const fmtOC = st.config.barcodeFormat;
  let fallos = 0;
  // Clave de acceso: siempre CODE128, igual que en la factura electrónica (RIDE) del SRI
  document.querySelectorAll('#hojas svg.bc-clave').forEach((svg) => {
    try {
      JsBarcode(svg, svg.dataset.v, {
        format: 'CODE128', width: 2, height: 52,
        margin: 0, marginLeft: 10, marginRight: 10, marginBottom: 4,
        displayValue: true, fontSize: 19, textMargin: 2, font: 'Arial', background: '#ffffff',
      });
    } catch {
      fallos++;
      svg.outerHTML = `<span class="bc-error">${esc(svg.dataset.v)}<br><small>clave de acceso no válida</small></span>`;
    }
  });
  document.querySelectorAll('#hojas svg.bc:not(.bc-clave)').forEach((svg) => {
    try {
      JsBarcode(svg, svg.dataset.v, {
        format: fmtOC, width: 2, height: 46,
        margin: 0, marginLeft: 10, marginRight: 10, marginBottom: 6,
        displayValue: true, fontSize: 16, textMargin: 2, font: 'Arial', background: '#ffffff',
      });
    } catch {
      fallos++;
      svg.outerHTML = `<span class="bc-error">${esc(svg.dataset.v)}<br><small>no válido para ${esc(fmtOC)}</small></span>`;
    }
  });

  // Aviso (no bloquea): guías que ya se imprimieron antes
  const ya = grupos.filter((g) => g.imp.impresas > 0);
  const avisoEl = $('#previewAviso');
  avisoEl.hidden = !ya.length;
  avisoEl.innerHTML = ya.length ? `<strong>⚠ Atención:</strong> ${ya.length === grupos.length ? (ya.length === 1 ? 'esta guía ya fue impresa' : 'todas estas guías ya fueron impresas') : `${ya.length} de ${grupos.length} guías ya fueron impresas`} antes
    (${ya.slice(0, 4).map((g) => `${esc(g.codTienda)} ${esc(g.tienda)}${g.imp.ultima ? ` – ${fechaHora(g.imp.ultima.fecha)} por ${esc(g.imp.ultima.usuario)}` : ''}`).join('; ')}${ya.length > 4 ? '…' : ''}).
    Puede reimprimir${ya.length > 1 ? 'las' : 'la'} si la hoja se dañó o se perdió; saldrá${ya.length > 1 ? 'n' : ''} marcada${ya.length > 1 ? 's' : ''} como <b>REIMPRESIÓN</b>.` : '';
  $('#btnPrint').textContent = ya.length ? 'Reimprimir / Guardar PDF' : 'Imprimir / Guardar PDF';

  $('#previewInfo').textContent = `${grupos.length} guía(s) · ${grupos.reduce((n, g) => n + g.facturas.length, 0)} facturas${fallos ? ` · ⚠ ${fallos} código(s) no generados` : ''}`;
  $('#app').hidden = true;
  $('#preview').hidden = false;
  ajustarZoomHojas();
  window.scrollTo(0, 0);
}

// Imprime y registra (solo para el aviso). Si se canceló, se puede deshacer desde el aviso.
async function imprimir() {
  window.print();
  const grupos = st.preview;
  const items = grupos.flatMap((g) => g.facturas.map((f) => ({ empresa: f.empresa, factura: f.factura, guia: g.numGuia })));
  try {
    const r = await postJson('/api/impresiones', { items });
    // Actualiza el estado local para que la lista muestre "Impresa" sin volver a consultar
    let k = 0;
    for (const g of grupos) {
      for (const f of g.facturas) f.impresiones.push({ id: r.ids[k++], fecha: r.fecha, usuario: r.usuario, guia: g.numGuia });
    }
    st.ultimoRegistro = r.ids;
    toast(`🖨 Se registró como impresa: ${grupos.length} guía(s), ${items.length} factura(s). <button type="button" id="btnDeshacer">Deshacer</button>`, 9000);
    $('#btnDeshacer').addEventListener('click', deshacerImpresion, { once: true });
  } catch (e) {
    toast(`⚠ No se pudo registrar la impresión: ${esc(e.message)}`);
  }
}

async function deshacerImpresion() {
  const ids = new Set(st.ultimoRegistro || []);
  if (!ids.size) return;
  try {
    await postJson('/api/impresiones/deshacer', { ids: [...ids] });
    for (const f of st.data.facturas) f.impresiones = f.impresiones.filter((x) => !ids.has(x.id));
    st.ultimoRegistro = null;
    toast('Registro de impresión deshecho.', 4000);
    if ($('#preview').hidden) render();
  } catch (e) {
    toast(`⚠ ${esc(e.message)}`);
  }
}

// En pantallas angostas la hoja A4 (210 mm ≈ 794 px) se reduce para que entre completa.
// Al imprimir siempre sale a tamaño real (ver @media print).
function ajustarZoomHojas() {
  const hojas = $('#hojas');
  const z = Math.min(1, (document.documentElement.clientWidth - 16) / 800);
  hojas.style.zoom = z < 1 ? z.toFixed(3) : '';
}
addEventListener('resize', debounce(() => { if (!$('#preview').hidden) ajustarZoomHojas(); }, 100));

function cerrarPreview() {
  $('#preview').hidden = true;
  $('#app').hidden = false;
  $('#hojas').innerHTML = '';
  render(); // refleja las impresiones recién registradas
}

// ---------- CSV ----------
function exportarCsv() {
  const gs = st.sel.size ? st.grupos.filter((g) => st.sel.has(g.key)) : st.grupos;
  const cab = ['Viaje', 'FechaViaje', 'Transportista', 'Placa', 'Ruta', 'Guia', 'CodTienda', 'Tienda', 'Empresa', 'FechaFactura', 'Factura', 'OrdenCompra', 'ClaveAcceso', 'Bruto', 'Descuento', 'Neto', 'IVA', 'Total', 'VecesImpresa', 'UltimaImpresion', 'Alertas'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const n2 = (v) => (v == null ? '' : v.toFixed(2));
  const filas = gs.flatMap((g) => g.facturas.map((f) => {
    const u = f.impresiones[f.impresiones.length - 1];
    return [g.viaje?.numero, g.viaje?.fechaViaje, g.viaje?.transportista, g.viaje?.placa, g.ruta, g.numGuia, g.codTienda, g.tienda, f.empresa,
      f.fechaFactura || '', `\t${f.factura}`, `\t${f.ordenCompra}`, f.claveAcceso ? `\t${f.claveAcceso}` : '',
      n2(f.bruto), n2(f.descuento), n2(f.neto), n2(f.iva), n2(f.total),
      f.impresiones.length, u ? `${fechaHora(u.fecha)} ${u.usuario}` : '', f.alertas.join(' | ')].map(q).join(';');
  }));
  const blob = new Blob(['﻿' + [cab.join(';'), ...filas].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `guias_rosado_${st.data.rango.fechaInicio}_${st.data.rango.fechaFin}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
