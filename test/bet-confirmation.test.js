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
          player: [], dealer: [], stats: { win: 0, loss: 0, tie: 0 }, revision: 0,
          specialBlackjack: url.endsWith('action=new')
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
  element('walletBalance').textContent = '9223372036854775797';
  element('bet').value = '5';
  element('bet').emit('input');
  assert.equal(element('new').disabled, false);
  element('bet').value = '10';
  element('bet').emit('input');
  assert.equal(element('new').disabled, true);
  assert.match(element('betHint').textContent, /premio máximo/);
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
  assert.match(element('message').textContent, /PREMIO TRIPLE/);
});

test('el joker se revela tras ocho segundos y el poder exige una decisión', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../frontend/index.html'), 'utf8');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  const elements = new Map(), timers = [], calls = [];
  function makeElement() {
    const classes = new Set();
    return {
      value: '5', textContent: '', disabled: false, hidden: false, children: [], style: {}, dataset: {},
      classList: { add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value), toggle() {} },
      addEventListener() {},
      setAttribute() {},
      replaceChildren() { this.children = []; },
      append(child) { this.children.push(child); }
    };
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  }
  const context = {
    window: { initOmegaLogin() {}, async loadOmegaAccount() { element('walletBalance').textContent = '90'; return true; } },
    document: { getElementById: element, createElement: makeElement },
    crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' },
    setTimeout(callback, delay) { timers.push({ callback, delay }); },
    fetch: async (url, options) => {
      if (url.endsWith('/assets')) return { ok: true, json: async () => ({}) };
      const action = new URL(url, 'http://localhost').searchParams.get('action');
      calls.push({ action, options });
      return { ok: true, json: async () => ({
        phase: 'play', player: [{ s: 'hearts', r: 'A' }, { s: 'jokers', r: 'red-joker', as: '7' }],
        dealer: [{ s: 'clubs', r: '10' }, { hidden: true }], playerScore: 18, dealerScore: 10,
        stats: { win: 0, loss: 0, tie: 0 }, revision: action === 'power' ? 2 : 1,
        bet: '10', power: action === 'power' ? null : 'hearts'
      }) };
    }
  };
  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 8000);
  const joker = element('player').children[1];
  assert.equal(joker.children[joker.children.length - 1].textContent, '...');
  assert.ok(joker.children.some(child => child.className === 'card-effect spark-effect'));
  assert.equal(element('ps').textContent, '...');
  assert.equal(element('hit').disabled, true);
  timers[0].callback();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(joker.children[joker.children.length - 1].textContent, '¡7!');
  assert.equal(element('powerPanel').hidden, false);
  assert.equal(element('hit').disabled, true);
  element('powerNo').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(JSON.parse(calls.find(call => call.action === 'power').options.body).accept, false);
  assert.equal(element('powerPanel').hidden, true);
  assert.equal(element('hit').disabled, false);
});

test('cada carta especial visible muestra solo su propio efecto', async () => {
  const html = fs.readFileSync(path.join(__dirname, '../frontend/index.html'), 'utf8');
  const script = html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
  const elements = new Map();
  function makeElement() {
    return {
      value: '5', textContent: '', children: [], style: {}, dataset: {},
      classList: { add() {}, remove() {}, toggle() {} },
      addEventListener() {}, setAttribute() {}, replaceChildren() { this.children = []; },
      append(child) { this.children.push(child); }
    };
  }
  function element(id) {
    if (!elements.has(id)) elements.set(id, makeElement());
    return elements.get(id);
  }
  const context = {
    window: { initOmegaLogin() {}, async loadOmegaAccount() { return false; } },
    document: { getElementById: element, createElement: makeElement },
    fetch: async () => ({ ok: true, json: async () => ({}) })
  };
  vm.runInNewContext(script, context);
  await new Promise(resolve => setImmediate(resolve));
  const cases = [
    [{ s: 'jokers', r: 'black-joker', as: 'A' }, 'lightning-effect'],
    [{ s: 'jokers', r: 'red-joker', as: '7' }, 'spark-effect'],
    [{ s: 'diamonds', r: 'A' }, 'stain-effect'],
    [{ s: 'hearts', r: 'A' }, null],
    [{ s: 'diamonds', r: 'A', hidden: true }, null]
  ];
  for (const [data, effect] of cases) {
    context.testCard = data;
    const node = vm.runInNewContext('card(testCard)', context);
    const overlays = node.children.filter(child => child.className?.startsWith('card-effect '));
    assert.equal(overlays.length, effect ? 1 : 0);
    if (effect) assert.equal(overlays[0].className, 'card-effect ' + effect);
  }
});
