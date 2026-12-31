import { describe, expect, it } from 'vitest';
import { generateBoard, neighbors, variantCoords, variantSeas } from './board';
import { createGame, reduce } from './game';
import { coordKey, keyToCoord } from './types';
import type { BoardVariant, SeaMode } from './types';
import { mulberry32 } from './rng';

const VARIANTS: BoardVariant[] = ['classic', 'large', 'corridor'];
const MODES: SeaMode[] = ['none', 'island', 'continents', 'corridor-flood'];

/** Sorted coord keys of a sea set. */
const keysOf = (seas: { q: number; r: number }[]): string[] => seas.map(coordKey).sort();

/** Count connected components over the non-sea tiles of a shape under a sea mode. */
const landComponents = (variant: BoardVariant, seaMode: SeaMode): number => {
  const seas = new Set(variantSeas(variantCoords(variant), variant, seaMode).map(coordKey));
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

describe('sea mode: none', () => {
  it('produces zero sea tiles on every variant', () => {
    for (const v of VARIANTS) {
      expect(variantSeas(variantCoords(v), v, 'none'), v).toEqual([]);
      const board = generateBoard(v, 'none', mulberry32(1));
      expect(board, v).toHaveLength(variantCoords(v).length);
      expect(board.filter((t) => t.province === 'sea'), v).toHaveLength(0);
    }
  });

  it('is the default for createGame and for a bare NEW_GAME', () => {
    const s = createGame(5);
    expect(s.seaMode).toBe('none');
    expect(s.board.filter((t) => t.province === 'sea')).toHaveLength(0);
    const again = reduce(s, { type: 'NEW_GAME', seed: 6, variant: 'classic' });
    expect(again.seaMode).toBe('none');
    expect(again.board.filter((t) => t.province === 'sea')).toHaveLength(0);
  });
});

describe('sea mode: island', () => {
  // The regression anchor: exactly the sea sets the old always-on variantSeas
  // produced, captured before the sea layer was introduced.
  const FRINGE: Record<BoardVariant, string[]> = {
    classic: ['-1,-1', '-1,2', '-2,1', '1,-2', '1,1', '2,-1'],
    large: ['-1,3', '-2,-1', '-3,1', '-3,3', '0,-3', '1,2', '2,-3', '3,-2', '3,0'],
    corridor: ['-2,-1', '-3,1', '1,1', '2,-1', '3,0'],
  };

  it('reproduces the old checkered fringe exactly, on every shape', () => {
    for (const v of VARIANTS) {
      expect(keysOf(variantSeas(variantCoords(v), v, 'island')), v).toEqual(FRINGE[v]);
    }
  });

  it('carries through createGame and NEW_GAME', () => {
    const s = createGame(5, 'classic', 'island');
    expect(s.seaMode).toBe('island');
    expect(s.board.filter((t) => t.province === 'sea')).toHaveLength(6);
    const again = reduce(s, { type: 'NEW_GAME', seed: 6, variant: 'large', seaMode: 'island' });
    expect(again.seaMode).toBe('island');
    expect(again.board.filter((t) => t.province === 'sea')).toHaveLength(9);
  });
});

describe('sea mode: continents', () => {
  // The corridor's isthmus tile stays land (every one of its on-board neighbours
  // is channel), so its band runs 6 rather than 7.
  const COUNT: Record<BoardVariant, number> = { classic: 5, large: 7, corridor: 6 };

  it('floods a straight 1-tile-wide channel through the middle of every shape', () => {
    for (const v of VARIANTS) {
      const seas = variantSeas(variantCoords(v), v, 'continents');
      expect(seas, v).toHaveLength(COUNT[v]);
      // The channel is the middle row: a straight band, one tile of water wide.
      for (const c of seas) expect(c.r, `${v} at ${coordKey(c)}`).toBe(0);
      // Deterministic: the same input always floods the same channel.
      expect(keysOf(variantSeas(variantCoords(v), v, 'continents')), v).toEqual(keysOf(seas));
    }
  });

  it('gives every sea tile a land neighbour, and no two sea tiles touch across the channel', () => {
    for (const v of VARIANTS) {
      const onBoard = new Set(variantCoords(v).map(coordKey));
      const seas = new Set(variantSeas(variantCoords(v), v, 'continents').map(coordKey));
      for (const c of variantSeas(variantCoords(v), v, 'continents')) {
        // Every water tile rings land: the channel is bordered, not a void.
        const ringsLand = neighbors(c).some((n) => onBoard.has(coordKey(n)) && !seas.has(coordKey(n)));
        expect(ringsLand, `${v} at ${coordKey(c)}`).toBe(true);
        // Two sea tiles only ever touch along the channel (dq 1, dr 0) — never across it.
        for (const n of neighbors(c)) {
          if (!seas.has(coordKey(n))) continue;
          expect(Math.abs(n.q - c.q) === 1 && n.r === c.r, `${v}: ${coordKey(c)} → ${coordKey(n)}`).toBe(true);
        }
      }
    }
  });

  it('splits the solid shapes into two landmasses, each with its own coast', () => {
    expect(landComponents('classic', 'continents')).toBe(2);
    expect(landComponents('large', 'continents')).toBe(2);
  });
});

describe('sea mode: corridor-flood', () => {
  it('floods the isthmus passage and leaves the land connected on both sides', () => {
    const v: BoardVariant = 'corridor';
    expect(keysOf(variantSeas(variantCoords(v), v, 'corridor-flood'))).toEqual(['-1,0', '0,0', '1,0']);
    // Two sides, each whole: the walk between the rooms is gone, but neither room fragments.
    expect(landComponents(v, 'corridor-flood')).toBe(2);
  });

  it('floods the same three central keys on the other shapes, leaving the land whole', () => {
    for (const v of ['classic', 'large'] as BoardVariant[]) {
      expect(keysOf(variantSeas(variantCoords(v), v, 'corridor-flood')), v).toEqual(['-1,0', '0,0', '1,0']);
      expect(landComponents(v, 'corridor-flood'), v).toBe(1);
    }
  });
});

describe('sea modes across the board', () => {
  it('marks exactly the variantSeas coords as sea, on every shape and mode', () => {
    for (const v of VARIANTS) {
      for (const m of MODES) {
        const board = generateBoard(v, m, mulberry32(5));
        expect(board, `${v}/${m}`).toHaveLength(variantCoords(v).length);
        const seaKeys = new Set(board.filter((t) => t.province === 'sea').map((t) => coordKey(t.coord)));
        expect(seaKeys, `${v}/${m}`).toEqual(new Set(variantSeas(variantCoords(v), v, m).map(coordKey)));
      }
    }
  });

  it('is deterministic: the same seed builds the same board, on every mode', () => {
    for (const v of VARIANTS) {
      for (const m of MODES) {
        expect(generateBoard(v, m, mulberry32(123)), `${v}/${m}`).toEqual(generateBoard(v, m, mulberry32(123)));
      }
    }
  });

  it('carries the sea mode into the game state', () => {
    expect(createGame(9, 'classic', 'continents').seaMode).toBe('continents');
    expect(createGame(9, 'corridor', 'corridor-flood').seaMode).toBe('corridor-flood');
    const flooded = createGame(9, 'corridor', 'corridor-flood');
    expect(flooded.board.filter((t) => t.province === 'sea')).toHaveLength(3);
    const continents = createGame(9, 'classic', 'continents');
    expect(continents.board.filter((t) => t.province === 'sea')).toHaveLength(5);
  });
});