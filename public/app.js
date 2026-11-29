'use strict';

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = new Intl.NumberFormat('es-EC', { style: 'currency', currency: 'USD' });
const fmt = (n) => money.format(n || 0);
const isoHoy = (offset = 0) => { const d = new Date(); d.setDate(d.getDate() + offset); return d.toLocaleDateString('en-CA'); };
const dmy = (iso) => (iso && /^\d{4}-\d{2}-\d{2}/.test(iso) ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}` : (iso || ''));
const ymdToIso = (s) => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;

const st = {
  config: null,
  empresas: new Map(),
  data: null,        // respuesta de /api/facturas
  grupos: [],        // grupos visibles
  sel: new Set(),    // claves de grupos seleccionados
  abiertos: new Set(),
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
  $('#btnConsultar').addEventListener('click', consultar);
  $('#btnSalir').addEventListener('click', async () => { await fetch('/api/logout', { method: 'POST' }); location.replace('/login.html'); });
  ['#fEmpresa', '#fRuta', '#optSeparar'].forEach((s) => $(s).addEventListener('change', () => { st.sel.clear(); render(); }));
  $('#fTexto').addEventListener('input', debounce(render, 200));
  $('#selTodo').addEventListener('change', (e) => {
    st.grupos.forEach((g) => (e.target.checked ? st.sel.add(g.key) : st.sel.delete(g.key)));
    render();
  });
  $('#btnImprimir').addEventListener('click', () => abrirPreview(st.grupos.filter((g) => st.sel.has(g.key))));
  $('#btnCsv').addEventListener('click', exportarCsv);
  $('#btnVolver').addEventListener('click', cerrarPreview);
  $('#btnPrint').addEventListener('click', () => window.print());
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

function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
function setEstado(msg, error = false) { const e = $('#estado'); e.textContent = msg; e.classList.toggle('error', error); }
function empresaDe(id) { return st.empresas.get(String(id).toLowerCase()) || { id, prefijo: String(id).slice(0, 3).toUpperCase(), nombre: String(id).toUpperCase(), logo: '' }; }

// ---------- Consulta ----------
async function consultar() {
  const fi = $('#fi').value, ff = $('#ff').value;
  if (!fi || !ff) return setEstado('Seleccione el rango de fechas.', true);
  const btn = $('#btnConsultar');
  btn.disabled = true;
  setEstado('Consultando Syspro…');
  try {
    const j = await api('/api/facturas', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fechaInicio: fi, fechaFin: ff }),
    });
    st.data = j;
    st.sel.clear();
    st.abiertos.clear();
    const n = j.facturas.length;
    const errs = (j.diasConError || []).length;
    setEstado(n
      ? `${n} facturas recibidas · ${new Date(j.consultado).toLocaleTimeString('es-EC')}${errs ? ` · ⚠ ${errs} día(s) con error en la API` : ''}`
      : `No hay facturas entre ${dmy(fi)} y ${dmy(ff)}${errs ? ` (⚠ ${errs} día(s) con error en la API)` : ''}. Pruebe con otro rango de fechas.`, !n);
    ['#barraFiltros', '#kpis', '#acciones'].forEach((s) => ($(s).hidden = false));
    render({ animar: true });
  } catch (e) {
    setEstado(e.message, true);
  } finally {
    btn.disabled = false;
  }
}

// ---------- Agrupación ----------
function construirGrupos() {
  const emp = $('#fEmpresa').value.toLowerCase();
  const ruta = $('#fRuta').value;
  const texto = $('#fTexto').value.trim().toUpperCase();
  const separar = $('#optSeparar').checked;

  const mapa = new Map();
  for (const f of st.data.facturas) {
    if (emp && f.empresa.toLowerCase() !== emp) continue;
    if (ruta && f.ruta !== ruta) continue;
    const key = separar ? `${f.empresa}|${f.codTienda}` : f.codTienda;
    let g = mapa.get(key);
    if (!g) {
      g = { key, codTienda: f.codTienda, tienda: f.tienda, ruta: f.ruta, ordenRuta: f.ordenRuta, empresas: new Set(), facturas: [] };
      mapa.set(key, g);
    }
    g.empresas.add(f.empresa);
    g.facturas.push(f);
  }

  let grupos = [...mapa.values()];
  if (texto) {
    grupos = grupos.filter((g) =>
      g.codTienda === texto || g.tienda.toUpperCase().includes(texto) ||
      g.facturas.some((f) => f.ordenCompra.includes(texto) || f.factura.includes(texto)));
  }
  for (const g of grupos) {
    g.facturas.sort((a, b) => a.empresa.localeCompare(b.empresa) || a.factura.localeCompare(b.factura));
    g.empresas = [...g.empresas].sort();
    g.tot = g.facturas.reduce((t, f) => ({
      bruto: t.bruto + f.bruto, descuento: t.descuento + f.descuento, neto: t.neto + f.neto,
      iva: t.iva + f.iva, total: t.total + f.total,
      items: t.items + (f.items || 0), unidades: t.unidades + (f.unidades || 0), bultos: t.bultos + (f.bultos || 0),
    }), { bruto: 0, descuento: 0, neto: 0, iva: 0, total: 0, items: 0, unidades: 0, bultos: 0 });
    g.alertas = g.facturas.reduce((n, f) => n + (f.alertas.length ? 1 : 0), 0);
    const pref = g.empresas.length === 1 ? empresaDe(g.empresas[0]).prefijo : 'LI';
    g.numGuia = `${pref}-${g.codTienda}-${st.data.rango.fechaFin}`;
  }
  grupos.sort((a, b) => a.ordenRuta - b.ordenRuta || a.empresas.join().localeCompare(b.empresas.join()));
  return grupos;
}

// ---------- Render lista ----------
function render({ animar = false } = {}) {
  if (!st.data) return;
  st.grupos = construirGrupos();
  const texto = $('#fTexto').value.trim().toUpperCase();
  const c = st.data.camposDisponibles;

  // Avisos: días en que la API falló y campos que la API aún no envía
  const avisos = [];
  const errs = st.data.diasConError || [];
  if (errs.length) {
    avisos.push(`<div class="aviso-error"><strong>⚠ La API de Syspro falló en ${errs.length} día(s):</strong> ${errs.map((e) => `${dmy(e.fecha)} (error ${esc(e.status)}${e.detalle ? `: ${esc(e.detalle)}` : ''})`).join('; ')}. Las facturas de esos días <strong>no aparecen</strong>; reporte el error al responsable de la API.</div>`);
  }
  if (!c.items && !c.unidades) {
    avisos.push('<div>La API todavía no envía la <strong>cantidad de ítems/unidades</strong>. La guía mostrará esas columnas cuando la API incluya los campos <code>items</code> / <code>unidades</code>.</div>');
  }
  const av = $('#aviso');
  av.hidden = avisos.length === 0;
  av.innerHTML = avisos.join('');

  // KPIs
  const facts = st.grupos.flatMap((g) => g.facturas);
  const totalSel = st.grupos.filter((g) => st.sel.has(g.key));
  $('#kpis').innerHTML = [
    ['Tiendas', st.grupos.length],
    ['Facturas', facts.length],
    ['Hojas a entregar', st.grupos.length],
    ['Monto total', fmt(facts.reduce((t, f) => t + f.total, 0))],
    ['Facturas con alerta', facts.filter((f) => f.alertas.length).length],
  ].map(([k, v]) => `<div class="kpi"><span>${k}</span><strong>${v}</strong></div>`).join('');

  $('#contSel').textContent = `${totalSel.length} guía(s) seleccionada(s) · ${totalSel.reduce((n, g) => n + g.facturas.length, 0)} facturas`;
  $('#selTodo').checked = st.grupos.length > 0 && st.grupos.every((g) => st.sel.has(g.key));
  $('#btnImprimir').disabled = totalSel.length === 0;

  if (!st.grupos.length) { $('#lista').innerHTML = `<p class="vacio">${st.data.facturas.length ? 'No hay facturas para los filtros seleccionados.' : `No hay facturas emitidas entre ${dmy(ymdToIso(st.data.rango.fechaInicio))} y ${dmy(ymdToIso(st.data.rango.fechaFin))}. Pruebe con otro rango de fechas (botón «7 días»).`}</p>`; return; }

  const porRuta = new Map();
  st.grupos.forEach((g) => { if (!porRuta.has(g.ruta)) porRuta.set(g.ruta, []); porRuta.get(g.ruta).push(g); });

  let html = '';
  let iRuta = 0;
  for (const [ruta, gs] of porRuta) {
    const todos = gs.every((g) => st.sel.has(g.key));
    const nf = gs.reduce((n, g) => n + g.facturas.length, 0);
    // La animación de entrada solo corre al consultar, no en cada clic.
    html += `<section class="ruta${animar ? ' entra' : ''}" style="--i:${Math.min(iRuta++, 8)}">
      <header>
        <label class="check"><input type="checkbox" data-ruta="${esc(ruta)}" ${todos ? 'checked' : ''}> <strong>${esc(ruta)}</strong></label>
        <span>${gs.length} tienda(s) · ${nf} facturas · ${fmt(gs.reduce((t, g) => t + g.tot.total, 0))}</span>
        <span class="espacio"></span>
        <button data-imprimir-ruta="${esc(ruta)}">Imprimir ruta</button>
      </header>
      <table class="tabla">
        <thead><tr><th></th><th>Cód.</th><th>Tienda</th><th>Empresa</th><th class="n">Facturas</th><th class="n">Total</th><th>Estado</th><th></th></tr></thead>
        <tbody>`;
    for (const g of gs) {
      const abierto = st.abiertos.has(g.key);
      html += `<tr class="${st.sel.has(g.key) ? 'sel' : ''}">
        <td><input type="checkbox" data-key="${esc(g.key)}" ${st.sel.has(g.key) ? 'checked' : ''}></td>
        <td>${esc(g.codTienda)}</td>
        <td class="tienda"><span class="cod-m">${esc(g.codTienda)} · </span>${esc(g.tienda)}</td>
        <td>${g.empresas.map((e) => `<span class="badge b-${esc(e.toLowerCase())}">${esc(empresaDe(e).nombre)}</span>`).join(' ')}</td>
        <td class="n">${g.facturas.length}</td>
        <td class="n">${fmt(g.tot.total)}</td>
        <td>${g.alertas ? `<span class="alerta">⚠ ${g.alertas} con alerta</span>` : '<span class="ok">✓ OK</span>'}</td>
        <td class="acc"><button data-toggle="${esc(g.key)}">${abierto ? 'Ocultar' : 'Detalle'}</button> <button data-guia="${esc(g.key)}">Guía</button></td>
      </tr>`;
      if (abierto) {
        html += `<tr class="detalle"><td></td><td colspan="7"><table class="sub">
          <thead><tr><th>Empresa</th>${c.fechaFactura ? '<th>Fecha</th>' : ''}<th>Factura</th><th>Orden de compra</th><th class="n">Neto</th><th class="n">IVA</th><th class="n">Total</th><th>Alertas</th></tr></thead><tbody>
          ${g.facturas.map((f) => {
            const hit = texto && (f.ordenCompra.includes(texto) || f.factura.includes(texto));
            return `<tr class="${hit ? 'hit' : ''}"><td>${esc(f.empresa)}</td>${c.fechaFactura ? `<td>${esc(dmy(f.fechaFactura))}</td>` : ''}<td>${esc(f.factura)}</td><td>${esc(f.ordenCompra)}</td><td class="n">${fmt(f.neto)}</td><td class="n">${fmt(f.iva)}</td><td class="n">${fmt(f.total)}</td><td class="alerta">${esc(f.alertas.join(' · '))}</td></tr>`;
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
  } else if (b.dataset.imprimirRuta) {
    abrirPreview(st.grupos.filter((g) => g.ruta === b.dataset.imprimirRuta));
  }
}

function onListaChange(e) {
  const t = e.target;
  if (t.dataset.key) {
    t.checked ? st.sel.add(t.dataset.key) : st.sel.delete(t.dataset.key);
  } else if (t.dataset.ruta) {
    st.grupos.filter((g) => g.ruta === t.dataset.ruta).forEach((g) => (t.checked ? st.sel.add(g.key) : st.sel.delete(g.key)));
  } else return;
  render();
}

// ---------- Guías (impresión) ----------
function logosHtml(empresas) {
  return empresas.map((e) => { const x = empresaDe(e); return x.logo ? `<img src="${esc(x.logo)}" alt="${esc(x.nombre)}">` : `<strong>${esc(x.nombre)}</strong>`; }).join('');
}

function guiaHtml(g) {
  const c = st.data.camposDisponibles;
  const r = st.data.rango;
  const variasEmp = g.empresas.length > 1;
  const ahora = new Date();
  const emitida = `${dmy(ahora.toLocaleDateString('en-CA'))} ${ahora.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hour12: false })}`;
  const proveedor = g.empresas.map((e) => { const x = empresaDe(e); return `${esc(x.nombre)}${x.ruc ? ` · RUC ${esc(x.ruc)}` : ''}`; }).join('<br>');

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

  const filas = g.facturas.map((f, i) => `<tr>
    <td class="c">${i + 1}</td>
    ${variasEmp ? `<td>${esc(empresaDe(f.empresa).nombre)}</td>` : ''}
    ${c.fechaFactura ? `<td>${esc(dmy(f.fechaFactura))}</td>` : ''}
    <td class="mono">${esc(f.factura)}</td>
    <td class="c bc-cell">${f.ordenCompra ? `<svg class="bc" data-v="${esc(f.ordenCompra)}"></svg>` : '<em>SIN OC</em>'}</td>
    ${c.items ? `<td class="n">${f.items ?? ''}</td>` : ''}
    ${c.unidades ? `<td class="n">${f.unidades ?? ''}</td>` : ''}
    <td class="n">${fmt(f.neto)}</td>
    <td class="n">${fmt(f.iva)}</td>
    <td class="n">${fmt(f.total)}</td>
    <td class="c"><span class="box"></span></td>
  </tr>`).join('');

  // # + Nº factura + OC (+ Empresa) (+ Fecha)
  const spanEtiqueta = 3 + (variasEmp ? 1 : 0) + (c.fechaFactura ? 1 : 0);
  const totFila = `<tr class="tot">
    <td colspan="${spanEtiqueta}">TOTAL ${g.facturas.length} FACTURA(S)</td>
    ${c.items ? `<td class="n">${g.tot.items}</td>` : ''}
    ${c.unidades ? `<td class="n">${g.tot.unidades}</td>` : ''}
    <td class="n">${fmt(g.tot.neto)}</td><td class="n">${fmt(g.tot.iva)}</td><td class="n">${fmt(g.tot.total)}</td><td></td>
  </tr>`;

  return `<article class="hoja">
    <header class="g-head">
      <div class="g-logos">${logosHtml(g.empresas)}</div>
      <div class="g-titulo">
        <h2>GUÍA DE ENTREGA CONSOLIDADA</h2>
        <p>Facturas y órdenes de compra · ${esc(st.config.cliente)}</p>
      </div>
      <div class="g-num">
        <span>Nº guía</span><strong>${esc(g.numGuia)}</strong>
      </div>
    </header>
    <div class="g-info">
      <div><span>Tienda</span><strong>${esc(g.codTienda)} - ${esc(g.tienda)}</strong></div>
      <div><span>Ruta</span><strong>${esc(g.ruta)}</strong></div>
      <div><span>Proveedor</span><strong>${proveedor}</strong></div>
      <div><span>Facturas emitidas</span><strong>${dmy(ymdToIso(r.fechaInicio))}${r.fechaInicio !== r.fechaFin ? ` al ${dmy(ymdToIso(r.fechaFin))}` : ''}</strong></div>
      <div><span>Emitida</span><strong>${esc(emitida)} · ${esc(st.usuario?.usuario || '')}</strong></div>
      <div><span>Facturas en esta guía</span><strong>${g.facturas.length}</strong></div>
    </div>
    <table class="g-tabla">
      <thead><tr>${cols}</tr></thead>
      <tbody>${filas}${totFila}</tbody>
    </table>
    <div class="g-extra">
      <div><span>Bultos entregados:</span><i></i></div>
      <div class="crece"><span>Observaciones / novedades:</span><i></i></div>
    </div>
    <div class="g-firmas">
      <div><b>ENTREGADO POR (transportista)</b><p>Nombre: <i></i></p><p>C.I.: <i></i> Placa: <i></i></p><p class="firma">Firma</p></div>
      <div><b>RECIBIDO POR (tienda)</b><p>Nombre: <i></i></p><p>Fecha y hora: <i></i></p><p class="firma">Firma y sello</p></div>
    </div>
    <footer class="g-pie">Esta hoja reemplaza la entrega de ${g.facturas.length} factura(s) individuales. Las facturas electrónicas están disponibles en el SRI. Escanee el código de cada orden de compra para registrar la recepción.</footer>
  </article>`;
}

function hojaRutaHtml(ruta, gs) {
  const emps = [...new Set(gs.flatMap((g) => g.empresas))].sort();
  return `<article class="hoja hoja-ruta">
    <header class="g-head">
      <div class="g-logos">${logosHtml(emps)}</div>
      <div class="g-titulo"><h2>HOJA DE RUTA · ${esc(ruta)}</h2><p>${esc(st.config.cliente)} · ${dmy(ymdToIso(st.data.rango.fechaInicio))}${st.data.rango.fechaInicio !== st.data.rango.fechaFin ? ` al ${dmy(ymdToIso(st.data.rango.fechaFin))}` : ''}</p></div>
      <div class="g-num"><span>Guías</span><strong>${gs.length}</strong></div>
    </header>
    <div class="g-info">
      <div><span>Transportista</span><strong class="linea"></strong></div>
      <div><span>Placa</span><strong class="linea"></strong></div>
      <div><span>Salida</span><strong class="linea"></strong></div>
    </div>
    <table class="g-tabla">
      <thead><tr><th class="c">#</th><th>Tienda</th><th>Empresa</th><th>Nº guía</th><th class="n">Facturas</th><th class="n">Total</th><th>Hora llegada</th><th>Firma recibido</th></tr></thead>
      <tbody>${gs.map((g, i) => `<tr class="alto"><td class="c">${i + 1}</td><td>${esc(g.codTienda)} - ${esc(g.tienda)}</td><td>${g.empresas.map((e) => esc(empresaDe(e).nombre)).join(' / ')}</td><td class="mono">${esc(g.numGuia)}</td><td class="n">${g.facturas.length}</td><td class="n">${fmt(g.tot.total)}</td><td></td><td></td></tr>`).join('')}
      <tr class="tot"><td colspan="4">TOTAL RUTA</td><td class="n">${gs.reduce((n, g) => n + g.facturas.length, 0)}</td><td class="n">${fmt(gs.reduce((t, g) => t + g.tot.total, 0))}</td><td colspan="2"></td></tr></tbody>
    </table>
  </article>`;
}

function abrirPreview(grupos) {
  if (!grupos.length) return;
  const conResumen = $('#optResumen').checked;
  const porRuta = new Map();
  grupos.forEach((g) => { if (!porRuta.has(g.ruta)) porRuta.set(g.ruta, []); porRuta.get(g.ruta).push(g); });

  let html = '';
  for (const [ruta, gs] of porRuta) {
    if (conResumen && gs.length > 1) html += hojaRutaHtml(ruta, gs);
    html += gs.map(guiaHtml).join('');
  }
  $('#hojas').innerHTML = html;

  const fmtOC = st.config.barcodeFormat;
  let fallos = 0;
  document.querySelectorAll('#hojas svg.bc').forEach((svg) => {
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

  $('#previewInfo').textContent = `${grupos.length} guía(s) · ${grupos.reduce((n, g) => n + g.facturas.length, 0)} facturas${fallos ? ` · ⚠ ${fallos} código(s) no generados` : ''}`;
  $('#app').hidden = true;
  $('#preview').hidden = false;
  ajustarZoomHojas();
  window.scrollTo(0, 0);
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
}

// ---------- CSV ----------
function exportarCsv() {
  const gs = st.sel.size ? st.grupos.filter((g) => st.sel.has(g.key)) : st.grupos;
  const cab = ['Ruta', 'Guia', 'CodTienda', 'Tienda', 'Empresa', 'FechaFactura', 'Factura', 'OrdenCompra', 'Bruto', 'Descuento', 'Neto', 'IVA', 'Total', 'Alertas'];
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const filas = gs.flatMap((g) => g.facturas.map((f) =>
    [g.ruta, g.numGuia, g.codTienda, g.tienda, f.empresa, f.fechaFactura || '', `\t${f.factura}`, `\t${f.ordenCompra}`,
      f.bruto.toFixed(2), f.descuento.toFixed(2), f.neto.toFixed(2), f.iva.toFixed(2), f.total.toFixed(2), f.alertas.join(' | ')].map(q).join(';')));
  const blob = new Blob(['﻿' + [cab.join(';'), ...filas].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `guias_rosado_${st.data.rango.fechaInicio}_${st.data.rango.fechaFin}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}
