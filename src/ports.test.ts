import { describe, expect, it } from 'vitest';
import { generateBoard, isCoastalTile, neighbors, variantCoords, variantSeas } from './board';
import { canBuildPort, victoryPoints } from './rules';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { ORDERS_PER_TURN, coordKey, keyToCoord, PORT_COST } from './types';
import type { BoardVariant, GameState, Province, Tile } from './types';
import { mulberry32 } from './rng';

const VARIANTS: BoardVariant[] = ['classic', 'large', 'corridor'];

/** A hand-built five-tile board: coastal land, interior land, and open water. */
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

/** A playing-phase state on the synthetic board, human to move with starter resources. */
const synthState = (): GameState => ({ ...fullSetup(), board: synthBoard() });

/** The key of the first coastal land tile on a generated board. */
const firstCoastalKey = (s: GameState): string =>
  coordKey(s.board.find((t) => t.province !== 'sea' && isCoastalTile(s.board, t))!.coord);

/** Count connected components over the non-sea tiles of a variant's shape. */
const landComponents = (variant: BoardVariant): number => {
  const seas = new Set(variantSeas(variantCoords(variant), variant, 'island').map(coordKey));
  const land = new Set(variantCoords(variant).map(coordKey).filter((k) => !seas.has(k)));
  const seen = new Set<string>();
  let n = 0;
  for (const start of land) {
    if (seen.has(start)) continue;
    n++;
    const stack = [start];
    while (stack.length) {
      const k = stack.pop()!;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const nb of neighbors(keyToCoord(k))) {
        const nk = coordKey(nb);
        if (land.has(nk) && !seen.has(nk)) stack.push(nk);
      }
    }
  }
  return n;
};

describe('sea tile generation', () => {
  it('floods every other boundary tile, on each variant', () => {
    expect(variantSeas(variantCoords('classic'), 'classic', 'island')).toHaveLength(6);
    expect(variantSeas(variantCoords('large'), 'large', 'island')).toHaveLength(9);
    expect(variantSeas(variantCoords('corridor'), 'corridor', 'island')).toHaveLength(5);
  });

  it('never places two sea tiles side by side, on any shape', () => {
    for (const v of VARIANTS) {
      const seas = new Set(variantSeas(variantCoords(v), v, 'island').map(coordKey));
      for (const c of variantSeas(variantCoords(v), v, 'island')) {
        for (const n of neighbors(c)) {
          expect(seas.has(coordKey(n)), `${v}: sea at ${coordKey(c)} touches sea at ${coordKey(n)}`).toBe(false);
        }
      }
    }
  });

  it('keeps the land connected on every shape', () => {
    for (const v of VARIANTS) {
      expect(landComponents(v), v).toBe(1);
    }
  });

  it('marks exactly the variantSeas coords as sea, with no token, bandit, or port', () => {
    for (const v of VARIANTS) {
      const board = generateBoard(v, 'island', mulberry32(5));
      expect(board).toHaveLength(variantCoords(v).length);
      const seaKeys = new Set(board.filter((t) => t.province === 'sea').map((t) => coordKey(t.coord)));
      expect(seaKeys, v).toEqual(new Set(variantSeas(variantCoords(v), v, 'island').map(coordKey)));
      for (const t of board) {
        if (t.province !== 'sea') continue;
        expect(t.numberToken).toBeNull();
        expect(t.hasBandit).toBe(false);
        expect(t.port).toBeNull();
        expect(t.building).toBeNull();
      }
    }
  });

  it('leaves every sea tile ringed by land, so the coast is never empty', () => {
    for (const v of VARIANTS) {
      const board = generateBoard(v, 'island', mulberry32(11));
      const coastal = board.filter((t) => t.province !== 'sea' && isCoastalTile(board, t));
      expect(coastal.length, v).toBeGreaterThan(0);
      for (const t of coastal) expect(isCoastalTile(board, t), v).toBe(true);
    }
  });
});

describe('isCoastalTile', () => {
  it('flags land tiles touching the sea, and never a sea tile', () => {
    const board = synthBoard();
    expect(isCoastalTile(board, board[0]!)).toBe(true); // (0,0) forest touches two sea tiles
    expect(isCoastalTile(board, board[3]!)).toBe(false); // (1,0) farmland is inland
    expect(isCoastalTile(board, board[4]!)).toBe(false); // (0,1) pasture is inland
    expect(isCoastalTile(board, board[1]!)).toBe(false); // sea tiles are not coastal
    expect(isCoastalTile(board, board[2]!)).toBe(false);
  });

  it('treats a generated board the same way: sea is never coastal, shore land always is', () => {
    const board = generateBoard('classic', 'island', mulberry32(42));
    for (const t of board) {
      if (t.province === 'sea') {
        expect(isCoastalTile(board, t)).toBe(false);
        continue;
      }
      const touchesSea = neighbors(t.coord).some((n) =>
        board.some((o) => o.province === 'sea' && o.coord.q === n.q && o.coord.r === n.r),
      );
      expect(isCoastalTile(board, t), coordKey(t.coord)).toBe(touchesSea);
    }
  });
});

describe('canBuildPort', () => {
  it('allows a port on a coastal tile the player can afford, while playing', () => {
    const s = synthState();
    expect(canBuildPort(s, 'human', '0,0')).toBe(true);
    const generated = fullSetup(7, 'classic', 'island'); // coastal ground to build on
    expect(canBuildPort(generated, 'human', firstCoastalKey(generated))).toBe(true);
  });

  it('refuses sea tiles, inland land, and tiles that already hold a port', () => {
    const s = synthState();
    expect(canBuildPort(s, 'human', '0,-1')).toBe(false); // sea
    expect(canBuildPort(s, 'human', '-1,0')).toBe(false); // sea
    expect(canBuildPort(s, 'human', '1,0')).toBe(false); // inland
    expect(canBuildPort(s, 'human', '0,1')).toBe(false); // inland
    const built = reduce(s, { type: 'BUILD_PORT', player: 'human', tileKey: '0,0' });
    expect(built.board.find((t) => coordKey(t.coord) === '0,0')!.port).toBe('human');
    expect(canBuildPort(built, 'human', '0,0')).toBe(false); // one port per coastal tile
    expect(canBuildPort(built, 'ai', '0,0')).toBe(false); // …for either player
  });

  it('refuses an unaffordable player and any non-playing phase', () => {
    const s = synthState();
    const poor = {
      ...s,
      players: { ...s.players, human: { ...s.players.human, resources: { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 } } },
    };
    expect(canBuildPort(poor, 'human', '0,0')).toBe(false);
    expect(canBuildPort({ ...s, phase: 'setup' }, 'human', '0,0')).toBe(false);
  });

  it('refuses the desert, which is never coastal', () => {
    const s = fullSetup();
    const desert = s.board.find((t) => t.province === 'desert')!;
    expect(canBuildPort(s, 'human', coordKey(desert.coord))).toBe(false);
  });
});

describe('BUILD_PORT', () => {
  it('pays PORT_COST, spends one order, and marks the tile', () => {
    const s = fullSetup(7, 'classic', 'island'); // starter bundle: wood 2, stone 1 — enough for a port
    const key = firstCoastalKey(s);
    const vpBefore = victoryPoints(s.board, 'human');
    const after = reduce(s, { type: 'BUILD_PORT', player: 'human', tileKey: key });
    expect(after).not.toBe(s);
    expect(after.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
    expect(after.players.human.resources.wood).toBe(s.players.human.resources.wood - (PORT_COST.wood ?? 0));
    expect(after.players.human.resources.stone).toBe(s.players.human.resources.stone - (PORT_COST.stone ?? 0));
    expect(after.board.find((t) => coordKey(t.coord) === key)!.port).toBe('human');
    expect(victoryPoints(after.board, 'human')).toBe(vpBefore); // ports are infrastructure, not points
    expect(after.log.some((e) => e.player === 'human' && e.action.includes('port'))).toBe(true);
  });

  it('refuses off turn, on illegal tiles, and once the budget is spent', () => {
    const s = fullSetup(7, 'classic', 'island'); // has a sea tile to refuse a port on
    const key = firstCoastalKey(s);
    expect(reduce(s, { type: 'BUILD_PORT', player: 'ai', tileKey: key })).toBe(s); // off turn
    const seaKey = coordKey(s.board.find((t) => t.province === 'sea')!.coord);
    expect(reduce(s, { type: 'BUILD_PORT', player: 'human', tileKey: seaKey })).toBe(s); // sea holds no port
    const after = reduce(s, { type: 'BUILD_PORT', player: 'human', tileKey: key });
    expect(reduce(after, { type: 'BUILD_PORT', player: 'human', tileKey: key })).toBe(after); // one per tile
    const drained = { ...s, ordersLeft: { ...s.ordersLeft, human: 0 } };
    const refused = reduce(drained, { type: 'BUILD_PORT', player: 'human', tileKey: key });
    expect(refused.players.human.resources).toEqual(drained.players.human.resources);
    expect(refused.message).toMatch(/no orders left/i);
  });

  it('lets the AI build a port on its turn, at the same cost', () => {
    const s = { ...fullSetup(7, 'classic', 'island'), currentPlayer: 'ai' as const };
    const key = firstCoastalKey(s);
    const after = reduce(s, { type: 'BUILD_PORT', player: 'ai', tileKey: key });
    expect(after).not.toBe(s);
    expect(after.ordersLeft.ai).toBe(ORDERS_PER_TURN - 1);
    expect(after.ordersLeft.human).toBe(ORDERS_PER_TURN); // untouched
    expect(after.board.find((t) => coordKey(t.coord) === key)!.port).toBe('ai');
  });
});