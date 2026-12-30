import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { attackableTargets, canTraverseSea, navalInvadeTargets, portRazeTargets, rollBeatsGarrison } from './rules';
import { mulberry32 } from './rng';
import { ORDERS_PER_TURN, coordKey } from './types';
import type { GameState, PlayerId, Province, Tile } from './types';

const withPlayer = (s: GameState, pid: PlayerId, patch: Partial<GameState['players']['human']>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], ...patch } },
});

const rollOf = (seed: number): number => 1 + Math.floor(mulberry32(seed)() * 6);

/** First seed whose combat roll is `want` — the same trick army.test.ts uses. */
const seedForRoll = (want: number): number => {
  for (let s = 1; s < 10000; s++) if (rollOf(s) === want) return s;
  throw new Error('no seed');
};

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
 * A hand-built board for the naval tests: two adjacent land tiles — the human's
 * port at (0,0) and the AI's at (1,0) — ringed by sea and inland fillers, the
 * same five-tile shape the navy and ports tests use. The two port tiles touch,
 * so a navy staged at one can invade the other.
 */
const synthBoard = (): Tile[] => [
  mk(0, 0, 'forest'), // human's port tile — coastal
  mk(0, -1, 'sea'),
  mk(-1, 0, 'sea'),
  mk(1, 0, 'farmland'), // AI's port tile — adjacent to (0,0)
  mk(0, 1, 'pasture'),
];

/** A playing state: human port at (0,0) with `humanShips` staged, AI port at (1,0) with `aiShips` staged. */
const ported = (humanShips: number, aiShips: number): GameState => {
  const s = { ...fullSetup(), board: synthBoard() };
  return {
    ...s,
    board: s.board.map((t) => {
      const key = coordKey(t.coord);
      if (key === '0,0') return { ...t, port: 'human' as const, ships: humanShips };
      if (key === '1,0') return { ...t, port: 'ai' as const, ships: aiShips };
      return t;
    }),
  };
};

/** The state with a human farm planted on (0,0) holding `deployed` stationed units. */
const withHumanFarm = (s: GameState, deployed: number): GameState => ({
  ...s,
  board: s.board.map((t) =>
    coordKey(t.coord) === '0,0' ? { ...t, building: { type: 'farm' as const, owner: 'human' as const }, deployed } : t,
  ),
});

/** The tile at `key`, asserted to exist. */
const tileAt = (s: GameState, key: string): Tile => s.board.find((t) => coordKey(t.coord) === key)!;

describe('navalInvadeTargets', () => {
  it('lists enemy ports beside a port holding staged ships, and nothing else', () => {
    expect(navalInvadeTargets(ported(1, 0), 'human')).toEqual(['1,0']);
    expect(navalInvadeTargets(ported(1, 0), 'ai')).toEqual([]); // the AI's port stages no ships
    expect(navalInvadeTargets(ported(0, 1), 'ai')).toEqual(['0,0']);
    expect(navalInvadeTargets(ported(0, 0), 'human')).toEqual([]); // nothing staged, no targets
  });

  it('requires the enemy port to sit beside a port holding staged ships', () => {
    const s = ported(1, 0);
    const distant = {
      ...s,
      board: [
        ...s.board.map((t) => (coordKey(t.coord) === '1,0' ? { ...t, port: null, ships: 0 } : t)),
        { ...mk(3, 0, 'farmland'), port: 'ai' as const },
      ],
    };
    expect(navalInvadeTargets(distant, 'human')).toEqual([]); // (3,0) is no neighbour of (0,0)
  });

  it('never lists your own port, and offers nothing outside the playing phase', () => {
    const s = ported(2, 2);
    expect(navalInvadeTargets(s, 'human')).not.toContain('0,0');
    expect(navalInvadeTargets({ ...s, phase: 'setup' }, 'human')).toEqual([]);
  });
});

describe('rollBeatsGarrison', () => {
  it('is strictly greater — a tie repels the attacker, exactly as on land', () => {
    expect(rollBeatsGarrison(3, 2)).toBe(true);
    expect(rollBeatsGarrison(2, 2)).toBe(false);
    expect(rollBeatsGarrison(1, 2)).toBe(false);
    expect(rollBeatsGarrison(6, 0)).toBe(true); // an undefended port always falls
  });
});

describe('portRazeTargets', () => {
  it('lists enemy ports with three combined staged strengths adjacent, and refuses below three', () => {
    // A human farm at (0,0) holding 2 deployed units + the human port at (0,0) holding
    // 1 ship: three staged strengths beside the AI port at (1,0).
    expect(portRazeTargets(withHumanFarm(ported(1, 0), 2), 'human')).toEqual(['1,0']);
    expect(portRazeTargets(withHumanFarm(ported(1, 0), 1), 'human')).toEqual([]); // 1 unit + 1 ship = 2
    expect(portRazeTargets(ported(0, 0), 'human')).toEqual([]); // nothing staged
  });

  it('never lists your own port, and offers nothing outside the playing phase', () => {
    const s = withHumanFarm(ported(2, 0), 2);
    expect(portRazeTargets(s, 'human')).not.toContain('0,0');
    expect(portRazeTargets({ ...s, phase: 'setup' }, 'human')).toEqual([]);
  });
});

describe('canTraverseSea (the lose-the-sea rule)', () => {
  it('is false for a player with zero ports and true once they hold one', () => {
    const s = ported(0, 0);
    expect(canTraverseSea(s, 'human')).toBe(true);
    expect(canTraverseSea(s, 'ai')).toBe(true);
    const portless = { ...s, board: s.board.map((t) => ({ ...t, port: null, ships: 0 })) };
    expect(canTraverseSea(portless, 'human')).toBe(false);
    expect(canTraverseSea(portless, 'ai')).toBe(false);
  });

  it('checks each player independently — the AI’s port is no shield for the human', () => {
    const s = ported(0, 0);
    const humanPortless = {
      ...s,
      board: s.board.map((t) => (t.port === 'human' ? { ...t, port: null, ships: 0 } : t)),
    };
    expect(canTraverseSea(humanPortless, 'human')).toBe(false);
    expect(canTraverseSea(humanPortless, 'ai')).toBe(true);
  });
});

describe('NAVAL_INVADE', () => {
  it('captures the port when the roll strictly beats the garrison: port flips, navy captured, order spent', () => {
    const s = ported(1, 2); // one human ship staged at (0,0); the AI's garrison is 2
    expect(s.ordersLeft.human).toBe(ORDERS_PER_TURN);
    const win = reduce(s, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: seedForRoll(3) });
    expect(win).not.toBe(s);
    expect(win.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
    expect(tileAt(win, '1,0').port).toBe('human'); // the port is captured
    expect(tileAt(win, '1,0').ships).toBe(0); // its garrison is gone from the tile…
    expect(win.players.human.ships).toBe(2); // …and captured into the human's navy reserve
    expect(tileAt(win, '0,0').ships).toBe(0); // the attacking ship fell in, win or lose
    expect(win.message).toMatch(/take the AI's port/i);
    // The captured port was the AI's last: the lose-the-sea consequence surfaces.
    expect(win.message).toMatch(/sea is closed to the AI/i);
    expect(win.log.some((e) => e.player === 'human' && e.action.includes('navally invaded') && e.action.includes('captured'))).toBe(true);
  });

  it('captures an undefended port on any roll — the garrison is zero', () => {
    const s = ported(1, 0);
    const win = reduce(s, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: seedForRoll(1) });
    expect(tileAt(win, '1,0').port).toBe('human');
    expect(win.players.human.ships).toBe(0); // nothing to capture from an empty garrison
    expect(win.message).toMatch(/take the AI's port/i);
  });

  it('loses the staged ship when the roll ties the garrison — the tie repels, exactly as on land', () => {
    const s = ported(1, 2);
    const tied = reduce(s, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: seedForRoll(2) });
    expect(tied).not.toBe(s);
    expect(tied.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
    expect(tileAt(tied, '0,0').ships).toBe(0); // the staged ship is spent
    expect(tileAt(tied, '1,0').port).toBe('ai'); // the port holds
    expect(tileAt(tied, '1,0').ships).toBe(2); // the garrison is untouched
    expect(tied.players.human.ships).toBe(0); // the reserve is untouched — the staged ship fell
    expect(tied.message).toMatch(/falls against the port garrison/i);
    expect(tied.log.some((e) => e.player === 'human' && e.action.includes('navally invaded') && e.action.includes('repelled'))).toBe(true);
  });

  it('loses the staged ship when the roll falls short of the garrison', () => {
    const s = ported(1, 3);
    const lost = reduce(s, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: seedForRoll(1) });
    expect(tileAt(lost, '0,0').ships).toBe(0);
    expect(tileAt(lost, '1,0').port).toBe('ai');
    expect(lost.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
    expect(lost.message).toMatch(/falls against the port garrison/i);
  });

  it('refuses unstaged attacks, own ports, off-turn invasions, and spent budgets', () => {
    const s = ported(1, 2);
    expect(reduce(s, { type: 'NAVAL_INVADE', player: 'ai', tileKey: '1,0', seed: 1 })).toBe(s); // off turn
    expect(reduce(s, { type: 'NAVAL_INVADE', player: 'human', tileKey: '0,0', seed: 1 })).toBe(s); // own port
    const unstaged = ported(0, 2); // the human's port stages no ships
    expect(reduce(unstaged, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: 1 })).toBe(unstaged);
    const drained = { ...s, ordersLeft: { ...s.ordersLeft, human: 0 } };
    const refused = reduce(drained, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: 1 });
    expect(refused.players.human.ships).toBe(0); // reserve untouched
    expect(tileAt(refused, '0,0').ships).toBe(1); // the staged ship did not fall
    expect(refused.message).toMatch(/no orders left/i);
  });

  it('locks a portless player out of the sea entirely — reserve ships are no passage', () => {
    const s = ported(0, 0);
    const humanPortless = withPlayer(
      { ...s, board: s.board.map((t) => (t.port === 'human' ? { ...t, port: null, ships: 0 } : t)) },
      'human',
      { ships: 2 },
    );
    expect(canTraverseSea(humanPortless, 'human')).toBe(false);
    expect(reduce(humanPortless, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: seedForRoll(6) })).toBe(humanPortless);
  });

  it('lets the AI naval-invade the human’s port on its turn, closing the sea to the human', () => {
    const s = { ...ported(0, 1), currentPlayer: 'ai' as const };
    const raid = reduce(s, { type: 'NAVAL_INVADE', player: 'ai', tileKey: '0,0', seed: seedForRoll(6) });
    expect(raid).not.toBe(s);
    expect(raid.ordersLeft.ai).toBe(ORDERS_PER_TURN - 1);
    expect(raid.ordersLeft.human).toBe(ORDERS_PER_TURN); // untouched
    expect(tileAt(raid, '0,0').port).toBe('ai');
    expect(tileAt(raid, '1,0').ships).toBe(0); // the attacking ship fell in
    expect(raid.players.ai.ships).toBe(0); // the human's garrison was zero — nothing captured
    expect(raid.message).toMatch(/sea is closed to you/i);
    expect(raid.aiInvaded).toBe(true);
  });
});

describe('ONSLAUGHT port raze', () => {
  it('razes an enemy port with three combined staged strengths, announcing the closed sea', () => {
    // A human farm at (0,0) holding 2 deployed units + the human port at (0,0) holding
    // 1 ship: three staged strengths beside the AI's only port at (1,0).
    const s = withHumanFarm(ported(1, 0), 2);
    expect(s.ordersLeft.human).toBe(ORDERS_PER_TURN);
    const razed = reduce(s, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,0' });
    expect(razed).not.toBe(s);
    expect(razed.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
    expect(tileAt(razed, '1,0').port).toBeNull(); // the wharf is destroyed…
    expect(tileAt(razed, '1,0').ships).toBe(0); // …and its ships scattered
    expect(tileAt(razed, '0,0').deployed).toBe(0); // the three staged strengths are spent
    expect(tileAt(razed, '0,0').ships).toBe(0);
    expect(razed.players.human.units).toBe(0); // the reserve is untouched — staged strengths fell
    expect(razed.message).toMatch(/razes/i);
    expect(razed.message).toMatch(/sea is closed to the AI/i); // it was the AI's last port
    expect(razed.log.some((e) => e.player === 'human' && e.action.includes('razed the port'))).toBe(true);
  });

  it('refuses a port raze with fewer than three staged strengths', () => {
    const two = withHumanFarm(ported(1, 0), 1); // 1 unit + 1 ship = 2
    expect(reduce(two, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,0' })).toBe(two);
    const none = ported(0, 0); // nothing staged
    expect(reduce(none, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,0' })).toBe(none);
  });

  it('lets the AI raze the human’s last port, closing the sea to the human', () => {
    // The AI's port at (1,0) holds 2 ships and an AI farm planted on the same tile
    // holds 1 deployed unit: three staged strengths beside the human's only port.
    const base = ported(0, 2);
    const s = {
      ...base,
      currentPlayer: 'ai' as const,
      board: base.board.map((t) =>
        coordKey(t.coord) === '1,0' ? { ...t, building: { type: 'farm' as const, owner: 'ai' as const }, deployed: 1 } : t,
      ),
    };
    expect(portRazeTargets(s, 'ai')).toEqual(['0,0']);
    const razed = reduce(s, { type: 'ONSLAUGHT', player: 'ai', tileKey: '0,0' });
    expect(razed).not.toBe(s);
    expect(tileAt(razed, '0,0').port).toBeNull();
    expect(tileAt(razed, '0,0').ships).toBe(0);
    expect(razed.ordersLeft.ai).toBe(ORDERS_PER_TURN - 1);
    expect(razed.message).toMatch(/sea is closed to you/i);
    expect(canTraverseSea(razed, 'human')).toBe(false);
  });

  it('takes the building path on a tile that holds both an enemy building and a port', () => {
    // The AI's manor + port share (1,0); the human flanks it with 2 deployed units at
    // (0,0) and 1 at (0,1). Both raze paths are legal — the building path wins, so the
    // pre-existing raze behaviour (building destroyed, port untouched) is preserved.
    const s0 = ported(0, 0);
    const s = {
      ...s0,
      board: [
        ...s0.board.map((t) => {
          const key = coordKey(t.coord);
          if (key === '0,0') return { ...t, building: { type: 'farm' as const, owner: 'human' as const }, deployed: 2 };
          if (key === '0,1') return { ...t, building: { type: 'farm' as const, owner: 'human' as const }, deployed: 1 };
          if (key === '1,0') return { ...t, building: { type: 'manor' as const, owner: 'ai' as const } };
          return t;
        }),
        { ...mk(2, 0, 'pasture'), building: { type: 'farm' as const, owner: 'ai' as const } },
      ],
    };
    expect(attackableTargets(s, 'human', 3)).toContain('1,0');
    expect(portRazeTargets(s, 'human')).toContain('1,0');
    const razed = reduce(s, { type: 'ONSLAUGHT', player: 'human', tileKey: '1,0' });
    expect(tileAt(razed, '1,0').building).toBeNull(); // the manor is razed…
    expect(tileAt(razed, '1,0').port).toBe('ai'); // …the port survives: the building path does not touch it
    expect(razed.phase).toBe('playing'); // the AI still holds its farm at (2,0)
  });
});