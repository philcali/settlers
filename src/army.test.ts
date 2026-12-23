import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { aiDecide, aiInvasionTarget, aiWantsRecruit, pickAiCard } from './ai';
import { garrisonOf, invadeTargets, victoryPoints } from './rules';
import { neighbors } from './board';
import { mulberry32 } from './rng';
import { newDeck } from './deck';
import type { BuildingType, Card, GameState, PlayerId } from './types';
import { RECRUIT_COST, coordKey } from './types';

const rollOf = (seed: number): number => 1 + Math.floor(mulberry32(seed)() * 6);

/** First seed whose combat roll is `want`. */
const seedForRoll = (want: number): number => {
  for (let s = 1; s < 10000; s++) if (rollOf(s) === want) return s;
  throw new Error('no seed');
};

const keyOf = (s: GameState, pid: PlayerId): string => coordKey(s.board.find((t) => t.building?.owner === pid)!.coord);

const withPlayer = (s: GameState, pid: PlayerId, patch: Partial<GameState['players']['human']>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], ...patch } },
});

/** Plant an enemy building of `type` on an empty tile touching one of `owner`'s buildings; returns the planted key. */
const plantEnemy = (s: GameState, owner: PlayerId, type: BuildingType): { s: GameState; key: string } => {
  const anchor = s.board.find((t) => t.building?.owner === owner)!;
  const spot = s.board.find(
    (t) => !t.building && neighbors(anchor.coord).some((n) => n.q === t.coord.q && n.r === t.coord.r),
  )!;
  const key = coordKey(spot.coord);
  const next = { ...s, board: s.board.map((t) => (coordKey(t.coord) === key ? { ...t, building: { type, owner: (owner === 'human' ? 'ai' : 'human') as PlayerId } } : t)) };
  return { s: next, key };
};

const zeroed = (s: GameState): GameState =>
  withPlayer(s, 'ai', { resources: { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 } });

describe('recruit', () => {
  it('pays RECRUIT_COST and raises a unit, capped at one per owned building per turn', () => {
    const rich = withPlayer(fullSetup(), 'human', { resources: { wood: 5, stone: 5, grain: 5, ore: 5, livestock: 5 } });
    const r1 = reduce(rich, { type: 'RECRUIT', player: 'human' });
    expect(r1.players.human.units).toBe(1);
    expect(r1.players.human.recruitedThisTurn).toBe(1);
    expect(r1.players.human.resources.ore).toBe(4);
    expect(r1.players.human.resources.wood).toBe(4);
    const r2 = reduce(r1, { type: 'RECRUIT', player: 'human' });
    expect(r2.players.human.units).toBe(2);
    // human owns 2 farms in setup → cap reached
    expect(reduce(r2, { type: 'RECRUIT', player: 'human' })).toBe(r2);
  });

  it('refuses when unaffordable or off turn, and the cap resets on the next turn', () => {
    const s = fullSetup();
    expect(reduce(s, { type: 'RECRUIT', player: 'human' })).toBe(s); // starter resources lack ore
    const poor = withPlayer(s, 'human', { resources: { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 } });
    const r1 = reduce(poor, { type: 'RECRUIT', player: 'human' });
    expect(r1.players.human.units).toBe(1);
    expect(reduce(r1, { type: 'RECRUIT', player: 'ai' })).toBe(r1); // not the AI's turn
    const after = reduce(r1, { type: 'ADVANCE_TURN', seed: 1 });
    expect(after.currentPlayer).toBe('ai');
    expect(after.players.ai.recruitedThisTurn).toBe(0);
  });
});

describe('invade', () => {
  it('captures the enemy building when the roll meets the garrison', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = withPlayer(planted.s, 'human', { units: 1 });
    const before = victoryPoints(s.board, 'human');
    const win = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(6) });
    expect(win.players.human.units).toBe(0);
    expect(win.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('human');
    expect(victoryPoints(win.board, 'human')).toBe(before + 1);
    expect(win.message).toContain('takes the manor');
  });

  it('loses the unit when the roll falls short of the garrison', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = withPlayer(planted.s, 'human', { units: 1 });
    const lose = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(1) });
    expect(lose.players.human.units).toBe(0);
    expect(lose.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('ai');
    expect(lose.message).toContain('falls against the garrison');
  });

  it('the bandit on the target adds +1 to its garrison', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = withPlayer(planted.s, 'human', { units: 2 });
    expect(rollOf(seedForRoll(2))).toBe(2);
    const bare = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(2) });
    expect(bare.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('human'); // 2 ≥ manor 2
    const blocked = { ...bare, board: bare.board.map((t) => (coordKey(t.coord) === planted.key ? { ...t, hasBandit: true } : t)) };
    expect(garrisonOf(blocked.board.find((t) => coordKey(t.coord) === planted.key)!)).toBe(3);
  });

  it('refuses illegal targets, zero units, and off-turn invasions', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = withPlayer(planted.s, 'human', { units: 1 });
    const targets = invadeTargets(s, 'human');
    expect(targets).toContain(planted.key);
    expect(targets).not.toContain(keyOf(s, 'human'));
    expect(reduce(s, { type: 'INVADE', player: 'human', tileKey: keyOf(s, 'human'), seed: 1 })).toBe(s);
    const noUnits = withPlayer(s, 'human', { units: 0 });
    expect(reduce(noUnits, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: 1 })).toBe(noUnits);
    expect(reduce(s, { type: 'INVADE', player: 'ai', tileKey: planted.key, seed: 1 })).toBe(s);
  });

  it('the AI invades at most once per turn and resets on the next', () => {
    const planted = plantEnemy(fullSetup(), 'ai', 'castle');
    let s = withPlayer(planted.s, 'ai', { units: 1, recruitedThisTurn: 4, resources: { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 } });
    s = reduce(s, { type: 'ADVANCE_TURN', seed: 1 }); // hand the turn to the AI
    expect(s.currentPlayer).toBe('ai');
    const first = aiDecide(s);
    expect(first?.type).toBe('INVADE');
    const after = reduce(s, first!);
    expect(after.aiInvaded).toBe(true);
    expect(aiDecide(after)?.type).not.toBe('INVADE');
  });
});

describe('army cards', () => {
  const play = (s: GameState, player: PlayerId, subtype: string, seed = 1): GameState => {
    const card: Card = { id: `${subtype}-0`, type: 'event', subtype };
    return reduce(
      { ...s, players: { ...s.players, [player]: { ...s.players[player], hand: [card, ...s.players[player].hand] } } },
      { type: 'PLAY_CARD', player, cardId: card.id, seed },
    );
  };

  it('conscription raises a unit; desertion strips one from the opponent', () => {
    const s = fullSetup();
    expect(play(s, 'human', 'conscription').players.human.units).toBe(1);
    const withUnit = withPlayer(s, 'ai', { units: 2 });
    const after = play(withUnit, 'human', 'desertion');
    expect(after.players.ai.units).toBe(1);
    expect(play(after, 'ai', 'desertion').players.human.units).toBe(0); // nothing left to lose
  });

  it('treason flips a unit and costs the traitor one random resource', () => {
    const s = withPlayer(fullSetup(), 'human', { units: 0, resources: { wood: 1, stone: 0, grain: 0, ore: 0, livestock: 0 } });
    const withEnemy = withPlayer(s, 'ai', { units: 1 });
    const after = play(withEnemy, 'human', 'treason');
    expect(after.players.human.units).toBe(1);
    expect(after.players.ai.units).toBe(0);
    expect(after.players.human.resources.wood).toBe(0); // the bribe ate the only holding
    expect(play(after, 'ai', 'treason').players.ai.resources).toBe(after.players.ai.resources); // no resources to pay, no units to flip
  });

  it('the deck carries four copies of each new event', () => {
    const deck = newDeck(mulberry32(1));
    const count = (subtype: string) => deck.cards.filter((c) => c.subtype === subtype).length;
    expect(count('conscription')).toBe(4);
    expect(count('desertion')).toBe(4);
    expect(count('treason')).toBe(4);
    expect(RECRUIT_COST.ore).toBe(1);
    expect(RECRUIT_COST.wood).toBe(1);
  });
});

describe('ai army policy', () => {
  it('recruits only when it can pay, the cap allows, and its army is small', () => {
    const s = zeroed(fullSetup());
    expect(aiWantsRecruit(s)).toBe(false); // can't pay
    const poor = withPlayer(s, 'ai', { resources: { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 }, recruitedThisTurn: 0 });
    expect(aiWantsRecruit(poor)).toBe(true);
    expect(aiWantsRecruit(withPlayer(poor, 'ai', { recruitedThisTurn: 2 }))).toBe(false);
    expect(aiWantsRecruit(withPlayer(poor, 'ai', { units: 4 }))).toBe(false);
  });

  it('invades the most valuable target whose garrison a 1d6 can beat with odds ≥ 2/3', () => {
    const s: GameState = withPlayer(zeroed(fullSetup()), 'ai', { units: 0, recruitedThisTurn: 4 });
    expect(aiInvasionTarget(s)).toBeNull(); // no units
    const armed = withPlayer(s, 'ai', { units: 1 });
    const farm = plantEnemy(armed, 'ai', 'farm');
    expect(aiInvasionTarget(farm.s)).not.toBeNull(); // farm garrison 1 is always beatable
    const manor = plantEnemy(farm.s, 'ai', 'manor');
    expect(aiInvasionTarget(manor.s)).toBe(manor.key); // manor preferred over farm (1★ vs 0★)
    expect(aiInvasionTarget({ ...manor.s, aiInvaded: true })).toBeNull();
  });

  it('aiDecide recruits then invades before it trades', () => {
    const s = reduce(withPlayer(zeroed(fullSetup()), 'ai', { units: 0, recruitedThisTurn: 0, resources: { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 } }), { type: 'ADVANCE_TURN', seed: 1 });
    expect(s.currentPlayer).toBe('ai');
    expect(aiDecide(s)?.type).toBe('RECRUIT');
    const withArmy = withPlayer(zeroed(fullSetup()), 'ai', { units: 1, recruitedThisTurn: 4 });
    expect(aiDecide(reduce(withArmy, { type: 'ADVANCE_TURN', seed: 1 }))?.type).toBe('INVADE');
  });

  it('pickAiCard values conscription, and treason/desertion only when the human holds units', () => {
    const s = fullSetup();
    const hand = (subtypes: string[]): GameState => ({
      ...s,
      players: { ...s.players, ai: { ...s.players.ai, hand: subtypes.map((st, i) => ({ id: `c${i}`, type: 'event' as const, subtype: st })) } },
    });
    expect(pickAiCard(hand(['conscription']))?.subtype).toBe('conscription');
    expect(pickAiCard(hand(['treason']))).toBeNull(); // human has no units
    expect(pickAiCard(hand(['treason', 'desertion']))).toBeNull();
    expect(pickAiCard(withPlayer(hand(['treason']), 'human', { units: 1 }))?.subtype).toBe('treason');
  });
});
