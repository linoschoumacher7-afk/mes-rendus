// Chiffrement AES-256-GCM de la session Brightspace (cookies) avant de la stocker.
import crypto from 'node:crypto';

function key() {
  const k = Buffer.from(process.env.SESSION_KEY || '', 'base64');
  if (k.length !== 32) throw new Error('SESSION_KEY absente ou invalide (32 octets en base64 attendus)');
  return k;
}

export function encrypt(obj) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}

export function decrypt(text) {
  const b = Buffer.from(text, 'base64');
  const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return JSON.parse(Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'));
}

// Empreinte non réversible des identifiants : sert à ne pas réessayer un mot de passe déjà refusé
// (pour éviter de bloquer le compte Microsoft).
export function fingerprint(email, password) {
  return crypto.createHash('sha256').update(`${email}\u0000${password}`).digest('hex').slice(0, 24);
}
