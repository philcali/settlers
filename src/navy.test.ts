import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { garrisonOf, navalDeployTargets, portGarrisonOf } from './rules';
import { coordKey } from './types';
import type { GameState, PlayerId, Province, Tile } from './types';

const withPlayer = (s: GameState, pid: PlayerId, patch: Partial<GameState['players']['human']>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], ...patch } },
});

/** A hand-built five-tile board: one coastal land tile, open water, and inland fill. */
const synthBoard = (): Tile[] => {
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
  return [
    mk(0, 0, 'forest'), // coastal — touches the sea at (0,-1) and (-1,0)
    mk(0, -1, 'sea'),
    mk(-1, 0, 'sea'),
    mk(1, 0, 'farmland'), // interior — no sea neighbour
    mk(0, 1, 'pasture'), // interior — no sea neighbour
  ];
};

/** A playing-phase state on the synthetic board with `ships` in the human's navy reserve. */
const navyState = (ships = 0): GameState =>
  withPlayer({ ...fullSetup(), board: synthBoard() }, 'human', { ships });

/** `navyState` with the human's port built on the coastal tile via the real BUILD_PORT action. */
const humanPort = (ships = 0): GameState =>
  reduce(navyState(ships), { type: 'BUILD_PORT', player: 'human', tileKey: '0,0' });

/** A state where `pid` owns the port at (0,0) and holds `ships` in reserve; `turn` moves. */
const portState = (pid: PlayerId, ships: number, turn: PlayerId = 'human'): GameState => {
  const s = { ...fullSetup(), board: synthBoard() };
  return {
    ...s,
    currentPlayer: turn,
    board: s.board.map((t) => (t.coord.q === 0 && t.coord.r === 0 ? { ...t, port: pid } : t)),
    players: { ...s.players, [pid]: { ...s.players[pid], ships } },
  };
};

/** The tile at `key`, asserted to exist. */
const tileAt = (s: GameState, key: string): Tile => s.board.find((t) => coordKey(t.coord) === key)!;

describe('DEPLOY ship', () => {
  it('stages reserve ships at the port, capped at 2, one order each, reserve decremented', () => {
    const s = humanPort(3);
    expect(s.ordersLeft.human).toBe(2); // BUILD_PORT already spent one
    const d1 = reduce(s, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true });
    expect(d1).not.toBe(s);
    expect(d1.players.human.ships).toBe(2); // the reserve pool gives one ship up…
    expect(d1.players.human.units).toBe(0); // …and the land reserve is untouched
    expect(d1.ordersLeft.human).toBe(1); // one order spent
    expect(tileAt(d1, '0,0').ships).toBe(1);
    expect(d1.message).toMatch(/stage a ship/i);
    const d2 = reduce(d1, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true });
    expect(d2.players.human.ships).toBe(1);
    expect(d2.ordersLeft.human).toBe(0);
    expect(tileAt(d2, '0,0').ships).toBe(2);
    expect(reduce(d2, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true })).toBe(d2); // cap reached
  });

  it('refuses without reserve ships, on portless or enemy ports, and off turn', () => {
    const s = humanPort(0); // no ships in reserve
    expect(reduce(s, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true })).toBe(s);
    const withShips = humanPort(1);
    expect(reduce(withShips, { type: 'DEPLOY', player: 'human', tileKey: '1,0', ship: true })).toBe(withShips); // no port here
    expect(reduce(withShips, { type: 'DEPLOY', player: 'ai', tileKey: '0,0', ship: true })).toBe(withShips); // off turn
    const enemyPort = withPlayer(portState('ai', 0, 'human'), 'human', { ships: 1 });
    expect(reduce(enemyPort, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true })).toBe(enemyPort); // not your port
  });

  it('refuses when the order budget is spent, and says why', () => {
    const s = humanPort(1);
    const drained = { ...s, ordersLeft: { ...s.ordersLeft, human: 0 } };
    const refused = reduce(drained, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true });
    expect(refused.players.human.ships).toBe(1); // reserve untouched
    expect(tileAt(refused, '0,0').ships).toBe(0); // nothing staged
    expect(refused.message).toMatch(/no orders left/i);
  });

  it('lets the AI stage ships at its port, on its turn', () => {
    const s = portState('ai', 2, 'ai');
    const d1 = reduce(s, { type: 'DEPLOY', player: 'ai', tileKey: '0,0', ship: true });
    expect(d1.players.ai.ships).toBe(1);
    expect(tileAt(d1, '0,0').ships).toBe(1);
    expect(d1.ordersLeft.ai).toBe(2);
    expect(d1.ordersLeft.human).toBe(3); // untouched
    const d2 = reduce(d1, { type: 'DEPLOY', player: 'ai', tileKey: '0,0', ship: true });
    expect(tileAt(d2, '0,0').ships).toBe(2);
    expect(reduce(d2, { type: 'DEPLOY', player: 'ai', tileKey: '0,0', ship: true })).toBe(d2); // cap reached
  });

  it('keeps unit and ship staging independent on a tile that holds both', () => {
    // A human farm on the coastal tile plus the human's port: two pools, two caps.
    const s = withPlayer(humanPort(1), 'human', { units: 1 });
    const both = {
      ...s,
      board: s.board.map((t) =>
        coordKey(t.coord) === '0,0' ? { ...t, building: { type: 'farm' as const, owner: 'human' as const } } : t,
      ),
    };
    const land = reduce(both, { type: 'DEPLOY', player: 'human', tileKey: '0,0' });
    expect(tileAt(land, '0,0').deployed).toBe(1);
    expect(land.players.human.units).toBe(0); // the land reserve paid for it…
    expect(land.players.human.ships).toBe(1); // …the navy reserve did not
    const naval = reduce(land, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true });
    expect(tileAt(naval, '0,0').ships).toBe(1);
    expect(tileAt(naval, '0,0').deployed).toBe(1); // the land staging survives the naval one
    expect(naval.players.human.ships).toBe(0);
    expect(naval.ordersLeft.human).toBe(0); // 3 − 1 port − 1 land deploy − 1 ship deploy
  });
});

describe('navalDeployTargets', () => {
  it('lists own ports below the cap, only while the reserve holds ships', () => {
    const s = portState('human', 1);
    expect(navalDeployTargets(s, 'human')).toEqual(['0,0']);
    const capped = { ...s, board: s.board.map((t) => ({ ...t, ships: 2 })) };
    expect(navalDeployTargets(capped, 'human')).toEqual([]); // cap reached
    expect(navalDeployTargets(portState('human', 0), 'human')).toEqual([]); // no reserve
    expect(navalDeployTargets(portState('ai', 2, 'human'), 'human')).toEqual([]); // enemy's port
    expect(navalDeployTargets(portState('ai', 1, 'ai'), 'ai')).toEqual(['0,0']); // the AI's own view
  });

  it('offers nothing outside the playing phase', () => {
    expect(navalDeployTargets({ ...portState('human', 2), phase: 'setup' }, 'human')).toEqual([]);
  });
});

describe('portGarrisonOf', () => {
  it('counts staged ships as defensive strength, separate from the building garrison', () => {
    const s = portState('human', 0);
    expect(portGarrisonOf(tileAt(s, '0,0'))).toBe(0);
    const staged = { ...s, board: s.board.map((t) => (coordKey(t.coord) === '0,0' ? { ...t, ships: 2 } : t)) };
    expect(portGarrisonOf(tileAt(staged, '0,0'))).toBe(2);
    // An interior tile reads 0 even if ships somehow sat on it: no port, no naval garrison.
    expect(portGarrisonOf({ ...tileAt(staged, '1,0'), ships: 2 })).toBe(0);
    // The land garrison of a building on the same tile does not count the ships.
    const both = {
      ...staged,
      board: staged.board.map((t) =>
        coordKey(t.coord) === '0,0' ? { ...t, building: { type: 'farm' as const, owner: 'human' as const } } : t,
      ),
    };
    expect(garrisonOf(tileAt(both, '0,0'))).toBe(1); // farm 1 — ships stay out of the land math
  });
});