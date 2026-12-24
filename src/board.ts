import type { BoardVariant, Coord, Province, Tile } from './types';
import { coordKey } from './types';

export const BOARD_RADIUS = 2;

const DIRECTIONS: Coord[] = [
  { q: 1, r: 0 },
  { q: 1, r: -1 },
  { q: 0, r: -1 },
  { q: -1, r: 0 },
  { q: -1, r: 1 },
  { q: 0, r: 1 },
];

export function neighbors(c: Coord): Coord[] {
  return DIRECTIONS.map((d) => ({ q: c.q + d.q, r: c.r + d.r }));
}

/** All coords within `radius` of the origin — the hex flower (19 tiles at radius 2). */
export function allCoords(radius = BOARD_RADIUS): Coord[] {
  const out: Coord[] = [];
  for (let q = -radius; q <= radius; q++) {
    for (let r = Math.max(-radius, -q - radius); r <= Math.min(radius, -q + radius); r++) {
      out.push({ q, r });
    }
  }
  return out;
}

/** Two small hex rooms joined by a single-tile isthmus — the whole board is one narrow corridor. */
function corridorCoords(): Coord[] {
  const room = (shift: number): Coord[] => allCoords(1).map((c) => ({ q: c.q + shift, r: c.r }));
  return [...room(-2), { q: 0, r: 0 }, ...room(2)];
}

/**
 * The hex coords a variant plays on. Shapes differ, not just sizes: classic and large
 * are solid flowers, while the corridor is a dumbbell whose isthmus is the only route
 * between the two halves — hold it and you control passage, lose it and your army is
 * stranded on the wrong side.
 */
export function variantCoords(variant: BoardVariant): Coord[] {
  switch (variant) {
    case 'large':
      return allCoords(3);
    case 'corridor':
      return corridorCoords();
    case 'classic':
    default:
      return allCoords(BOARD_RADIUS);
  }
}

/** How many desert tiles a variant starts with. The corridor has none: a desert isthmus
 *  would be unbuildable, and `canBuild` requires touching your own buildings, so the two
 *  halves would be permanently cut apart and no invasion could ever connect them. */
export function variantDeserts(variant: BoardVariant): number {
  return variant === 'corridor' ? 0 : 1;
}

/** Player-facing labels for the board choices. */
export const VARIANTS: { id: BoardVariant; label: string; blurb: string }[] = [
  { id: 'classic', label: 'Classic', blurb: 'The 19-tile hex flower — room to manoeuvre on every side.' },
  { id: 'large', label: 'Large', blurb: 'A 37-tile board. More room, but the far side stays quiet for longer.' },
  { id: 'corridor', label: 'Corridor', blurb: 'Two rooms joined by a single-file passage. Whoever holds the isthmus controls passage.' },
];

// --- Hex geometry (pointy-top, axial) ---

export const HEX_SIZE = 56; // center to vertex, in px

export function hexToPixel(c: Coord, size = HEX_SIZE): { x: number; y: number } {
  return {
    x: size * Math.sqrt(3) * (c.q + c.r / 2),
    y: size * 1.5 * c.r,
  };
}

/** Points of a pointy-top hex centered at the origin, for <polygon>. */
export function hexPoints(size = HEX_SIZE): string {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (Math.PI / 180) * (60 * i - 30);
    return `${(size * Math.cos(a)).toFixed(2)},${(size * Math.sin(a)).toFixed(2)}`;
  }).join(' ');
}

// --- Board generation ---

/** Classic province weights: forest/farmland/pasture four each, quarry/mine three. */
const PROVINCE_WEIGHTS: [Province, number][] = [
  ['forest', 4],
  ['farmland', 4],
  ['pasture', 4],
  ['quarry', 3],
  ['mine', 3],
];

/** Mid numbers appear in pairs, the extremes once — eighteen tokens on the classic board. */
const TOKEN_BASE = [6, 8, 5, 9, 4, 10, 3, 11];
const TOKEN_RARE = [2, 12];

/**
 * Province mix for a board of `count` productive tiles, scaled from the classic
 * distribution. Proportional rather than a truncation of the flat list, so a small
 * board still keeps every province represented — a corridor with no mines would
 * make ore unobtainable and lock everyone out of castles.
 */
function provincePool(count: number): Province[] {
  const total = PROVINCE_WEIGHTS.reduce((n, [, w]) => n + w, 0);
  const out: Province[] = [];
  for (const [province, weight] of PROVINCE_WEIGHTS) {
    for (let i = 0; i < Math.round((count * weight) / total); i++) out.push(province);
  }
  while (out.length < count) out.push(PROVINCE_WEIGHTS[0]![0]);
  return out.slice(0, count);
}

/** Number tokens for a board of `count` productive tiles, by repeating the classic set. */
function tokenPool(count: number): number[] {
  const out: number[] = [];
  while (out.length < count) {
    for (const n of TOKEN_BASE) out.push(n, n);
    out.push(...TOKEN_RARE);
  }
  return out.slice(0, count);
}

function shuffle<T>(arr: T[], rng: () => number): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/**
 * Tiles that may carry a 6 or an 8: a greedy independent set over the board's
 * adjacency, lowest-degree tiles first.
 *
 * This replaces rejection sampling. Reshuffling a whole board until no two 6/8 touch
 * works fine on 18 tiles but collapses on 36, where the high tokens are dense enough
 * that a random arrangement almost never clears — the large board silently shipped with
 * adjacent 6s and 8s. Choosing the slots constructively satisfies the rule by design.
 */
function highTokenSlots(coords: Coord[]): Coord[] {
  const onBoard = new Set(coords.map(coordKey));
  const degree = new Map<string, number>();
  for (const c of coords) {
    degree.set(coordKey(c), neighbors(c).filter((n) => onBoard.has(coordKey(n))).length);
  }
  const alive = new Set(onBoard);
  const chosen: Coord[] = [];
  for (const c of [...coords].sort((a, b) => degree.get(coordKey(a))! - degree.get(coordKey(b))!)) {
    if (!alive.has(coordKey(c))) continue;
    chosen.push(c);
    for (const n of neighbors(c)) alive.delete(coordKey(n));
  }
  return chosen;
}

/**
 * Generate a board of the chosen shape: desert tiles placed at the centre of the
 * symmetric variants, shuffled provinces, and number tokens with no two 6s/8s
 * adjacent. Pass `rng` for determinism in tests.
 */
export function generateBoard(variant: BoardVariant = 'classic', rng: () => number = Math.random): Tile[] {
  const coords = variantCoords(variant);
  const deserts = variantDeserts(variant);
  // Symmetric boards put the desert dead centre; the corridor has none.
  const centre = coords.find((c) => c.q === 0 && c.r === 0);
  const desertCoords = new Set(centre && deserts > 0 ? [coordKey(centre)] : []);

  const productive = coords.filter((c) => !desertCoords.has(coordKey(c)));
  const provinces = shuffle(provincePool(productive.length), rng);
  const provinceOf = new Map<string, Province>();
  productive.forEach((c, i) => provinceOf.set(coordKey(c), provinces[i]!));

  const tiles: Tile[] = coords.map((coord) => ({
    coord,
    province: provinceOf.get(coordKey(coord)) ?? ('desert' as Province),
    numberToken: null,
    building: null,
    hasBandit: false,
    deployed: 0,
  }));

  const nonDesert = tiles.filter((t) => t.province !== 'desert');
  const pool = tokenPool(nonDesert.length);
  const high = shuffle(pool.filter((n) => n === 6 || n === 8), rng);
  const low = shuffle(pool.filter((n) => n !== 6 && n !== 8), rng);
  // The 6/8 tokens go on an independent set, so the rule holds whatever the shuffles do.
  const slots = new Set(shuffle(highTokenSlots(nonDesert.map((t) => t.coord)), rng).slice(0, high.length).map(coordKey));
  const tokenAt = new Map<string, number>();
  nonDesert.forEach((t) => {
    const key = coordKey(t.coord);
    if (slots.has(key)) return;
    tokenAt.set(key, low.shift()!);
  });
  let slotIndex = 0;
  for (const key of slots) tokenAt.set(key, high[slotIndex++ % high.length]!);
  nonDesert.forEach((t) => {
    t.numberToken = tokenAt.get(coordKey(t.coord)) ?? null;
  });

  return tiles;
}
