'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('la apuesta solo se envía al confirmar el importe revisado', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../frontend/index.html'), 'utf8');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) {
      const events = {};
      elements.set(id, {
        value: id === 'bet' ? '5' : '', textContent: '', disabled: false, hidden: false,
        open: false, children: [], style: {}, dataset: {},
        classList: { add() {}, remove() {}, toggle() {} },
        addEventListener(name, callback) { events[name] = callback; },
        emit(name) { if (events[name]) events[name](); },
        showModal() { this.open = true; },
        close() { this.open = false; this.emit('close'); },
        replaceChildren() { this.children = []; },
        append(child) { this.children.push(child); }
      });
    }
    return elements.get(id);
  }
  const calls = [];
  const window = {
    initOmegaLogin() {},
    async loadOmegaAccount() { element('walletBalance').textContent = '20'; return true; }
  };
  const context = {
    window, document: { getElementById: element, createElement: () => element(Symbol()) },
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    fetch: async (url, options) => {
      calls.push({ url, options });
      if (url === '/blackjack/api/assets') return { ok: true, json: async () => ({}) };
      return {
        ok: true,
        json: async () => ({
          phase: url.endsWith('action=new') ? 'done' : 'idle', result: 'win',
          player: [], dealer: [], stats: { win: 0, loss: 0, tie: 0 }, revision: 0
        })
      };
    }
  };
  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('new').disabled, false);

  element('walletBalance').textContent = '4';
  element('bet').emit('input');
  assert.equal(element('new').disabled, true);
  element('walletBalance').textContent = '20';
  element('bet').value = '10';
  element('bet').emit('input');

  element('new').onclick();
  assert.equal(element('betDialog').open, true);
  assert.equal(element('confirmAmount').textContent, '10');
  assert.equal(element('confirmRemaining').textContent, '10 OmegaCoin');
  assert.equal(calls.filter(call => call.url.endsWith('action=new')).length, 0);
  element('cancelBet').onclick();
  assert.equal(element('betDialog').open, false);
  assert.equal(calls.filter(call => call.url.endsWith('action=new')).length, 0);

  element('new').onclick();
  element('bet').value = '15';
  element('confirmBet').onclick();
  assert.equal(element('betConfirmError').hidden, false);
  assert.equal(calls.filter(call => call.url.endsWith('action=new')).length, 0);
  element('cancelBet').onclick();

  element('bet').value = '10';
  element('bet').emit('input');
  element('new').onclick();
  element('confirmBet').onclick();
  await new Promise(resolve => setImmediate(resolve));
  const requests = calls.filter(call => call.url.endsWith('action=new'));
  assert.equal(requests.length, 1);
  assert.equal(JSON.parse(requests[0].options.body).bet, '10');
});
