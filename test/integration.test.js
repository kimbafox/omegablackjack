'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { server } = require('../backend/server');

const listening = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
after(() => server.close());

test('el servidor conserva el prefijo y protege el estado del juego', async () => {
  await listening;
  const base = `http://127.0.0.1:${server.address().port}`;
  let response = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/blackjack/');
  response = await fetch(`${base}/`);
  assert.equal(response.url, `${base}/blackjack/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  response = await fetch(`${base}/api/profile/wallet`);
  assert.equal(response.status, 404);
  response = await fetch(`${base}/blackjack/api/game?action=new`, {
    method: 'POST', headers: { origin: 'https://otro.example' }
  });
  assert.equal(response.status, 403);
  response = await fetch(`${base}/blackjack/api/game?action=new`, { method: 'POST' });
  assert.equal(response.status, 200);
  const cookie = response.headers.get('set-cookie');
  assert.match(cookie, /HttpOnly; SameSite=Strict; Path=\/blackjack/);
  const game = await response.json();
  assert.equal(game.player.length, 2);
  if (game.phase === 'play') assert.deepEqual(game.dealer[1], { hidden: true });
  response = await fetch(`${base}/blackjack/api/game?action=state`, {
    method: 'POST', headers: { cookie: cookie.split(';')[0] }
  });
  assert.deepEqual(await response.json(), game);
  response = await fetch(`${base}/blackjack/api/assets`);
  const assets = await response.json();
  assert.equal(Object.keys(assets).length, 54);
  assert.ok(Object.values(assets).every(value => value.startsWith('/blackjack/')));
});

function account(responses) {
  const ids = ['accountStatus', 'loginLink', 'wallet', 'refreshWallet', 'walletMovements', 'walletBalance'];
  const elements = Object.fromEntries(ids.map(id => [id, {
    hidden: false, disabled: false, textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); }
  }]));
  const calls = [];
  const context = {
    window: {}, console: { error() {} },
    document: { getElementById: id => elements[id], createElement: () => ({ textContent: '' }) },
    fetch: async (url, options) => {
      calls.push({ url, options });
      const next = responses.shift();
      assert.ok(next, `Solicitud inesperada: ${url}`);
      return { status: next.status, ok: next.status >= 200 && next.status < 300, json: async () => next.body };
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../frontend/account.js'), 'utf8'), context);
  return { elements, calls, load: context.window.loadOmegaAccount };
}

test('verifica sesión antes de mostrar la billetera y trata datos como texto', async () => {
  const app = account([
    { status: 200, body: { user: { id: 'usuario' } } },
    { status: 200, body: { balance: '123.45', movements: [{ amount: '-2', reason: '<img>', created_at: '2026-01-01' }] } }
  ]);
  assert.equal(await app.load(), true);
  assert.deepEqual(app.calls.map(call => call.url), ['/api/me', '/api/profile/wallet']);
  assert.equal(app.calls[1].options.credentials, 'same-origin');
  assert.equal(app.elements.walletBalance.textContent, '123.45');
  assert.match(app.elements.walletMovements.children[0].textContent, /<img>/);
  assert.equal(app.elements.wallet.hidden, false);
});

test('no consulta la billetera sin sesión y muestra acceso al login', async () => {
  for (const response of [{ status: 401 }, { status: 200, body: { user: null } }]) {
    const app = account([response]);
    assert.equal(await app.load(), false);
    assert.equal(app.calls.length, 1);
    assert.equal(app.elements.loginLink.hidden, false);
    assert.equal(app.elements.wallet.hidden, true);
  }
});

test('una billetera inválida o sesión caducada nunca muestra un saldo', async () => {
  for (const response of [{ status: 200, body: { balance: '10' } }, { status: 401 }]) {
    const app = account([{ status: 200, body: { id: 'usuario' } }, response]);
    assert.equal(await app.load(), false);
    assert.equal(app.elements.wallet.hidden, true);
    assert.ok(app.elements.accountStatus.textContent);
    assert.equal(app.elements.refreshWallet.disabled, false);
  }
});
