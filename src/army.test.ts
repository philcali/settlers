import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { aiDecide, aiInvasionTarget, aiWantsFortify, aiWantsOnslaught, aiWantsRecruit, pickAiCard } from './ai';
import { canBuild, garrisonOf, invadeTargets, victoryPoints } from './rules';
import { neighbors } from './board';
import { mulberry32 } from './rng';
import { newDeck } from './deck';
import type { BuildingType, Card, GameState, PlayerId, Tile } from './types';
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

describe('fortify', () => {
  it('spends a unit for a permanent +1 garrison, capped at +2', () => {
    const s = withPlayer(fullSetup(), 'human', { units: 3 });
    const key = keyOf(s, 'human');
    const f1 = reduce(s, { type: 'FORTIFY', player: 'human', tileKey: key });
    expect(f1.players.human.units).toBe(2);
    expect(garrisonOf(f1.board.find((t) => coordKey(t.coord) === key)!)).toBe(2); // farm 1 + bonus 1
    const f2 = reduce(f1, { type: 'FORTIFY', player: 'human', tileKey: key });
    expect(f2.players.human.units).toBe(1);
    expect(garrisonOf(f2.board.find((t) => coordKey(t.coord) === key)!)).toBe(3);
    expect(reduce(f2, { type: 'FORTIFY', player: 'human', tileKey: key })).toBe(f2); // cap reached
  });

  it('refuses enemy tiles, empty tiles, off turn, and empty purses', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = withPlayer(planted.s, 'human', { units: 1 });
    expect(reduce(s, { type: 'FORTIFY', player: 'human', tileKey: planted.key })).toBe(s); // enemy tile
    const empty = s.board.find((t) => !t.building && t.province !== 'desert')!;
    expect(reduce(s, { type: 'FORTIFY', player: 'human', tileKey: coordKey(empty.coord) })).toBe(s);
    const noUnits = withPlayer(s, 'human', { units: 0 });
    expect(reduce(noUnits, { type: 'FORTIFY', player: 'human', tileKey: keyOf(noUnits, 'human') })).toBe(noUnits);
    expect(reduce(s, { type: 'FORTIFY', player: 'ai', tileKey: keyOf(s, 'human') })).toBe(s); // off turn
  });

  it('invasions roll against the fortified garrison, not the bare one', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'farm'); // AI farm touching human buildings
    const boosted = {
      ...planted.s,
      board: planted.s.board.map((t) => (coordKey(t.coord) === planted.key ? { ...t, garrisonBonus: 2 } : t)),
    };
    const s = withPlayer(boosted, 'human', { units: 1 });
    const repelled = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(2) });
    expect(repelled.players.human.units).toBe(0);
    expect(repelled.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('ai');
  });
});

describe('onslaught', () => {
  it('razes an adjacent enemy building for three units, leaving the tile empty', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const before = victoryPoints(planted.s.board, 'ai');
    const s = withPlayer(planted.s, 'human', { units: 3 });
    const razed = reduce(s, { type: 'ONSLAUGHT', player: 'human', tileKey: planted.key });
    expect(razed.players.human.units).toBe(0);
    expect(razed.board.find((t) => coordKey(t.coord) === planted.key)!.building).toBeNull();
    expect(victoryPoints(razed.board, 'ai')).toBe(before - 1);
    expect(razed.message).toContain('razes');
    // The razed tile touches human buildings, so it is legal ground to rebuild on.
    expect(canBuild(razed, 'human', planted.key, 'farm')).toBe(true);
  });

  it('refuses with fewer than three units, on own tiles, and off turn', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const two = withPlayer(planted.s, 'human', { units: 2 });
    expect(reduce(two, { type: 'ONSLAUGHT', player: 'human', tileKey: planted.key })).toBe(two);
    const three = withPlayer(two, 'human', { units: 3 });
    expect(reduce(three, { type: 'ONSLAUGHT', player: 'human', tileKey: keyOf(three, 'human') })).toBe(three); // own tile
    expect(reduce(three, { type: 'ONSLAUGHT', player: 'ai', tileKey: planted.key })).toBe(three); // off turn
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

  it('aiWantsOnslaught needs three units and an entrenched (garrison 4+) target', () => {
    const base = withPlayer(fullSetup(), 'ai', { units: 0 });
    expect(aiWantsOnslaught(base)).toBeNull(); // no units
    const planted = plantEnemy(base, 'ai', 'castle'); // human castle touching AI buildings
    const entrenched = {
      ...planted.s,
      board: planted.s.board.map((t) => (coordKey(t.coord) === planted.key ? { ...t, garrisonBonus: 1 } : t)),
    };
    expect(aiWantsOnslaught(withPlayer(entrenched, 'ai', { units: 2 }))).toBeNull();
    expect(aiWantsOnslaught(withPlayer(entrenched, 'ai', { units: 3 }))).toBe(planted.key);
    // A bare farm (garrison 1) is below the raze threshold.
    const bare = plantEnemy(base, 'ai', 'farm');
    expect(aiWantsOnslaught(withPlayer(bare.s, 'ai', { units: 3 }))).toBeNull();
  });

  it('aiWantsFortify shores up exposed buildings only when invasion is off the table', () => {
    // A human castle entrenched to garrison 4, flanked by an AI manor and farm.
    const s: GameState = {
      ...fullSetup(),
      board: [
        { coord: { q: 0, r: 0 }, province: 'forest', numberToken: 6, building: { type: 'castle', owner: 'human' }, hasBandit: false, garrisonBonus: 1 },
        { coord: { q: 1, r: 0 }, province: 'farmland', numberToken: 4, building: { type: 'manor', owner: 'ai' }, hasBandit: false, garrisonBonus: 0 },
        { coord: { q: -1, r: 0 }, province: 'mine', numberToken: 2, building: { type: 'farm', owner: 'ai' }, hasBandit: false, garrisonBonus: 0 },
      ],
    };
    const two = withPlayer(s, 'ai', { units: 2 });
    expect(aiInvasionTarget(two)).toBeNull(); // the g4 castle is out of the ≤ 3 filter
    expect(aiWantsFortify(two)).toBe('1,0'); // the manor (1★) outranks the farm (0★)
    expect(aiWantsFortify(withPlayer(s, 'ai', { units: 1 }))).toBeNull(); // too few units
    const capped = { ...two, board: two.board.map((t) => ({ ...t, garrisonBonus: 2 })) };
    expect(aiWantsFortify(capped)).toBeNull(); // everything already at the cap
  });

  it('aiDecide razes an entrenched target, and fortifies when war stalls', () => {
    const board: Tile[] = [
      { coord: { q: 0, r: 0 }, province: 'forest', numberToken: 6, building: { type: 'castle' as const, owner: 'human' as const }, hasBandit: false, garrisonBonus: 1 },
      { coord: { q: 1, r: 0 }, province: 'farmland', numberToken: 4, building: { type: 'manor' as const, owner: 'ai' as const }, hasBandit: false, garrisonBonus: 0 },
      { coord: { q: -1, r: 0 }, province: 'mine', numberToken: 2, building: { type: 'farm' as const, owner: 'ai' as const }, hasBandit: false, garrisonBonus: 0 },
    ];
    const mk = (units: number): GameState => ({
      ...withPlayer(zeroed(fullSetup()), 'ai', { units, recruitedThisTurn: 4 }),
      board,
    });
    const three = reduce(mk(3), { type: 'ADVANCE_TURN', seed: 1 });
    expect(three.currentPlayer).toBe('ai');
    expect(aiDecide(three)?.type).toBe('ONSLAUGHT');
    const two = reduce(mk(2), { type: 'ADVANCE_TURN', seed: 1 });
    expect(aiDecide(two)?.type).toBe('FORTIFY');
  });
});
