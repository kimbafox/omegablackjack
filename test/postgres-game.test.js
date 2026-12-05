'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const http = require('node:http');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { Pool } = require('pg');
const { initialize, claimDaily, act } = require('../backend/game');
const { createAccountApi } = require('../backend/account');

test('PostgreSQL: regalos, apuestas, reintentos y partidas persistentes', { skip: !process.env.TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.TEST_DATABASE_URL);
  if (!['localhost', '127.0.0.1'].includes(url.hostname) || url.pathname !== '/blackjack_test') {
    throw new Error('Las pruebas requieren una base local aislada llamada blackjack_test.');
  }
  const schema = 'blackjack_test_' + crypto.randomBytes(8).toString('hex');
  const admin = new Pool({ connectionString: process.env.TEST_DATABASE_URL });
  await admin.query(`CREATE SCHEMA ${schema}`);
  const pool = new Pool({ connectionString: process.env.TEST_DATABASE_URL, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
  });
  await pool.query(`
    CREATE TABLE users (
      id UUID PRIMARY KEY, nickname TEXT NOT NULL DEFAULT '', session_version INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE, email TEXT, password_hash TEXT, google_sub TEXT
    );
    CREATE TABLE omega_wallets (
      id UUID PRIMARY KEY, user_id UUID UNIQUE NOT NULL REFERENCES users(id),
      balance BIGINT NOT NULL CHECK (balance >= 0), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE TABLE omega_movements (
      id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      wallet_id UUID NOT NULL REFERENCES omega_wallets(id), amount BIGINT NOT NULL CHECK (amount <> 0),
      balance_after BIGINT NOT NULL CHECK (balance_after >= 0), reason TEXT NOT NULL, actor_id UUID REFERENCES users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const first = crypto.randomUUID(), second = crypto.randomUUID(), overflow = crypto.randomUUID();
  for (const [user, balance] of [[first, '100'], [second, '0'], [overflow, '9223372036854775807']]) {
    await pool.query('INSERT INTO users (id) VALUES ($1)', [user]);
    await pool.query('INSERT INTO omega_wallets (id, user_id, balance) VALUES ($1, $2, $3)', [crypto.randomUUID(), user, balance]);
  }
  await Promise.all([initialize(pool), initialize(pool)]);
  const rewards = await Promise.all(Array.from({ length: 12 }, () => claimDaily(pool, first)));
  assert.equal(rewards.filter(value => value.claimed).length, 1);
  let wallet = (await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id = $1', [first])).rows[0];
  assert.equal(wallet.balance, '120');

  const state = await act(pool, first, 'state', {});
  const input = { bet: '10', revision: state.revision, requestId: crypto.randomUUID() };
  const results = await Promise.all(Array.from({ length: 8 }, () => act(pool, first, 'new', input)));
  let game = results[0];
  assert.ok(results.every(item => item.revision === 1));
  assert.equal('deck' in game, false);
  if (game.phase === 'play') {
    assert.deepEqual(game.dealer[1], { hidden: true });
    while (game.power) {
      game = await act(pool, first, 'power', { revision: game.revision, requestId: crypto.randomUUID(), accept: false });
    }
    const stand = { revision: game.revision, requestId: crypto.randomUUID() };
    const stands = await Promise.all(Array.from({ length: 8 }, () => act(pool, first, 'stand', stand)));
    game = stands[0];
    assert.ok(stands.every(item => item.revision === stand.revision + 1));
  }
  assert.equal(game.phase, 'done');
  const expected = game.result === 'win' ? '130' : game.result === 'tie' ? '120' : '110';
  wallet = (await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id = $1', [first])).rows[0];
  assert.equal(wallet.balance, expected);
  const moves = (await pool.query('SELECT reason FROM omega_movements WHERE actor_id = $1 ORDER BY id', [first])).rows;
  assert.equal(moves.filter(item => item.reason === 'Blackjack: apuesta').length, 1);
  assert.equal(moves.filter(item => item.reason === 'Blackjack: premio' || item.reason === 'Blackjack: devolución por empate').length, game.result === 'loss' ? 0 : 1);
  const resumed = await act(pool, first, 'state', {});
  assert.deepEqual(resumed, game);
  await assert.rejects(() => act(pool, first, 'new', { ...input, bet: '15' }), { status: 409 });
  await assert.rejects(() => act(pool, first, 'new', { bet: '10', revision: 0, requestId: crypto.randomUUID() }), { status: 409 });
  await pool.query('UPDATE blackjack_daily_rewards SET reward_day = reward_day - 1 WHERE user_id = $1', [first]);
  assert.equal((await claimDaily(pool, first)).claimed, true);
  assert.equal((await claimDaily(pool, first)).claimed, false);
  assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [first])).rows[0].balance, (BigInt(expected) + 20n).toString());

  const emptyState = await act(pool, second, 'state', {});
  for (const invalidBet of ['0', '3', '7', '-5', '5.0', '9223372036854775808', 5]) {
    await assert.rejects(() => act(pool, second, 'new', { bet: invalidBet, revision: 0, requestId: crypto.randomUUID() }), { status: 400 });
  }
  await assert.rejects(() => act(pool, second, 'new', { bet: '5', revision: emptyState.revision, requestId: crypto.randomUUID() }), { status: 409 });
  assert.equal((await act(pool, second, 'state', {})).revision, 0);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM omega_movements WHERE actor_id = $1', [second])).rows[0].n, 0);
  await assert.rejects(() => claimDaily(pool, overflow), { status: 409 });
  await pool.query('UPDATE omega_wallets SET balance = 0 WHERE user_id = $1', [overflow]);
  assert.equal((await claimDaily(pool, overflow)).claimed, true);

  for (const [result, playerRank, expectedBalance] of [['win', '9', '110'], ['tie', '7', '100'], ['loss', '6', '90']]) {
    const user = crypto.randomUUID();
    await pool.query('INSERT INTO users (id) VALUES ($1)', [user]);
    await pool.query('INSERT INTO omega_wallets (id, user_id, balance) VALUES ($1, $2, 90)', [crypto.randomUUID(), user]);
    const playing = {
      phase: 'play', bet: '10', stats: { win: 0, loss: 0, tie: 0 },
      player: [{ s: 'clubs', r: '10' }, { s: 'hearts', r: playerRank }],
      dealer: [{ s: 'clubs', r: '10' }, { s: 'spades', r: '7' }], deck: [], result: null
    };
    await pool.query('INSERT INTO blackjack_games (user_id, state) VALUES ($1, $2::jsonb)', [user, JSON.stringify(playing)]);
    await initialize(pool);
    const recovered = await act(pool, user, 'state', {});
    assert.equal(recovered.phase, 'play');
    assert.deepEqual(recovered.dealer[1], { hidden: true });
    const request = { requestId: crypto.randomUUID(), revision: recovered.revision };
    const finished = await act(pool, user, 'stand', request);
    assert.equal(finished.result, result);
    assert.equal((await act(pool, user, 'stand', request)).revision, finished.revision);
    assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [user])).rows[0].balance, expectedBalance);
    assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM omega_movements WHERE actor_id=$1', [user])).rows[0].n, result === 'loss' ? 0 : 1);
  }

  const naturalUser = crypto.randomUUID();
  await pool.query('INSERT INTO users (id) VALUES ($1)', [naturalUser]);
  await pool.query('INSERT INTO omega_wallets (id, user_id, balance) VALUES ($1, $2, 100)', [crypto.randomUUID(), naturalUser]);
  const originalRandomInt = crypto.randomInt;
  try {
    crypto.randomInt = (min, max) => max === undefined ? min - 1 : min === 0 ? 0 : 12;
    const naturalGame = await act(pool, naturalUser, 'new', { requestId: crypto.randomUUID(), revision: 0, bet: '10' });
    assert.equal(naturalGame.result, 'win');
    assert.equal(naturalGame.playerScore, 21);
    assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [naturalUser])).rows[0].balance, '110');
  } finally {
    crypto.randomInt = originalRandomInt;
  }

  const powerUser = crypto.randomUUID();
  await pool.query('INSERT INTO users (id) VALUES ($1)', [powerUser]);
  await pool.query('INSERT INTO omega_wallets (id, user_id, balance) VALUES ($1, $2, 90)', [crypto.randomUUID(), powerUser]);
  const powerGame = suit => ({
    phase: 'play', bet: '10', stats: { win: 0, loss: 0, tie: 0 }, result: null,
    player: [{ s: suit, r: 'A' }, { s: 'hearts', r: '7' }],
    dealer: [{ s: 'clubs', r: '10' }, { s: 'spades', r: '7' }],
    deck: [{ s: 'clubs', r: '9' }],
    powers: [{ suit, index: 0 }], diamondBonus: false
  });
  async function setPowerGame(game, balance = '90') {
    await pool.query('UPDATE omega_wallets SET balance=$2 WHERE user_id=$1', [powerUser, balance]);
    await pool.query(`INSERT INTO blackjack_games (user_id, state, revision) VALUES ($1, $2::jsonb, 0)
      ON CONFLICT (user_id) DO UPDATE SET state=EXCLUDED.state, revision=0`, [powerUser, JSON.stringify(game)]);
  }
  const powerInput = (revision, accept) => ({ revision, accept, requestId: crypto.randomUUID() });
  await setPowerGame(powerGame('hearts'));
  await assert.rejects(() => act(pool, powerUser, 'hit', powerInput(0, true)), { status: 409 });
  await assert.rejects(() => act(pool, powerUser, 'power', { ...powerInput(0, true), accept: 'yes' }), { status: 400 });
  const double = powerInput(0, true);
  const doubles = await Promise.all(Array.from({ length: 5 }, () => act(pool, powerUser, 'power', double)));
  assert.ok(doubles.every(value => value.bet === '20' && value.revision === 1));
  assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [powerUser])).rows[0].balance, '80');
  assert.equal((await pool.query("SELECT COUNT(*)::int AS n FROM omega_movements WHERE actor_id=$1 AND reason='Blackjack: apuesta duplicada'", [powerUser])).rows[0].n, 1);
  await assert.rejects(() => act(pool, powerUser, 'power', { ...double, accept: false }), { status: 409 });
  const doubledWin = await act(pool, powerUser, 'stand', powerInput(1, true));
  assert.equal(doubledWin.result, 'win');
  assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [powerUser])).rows[0].balance, '120');

  await setPowerGame(powerGame('hearts'), '5');
  await assert.rejects(() => act(pool, powerUser, 'power', powerInput(0, true)), { status: 409 });
  assert.equal((await act(pool, powerUser, 'state', {})).power, 'hearts');
  assert.equal((await act(pool, powerUser, 'power', powerInput(0, false))).power, null);

  const twoAces = powerGame('clubs');
  twoAces.player[1] = { s: 'diamonds', r: 'A' };
  twoAces.powers.push({ suit: 'diamonds', index: 1 });
  await setPowerGame(twoAces);
  const replaced = await act(pool, powerUser, 'power', powerInput(0, true));
  assert.equal(replaced.player[1].r, '9');
  assert.equal(replaced.power, null);
  await setPowerGame(powerGame('spades'));
  const dealerChanged = await act(pool, powerUser, 'power', powerInput(0, true));
  assert.equal(dealerChanged.dealer[0].r, '9');
  assert.deepEqual(dealerChanged.dealer[1], { hidden: true });

  await setPowerGame(powerGame('diamonds'));
  let diamond = await act(pool, powerUser, 'power', powerInput(0, true));
  assert.equal((await act(pool, powerUser, 'state', {})).diamondBonus, true);
  diamond = await act(pool, powerUser, 'stand', powerInput(diamond.revision, true));
  assert.equal(diamond.diamondResult, 'awarded');
  assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [powerUser])).rows[0].balance, '310');
  await setPowerGame(powerGame('diamonds'));
  diamond = await act(pool, powerUser, 'power', powerInput(0, true));
  diamond = await act(pool, powerUser, 'stand', powerInput(diamond.revision, true));
  assert.equal(diamond.diamondResult, 'already_claimed');
  assert.equal((await pool.query('SELECT balance::text AS balance FROM omega_wallets WHERE user_id=$1', [powerUser])).rows[0].balance, '110');
  await pool.query('DELETE FROM blackjack_ace_rewards WHERE user_id=$1', [powerUser]);
  const losingDiamond = powerGame('diamonds');
  losingDiamond.dealer[1].r = '9';
  await setPowerGame(losingDiamond);
  diamond = await act(pool, powerUser, 'power', powerInput(0, true));
  diamond = await act(pool, powerUser, 'stand', powerInput(diamond.revision, true));
  assert.equal(diamond.result, 'loss');
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM blackjack_ace_rewards WHERE user_id=$1', [powerUser])).rows[0].n, 0);
  await setPowerGame(powerGame('diamonds'));
  diamond = await act(pool, powerUser, 'power', powerInput(0, false));
  diamond = await act(pool, powerUser, 'stand', powerInput(diamond.revision, true));
  assert.equal(diamond.result, 'win');
  assert.equal(diamond.diamondResult, null);
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM blackjack_ace_rewards WHERE user_id=$1', [powerUser])).rows[0].n, 0);
  await setPowerGame(powerGame('diamonds'), '9223372036854775700');
  diamond = await act(pool, powerUser, 'power', powerInput(0, true));
  diamond = await act(pool, powerUser, 'stand', powerInput(diamond.revision, true));
  assert.equal(diamond.diamondResult, 'max_balance');
  assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM blackjack_ace_rewards WHERE user_id=$1', [powerUser])).rows[0].n, 0);

  const historyUser = crypto.randomUUID(), historyWallet = crypto.randomUUID();
  await pool.query('INSERT INTO users (id) VALUES ($1)', [historyUser]);
  await pool.query('INSERT INTO omega_wallets (id, user_id, balance) VALUES ($1, $2, 20)', [historyWallet, historyUser]);
  for (let i = 0; i < 12; i++) {
    await pool.query(
      "INSERT INTO omega_movements (wallet_id, amount, balance_after, reason, actor_id, created_at) VALUES ($1, 1, 20, $2, $3, '2026-01-01T00:00:00Z'::timestamptz + $4::int * interval '1 second')",
      [historyWallet, `Movimiento ${i}`, historyUser, i]
    );
  }
  const secret = 'x'.repeat(48);
  await pool.query('UPDATE users SET email=$2, password_hash=$3 WHERE id=$1', [
    historyUser, 'test@example.test', await bcrypt.hash('test-password', 10)
  ]);
  const api = createAccountApi({ pool, secret, googleClientId: 'test', origin: 'https://test.example', production: false });
  const server = http.createServer((req, res) => api(req, res, new URL(req.url, 'http://localhost').pathname));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const sessionId = crypto.randomUUID();
  await pool.query("INSERT INTO blackjack_sessions (id, user_id, expires_at) VALUES ($1, $2, NOW() + INTERVAL '1 minute')", [sessionId, historyUser]);
  const token = jwt.sign({ sv: 0 }, secret, { algorithm: 'HS256', subject: historyUser, jwtid: sessionId, issuer: 'blackjack', audience: 'blackjack', expiresIn: 60 });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/profile/wallet`, {
    headers: { cookie: `blackjack_session=${token}` }
  });
  assert.equal(response.status, 200);
  const history = (await response.json()).movements;
  assert.equal(history.length, 10);
  assert.equal(history[0].reason, 'Movimiento 11');
  assert.equal(history[9].reason, 'Movimiento 2');
  const cookie = `blackjack_session=${token}`;
  const logout = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/logout`, {
    method: 'POST', headers: { cookie, origin: 'https://test.example' }
  });
  assert.equal(logout.status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/me`, { headers: { cookie } })).status, 401);
  const login = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
    method: 'POST', headers: { origin: 'https://test.example', 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'test@example.test', password: 'test-password' })
  });
  assert.equal(login.status, 200);
  const loginCookie = login.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/me`, { headers: { cookie: loginCookie } })).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/auth/logout`, {
    method: 'POST', headers: { cookie: loginCookie, origin: 'https://test.example' }
  })).status, 200);
  assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/api/me`, { headers: { cookie: loginCookie } })).status, 401);
});
