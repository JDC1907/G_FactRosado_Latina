// Genera el hash de la contraseña del administrador para ADMIN_CLAVE_HASH en .env
//   node scripts/clave-admin.js "NuevaClave"
import { hashClave } from '../auth.js';

const clave = process.argv[2];
if (!clave || clave.length < 10) {
  console.error('Uso: node scripts/clave-admin.js "NuevaClave"   (mínimo 10 caracteres)');
  process.exit(1);
}
console.log(`ADMIN_CLAVE_HASH=${hashClave(clave)}`);
