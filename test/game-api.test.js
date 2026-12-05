'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { createGameApi } = require('../backend/game');

test('las apuestas y el regalo exigen sesión y mismo origen', async t => {
  const auth = {
    origin: 'https://game.example',
    currentUser: async () => null,
    readBody: async () => { throw new Error('No debe leer el cuerpo sin sesión'); }
  };
  const handler = createGameApi(null, auth);
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    handler(req, res, url.pathname, url.searchParams.get('action'));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  for (const route of ['/blackjack/api/game?action=new', '/api/profile/daily']) {
    let response = await fetch(base + route, { method: 'POST', headers: { origin: 'https://otro.example' } });
    assert.equal(response.status, 403);
    response = await fetch(base + route, { method: 'POST', headers: { origin: auth.origin } });
    assert.equal(response.status, 401);
    response = await fetch(base + route, { method: 'GET' });
    assert.equal(response.status, 405);
  }
});
