import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { depredationSteal, isDepredated, movePirate, pirateTargets } from './rules';
import { coordKey } from './types';
import { mulberry32 } from './rng';
import type { GameState, PlayerId, Province, Resource, Tile } from './types';

const withPlayer = (s: GameState, pid: PlayerId, patch: Partial<GameState['players']['human']>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], ...patch } },
});

const zeroed = (): Record<Resource, number> => ({ wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 });

const total = (s: GameState, pid: PlayerId): number =>
  Object.values(s.players[pid].resources).reduce((a, b) => a + b, 0);

const mk = (q: number, r: number, province: Province): Tile => ({
  coord: { q, r },
  province,
  numberToken: null,
  building: null,
  port: null,
  hasBandit: false,
  hasPirates: false,
  deployed: 0,
  ships: 0,
});

/**
 * A hand-built five-tile board: one coastal forest tile (the only land touching
 * water), two adjacent sea tiles, and two interior fillers — the same shape the
 * navy and ports tests use, so the coast math is identical.
 */
const synthBoard = (): Tile[] => [
  mk(0, 0, 'forest'), // coastal — touches the sea at (0,-1) and (-1,0)
  mk(0, -1, 'sea'),
  mk(-1, 0, 'sea'),
  mk(1, 0, 'farmland'), // interior — no sea neighbour
  mk(0, 1, 'pasture'), // interior — no sea neighbour
];

/** A playing-phase state on the synthetic board; nobody owns a building yet. */
const bare = (): GameState => ({ ...fullSetup(), board: synthBoard() });

/** The state after the human rolls a 7: both the bandit and the pirate are pending. */
const rolled7 = (): GameState => reduce(bare(), { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 5 });

const withBuilding = (s: GameState, key: string, owner: PlayerId): GameState => ({
  ...s,
  board: s.board.map((t) => (coordKey(t.coord) === key ? { ...t, building: { type: 'farm' as const, owner } } : t)),
});

const withPort = (s: GameState, key: string, owner: PlayerId): GameState => ({
  ...s,
  board: s.board.map((t) => (coordKey(t.coord) === key ? { ...t, port: owner } : t)),
});

const withPirates = (s: GameState, key: string): GameState => ({
  ...s,
  board: s.board.map((t) => (coordKey(t.coord) === key ? { ...t, hasPirates: true } : t)),
});

describe('pirateTargets', () => {
  it('lists every sea tile and nothing else', () => {
    const s = bare();
    expect(pirateTargets(s).sort()).toEqual(['-1,0', '0,-1'].sort());
    // An all-land board offers no water, so no targets: the pirate is sea-only.
    const land = { ...s, board: s.board.map((t) => ({ ...t, province: 'farmland' as Province })) };
    expect(pirateTargets(land)).toEqual([]);
  });

  it('is the same set for either roller — the sea holds no owner', () => {
    const s = bare();
    expect(pirateTargets(s)).toEqual(pirateTargets({ ...s, currentPlayer: 'ai' }));
  });
});

describe('MOVE_PIRATE', () => {
  it('a 7 raises the pirate on exactly the same beat as the bandit', () => {
    const s = rolled7();
    expect(s.robberPending).toBe('human');
    expect(s.piratePending).toBe('human');
    expect(s.message).toMatch(/move the bandit and the pirates/i);
  });

  it('places the pirate on a sea tile, clears the pending flag, and is free', () => {
    const s = rolled7();
    const placed = reduce(s, { type: 'MOVE_PIRATE', player: 'human', tileKey: '0,-1' });
    expect(placed.piratePending).toBeNull();
    expect(placed.ordersLeft.human).toBe(s.ordersLeft.human); // free, like the bandit move
    const pirates = placed.board.filter((t) => t.hasPirates);
    expect(pirates).toHaveLength(1);
    expect(pirates[0]!.province).toBe('sea');
    expect(coordKey(pirates[0]!.coord)).toBe('0,-1');
    expect(placed.message).toMatch(/pirate/i);
    expect(placed.log.some((e) => e.action.includes('moved the pirate'))).toBe(true);
  });

  it('rejects land tiles, the wrong pending player, and placements when nothing is pending', () => {
    const s = rolled7();
    expect(reduce(s, { type: 'MOVE_PIRATE', player: 'human', tileKey: '0,0' })).toBe(s); // land tile
    expect(reduce(s, { type: 'MOVE_PIRATE', player: 'human', tileKey: '1,0' })).toBe(s); // interior land
    expect(reduce(s, { type: 'MOVE_PIRATE', player: 'ai', tileKey: '0,-1' })).toBe(s); // not your pending
    const none = { ...s, piratePending: null };
    expect(reduce(none, { type: 'MOVE_PIRATE', player: 'human', tileKey: '0,-1' })).toBe(none);
  });

  it('keeps exactly one pirate: movePirate clears the old position', () => {
    const s = withPirates(bare(), '0,-1');
    const moved = movePirate(s, '-1,0');
    const pirates = moved.board.filter((t) => t.hasPirates);
    expect(pirates).toHaveLength(1);
    expect(coordKey(pirates[0]!.coord)).toBe('-1,0');
  });

  it('ADVANCE_TURN drops the pirate on its first sea tile as a last resort', () => {
    const s = rolled7();
    const advanced = reduce(s, { type: 'ADVANCE_TURN', seed: 1 });
    expect(advanced.robberPending).toBeNull();
    expect(advanced.piratePending).toBeNull();
    const pirates = advanced.board.filter((t) => t.hasPirates);
    expect(pirates).toHaveLength(1);
    expect(pirates[0]!.province).toBe('sea');
    expect(coordKey(pirates[0]!.coord)).toBe(pirateTargets(s)[0]);
  });
});

describe('isDepredated', () => {
  it('is true for a player with coastal land and no port', () => {
    expect(isDepredated(withBuilding(bare(), '0,0', 'human'), 'human')).toBe(true);
  });

  it('is false once the player owns a port', () => {
    expect(isDepredated(withPort(withBuilding(bare(), '0,0', 'human'), '0,0', 'human'), 'human')).toBe(false);
  });

  it('is false for inland-only holdings and for owning nothing', () => {
    expect(isDepredated(withBuilding(bare(), '1,0', 'human'), 'human')).toBe(false); // interior farmland
    expect(isDepredated(bare(), 'human')).toBe(false); // owns no buildings at all
  });

  it('checks each player independently — a port is no shared protection', () => {
    // The human's coastal farm sits on (0,0) beside an AI-owned port: the human
    // is still depredated (zero ports of their own), the AI is not (it has one).
    const s = withPort(withBuilding(bare(), '0,0', 'human'), '0,0', 'ai');
    expect(isDepredated(s, 'human')).toBe(true);
    expect(isDepredated(s, 'ai')).toBe(false);
  });
});

describe('depredationSteal', () => {
  /** The human is depredated and the pirates roam their lane: coastal farm at (0,0), pirates at (0,-1). */
  const raided = (): GameState => withPirates(withBuilding(bare(), '0,0', 'human'), '0,-1');

  it('takes exactly 1 resource from the victim — and it is gone, not transferred', () => {
    const s = withPlayer(raided(), 'human', { resources: { wood: 2, stone: 0, grain: 0, ore: 0, livestock: 0 } });
    const before = total(s, 'human');
    const { next, stole } = depredationSteal(s, 'human', mulberry32(1));
    expect(stole).toBe('wood'); // the only kind the victim holds
    expect(total(next, 'human')).toBe(before - 1);
    expect(next.players.human.resources.wood).toBe(1);
    expect(total(next, 'ai')).toBe(total(s, 'ai')); // the pirates pay no recipient
  });

  it('takes nothing when the victim owns a port', () => {
    const s = withPort(raided(), '0,0', 'human');
    const { next, stole } = depredationSteal(s, 'human', mulberry32(1));
    expect(stole).toBeNull();
    expect(next.players.human.resources).toBe(s.players.human.resources);
  });

  it('takes nothing when the pirates sit in lanes the victim does not own', () => {
    // A second body of water at (2,-2), out of reach of the human's only coast.
    const s0 = withBuilding(bare(), '0,0', 'human');
    const s1 = { ...s0, board: [...s0.board, mk(2, -2, 'sea')] };
    const s2 = withPirates(s1, '2,-2');
    const { next, stole } = depredationSteal(s2, 'human', mulberry32(1));
    expect(stole).toBeNull();
    expect(next.players.human.resources).toBe(s2.players.human.resources);
  });

  it('takes nothing from a player whose holdings are inland only', () => {
    const s = withPirates(withBuilding(bare(), '1,0', 'human'), '0,-1');
    expect(depredationSteal(s, 'human', mulberry32(1)).stole).toBeNull();
  });

  it('never strips a victim holding fewer than 2 resources in total — the bandit floor', () => {
    const poor = withPlayer(raided(), 'human', { resources: { wood: 1, stone: 0, grain: 0, ore: 0, livestock: 0 } });
    expect(depredationSteal(poor, 'human', mulberry32(1)).stole).toBeNull();
    const two = withPlayer(raided(), 'human', { resources: { wood: 1, stone: 0, grain: 1, ore: 0, livestock: 0 } });
    const r = depredationSteal(two, 'human', mulberry32(1));
    expect(r.stole).not.toBeNull();
    expect(total(r.next, 'human')).toBe(1);
  });
});

describe('depredation on the 7 roll', () => {
  it('plunders the portless coastal player when the pirates roam their lanes', () => {
    // The AI is zeroed so the bandit steal cannot fire — this isolates depredation.
    const s = withPlayer(withPirates(withBuilding(bare(), '0,0', 'human'), '0,-1'), 'ai', { resources: zeroed() });
    const rolled = reduce(s, { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 5 });
    expect(total(rolled, 'human')).toBe(3); // starter 4 − 1 plundered
    expect(total(rolled, 'ai')).toBe(0); // too little to steal, and never depredated (owns nothing)
    expect(rolled.message).toMatch(/pirates took/i);
    expect(rolled.piratePending).toBe('human'); // the 7 still raises the pirate
  });

  it('a port ends the depredation', () => {
    const ported = reduce(withPirates(withBuilding(bare(), '0,0', 'human'), '0,-1'), {
      type: 'BUILD_PORT',
      player: 'human',
      tileKey: '0,0',
    });
    expect(ported.players.human.resources.wood).toBe(1); // PORT_COST paid: 1 wood + 1 stone
    const s = withPlayer(ported, 'ai', { resources: zeroed() });
    const rolled = reduce(s, { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 5 });
    expect(total(rolled, 'human')).toBe(total(s, 'human')); // nothing plundered
    expect(rolled.message).not.toMatch(/pirates took/i);
  });

  it('plunders the AI the same way when the AI is the portless coastal player', () => {
    // The human rolls; the AI holds the coastal farm. The bandit steal fires too
    // (the AI holds ≥2), so the AI loses 1 to each: 4 → 2, and the roller gains 1.
    const s = withPlayer(withPirates(withBuilding(bare(), '0,0', 'ai'), '0,-1'), 'human', { resources: zeroed() });
    const rolled = reduce(s, { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 5 });
    expect(total(rolled, 'ai')).toBe(2);
    expect(total(rolled, 'human')).toBe(1);
    expect(rolled.message).toMatch(/pirates took 1 \w+ from the AI/i);
  });
});