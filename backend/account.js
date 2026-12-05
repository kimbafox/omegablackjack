'use strict';

const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { OAuth2Client } = require('google-auth-library');
const { Pool } = require('pg');

const sessionSeconds = 30 * 60;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dummyHash = '$2b$11$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

function configuration(env) {
  const missing = [];
  if (!env.DATABASE_URL) missing.push('DATABASE_URL');
  if (!env.SESSION_SECRET || Buffer.byteLength(env.SESSION_SECRET) < 32) missing.push('SESSION_SECRET (mínimo 32 bytes)');
  if (!env.GOOGLE_CLIENT_ID) missing.push('GOOGLE_CLIENT_ID');
  let origin;
  try {
    const url = new URL(env.PUBLIC_ORIGIN);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== env.PUBLIC_ORIGIN ||
        (env.NODE_ENV === 'production' && url.protocol !== 'https:')) throw new Error();
    origin = url.origin;
  } catch {
    missing.push('PUBLIC_ORIGIN (origen completo, HTTPS en producción)');
  }
  return { missing, origin };
}

function createAccountApi({ pool, secret, googleClientId, origin, production, verifyGoogle } = {}) {
  const client = verifyGoogle ? null : new OAuth2Client(googleClientId);
  const cookieName = production ? '__Host-blackjack_session' : 'blackjack_session';
  const attempts = new Map();
  const cookie = (value, maxAge) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${production ? '; Secure' : ''}`;
  const json = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  };
  function limited(key, max) {
    const now = Date.now();
    for (const [k, item] of attempts) if (item.until <= now) attempts.delete(k);
    if (!attempts.has(key) && attempts.size >= 10000) return true;
    const item = attempts.get(key) || { count: 0, until: now + 15 * 60 * 1000 };
    item.count++;
    attempts.set(key, item);
    return item.count > max;
  }
  async function body(req) {
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) {
      const error = new Error('Se requiere JSON.'); error.status = 415; throw error;
    }
    let text = '';
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 8192) {
        const error = new Error('Solicitud demasiado grande.'); error.status = 413; throw error;
      }
      text += chunk.toString('utf8');
    }
    try {
      const result = JSON.parse(text);
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
      return result;
    } catch {
      const error = new Error('JSON inválido.'); error.status = 400; throw error;
    }
  }
  async function startSession(res, user) {
    const id = crypto.randomUUID();
    const expires = Math.floor(Date.now() / 1000) + sessionSeconds;
    const token = jwt.sign({ sv: user.session_version, exp: expires }, secret, {
      algorithm: 'HS256', subject: user.id, issuer: 'blackjack', audience: 'blackjack', jwtid: id
    });
    await pool.query('DELETE FROM blackjack_sessions WHERE user_id = $1 AND expires_at <= NOW()', [user.id]);
    await pool.query('INSERT INTO blackjack_sessions (id, user_id, expires_at) VALUES ($1, $2, $3)', [id, user.id, new Date(expires * 1000)]);
    res.setHeader('Set-Cookie', cookie(token, sessionSeconds));
  }
  function sessionPayload(req) {
    const parts = (req.headers.cookie || '').split(';');
    const matches = parts.map(part => part.trim()).filter(part => part.startsWith(cookieName + '='));
    if (matches.length !== 1) return null;
    let payload;
    try {
      payload = jwt.verify(matches[0].slice(cookieName.length + 1), secret, {
        algorithms: ['HS256'], issuer: 'blackjack', audience: 'blackjack'
      });
    } catch (error) {
      if (error instanceof jwt.JsonWebTokenError) return null;
      throw error;
    }
    if (!payload || !uuid.test(payload.sub || '') || !uuid.test(payload.jti || '') || !Number.isInteger(payload.sv)) return null;
    return payload;
  }
  async function currentUser(req) {
    const payload = sessionPayload(req);
    if (!payload) return null;
    const result = await pool.query(
      `SELECT id, nickname, session_version FROM users WHERE id = $1 AND is_active = TRUE AND session_version = $2
       AND EXISTS (SELECT 1 FROM blackjack_sessions WHERE id = $3 AND user_id = $1 AND expires_at > NOW())`,
      [payload.sub, payload.sv, payload.jti]
    );
    return result.rows[0] || null;
  }
  async function handle(req, res, route) {
    if (!['/api/auth/config', '/api/auth/login', '/api/auth/google', '/api/auth/logout', '/api/me', '/api/profile/wallet'].includes(route)) return false;
    try {
      if (req.method === 'POST') {
        if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site') {
          json(res, 403, { error: 'Origen no autorizado.' }); return true;
        }
      }
      if (route === '/api/auth/config' && req.method === 'GET') {
        json(res, 200, { googleClientId }); return true;
      }
      if ((route === '/api/auth/login' || route === '/api/auth/google') && req.method === 'POST') {
        if (limited('ip:' + req.socket.remoteAddress, 100)) {
          json(res, 429, { error: 'Demasiados intentos. Espera 15 minutos.' }); return true;
        }
        const input = await body(req);
        let user;
        if (route === '/api/auth/login') {
          const email = typeof input.email === 'string' ? input.email.trim().toLowerCase() : '';
          const password = typeof input.password === 'string' ? input.password : '';
          if (!email || email.length > 254 || !password || Buffer.byteLength(password) > 72) {
            json(res, 400, { error: 'Correo o contraseña inválidos.' }); return true;
          }
          const key = 'account:' + crypto.createHash('sha256').update(email).digest('hex');
          if (limited(key, 10)) { json(res, 429, { error: 'Demasiados intentos. Espera 15 minutos.' }); return true; }
          const result = await pool.query(
            'SELECT id, nickname, password_hash, session_version FROM users WHERE LOWER(email) = $1 AND is_active = TRUE',
            [email]
          );
          user = result.rows[0];
          const valid = await bcrypt.compare(password, user && user.password_hash ? user.password_hash : dummyHash);
          if (!user || !user.password_hash || !valid) {
            json(res, 401, { error: 'Correo o contraseña incorrectos. Si tu cuenta usa Google, entra con Google.' }); return true;
          }
          attempts.delete(key);
        } else {
          if (typeof input.credential !== 'string' || !input.credential || input.credential.length > 4096) {
            json(res, 400, { error: 'Credencial de Google inválida.' }); return true;
          }
          let payload;
          try {
            payload = verifyGoogle
              ? await verifyGoogle(input.credential)
              : (await client.verifyIdToken({ idToken: input.credential, audience: googleClientId })).getPayload();
          } catch (error) {
            console.error('[auth] No se pudo verificar la credencial de Google.');
            if (error.code || (error.response && error.response.status >= 500)) {
              json(res, 503, { error: 'El servicio de Google no está disponible. Inténtalo más tarde.' }); return true;
            }
            json(res, 401, { error: 'No se pudo verificar la cuenta de Google. Inténtalo de nuevo.' }); return true;
          }
          if (!payload || typeof payload.sub !== 'string' || !payload.sub) {
            json(res, 401, { error: 'Credencial de Google inválida.' }); return true;
          }
          const result = await pool.query(
            'SELECT id, nickname, session_version FROM users WHERE google_sub = $1 AND is_active = TRUE',
            [payload.sub]
          );
          user = result.rows[0];
          if (!user) { json(res, 401, { error: 'Esta cuenta de Google no está vinculada a OMEGANETICS.' }); return true; }
        }
        await startSession(res, user);
        json(res, 200, { user: { id: user.id, nickname: user.nickname } }); return true;
      }
      if (route === '/api/auth/logout' && req.method === 'POST') {
        const payload = sessionPayload(req);
        if (payload) await pool.query('DELETE FROM blackjack_sessions WHERE id = $1 AND user_id = $2', [payload.jti, payload.sub]);
        res.setHeader('Set-Cookie', cookie('', 0));
        json(res, 200, { ok: true }); return true;
      }
      if ((route === '/api/me' || route === '/api/profile/wallet') && req.method === 'GET') {
        const user = await currentUser(req);
        if (!user) { json(res, 401, { error: 'Debes iniciar sesión.' }); return true; }
        if (route === '/api/me') {
          json(res, 200, { user: { id: user.id, nickname: user.nickname } }); return true;
        }
        const wallet = await pool.query('SELECT id, balance::text AS balance FROM omega_wallets WHERE user_id = $1', [user.id]);
        if (!wallet.rows[0]) { json(res, 404, { error: 'No existe una billetera para esta cuenta.' }); return true; }
        const moves = await pool.query(
          'SELECT amount::text AS amount, balance_after::text AS "balanceAfter", reason, created_at AS date FROM omega_movements WHERE wallet_id = $1 ORDER BY created_at DESC, id DESC LIMIT 10',
          [wallet.rows[0].id]
        );
        json(res, 200, { balance: wallet.rows[0].balance, movements: moves.rows }); return true;
      }
      json(res, 405, { error: 'Método no permitido.' }); return true;
    } catch (error) {
      if (error.status) { json(res, error.status, { error: error.message }); return true; }
      console.error('[account] Error al procesar la solicitud:', error.code || error.name);
      json(res, 503, { error: 'No se pudo procesar la solicitud. Inténtalo más tarde.' }); return true;
    }
  }
  handle.currentUser = currentUser;
  handle.readBody = body;
  handle.origin = origin;
  return handle;
}

function fromEnvironment(env) {
  const config = configuration(env);
  if (config.missing.length) return { error: 'Configuración incompleta: ' + config.missing.join(', ') };
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  pool.on('error', error => console.error('[database] Error de conexión:', error.code || error.name));
  return {
    pool,
    handler: createAccountApi({
      pool, secret: env.SESSION_SECRET, googleClientId: env.GOOGLE_CLIENT_ID,
      origin: config.origin, production: env.NODE_ENV === 'production'
    })
  };
}

module.exports = { createAccountApi, fromEnvironment, configuration };
