'use strict';

const $ = (id) => document.getElementById(id);
const reducido = matchMedia('(prefers-reduced-motion: reduce)').matches;
$('anio').textContent = new Date().getFullYear();

// ---------------- Intro (una vez por sesión del navegador) ----------------
const intro = $('intro');
let introTimer;
function terminarIntro() {
  if (!intro || intro.classList.contains('salir')) return;
  clearTimeout(introTimer);
  intro.classList.add('salir');
  document.body.classList.add('listo');
  setTimeout(() => { intro.remove(); $('usuario').focus(); }, 1000);
}
if (reducido || sessionStorage.getItem('introVista')) {
  intro.remove();
  document.body.classList.add('listo');
  setTimeout(() => $('usuario').focus(), 50);
} else {
  sessionStorage.setItem('introVista', '1');
  introTimer = setTimeout(terminarIntro, 3000);
  intro.addEventListener('click', terminarIntro);
  addEventListener('keydown', terminarIntro, { once: true });
}

// ---------------- Código de barras decorativo ----------------
// Barras pseudoaleatorias que cambian con el número de OC mostrado.
const ocs = ['4618799491', '4618799497', '4618773093', '4618846001', '4618892609'];
let ocIdx = 0;
function dibujarBarras(semilla) {
  const svg = $('barras');
  let x = 0, h = 0;
  for (const c of semilla) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const rnd = () => ((h = (h * 1103515245 + 12345) >>> 0) / 2 ** 32);
  let html = '';
  while (x < 300) {
    const w = 1 + Math.floor(rnd() * 4) * 1.4;
    if (rnd() > 0.42) html += `<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="70"/>`;
    x += w + 1 + rnd() * 2.2;
  }
  svg.innerHTML = html;
}
dibujarBarras(ocs[0]);
if (!reducido) {
  setInterval(() => {
    ocIdx = (ocIdx + 1) % ocs.length;
    dibujarBarras(ocs[ocIdx]);
    $('ocNum').textContent = ocs[ocIdx];
  }, 4800);
}

// ---------------- Inclinación 3D de la tarjeta ----------------
const card = $('card');
card.addEventListener('animationend', (e) => {
  if (e.animationName === 'cardIn') card.classList.add('lista');
});
// Suave: el ángulo se acerca al objetivo en cada cuadro (requestAnimationFrame),
// solo con mouse y solo mientras el puntero está sobre el panel de ingreso.
if (!reducido && matchMedia('(hover: hover) and (pointer: fine)').matches) {
  const panel = card.parentElement;
  let objX = 0, objY = 0, x = 0, y = 0, raf = 0;
  const paso = () => {
    x += (objX - x) * 0.12;
    y += (objY - y) * 0.12;
    if (card.classList.contains('lista')) card.style.transform = `rotateX(${x.toFixed(2)}deg) rotateY(${y.toFixed(2)}deg)`;
    raf = Math.abs(objX - x) > 0.01 || Math.abs(objY - y) > 0.01 ? requestAnimationFrame(paso) : 0;
  };
  const mover = () => { if (!raf) raf = requestAnimationFrame(paso); };
  panel.addEventListener('pointermove', (e) => {
    const r = card.getBoundingClientRect();
    objY = ((e.clientX - (r.left + r.width / 2)) / r.width) * 7;
    objX = -((e.clientY - (r.top + r.height / 2)) / r.height) * 7;
    mover();
  });
  panel.addEventListener('pointerleave', () => { objX = 0; objY = 0; mover(); });
}

// ---------------- Mostrar contraseña / Bloq Mayús ----------------
$('ver').addEventListener('click', () => {
  const c = $('clave');
  const mostrar = c.type === 'password';
  c.type = mostrar ? 'text' : 'password';
  $('ver').classList.toggle('on', mostrar);
  $('ver').setAttribute('aria-label', mostrar ? 'Ocultar contraseña' : 'Mostrar contraseña');
  c.focus();
});
['keydown', 'keyup'].forEach((t) => $('clave').addEventListener(t, (e) => {
  if (e.getModifierState) $('caps').hidden = !e.getModifierState('CapsLock');
}));

// ---------------- Ingreso ----------------
$('frm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('btn');
  const msg = $('msg');
  const usuario = $('usuario').value.trim();
  const clave = $('clave').value;
  if (!usuario || !clave) { msg.textContent = 'Ingrese usuario y contraseña.'; sacudir(); return; }

  btn.disabled = true;
  btn.classList.add('cargando');
  msg.textContent = '';
  try {
    const r = await fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ usuario, clave }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Error ${r.status}`);

    btn.classList.remove('cargando');
    btn.classList.add('ok');
    await espera(reducido ? 0 : 550);
    const b = btn.getBoundingClientRect();
    const s = $('salida');
    s.style.setProperty('--x', `${b.left + b.width / 2}px`);
    s.style.setProperty('--y', `${b.top + b.height / 2}px`);
    requestAnimationFrame(() => s.classList.add('go'));
    await espera(reducido ? 0 : 700);
    location.replace('/');
  } catch (err) {
    btn.classList.remove('cargando');
    btn.disabled = false;
    msg.textContent = err.message;
    $('clave').value = '';
    $('clave').focus();
    sacudir();
  }
});

function sacudir() {
  card.classList.remove('shake');
  void card.offsetWidth;
  card.classList.add('shake');
}
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
