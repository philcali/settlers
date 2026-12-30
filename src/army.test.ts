import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { aiDecide, aiInvasionTarget, aiWantsDeploy, aiWantsOnslaught, aiWantsRecruit, pickAiCard } from './ai';
import { attackableTargets, canBuild, checkWinner, garrisonOf, victoryPoints } from './rules';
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

/** Force `deployed` units onto the tile at `key` — the staging ground for attacks. */
const stage = (s: GameState, key: string, n: number): GameState => ({
  ...s,
  board: s.board.map((t) => (coordKey(t.coord) === key ? { ...t, deployed: n } : t)),
});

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
    // Stage one unit on the human building touching the manor, keep a reserve behind it.
    const s = stage(withPlayer(planted.s, 'human', { units: 1 }), keyOf(planted.s, 'human'), 1);
    const before = victoryPoints(s.board, 'human');
    const win = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(6) });
    expect(win.players.human.units).toBe(1); // the reserve is untouched — the staged unit fell in
    expect(win.board.find((t) => coordKey(t.coord) === keyOf(win, 'human'))!.deployed).toBe(0);
    expect(win.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('human');
    expect(victoryPoints(win.board, 'human')).toBe(before + 1);
    expect(win.message).toContain('takes the manor');
  });

  it('loses the unit when the roll falls short of the garrison', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = stage(withPlayer(planted.s, 'human', { units: 1 }), keyOf(planted.s, 'human'), 1);
    const lose = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(1) });
    expect(lose.players.human.units).toBe(1); // reserve untouched — the staged unit fell
    expect(lose.board.find((t) => coordKey(t.coord) === keyOf(lose, 'human'))!.deployed).toBe(0);
    expect(lose.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('ai');
    expect(lose.message).toContain('falls against the garrison');
  });

  it('the bandit on the target adds +1 to its garrison', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = stage(withPlayer(planted.s, 'human', { units: 1 }), keyOf(planted.s, 'human'), 1);
    expect(rollOf(seedForRoll(3))).toBe(3);
    const bare = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(3) });
    expect(bare.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('human'); // 3 beats manor 2
    const blocked = { ...bare, board: bare.board.map((t) => (coordKey(t.coord) === planted.key ? { ...t, hasBandit: true } : t)) };
    expect(garrisonOf(blocked.board.find((t) => coordKey(t.coord) === planted.key)!)).toBe(3);
  });

  it('an invasion must beat the garrison — tying it repels the attacker', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor'); // AI manor, garrison 2
    const s = stage(withPlayer(planted.s, 'human', { units: 1 }), keyOf(planted.s, 'human'), 1);
    // roll exactly equal to the garrison no longer takes the tile
    const tied = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(2) });
    expect(tied.message).toMatch(/falls against the garrison/i);
    expect(tied.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('ai');
    // one higher does
    const beaten = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(3) });
    expect(beaten.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('human');
  });

  it('refuses unstaged attacks, illegal targets, and off-turn invasions', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = stage(withPlayer(planted.s, 'human', { units: 1 }), keyOf(planted.s, 'human'), 1);
    const targets = attackableTargets(s, 'human', 1);
    expect(targets).toContain(planted.key);
    expect(targets).not.toContain(keyOf(s, 'human'));
    expect(reduce(s, { type: 'INVADE', player: 'human', tileKey: keyOf(s, 'human'), seed: 1 })).toBe(s);
    const unstaged = withPlayer(planted.s, 'human', { units: 1 }); // reserve, but nothing deployed alongside
    expect(reduce(unstaged, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: 1 })).toBe(unstaged);
    expect(reduce(s, { type: 'INVADE', player: 'ai', tileKey: planted.key, seed: 1 })).toBe(s);
  });

  it('the AI invades at most once per turn and resets on the next', () => {
    const planted = plantEnemy(fullSetup(), 'ai', 'castle');
    let s = stage(
      withPlayer(planted.s, 'ai', { units: 1, recruitedThisTurn: 4, resources: { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 } }),
      keyOf(planted.s, 'ai'),
      1,
    );
    s = reduce(s, { type: 'ADVANCE_TURN', seed: 1 }); // hand the turn to the AI
    expect(s.currentPlayer).toBe('ai');
    const first = aiDecide(s);
    expect(first?.type).toBe('INVADE');
    const after = reduce(s, first!);
    expect(after.aiInvaded).toBe(true);
    expect(aiDecide(after)?.type).not.toBe('INVADE');
  });
});

describe('deploy', () => {
  it('moves a reserve unit onto your building, capped at 2 per tile', () => {
    const s = withPlayer(fullSetup(), 'human', { units: 3 });
    const key = keyOf(s, 'human');
    const d1 = reduce(s, { type: 'DEPLOY', player: 'human', tileKey: key });
    expect(d1.players.human.units).toBe(2);
    expect(garrisonOf(d1.board.find((t) => coordKey(t.coord) === key)!)).toBe(2); // farm 1 + deployed 1
    const d2 = reduce(d1, { type: 'DEPLOY', player: 'human', tileKey: key });
    expect(d2.players.human.units).toBe(1);
    expect(garrisonOf(d2.board.find((t) => coordKey(t.coord) === key)!)).toBe(3);
    expect(reduce(d2, { type: 'DEPLOY', player: 'human', tileKey: key })).toBe(d2); // cap reached
  });

  it('refuses enemy tiles, empty tiles, off turn, and empty purses', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'manor');
    const s = withPlayer(planted.s, 'human', { units: 1 });
    expect(reduce(s, { type: 'DEPLOY', player: 'human', tileKey: planted.key })).toBe(s); // enemy tile
    const empty = s.board.find((t) => !t.building && t.province !== 'desert')!;
    expect(reduce(s, { type: 'DEPLOY', player: 'human', tileKey: coordKey(empty.coord) })).toBe(s);
    const noUnits = withPlayer(s, 'human', { units: 0 });
    expect(reduce(noUnits, { type: 'DEPLOY', player: 'human', tileKey: keyOf(noUnits, 'human') })).toBe(noUnits);
    expect(reduce(s, { type: 'DEPLOY', player: 'ai', tileKey: keyOf(s, 'human') })).toBe(s); // off turn
  });

  it('invasions roll against the deployed-boosted garrison, not the bare one', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'farm'); // AI farm touching human buildings
    const boosted = stage(planted.s, planted.key, 2); // the defender stations 2 units → garrison 3
    const s = stage(withPlayer(boosted, 'human', { units: 1 }), keyOf(boosted, 'human'), 1);
    const repelled = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(2) });
    expect(repelled.players.human.units).toBe(1); // reserve untouched — the staged unit fell
    expect(repelled.board.find((t) => coordKey(t.coord) === keyOf(repelled, 'human'))!.deployed).toBe(0);
    expect(repelled.board.find((t) => coordKey(t.coord) === planted.key)!.building?.owner).toBe('ai');
  });
});

/**
 * A human castle (0,0) and human farm (0,-1) both touch the AI manor (1,-1), so the manor can
 * be flanked by up to four deployed units (two per tile). The AI's second building sits at (1,0).
 */
const flanked = (castle: number, farm: number): GameState => ({
  ...fullSetup(),
  board: [
    { coord: { q: 0, r: 0 }, province: 'forest', numberToken: 6, building: { type: 'castle' as const, owner: 'human' as const }, hasBandit: false, hasPirates: false, deployed: castle, port: null, ships: 0 },
    { coord: { q: 0, r: -1 }, province: 'farmland', numberToken: 4, building: { type: 'farm' as const, owner: 'human' as const }, hasBandit: false, hasPirates: false, deployed: farm, port: null, ships: 0 },
    { coord: { q: 1, r: -1 }, province: 'mine', numberToken: 2, building: { type: 'manor' as const, owner: 'ai' as const }, hasBandit: false, hasPirates: false, deployed: 0, port: null, ships: 0 },
    { coord: { q: 1, r: 0 }, province: 'pasture', numberToken: 8, building: { type: 'farm' as const, owner: 'ai' as const }, hasBandit: false, hasPirates: false, deployed: 0, port: null, ships: 0 },
  ] as Tile[],
});

describe('onslaught', () => {
  it('razes a flanked enemy building for three staged units, leaving the tile empty', () => {
    const s = withPlayer(flanked(2, 1), 'human', { units: 3 });
    const before = victoryPoints(s.board, 'ai');
    const razed = reduce(s, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,-1' });
    expect(razed.players.human.units).toBe(3); // reserve untouched — the three staged units were spent
    expect(razed.board.find((t) => coordKey(t.coord) === '1,-1')!.building).toBeNull();
    expect(victoryPoints(razed.board, 'ai')).toBe(before - 1);
    expect(razed.message).toContain('razes');
    // The razed tile touches human buildings, so it is legal ground to rebuild on.
    expect(canBuild(razed, 'human', '1,-1', 'farm')).toBe(true);
    expect(razed.phase).toBe('playing'); // the AI still holds a building, so the match goes on
  });

  it('refuses with fewer than three staged units, on own tiles, and off turn', () => {
    const two = withPlayer(flanked(2, 0), 'human', { units: 3 });
    expect(reduce(two, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,-1' })).toBe(two);
    const three = withPlayer(flanked(2, 1), 'human', { units: 3 });
    expect(reduce(three, { type: 'ONSLAUGHT', player: 'human', tileKey: keyOf(three, 'human') })).toBe(three); // own tile
    expect(reduce(three, { type: 'ONSLAUGHT', player: 'ai', tileKey: '1,-1' })).toBe(three); // off turn
  });
});

describe('losing your last settlement', () => {
  /** Leave `pid` holding only the building at `keepKey`; clear all of their others. */
  const keepOnly = (s: GameState, pid: PlayerId, keepKey: string): GameState => ({
    ...s,
    board: s.board.map((t) =>
      coordKey(t.coord) === keepKey || t.building?.owner !== pid ? t : { ...t, building: null, deployed: 0 },
    ),
  });

  it('an invasion that takes the last enemy building ends the match', () => {
    const planted = plantEnemy(fullSetup(), 'human', 'farm');
    const s = stage(withPlayer(keepOnly(planted.s, 'ai', planted.key), 'human', { units: 1 }), keyOf(planted.s, 'human'), 1);
    const won = reduce(s, { type: 'INVADE', player: 'human', tileKey: planted.key, seed: seedForRoll(6) });
    expect(won.phase).toBe('ended');
    expect(won.winner).toBe('human');
    expect(won.message).toMatch(/last settlement/i);
  });

  it('razing the last enemy building ends the match', () => {
    // the human castle and farm flank the AI manor with 2 + 1 staged units
    const s = withPlayer(keepOnly(flanked(2, 1), 'ai', '1,-1'), 'human', { units: 3 });
    const razed = reduce(s, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,-1' });
    expect(razed.board.find((t) => coordKey(t.coord) === '1,-1')!.building).toBeNull();
    expect(razed.phase).toBe('ended');
    expect(razed.winner).toBe('human');
  });

  it('a player who still holds a building is not out', () => {
    expect(checkWinner(fullSetup())).toBeNull();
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
    expect(aiWantsRecruit(withPlayer(poor, 'ai', { units: 6 }))).toBe(false); // total army hits the cap
  });

  it('invades the most valuable staged target whose garrison a 1d6 can beat with odds ≥ 2/3', () => {
    const s: GameState = withPlayer(zeroed(fullSetup()), 'ai', { units: 0, recruitedThisTurn: 4 });
    expect(aiInvasionTarget(s)).toBeNull(); // nothing staged alongside the enemy
    // Stage a unit on an AI building: its human neighbours become attackable.
    const staged = stage(s, keyOf(s, 'ai'), 1);
    const farm = plantEnemy(staged, 'ai', 'farm');
    expect(aiInvasionTarget(farm.s)).not.toBeNull(); // farm garrison 1 is always beatable
    const manor = plantEnemy(farm.s, 'ai', 'manor');
    expect(aiInvasionTarget(manor.s)).toBe(manor.key); // manor preferred over farm (1★ vs 0★)
    expect(aiInvasionTarget({ ...manor.s, aiInvaded: true })).toBeNull();
  });

  it('aiDecide recruits then invades before it trades', () => {
    const s = reduce(withPlayer(zeroed(fullSetup()), 'ai', { units: 0, recruitedThisTurn: 0, resources: { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 } }), { type: 'ADVANCE_TURN', seed: 1 });
    expect(s.currentPlayer).toBe('ai');
    expect(aiDecide(s)?.type).toBe('RECRUIT');
    const planted = plantEnemy(withPlayer(zeroed(fullSetup()), 'ai', { units: 1, recruitedThisTurn: 4 }), 'ai', 'farm');
    const staged = stage(planted.s, keyOf(planted.s, 'ai'), 1);
    expect(aiDecide(reduce(staged, { type: 'ADVANCE_TURN', seed: 1 }))?.type).toBe('INVADE');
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

  it('aiWantsOnslaught needs three staged units and an entrenched (garrison 4+) target', () => {
    // A human castle flanked by an AI manor and farm: both AI tiles touch the castle.
    const mk = (castle: number, manor: number, farm: number): GameState => ({
      ...fullSetup(),
      board: [
        { coord: { q: 0, r: 0 }, province: 'forest', numberToken: 6, building: { type: 'castle' as const, owner: 'human' as const }, hasBandit: false, hasPirates: false, deployed: castle, port: null, ships: 0 },
        { coord: { q: 1, r: 0 }, province: 'farmland', numberToken: 4, building: { type: 'manor' as const, owner: 'ai' as const }, hasBandit: false, hasPirates: false, deployed: manor, port: null, ships: 0 },
        { coord: { q: -1, r: 0 }, province: 'mine', numberToken: 2, building: { type: 'farm' as const, owner: 'ai' as const }, hasBandit: false, hasPirates: false, deployed: farm, port: null, ships: 0 },
      ],
    });
    expect(aiWantsOnslaught(mk(1, 0, 0))).toBeNull(); // nothing staged
    expect(aiWantsOnslaught(mk(1, 1, 0))).toBeNull(); // only two staged
    expect(aiWantsOnslaught(mk(1, 2, 1))).toBe('0,0'); // three staged beside the g4 castle
    expect(aiWantsOnslaught(mk(0, 2, 1))).toBeNull(); // garrison 3 is below the raze threshold
  });

  it('aiWantsRecruit stops once the total army (reserve + deployed) reaches 6', () => {
    const poor = withPlayer(zeroed(fullSetup()), 'ai', { resources: { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 }, recruitedThisTurn: 0 });
    expect(aiWantsRecruit(poor)).toBe(true); // reserve 0, nothing deployed
    const staged = stage(poor, keyOf(poor, 'ai'), 2);
    expect(aiWantsRecruit(withPlayer(staged, 'ai', { units: 3 }))).toBe(true); // 3 + 2 = 5
    expect(aiWantsRecruit(withPlayer(staged, 'ai', { units: 4 }))).toBe(false); // 4 + 2 = 6
  });

  it('aiWantsDeploy stations troops on threatened buildings only when invasion is off the table', () => {
    // A human castle entrenched to garrison 4, flanked by an AI manor and farm.
    const s: GameState = {
      ...fullSetup(),
      board: [
        { coord: { q: 0, r: 0 }, province: 'forest', numberToken: 6, building: { type: 'castle', owner: 'human' }, hasBandit: false, hasPirates: false, deployed: 1, port: null, ships: 0 },
        { coord: { q: 1, r: 0 }, province: 'farmland', numberToken: 4, building: { type: 'manor', owner: 'ai' }, hasBandit: false, hasPirates: false, deployed: 0, port: null, ships: 0 },
        { coord: { q: -1, r: 0 }, province: 'mine', numberToken: 2, building: { type: 'farm', owner: 'ai' }, hasBandit: false, hasPirates: false, deployed: 0, port: null, ships: 0 },
      ],
    };
    const two = withPlayer(s, 'ai', { units: 2 });
    expect(aiInvasionTarget(two)).toBeNull(); // the g4 castle is out of the ≤ 3 filter
    expect(aiWantsDeploy(two)).toBe('1,0'); // the manor (1★) outranks the farm (0★)
    expect(aiWantsDeploy(withPlayer(s, 'ai', { units: 0 }))).toBeNull(); // no reserves to deploy
    const capped = { ...two, board: two.board.map((t) => ({ ...t, deployed: 2 })) };
    expect(aiWantsDeploy(capped)).toBeNull(); // everything already at the cap
  });

  it('aiDecide razes an entrenched target when staged, and deploys when war stalls', () => {
    const mk = (castle: number, manor: number, farm: number, units: number): GameState => ({
      ...withPlayer(zeroed(fullSetup()), 'ai', { units, recruitedThisTurn: 4 }),
      board: [
        { coord: { q: 0, r: 0 }, province: 'forest', numberToken: 6, building: { type: 'castle' as const, owner: 'human' as const }, hasBandit: false, hasPirates: false, deployed: castle, port: null, ships: 0 },
        { coord: { q: 1, r: 0 }, province: 'farmland', numberToken: 4, building: { type: 'manor' as const, owner: 'ai' as const }, hasBandit: false, hasPirates: false, deployed: manor, port: null, ships: 0 },
        { coord: { q: -1, r: 0 }, province: 'mine', numberToken: 2, building: { type: 'farm' as const, owner: 'ai' as const }, hasBandit: false, hasPirates: false, deployed: farm, port: null, ships: 0 },
      ],
    });
    const three = reduce(mk(1, 2, 1, 3), { type: 'ADVANCE_TURN', seed: 1 });
    expect(three.currentPlayer).toBe('ai');
    expect(aiDecide(three)?.type).toBe('ONSLAUGHT');
    const stall = reduce(mk(1, 0, 0, 2), { type: 'ADVANCE_TURN', seed: 1 });
    expect(aiDecide(stall)?.type).toBe('DEPLOY');
  });
});
