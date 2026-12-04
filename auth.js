// Login con usuarios de Syspro (mismo esquema que el Campus Latina).
//
//   POST {SYSPRO_USERS_URL}  {"user": "...", "pass": "...", "ApiKey": "..."}
//     200 + [ {datos del usuario} ]  -> credenciales válidas
//     200 + []                        -> usuario o contraseña incorrectos
//     401                             -> ApiKey inválida
//
// Las contraseñas NO se guardan aquí: se validan contra Syspro en cada ingreso.
// Puede entrar cualquier usuario que la API de usuarios valide (no hay lista fija aquí).
import crypto from 'node:crypto';

// Se lee al usarse (el .env se carga después de importar este módulo).
const horasSesion = () => Number(process.env.SESION_HORAS) || 10;
const MAX_FALLOS = 5;
const BLOQUEO_MIN = 5;
const COOKIE = 'guias_sid';

const usersUrls = () => [process.env.SYSPRO_USERS_URL, ...(process.env.SYSPRO_USERS_URLS || '').split(',')]
  .map((u) => (u || '').trim()).filter((u, i, a) => u && a.indexOf(u) === i);

const sesiones = new Map();  // token -> { usuario, nombre, expira }
const fallos = new Map();    // usuario -> { n, hasta }

const pick = (row, ...keys) => {
  const low = Object.fromEntries(Object.entries(row).map(([k, v]) => [k.toLowerCase(), v]));
  for (const k of keys) if (low[k] != null && String(low[k]).trim() !== '') return String(low[k]).trim();
  return '';
};
const titulo = (s) => s.toLowerCase().replace(/(^|\s)\S/g, (c) => c.toUpperCase());

function leerCookie(req) {
  const m = (req.headers.cookie || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([a-f0-9]{64})`));
  return m ? m[1] : null;
}

export function sesionDe(req) {
  const token = leerCookie(req);
  const s = token && sesiones.get(token);
  if (!s) return null;
  if (s.expira < Date.now()) { sesiones.delete(token); return null; }
  return s;
}

// Valida contra Syspro. Devuelve { ok, info } o { ok:false, sinConexion:true }.
async function validarSyspro(usuario, clave) {
  for (const url of usersUrls()) {
    try {
      const r = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ user: usuario, pass: clave, ApiKey: process.env.SYSPRO_API_KEY }),
        signal: AbortSignal.timeout(8000),
      });
      if (r.status === 401) { console.error(`[login] Syspro rechazó la ApiKey en ${url}`); continue; }
      if (!r.ok) { console.error(`[login] ${url} -> HTTP ${r.status}`); continue; }
      const data = await r.json();
      const filas = (Array.isArray(data) ? data : data?.data || data?.usuarios || []).filter((x) => x && typeof x === 'object');
      if (!filas.length) return { ok: true, info: null };
      const fila = filas.find((f) => pick(f, 'user', 'usuario', 'username', 'login', 'codigo').toLowerCase() === usuario.toLowerCase()) || filas[0];
      return { ok: true, info: fila };
    } catch (e) {
      console.error(`[login] ${url} -> sin conexión (${e.message})`);
    }
  }
  return { ok: false, sinConexion: true };
}

// ---- Cuenta local de administrador (no depende de Syspro) ----
// ADMIN_CLAVE_HASH = scrypt$<sal hex>$<hash hex>  (generar con: node scripts/clave-admin.js "NuevaClave")
export function hashClave(clave, sal = crypto.randomBytes(16).toString('hex')) {
  return `scrypt$${sal}$${crypto.scryptSync(clave, sal, 64).toString('hex')}`;
}
function claveAdminOk(clave) {
  const [tipo, sal, hash] = String(process.env.ADMIN_CLAVE_HASH || '').split('$');
  if (tipo !== 'scrypt' || !sal || !hash) return false;
  const a = Buffer.from(hash, 'hex');
  const b = crypto.scryptSync(clave, sal, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
const adminUsuario = () => String(process.env.ADMIN_USUARIO || '').trim().toLowerCase();

function abrirSesion(res, usuario, nombre, rol) {
  const token = crypto.randomBytes(32).toString('hex');
  sesiones.set(token, { usuario: usuario.toUpperCase(), nombre, rol, expira: Date.now() + horasSesion() * 3600_000 });
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${horasSesion() * 3600}`);
  console.log(`[login] ingreso: ${usuario} (${rol})`);
  res.json({ usuario: usuario.toUpperCase(), nombre, rol });
}

export function montarAuth(app) {
  if (!usersUrls().length) throw new Error('Falta SYSPRO_USERS_URL en .env');

  // Limpieza periódica de sesiones vencidas
  setInterval(() => {
    const t = Date.now();
    for (const [k, s] of sesiones) if (s.expira < t) sesiones.delete(k);
    for (const [k, f] of fallos) if (f.hasta < t && f.n === 0) fallos.delete(k);
  }, 15 * 60_000).unref();

  app.post('/api/login', async (req, res) => {
    // Se envía a Syspro tal como se escribió (igual que el Campus); en minúsculas solo para el control de intentos.
    const usuarioTal = String(req.body?.usuario || '').trim();
    const usuario = usuarioTal.toLowerCase();
    const clave = String(req.body?.clave || '');
    const NO = 'Usuario o contraseña incorrectos.';
    if (!usuario || !clave) return res.status(400).json({ error: 'Ingrese usuario y contraseña.' });

    const f = fallos.get(usuario);
    if (f && f.hasta > Date.now()) {
      return res.status(429).json({ error: `Demasiados intentos fallidos. Espere ${Math.ceil((f.hasta - Date.now()) / 60000)} minuto(s).` });
    }
    const fallar = () => {
      const x = fallos.get(usuario) || { n: 0, hasta: 0 };
      x.n += 1;
      if (x.n >= MAX_FALLOS) { x.hasta = Date.now() + BLOQUEO_MIN * 60_000; x.n = 0; }
      fallos.set(usuario, x);
      console.warn(`[login] intento fallido: ${usuario}`);
      return res.status(401).json({ error: NO });
    };

    if (adminUsuario() && usuario === adminUsuario()) {
      if (!claveAdminOk(clave)) return fallar();
      fallos.delete(usuario);
      return abrirSesion(res, usuario, 'Administrador', 'admin');
    }

    // Cualquier otro usuario se valida contra la API de usuarios de Syspro.
    const r = await validarSyspro(usuarioTal, clave);
    if (!r.ok) return res.status(503).json({ error: 'No se pudo conectar con Syspro para validar el usuario. ¿Está conectado a la VPN?' });
    if (!r.info) {
      // Diagnóstico sin revelar la clave
      console.warn(`[login] Syspro respondió [] para "${usuarioTal}"${clave !== clave.trim() ? ' (la clave tiene espacios al inicio o al final)' : ''}`);
      return fallar();
    }

    fallos.delete(usuario);
    const nombre = titulo(pick(r.info, 'nombre', 'name', 'nombres', 'nombre_completo', 'fullname') || usuario);
    const rol = pick(r.info, 'rol', 'role', 'cargo', 'perfil').toLowerCase() || 'usuario';
    abrirSesion(res, usuario, nombre, rol);
  });

  app.post('/api/logout', (req, res) => {
    const token = leerCookie(req);
    if (token) sesiones.delete(token);
    res.setHeader('Set-Cookie', `${COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    res.json({ ok: true });
  });

  // Todo lo demás requiere sesión, excepto la pantalla de login y sus recursos.
  const PUBLICO = /^\/(login\.html|login\.js|login\.css|styles\.css|img\/[\w.-]+)$/;
  app.use((req, res, next) => {
    if (PUBLICO.test(req.path)) return next();
    const s = sesionDe(req);
    if (s) { req.sesion = s; return next(); }
    if (req.path.startsWith('/api/')) return res.status(401).json({ error: 'Sesión expirada. Vuelva a ingresar.' });
    return res.redirect('/login.html');
  });

  app.get('/api/me', (req, res) => res.json({ usuario: req.sesion.usuario, nombre: req.sesion.nombre, rol: req.sesion.rol }));
}
