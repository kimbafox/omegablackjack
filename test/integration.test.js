'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { server } = require('../backend/server');

const listening = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
after(() => server.close());

test('el servidor conserva el prefijo y falla sin configuración de juego', async () => {
  await listening;
  const base = `http://127.0.0.1:${server.address().port}`;
  let response = await fetch(`${base}/`, { redirect: 'manual' });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/blackjack/');
  response = await fetch(`${base}/`);
  assert.equal(response.url, `${base}/blackjack/`);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const previous = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    const secure = await fetch(`${base}/blackjack/`);
    assert.equal(secure.headers.get('strict-transport-security'), 'max-age=31536000');
  } finally {
    if (previous === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous;
  }
  response = await fetch(`${base}/api/profile/wallet`);
  assert.equal(response.status, 503);
  response = await fetch(`${base}/blackjack/api/game?action=new`, { method: 'POST' });
  assert.equal(response.status, 503);
  response = await fetch(`${base}/blackjack/api/assets`);
  const assets = await response.json();
  assert.equal(Object.keys(assets).length, 54);
  assert.ok(Object.values(assets).every(value => value.startsWith('/blackjack/')));
});

function account(responses) {
  const ids = ['accountStatus', 'loginPanel', 'logout', 'wallet', 'refreshWallet', 'walletMovements', 'walletBalance', 'summaryBalance'];
  const element = () => ({
    hidden: false, disabled: false, textContent: '', children: [],
    replaceChildren() { this.children = []; },
    append(...children) { this.children.push(...children); }
  });
  const elements = Object.fromEntries(ids.map(id => [id, element()]));
  const calls = [];
  const context = {
    window: {}, console: { error() {} },
    document: { getElementById: id => elements[id], createElement: element },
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
    { status: 200, body: { claimed: true } },
    { status: 200, body: { balance: 123, movements: [{ amount: -2, balanceAfter: 123, reason: '<img>', date: '2026-01-01T00:00:00.000Z' }] } }
  ]);
  assert.equal(await app.load(), true);
  assert.deepEqual(app.calls.map(call => call.url), ['/api/me', '/api/profile/daily', '/api/profile/wallet']);
  assert.equal(app.calls[1].options.credentials, 'same-origin');
  assert.match(app.elements.accountStatus.textContent, /20 OmegaCoin/);
  assert.equal(app.elements.walletBalance.textContent, '123');
  assert.equal(app.elements.walletMovements.children[0].children[0].children[0].textContent, '<img>');
  assert.equal(app.elements.walletMovements.children[0].children[1].textContent, '-2');
  assert.equal(app.elements.summaryBalance.textContent, '123');
  assert.equal(app.elements.wallet.hidden, false);
});

test('el historial presenta solo diez movimientos y distingue los abonos', async () => {
  const movements = Array.from({ length: 12 }, (_, i) => ({
    amount: String(i + 1), reason: `Movimiento ${i}`, date: '2026-01-01T00:00:00.000Z'
  }));
  const app = account([
    { status: 200, body: { id: 'usuario' } },
    { status: 200, body: { claimed: false } },
    { status: 200, body: { balance: '100', movements } }
  ]);
  assert.equal(await app.load(), true);
  assert.equal(app.elements.walletMovements.children.length, 10);
  assert.equal(app.elements.walletMovements.children[0].children[1].textContent, '+1');
  assert.equal(app.elements.walletMovements.children[9].children[0].children[0].textContent, 'Movimiento 9');
});

test('no muestra saldo en el encabezado si el historial es inválido', async () => {
  const app = account([
    { status: 200, body: { id: 'usuario' } },
    { status: 200, body: { claimed: false } },
    { status: 200, body: { balance: '100', movements: [{ amount: '5', reason: 'Prueba' }] } }
  ]);
  assert.equal(await app.load(), false);
  assert.equal(app.elements.summaryBalance.textContent, '—');
  assert.equal(app.elements.wallet.hidden, true);
});

test('no consulta la billetera sin sesión y muestra acceso al login', async () => {
  for (const response of [{ status: 401 }, { status: 200, body: { user: null } }]) {
    const app = account([response]);
    assert.equal(await app.load(), false);
    assert.equal(app.calls.length, 1);
    assert.equal(app.elements.loginPanel.hidden, false);
    assert.equal(app.elements.wallet.hidden, true);
  }
});

test('una billetera inválida o sesión caducada nunca muestra un saldo', async () => {
  for (const response of [{ status: 200, body: { balance: '10' } }, { status: 200, body: { balance: 9007199254740992, movements: [] } }, { status: 401 }]) {
    const app = account([{ status: 200, body: { id: 'usuario' } }, { status: 200, body: { claimed: false } }, response]);
    assert.equal(await app.load(), false);
    assert.equal(app.elements.wallet.hidden, true);
    assert.ok(app.elements.accountStatus.textContent);
    assert.equal(app.elements.refreshWallet.disabled, false);
  }
});

test('una sesión activa puede cerrarse si falla la consulta de billetera', async () => {
  const app = account([{ status: 200, body: { id: 'usuario' } }, { status: 200, body: { claimed: false } }, { status: 503 }]);
  assert.equal(await app.load(), false);
  assert.equal(app.elements.wallet.hidden, true);
  assert.equal(app.elements.logout.hidden, false);
});

test('si el saldo máximo impide el regalo, permite consultar la billetera', async () => {
  const app = account([
    { status: 200, body: { id: 'usuario' } },
    { status: 409, body: { error: 'El saldo excedería el máximo permitido.' } },
    { status: 200, body: { balance: '9223372036854775807', movements: [] } }
  ]);
  assert.equal(await app.load(), true);
  assert.equal(app.elements.wallet.hidden, false);
  assert.match(app.elements.accountStatus.textContent, /máximo/);
});
