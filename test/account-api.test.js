'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const bcrypt = require('bcrypt');
const { createAccountApi, configuration } = require('../backend/account');

test('inicio, Google y billetera solo para el usuario autenticado', async t => {
  const first = {
    id: '11111111-1111-4111-8111-111111111111', nickname: 'primero',
    email: 'primero@example.test', password_hash: await bcrypt.hash('contraseña-prueba', 10),
    google_sub: 'google-primero', session_version: 0
  };
  const second = {
    id: '22222222-2222-4222-8222-222222222222', nickname: 'segundo',
    email: 'segundo@example.test', password_hash: null, google_sub: 'google-segundo', session_version: 0
  };
  const users = [first, second];
  const sessions = new Map();
  let failRevocation = false;
  const pool = {
    async query(sql, params) {
      if (sql.includes('LOWER(email)')) return { rows: users.filter(u => u.email === params[0]) };
      if (sql.includes('google_sub')) return { rows: users.filter(u => u.google_sub === params[0]) };
      if (sql.startsWith('INSERT INTO blackjack_sessions')) {
        sessions.set(params[0], { userId: params[1], expires: params[2] });
        return { rows: [] };
      }
      if (sql.startsWith('DELETE FROM blackjack_sessions')) {
        if (sql.includes('WHERE id =')) {
          if (failRevocation) throw new Error('Database unavailable');
          if (sessions.get(params[0])?.userId === params[1]) sessions.delete(params[0]);
        } else {
          for (const [id, session] of sessions) if (session.userId === params[0] && session.expires <= new Date()) sessions.delete(id);
        }
        return { rows: [] };
      }
      if (sql.includes('FROM users WHERE id')) return { rows: users.filter(u => u.id === params[0] && u.session_version === params[1] && sessions.get(params[2])?.userId === u.id && sessions.get(params[2]).expires > new Date()) };
      if (sql.includes('FROM omega_wallets')) return { rows: [{ id: params[0], balance: params[0] === first.id ? '9007199254740993' : '5' }] };
      if (sql.includes('FROM omega_movements')) {
        assert.match(sql, /ORDER BY created_at DESC, id DESC LIMIT 10/);
        return { rows: Array.from({ length: 10 }, () => ({ amount: '2', balanceAfter: '5', reason: params[0], date: '2026-01-01' })) };
      }
      throw new Error('Consulta inesperada');
    }
  };
  let handler;
  const server = http.createServer((req, res) => handler(req, res, new URL(req.url, 'http://localhost').pathname));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  handler = createAccountApi({
    pool, secret: 'a'.repeat(48), googleClientId: 'test-client', origin: base,
    production: false, verifyGoogle: async token => {
      if (token !== 'valid') throw new Error('invalid');
      return { sub: second.google_sub };
    }
  });
  const post = (route, data, origin = base, cookie = '') => fetch(base + route, {
    method: 'POST', headers: { origin, cookie, 'content-type': 'application/json' }, body: JSON.stringify(data)
  });

  assert.equal((await fetch(base + '/api/profile/wallet')).status, 401);
  assert.equal((await post('/api/auth/login', { email: first.email, password: 'contraseña-prueba' }, 'https://otro.example')).status, 403);
  assert.equal((await post('/api/auth/login', { email: first.email, password: 'incorrecta' })).status, 401);
  let response = await post('/api/auth/login', { email: first.email, password: 'contraseña-prueba' });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie').split(';')[0];
  assert.match(response.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  response = await fetch(base + '/api/profile/wallet?user_id=' + second.id, { headers: { cookie } });
  assert.equal(response.status, 200);
  const wallet = await response.json();
  assert.equal(wallet.balance, '9007199254740993');
  assert.equal(wallet.movements.length, 10);
  assert.equal(wallet.movements[0].reason, first.id);

  first.session_version++;
  assert.equal((await fetch(base + '/api/me', { headers: { cookie } })).status, 401);
  assert.equal((await post('/api/auth/google', { credential: 'invalid' })).status, 401);
  response = await post('/api/auth/google', { credential: 'valid' });
  assert.equal(response.status, 200);
  const googleCookie = response.headers.get('set-cookie').split(';')[0];
  response = await fetch(base + '/api/profile/wallet', { headers: { cookie: googleCookie } });
  assert.equal((await response.json()).balance, '5');
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: googleCookie + 'x' } })).status, 401);
  response = await post('/api/auth/google', { credential: 'valid' });
  const otherCookie = response.headers.get('set-cookie').split(';')[0];
  failRevocation = true;
  response = await post('/api/auth/logout', {}, base, googleCookie);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('set-cookie'), null);
  failRevocation = false;
  response = await post('/api/auth/logout', {}, 'https://otro.example', googleCookie);
  assert.equal(response.status, 403);
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: googleCookie } })).status, 200);
  response = await post('/api/auth/logout', {}, base, googleCookie);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: googleCookie } })).status, 401);
  assert.equal((await fetch(base + '/api/me', { headers: { cookie: otherCookie } })).status, 200);
});

test('la configuración exige secretos y origen HTTPS en producción', () => {
  const invalid = configuration({ NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://example.test' });
  assert.ok(invalid.missing.some(value => value.startsWith('DATABASE_URL')));
  assert.ok(invalid.missing.some(value => value.startsWith('SESSION_SECRET')));
  assert.ok(invalid.missing.some(value => value.startsWith('PUBLIC_ORIGIN')));
  const valid = configuration({
    NODE_ENV: 'production', PUBLIC_ORIGIN: 'https://example.test',
    DATABASE_URL: 'postgres://example', SESSION_SECRET: 's'.repeat(32), GOOGLE_CLIENT_ID: 'test'
  });
  assert.deepEqual(valid.missing, []);
});
