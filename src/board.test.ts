import { describe, expect, it } from 'vitest';
import { allCoords, generateBoard, neighbors, variantCoords, variantDeserts } from './board';
import { coordKey, keyToCoord } from './types';
import type { BoardVariant } from './types';
import { mulberry32 } from './rng';

/** Count connected components over on-board adjacency. */
const componentsOf = (variant: BoardVariant): number => {
  const set = new Set(variantCoords(variant).map(coordKey));
  const seen = new Set<string>();
  let n = 0;
  for (const start of set) {
    if (seen.has(start)) continue;
    n++;
    const stack = [start];
    while (stack.length) {
      const k = stack.pop()!;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const nb of neighbors(keyToCoord(k))) {
        const nk = coordKey(nb);
        if (set.has(nk) && !seen.has(nk)) stack.push(nk);
      }
    }
  }
  return n;
};

describe('allCoords', () => {
  it('returns the 19-tile hex flower, all within radius 2', () => {
    const coords = allCoords();
    expect(coords).toHaveLength(19);
    expect(new Set(coords.map(coordKey)).size).toBe(19);
    expect(coords.some((c) => c.q === 0 && c.r === 0)).toBe(true);
    for (const c of coords) {
      expect(Math.max(Math.abs(c.q), Math.abs(c.r), Math.abs(c.q + c.r))).toBeLessThanOrEqual(2);
    }
  });
});

describe('neighbors', () => {
  it('returns 6 unique neighbors, symmetric across the board', () => {
    for (const c of allCoords()) {
      const ns = neighbors(c);
      expect(ns).toHaveLength(6);
      expect(new Set(ns.map(coordKey)).size).toBe(6);
      for (const n of ns) {
        expect(Math.max(Math.abs(n.q), Math.abs(n.r), Math.abs(n.q + n.r))).toBeLessThanOrEqual(3);
        expect(neighbors(n).some((m) => coordKey(m) === coordKey(c))).toBe(true);
      }
    }
  });
});

describe('generateBoard', () => {
  it('places desert in the center, floods a checkered sea fringe, and uses the full province pool', () => {
    const board = generateBoard('classic', 'island', mulberry32(42));
    expect(board).toHaveLength(19);
    expect(board.find((t) => t.coord.q === 0 && t.coord.r === 0)?.province).toBe('desert');
    const counts = new Map<string, number>();
    for (const t of board) counts.set(t.province, (counts.get(t.province) ?? 0) + 1);
    // The sea fringe takes every other boundary tile: 6 of the classic 12 ring tiles.
    expect(counts.get('forest')).toBe(3);
    expect(counts.get('farmland')).toBe(3);
    expect(counts.get('pasture')).toBe(3);
    expect(counts.get('quarry')).toBe(2);
    expect(counts.get('mine')).toBe(1);
    expect(counts.get('desert')).toBe(1);
    expect(counts.get('sea')).toBe(6);
  });

  it('gives every productive tile a number token, with no adjacent 6/8', () => {
    const board = generateBoard('classic', 'island', mulberry32(7));
    const productive = board.filter((t) => t.province !== 'desert' && t.province !== 'sea');
    expect(productive).toHaveLength(12);
    for (const t of productive) expect(t.numberToken).not.toBeNull();
    // Sea tiles produce nothing, so they carry no token at all.
    for (const t of board) if (t.province === 'sea') expect(t.numberToken).toBeNull();

    const byKey = new Map(board.map((t) => [coordKey(t.coord), t]));
    for (const t of productive) {
      if (t.numberToken !== 6 && t.numberToken !== 8) continue;
      for (const n of neighbors(t.coord)) {
        const neighbor = byKey.get(coordKey(n));
        if (!neighbor) continue; // off-board neighbor
        expect(neighbor.numberToken === 6 || neighbor.numberToken === 8).toBe(false);
      }
    }
  });

  it('is deterministic for a given seed', () => {
    expect(generateBoard('classic', 'island', mulberry32(123))).toEqual(generateBoard('classic', 'island', mulberry32(123)));
  });
});

describe('board variants', () => {
  it('offers three shapes of differing size', () => {
    expect(variantCoords('classic')).toHaveLength(19);
    expect(variantCoords('large')).toHaveLength(37);
    expect(variantCoords('corridor')).toHaveLength(15);
  });

  it('keeps every shape connected', () => {
    for (const v of ['classic', 'large', 'corridor'] as BoardVariant[]) {
      expect(componentsOf(v), v).toBe(1);
    }
  });

  it('gives the corridor a genuine narrow passage', () => {
    // The isthmus is the only route between the two rooms: pull it and the board splits.
    const coords = variantCoords('corridor');
    const isthmus = coords.find((c) => c.q === 0 && c.r === 0)!;
    const onBoard = neighbors(isthmus).filter((n) => coords.some((c) => c.q === n.q && c.r === n.r));
    expect(onBoard).toHaveLength(2);
    // It is a cut vertex, which is what makes holding it worth fighting over: pulling it
    // leaves the two rooms as separate components.
    const without = coords.filter((c) => coordKey(c) !== coordKey(isthmus));
    const set = new Set(without.map(coordKey));
    const seen = new Set<string>();
    const stack = [coordKey(without[0]!)];
    while (stack.length) {
      const k = stack.pop()!;
      if (seen.has(k)) continue;
      seen.add(k);
      for (const nb of neighbors(keyToCoord(k))) {
        const nk = coordKey(nb);
        if (set.has(nk) && !seen.has(nk)) stack.push(nk);
      }
    }
    expect(seen.size).toBe(7); // one room, and only one
    expect(without.length).toBe(14);
  });

  it('scales provinces and tokens to the board, keeping every province in play', () => {
    for (const v of ['classic', 'large', 'corridor'] as BoardVariant[]) {
      const board = generateBoard(v, 'island', mulberry32(5));
      expect(board).toHaveLength(variantCoords(v).length);
      const counts = new Map<string, number>();
      for (const t of board) counts.set(t.province, (counts.get(t.province) ?? 0) + 1);
      // Ore matters even on the smallest board: castles and recruits both need it.
      expect(counts.get('mine')!, `${v} mines`).toBeGreaterThan(0);
      expect(counts.get('quarry')!, `${v} quarry`).toBeGreaterThan(0);
      expect(counts.get('desert') ?? 0, `${v} deserts`).toBe(variantDeserts(v));
      for (const t of board) {
        if (t.province === 'desert' || t.province === 'sea') expect(t.numberToken).toBeNull();
        else expect(t.numberToken).not.toBeNull();
      }
    }
  });

  it('never places two 6/8 tokens side by side, on any shape', () => {
    for (const v of ['classic', 'large', 'corridor'] as BoardVariant[]) {
      const board = generateBoard(v, 'island', mulberry32(9));
      const byKey = new Map(board.map((t) => [coordKey(t.coord), t]));
      for (const t of board) {
        if (t.numberToken !== 6 && t.numberToken !== 8) continue;
        for (const n of neighbors(t.coord)) {
          const nb = byKey.get(coordKey(n));
          expect(nb?.numberToken === 6 || nb?.numberToken === 8, `${v} at ${coordKey(t.coord)}`).toBe(false);
        }
      }
    }
  });
});
