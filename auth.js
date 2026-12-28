// Authentification professeur côté serveur + réinitialisation par e-mail (Resend)
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, 'data', 'admin.json');
const EMAIL = process.env.ADMIN_EMAIL || 'formationsbts@gmail.com';
const sessions = new Map();   // jeton -> expiration
const attempts = new Map();   // ip -> { n, until }
let reset = null, lastMail = 0;

const hash = (pwd, salt) => crypto.scryptSync(String(pwd), salt, 32);
const sha = v => crypto.createHash('sha256').update(String(v)).digest();
function checkPassword(pwd) {
  const env = process.env.ADMIN_PASSWORD;
  if (env) return crypto.timingSafeEqual(sha(pwd), sha(env));
  try {
    const s = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return crypto.timingSafeEqual(hash(pwd, s.salt), Buffer.from(s.hash, 'hex'));
  } catch {
    return false;
  }
}
function isAdmin(req) {
  const m = /(?:^|;\s*)kk_admin=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return !!m && (sessions.get(m[1]) || 0) > Date.now();
}
async function handle(req, res, pathname, readBody, json) {
  if (pathname === '/api/auth/check') return json(200, { ok: isAdmin(req) });
  const body = await readBody(req);
  if (pathname === '/api/auth/login') {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',').pop().trim();
    const a = attempts.get(ip);
    const n = a && a.until > Date.now() ? a.n : 0;
    if (n >= 10) return json(429, { error: 'Trop d’essais. Patientez 10 minutes.' });
    if (!checkPassword(body.password)) {
      attempts.set(ip, { n: n + 1, until: Date.now() + 600000 });
      return json(401, { error: 'Mot de passe incorrect.' });
    }
    attempts.delete(ip);
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, Date.now() + 8 * 3600000);
    const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
    res.setHeader('Set-Cookie', `kk_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=28800${secure}`);
    return json(200, { ok: true });
  }
  if (pathname === '/api/auth/forgot') {
    const base = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL;
    if (!process.env.RESEND_API_KEY || !base) return json(503, { error: 'Envoi d’e-mail non configuré sur le serveur.' });
    if (Date.now() - lastMail < 300000) return json(429, { error: 'Un e-mail vient d’être envoyé. Patientez 5 minutes.' });
    const token = crypto.randomBytes(32).toString('hex');
    reset = { token, until: Date.now() + 900000 };
    try {
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + process.env.RESEND_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          from: process.env.MAIL_FROM || 'KIKABON <onboarding@resend.dev>',
          to: [EMAIL],
          subject: 'KIKABON : réinitialiser le mot de passe',
          text: `Ouvrez ce lien (valable 15 minutes) pour choisir un nouveau mot de passe :\n${base}/reset.html#${token}`,
        }),
      });
      if (!r.ok) throw new Error(await r.text());
    } catch (e) {
      console.error('E-mail non envoyé :', e.message);
      return json(502, { error: 'L’e-mail n’a pas pu être envoyé.' });
    }
    lastMail = Date.now();
    return json(200, { ok: true });
  }
  if (pathname === '/api/auth/reset') {
    if (!reset || reset.until < Date.now() || !crypto.timingSafeEqual(sha(body.token), sha(reset.token))) {
      return json(400, { error: 'Lien expiré ou invalide.' });
    }
    if (String(body.password || '').length < 10) return json(400, { error: '10 caractères minimum.' });
    const salt = crypto.randomBytes(16).toString('hex');
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    fs.writeFileSync(FILE, JSON.stringify({ salt, hash: hash(body.password, salt).toString('hex') }));
    reset = null;
    sessions.clear();
    return json(200, { ok: true });
  }
  return json(404, { error: 'Introuvable' });
}
module.exports = { handle, isAdmin };
