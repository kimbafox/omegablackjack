'use strict';

const crypto = require('node:crypto');
const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const suits = ['clubs', 'diamonds', 'hearts', 'spades'];
const maxBalance = 9223372036854775807n;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function deck() {
  const cards = suits.flatMap(s => ranks.map(r => ({ s, r })));
  cards.push({ s: 'jokers', r: 'red-joker' }, { s: 'jokers', r: 'black-joker' });
  for (let i = cards.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
}
function draw(game) {
  const card = game.deck.pop();
  if (card.s === 'jokers') card.as = ranks[card.r === 'red-joker' ? crypto.randomInt(5, 13) : crypto.randomInt(0, 5)];
  return card;
}
function score(hand) {
  let total = 0, aces = 0;
  for (const card of hand) {
    const rank = card.as || card.r;
    if (rank === 'A') { total += 11; aces++; }
    else total += Math.min(10, ranks.indexOf(rank) + 1);
  }
  while (total > 21 && aces) { total -= 10; aces--; }
  return total;
}
const natural = hand => hand.length === 2 && score(hand) === 21;
function end(game, result) {
  game.phase = 'done';
  game.result = result;
  game.stats[result]++;
}
function stand(game) {
  while (score(game.dealer) < 17) game.dealer.push(draw(game));
  const player = score(game.player), dealer = score(game.dealer);
  end(game, dealer > 21 || player > dealer ? 'win' : player === dealer ? 'tie' : 'loss');
}
function start(game) {
  game.deck = deck();
  game.player = [];
  game.dealer = [];
  game.phase = 'play';
  game.result = null;
  game.powers = [];
  game.diamondBonus = false;
  game.diamondResult = null;
  game.specialBlackjack = false;
  for (let i = 0; i < 2; i++) { game.player.push(draw(game)); game.dealer.push(draw(game)); }
  if (natural(game.player) || natural(game.dealer)) {
    end(game, natural(game.player) && natural(game.dealer) ? 'tie' : natural(game.player) ? 'win' : 'loss');
    const values = game.player.map(card => card.as || card.r);
    game.specialBlackjack = game.result === 'win' && values.includes('A') && values.some(rank => ['J', 'Q', 'K'].includes(rank));
  } else {
    game.powers = game.player.map((card, index) => ({ card, index }))
      .filter(({ card }) => card.r === 'A' && suits.includes(card.s))
      .map(({ card, index }) => ({ suit: card.s, index }));
  }
}
function view(game, revision) {
  if (game.phase === 'idle') return { phase: 'idle', player: [], dealer: [], stats: game.stats, revision };
  return {
    player: game.player, dealer: game.phase === 'play' ? [game.dealer[0], { hidden: true }] : game.dealer,
    playerScore: score(game.player), dealerScore: score(game.phase === 'play' ? game.dealer.slice(0, 1) : game.dealer),
    phase: game.phase, result: game.result, stats: game.stats, bet: game.bet, revision,
    power: game.powers && game.powers.length ? game.powers[0].suit : null,
    diamondBonus: Boolean(game.diamondBonus), diamondResult: game.diamondResult || null,
    specialBlackjack: game.specialBlackjack === true
  };
}
function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
function stake(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value)) fail(400, 'Indica una apuesta entera válida.');
  const amount = BigInt(value);
  if (amount < 5n || amount % 5n !== 0n || amount > maxBalance) fail(400, 'La apuesta debe ser un múltiplo de 5.');
  return amount;
}

async function initialize(pool) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('SELECT pg_advisory_xact_lock(1330460482, 1)');
    await client.query(`CREATE TABLE IF NOT EXISTS blackjack_games (
      user_id UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      state JSONB NOT NULL, revision INTEGER NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS blackjack_actions (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_id UUID NOT NULL,
      fingerprint TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, request_id)
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS blackjack_daily_rewards (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, reward_day DATE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_id, reward_day)
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS blackjack_ace_rewards (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE, reward_day DATE NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), PRIMARY KEY (user_id, reward_day)
    )`);
    await client.query(`CREATE TABLE IF NOT EXISTS blackjack_sessions (
      id UUID PRIMARY KEY, user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL
    )`);
    await client.query('CREATE INDEX IF NOT EXISTS blackjack_sessions_user_expiry ON blackjack_sessions (user_id, expires_at)');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function transaction(pool, fn) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
async function walletForUpdate(client, userId) {
  const result = await client.query('SELECT id, balance::text AS balance FROM omega_wallets WHERE user_id = $1 FOR UPDATE', [userId]);
  if (!result.rows[0]) fail(404, 'No existe una billetera para esta cuenta.');
  return { id: result.rows[0].id, balance: BigInt(result.rows[0].balance) };
}
async function move(client, wallet, userId, amount, reason) {
  if (amount === 0n) return;
  const balance = wallet.balance + amount;
  if (balance < 0n) fail(409, 'Saldo insuficiente.');
  if (balance > maxBalance) fail(409, 'El saldo excedería el máximo permitido.');
  await client.query('UPDATE omega_wallets SET balance = $2, updated_at = NOW() WHERE id = $1', [wallet.id, balance.toString()]);
  await client.query(
    'INSERT INTO omega_movements (wallet_id, amount, balance_after, reason, actor_id, created_at) VALUES ($1, $2, $3, $4, $5, clock_timestamp())',
    [wallet.id, amount.toString(), balance.toString(), reason, userId]
  );
  wallet.balance = balance;
}
async function claimDaily(pool, userId) {
  return transaction(pool, async client => {
    const wallet = await walletForUpdate(client, userId);
    const claim = await client.query(
      "INSERT INTO blackjack_daily_rewards (user_id, reward_day) VALUES ($1, (NOW() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING RETURNING user_id",
      [userId]
    );
    if (claim.rowCount) await move(client, wallet, userId, 20n, 'Blackjack: regalo diario');
    return { claimed: claim.rowCount === 1 };
  });
}
async function act(pool, userId, action, input) {
  if (!['state', 'new', 'hit', 'stand', 'reset', 'power'].includes(action)) fail(400, 'Acción inválida.');
  if (action !== 'state' && (!uuid.test(input.requestId || '') || !Number.isInteger(input.revision) || input.revision < 0)) {
    fail(400, 'Identificador o revisión inválidos.');
  }
  const bet = action === 'new' ? stake(input.bet) : null;
  if (action === 'power' && typeof input.accept !== 'boolean') fail(400, 'Indica si aceptas el poder.');
  return transaction(pool, async client => {
    const initial = { phase: 'idle', stats: { win: 0, loss: 0, tie: 0 } };
    await client.query('INSERT INTO blackjack_games (user_id, state) VALUES ($1, $2::jsonb) ON CONFLICT DO NOTHING', [userId, JSON.stringify(initial)]);
    const row = (await client.query('SELECT state, revision FROM blackjack_games WHERE user_id = $1 FOR UPDATE', [userId])).rows[0];
    const game = row.state;
    if (action === 'state') return view(game, row.revision);
    const fingerprint = JSON.stringify([action, input.revision, bet === null ? null : bet.toString(), ...(action === 'power' ? [input.accept] : [])]);
    const previous = await client.query('SELECT fingerprint FROM blackjack_actions WHERE user_id = $1 AND request_id = $2', [userId, input.requestId]);
    if (previous.rows[0]) {
      if (previous.rows[0].fingerprint !== fingerprint) fail(409, 'Identificador de acción reutilizado.');
      return view(game, row.revision);
    }
    if (row.revision !== input.revision) fail(409, 'La partida cambió en otra ventana. Actualiza el estado.');
    if (action === 'new' && game.phase === 'play') fail(409, 'Termina la partida actual antes de apostar.');
    if (['hit', 'stand'].includes(action) && game.phase !== 'play') fail(409, 'No hay una partida activa.');
    if (['hit', 'stand'].includes(action) && game.powers && game.powers.length) fail(409, 'Decide primero si quieres usar el poder del as.');
    if (action === 'power' && (game.phase !== 'play' || !game.powers || !game.powers.length)) fail(409, 'No hay un poder pendiente.');
    if (action === 'reset' && game.phase === 'play') fail(409, 'Termina la partida actual antes de reiniciar.');
    const wallet = await walletForUpdate(client, userId);
    if (action === 'new') {
      if (wallet.balance < bet) fail(409, 'Saldo insuficiente.');
      if (wallet.balance + 2n * bet > maxBalance) fail(409, 'El premio máximo excedería el saldo permitido.');
      await move(client, wallet, userId, -bet, 'Blackjack: apuesta');
      game.bet = bet.toString();
      start(game);
    } else if (action === 'hit') {
      game.player.push(draw(game));
      if (score(game.player) > 21) end(game, 'loss');
      else if (score(game.player) === 21) stand(game);
    } else if (action === 'stand') stand(game);
    else if (action === 'power') {
      const power = game.powers.shift();
      if (input.accept) {
        if (power.suit === 'clubs') game.player[1] = draw(game);
        else if (power.suit === 'spades') game.dealer[0] = draw(game);
        else if (power.suit === 'hearts') {
          const extra = BigInt(game.bet);
          if (wallet.balance < extra) fail(409, 'Saldo insuficiente para duplicar la apuesta.');
          if (wallet.balance + 3n * extra > maxBalance) fail(409, 'El premio máximo excedería el saldo permitido.');
          await move(client, wallet, userId, -extra, 'Blackjack: apuesta duplicada');
          game.bet = (extra * 2n).toString();
        } else if (power.suit === 'diamonds') game.diamondBonus = true;
      }
      game.powers = game.powers.filter(({ suit, index }) => game.player[index].r === 'A' && game.player[index].s === suit);
      if (!game.powers.length && score(game.player) === 21) stand(game);
    }
    else {
      game.phase = 'idle';
      game.stats = { win: 0, loss: 0, tie: 0 };
      game.player = [];
      game.dealer = [];
      game.result = null;
    }
    if (action !== 'reset' && game.phase === 'done') {
      const wager = BigInt(game.bet);
      const payout = game.result === 'win' ? wager * (game.specialBlackjack === true ? 3n : 2n) : game.result === 'tie' ? wager : 0n;
      const reason = game.result === 'win' ? (game.specialBlackjack === true ? 'Blackjack: premio especial' : 'Blackjack: premio') : 'Blackjack: devolución por empate';
      await move(client, wallet, userId, payout, reason);
      if (game.result === 'win' && game.diamondBonus) {
        if (wallet.balance + 200n > maxBalance) game.diamondResult = 'max_balance';
        else {
          const reward = await client.query(
            "INSERT INTO blackjack_ace_rewards (user_id, reward_day) VALUES ($1, (NOW() AT TIME ZONE 'UTC')::date) ON CONFLICT DO NOTHING RETURNING user_id",
            [userId]
          );
          if (reward.rowCount) {
            await move(client, wallet, userId, 200n, 'Blackjack: premio as de diamantes');
            game.diamondResult = 'awarded';
          } else game.diamondResult = 'already_claimed';
        }
      }
    }
    const revision = row.revision + 1;
    await client.query('UPDATE blackjack_games SET state = $2::jsonb, revision = $3, updated_at = NOW() WHERE user_id = $1', [userId, JSON.stringify(game), revision]);
    await client.query('INSERT INTO blackjack_actions (user_id, request_id, fingerprint) VALUES ($1, $2, $3)', [userId, input.requestId, fingerprint]);
    return view(game, revision);
  });
}

function createGameApi(pool, auth) {
  return async (req, res, route, action) => {
    const json = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.method !== 'POST') return json(405, { error: 'Método no permitido.' });
      if (req.headers.origin !== auth.origin || req.headers['sec-fetch-site'] === 'cross-site') return json(403, { error: 'Origen no autorizado.' });
      const user = await auth.currentUser(req);
      if (!user) return json(401, { error: 'Debes iniciar sesión.' });
      if (route === '/api/profile/daily') return json(200, await claimDaily(pool, user.id));
      const input = await auth.readBody(req);
      return json(200, await act(pool, user.id, action, input));
    } catch (error) {
      if (error.status) return json(error.status, { error: error.message });
      console.error('[blackjack] Error al procesar la solicitud:', error.code || error.name);
      return json(503, { error: 'No se pudo procesar la solicitud. Inténtalo más tarde.' });
    }
  };
}

module.exports = { initialize, createGameApi, claimDaily, act, deck, draw, score, natural, start, stand };
