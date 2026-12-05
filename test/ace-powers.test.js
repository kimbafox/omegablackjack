'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { start } = require('../backend/game');

function deal(playerFirst, playerSecond, dealerFirst, dealerSecond) {
  const ranks = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
  const cards = ['clubs', 'diamonds', 'hearts', 'spades'].flatMap(s => ranks.map(r => ({ s, r })));
  cards.push({ s: 'jokers', r: 'red-joker' }, { s: 'jokers', r: 'black-joker' });
  const targets = [playerFirst, dealerFirst, playerSecond, dealerSecond];
  const choices = [];
  for (let i = cards.length - 1; i > 0; i--) {
    const target = targets[cards.length - 1 - i];
    const j = target ? cards.findIndex(card => card.s === target.s && card.r === target.r) : i;
    choices.push(j);
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  const original = crypto.randomInt;
  try {
    crypto.randomInt = (min, max) => max === undefined ? choices.shift() : max === 13 ? 12 : min;
    const game = { stats: { win: 0, loss: 0, tie: 0 } };
    start(game);
    return game;
  } finally {
    crypto.randomInt = original;
  }
}

test('solo los ases reales iniciales del jugador sin blackjack ofrecen poderes', () => {
  const ace = { s: 'clubs', r: 'A' };
  const seven = { s: 'hearts', r: '7' };
  const nine = { s: 'diamonds', r: '9' };
  const dealerAce = { s: 'spades', r: 'A' };
  const game = deal(ace, seven, dealerAce, nine);
  assert.deepEqual(game.powers, [{ suit: 'clubs', index: 0 }]);
  const two = deal(ace, { s: 'diamonds', r: 'A' }, seven, nine);
  assert.deepEqual(two.powers, [{ suit: 'clubs', index: 0 }, { suit: 'diamonds', index: 1 }]);
  for (const rank of ['10', 'J', 'Q', 'K']) {
    const natural = deal(ace, { s: 'hearts', r: rank }, seven, nine);
    assert.equal(natural.result, 'win');
    assert.deepEqual(natural.powers, []);
    assert.equal(natural.specialBlackjack, rank !== '10');
  }
  const dealerNatural = deal(ace, seven, dealerAce, { s: 'diamonds', r: 'K' });
  assert.equal(dealerNatural.result, 'loss');
  assert.deepEqual(dealerNatural.powers, []);
  const jokerAce = deal({ s: 'jokers', r: 'black-joker' }, seven, { s: 'clubs', r: '9' }, nine);
  assert.equal(jokerAce.player[0].as, 'A');
  assert.deepEqual(jokerAce.powers, []);
  const jokerSpecial = deal({ s: 'jokers', r: 'black-joker' }, { s: 'jokers', r: 'red-joker' }, seven, nine);
  assert.equal(jokerSpecial.result, 'win');
  assert.equal(jokerSpecial.specialBlackjack, true);
  const tied = deal(ace, { s: 'hearts', r: 'K' }, dealerAce, { s: 'diamonds', r: 'Q' });
  assert.equal(tied.result, 'tie');
  assert.equal(tied.specialBlackjack, false);
});
