import type { BuildingType, GameState, LandProvince, PlayerId, PlayerState, Resource, Tile } from './types';
import {
  BUILDING_COSTS,
  BUILDING_POINTS,
  GARRISON,
  PORT_COST,
  PROVINCE_RESOURCE,
  RESOURCES,
  VICTORY_POINTS,
  coordKey,
} from './types';
import { isCoastalTile, neighbors } from './board';

/** How many of the tile's resource a building of each tier produces per matching roll. */
export const PRODUCTION: Record<BuildingType, number> = { farm: 1, manor: 2, castle: 3 };

/** Resources produced by a roll: each built, unblocked tile matching the value pays its owner. */
export function rollYields(board: Tile[], value: number): Record<PlayerId, Partial<Record<Resource, number>>> {
  const gains: Record<PlayerId, Partial<Record<Resource, number>>> = { human: {}, ai: {} };
  for (const t of board) {
    if (t.numberToken !== value || !t.building || t.hasBandit || t.province === 'desert') continue;
    const res = PROVINCE_RESOURCE[t.province as LandProvince];
    const owner = gains[t.building.owner];
    owner[res] = (owner[res] ?? 0) + PRODUCTION[t.building.type];
  }
  return gains;
}

/**
 * Roll-7 robber, step 1: steal 1 random resource the opponent holds (only if they hold
 * at least 2 in total, so the bandit never strips a player to zero).
 * The bandit itself does not move here — the roller places it via MOVE_BANDIT.
 */
export function robberSteal(state: GameState, roller: PlayerId, rng: () => number): { next: GameState; stole: Resource | null } {
  const opp: PlayerId = roller === 'human' ? 'ai' : 'human';
  const oppResources = state.players[opp].resources;
  const oppTotal = RESOURCES.reduce((n, r) => n + oppResources[r], 0);

  if (oppTotal < 2) return { next: { ...state }, stole: null };

  const held = RESOURCES.filter((r) => oppResources[r] > 0);
  const stole = held[Math.floor(rng() * held.length)]!;
  const players = {
    ...state.players,
    [opp]: { ...state.players[opp], resources: { ...oppResources, [stole]: oppResources[stole] - 1 } },
    [roller]: {
      ...state.players[roller],
      resources: { ...state.players[roller].resources, [stole]: state.players[roller].resources[stole] + 1 },
    },
  };
  return { next: { ...state, players }, stole };
}

/** Tile keys a 7-roller may move the bandit to: the opponent's tiles, or empty land tiles if they have no buildings. */
export function robberTargets(state: GameState, player: PlayerId): string[] {
  const opp: PlayerId = player === 'human' ? 'ai' : 'human';
  const oppTiles = state.board.filter((t) => t.building?.owner === opp);
  const pool = oppTiles.length > 0 ? oppTiles : state.board.filter((t) => !t.building && t.province !== 'desert' && t.province !== 'sea');
  return pool.map((t) => coordKey(t.coord));
}

/** Move the bandit onto a tile (validate the key against robberTargets first). */
export function moveBandit(state: GameState, tileKey: string): GameState {
  const board = state.board.map((t) => (coordKey(t.coord) === tileKey ? { ...t, hasBandit: true } : { ...t, hasBandit: false }));
  return { ...state, board };
}

/**
 * Tile keys a 7-roller may move the pirate to: every sea tile on the board.
 * Unlike `robberTargets` there is no owner-preference branch — the sea holds no
 * buildings, so no tile is "the opponent's"; the set is the same for any roller.
 * The strategic choice is where the pirate sits: beside a portless player's coast
 * it makes depredation fire, beside one's own it threatens one's own lanes.
 */
export function pirateTargets(state: GameState): string[] {
  return state.board.filter((t) => t.province === 'sea').map((t) => coordKey(t.coord));
}

/** Move the pirate onto a sea tile (validate the key against pirateTargets first). Exactly one pirate: the old position is cleared, mirroring `moveBandit`. */
export function movePirate(state: GameState, tileKey: string): GameState {
  const board = state.board.map((t) => (coordKey(t.coord) === tileKey ? { ...t, hasPirates: true } : { ...t, hasPirates: false }));
  return { ...state, board };
}

/**
 * The depredation predicate: does `player` own coastal land (at least one
 * building on a tile touching the sea) but zero ports? Ports are the navy's
 * anchor — without one, the player's sea lanes are unpatrolled and the pirates
 * roam them. A player with no coastal buildings is inland and safe; a player
 * with a port has something to lose and is exempt.
 */
export function isDepredated(state: GameState, player: PlayerId): boolean {
  const coastals = state.board.some(
    (t) => t.building?.owner === player && isCoastalTile(state.board, t),
  );
  const ownsPort = state.board.some((t) => t.port === player);
  return coastals && !ownsPort;
}

/**
 * The depredation steal: while the predicate holds for `victim` and a
 * pirate-occupied sea tile sits beside one of their coastal buildings, the
 * pirates take exactly 1 resource — a random kind they hold, mirroring the
 * bandit's `robberSteal` (including its floor: a victim holding fewer than 2
 * resources in total is never stripped to zero). The stolen resource is simply
 * gone: unlike the bandit's theft there is no owner on the water to receive it.
 *
 * "Traversal" is the milestone-4/5 hook point: today the trigger is the 7-roll
 * (in ROLL_DICE), which stands in for a traverser passing the pirate-occupied
 * lane. When sea traversal lands in the reducer, call this from the traversal
 * action instead — each unopposed pass through a pirate tile risks the steal —
 * and the predicate stays exactly as it is.
 */
export function depredationSteal(
  state: GameState,
  victim: PlayerId,
  rng: () => number,
): { next: GameState; stole: Resource | null } {
  if (!isDepredated(state, victim)) return { next: state, stole: null };
  const victimResources = state.players[victim].resources;
  const victimTotal = RESOURCES.reduce((n, r) => n + victimResources[r], 0);
  if (victimTotal < 2) return { next: state, stole: null };

  // The pirates must actually be roaming the victim's lanes: a pirate-occupied
  // sea tile adjacent to one of the victim's coastal buildings.
  const roaming = state.board.some(
    (p) =>
      p.province === 'sea' &&
      p.hasPirates &&
      state.board.some(
        (t) => t.building?.owner === victim && isCoastalTile(state.board, t) && isAdjacent(p.coord, t.coord),
      ),
  );
  if (!roaming) return { next: state, stole: null };

  const held = RESOURCES.filter((r) => victimResources[r] > 0);
  const stole = held[Math.floor(rng() * held.length)]!;
  const players = {
    ...state.players,
    [victim]: { ...state.players[victim], resources: { ...victimResources, [stole]: victimResources[stole] - 1 } },
  };
  return { next: { ...state, players }, stole };
}

export function canAfford(player: PlayerState, building: BuildingType): boolean {
  const cost = BUILDING_COSTS[building];
  return (Object.entries(cost) as [Resource, number][]).every(([res, n]) => player.resources[res] >= n);
}

export function isAdjacent(a: Tile['coord'], b: Tile['coord']): boolean {
  return neighbors(a).some((n) => n.q === b.q && n.r === b.r);
}

export function victoryPoints(board: Tile[], player: PlayerId): number {
  let sum = 0;
  for (const t of board) {
    if (t.building?.owner === player) sum += BUILDING_POINTS[t.building.type];
  }
  return sum;
}

/** Does `player` still hold at least one building on the board? */
export const ownsAny = (board: Tile[], player: PlayerId): boolean =>
  board.some((t) => t.building?.owner === player);

/**
 * The player who has been stripped of every building, if any. Losing your last settlement
 * loses the realm outright — it is what makes defending a building matter, and it guarantees
 * the match terminates: without it a wiped player could neither build nor score, and the
 * game would run forever.
 */
export function wipedOut(state: GameState): PlayerId | null {
  if (state.phase !== 'playing') return null;
  for (const id of ['human', 'ai'] as const) {
    if (!ownsAny(state.board, id)) return id;
  }
  return null;
}

export function checkWinner(state: GameState): PlayerId | null {
  const wiped = wipedOut(state);
  if (wiped) return wiped === 'human' ? 'ai' : 'human';
  for (const id of ['human', 'ai'] as const) {
    if (victoryPoints(state.board, id) >= VICTORY_POINTS) return id;
  }
  return null;
}

export function canBuild(state: GameState, player: PlayerId, tileKey: string, building: BuildingType): boolean {
  if (state.phase !== 'playing') return false;
  const tile = state.board.find((t) => coordKey(t.coord) === tileKey);
  if (!tile || tile.building || tile.province === 'desert' || tile.province === 'sea') return false;
  if (!canAfford(state.players[player], building)) return false;
  // Must expand from your existing settlements
  return state.board.some((t) => t.building?.owner === player && isAdjacent(t.coord, tile.coord));
}

/**
 * May `player` build a port on the tile at `tileKey`? Ports are infrastructure, not
 * part of the farm → manor → castle chain: they go on coastal land tiles only (a land
 * tile touching the sea), at most one per tile, and the player must be able to pay
 * PORT_COST. Unlike a farm, a port needs no settlement alongside it — the coast is
 * its own claim.
 */
export function canBuildPort(state: GameState, player: PlayerId, tileKey: string): boolean {
  if (state.phase !== 'playing') return false;
  const tile = state.board.find((t) => coordKey(t.coord) === tileKey);
  if (!tile || tile.province === 'sea' || tile.port) return false;
  if (!isCoastalTile(state.board, tile)) return false;
  return (Object.entries(PORT_COST) as [Resource, number][]).every(([res, n]) => state.players[player].resources[res] >= n);
}

const NEXT_BUILDING: Record<BuildingType, BuildingType | null> = {
  farm: 'manor',
  manor: 'castle',
  castle: null,
};

/** Tile keys where `player` could legally perform the given build/upgrade right now. */
export function buildTargets(state: GameState, player: PlayerId, mode: BuildingType): string[] {
  if (state.phase !== 'playing') return [];
  return state.board
    .filter((t) =>
      mode === 'farm'
        ? canBuild(state, player, coordKey(t.coord), 'farm')
        : canUpgrade(state, player, coordKey(t.coord), mode),
    )
    .map((t) => coordKey(t.coord));
}

/** Passive defense of a tile: its building's garrison, plus 1 while the bandit sits on it, plus deployed units. */
export const garrisonOf = (t: Tile): number =>
  t.building ? GARRISON[t.building.type] + (t.hasBandit ? 1 : 0) + t.deployed : 0;

/**
 * The garrison-equivalent for a port: the ships staged there are its defensive strength.
 * Kept beside `garrisonOf` but deliberately not folded into it — ports are infrastructure,
 * not buildings, and a tile's land garrison and naval garrison answer to different rules.
 */
export const portGarrisonOf = (t: Tile): number => (t.port ? t.ships : 0);

/**
 * The one combat rule land invasion and naval invasion share, extracted so the
 * mirroring is structural rather than a comment: a 1d6 must **strictly beat**
 * the garrison to take the target; tying it repels the attacker. `garrisonOf` /
 * `portGarrisonOf` feed the two call sites.
 */
export const rollBeatsGarrison = (roll: number, garrison: number): boolean => roll > garrison;

/** Enemy-occupied tiles touching one of `player`'s buildings — the legal invasion targets. */
export function invadeTargets(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'playing') return [];
  return state.board
    .filter(
      (t) =>
        t.building &&
        t.building.owner !== player &&
        state.board.some((o) => o.building?.owner === player && isAdjacent(o.coord, t.coord)),
    )
    .map((t) => coordKey(t.coord));
}

/** The player's own tiles that can still absorb a forward deployment (deployed below the cap of 2). */
export function deployTargets(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'playing') return [];
  return state.board
    .filter((t) => t.building?.owner === player && t.deployed < 2)
    .map((t) => coordKey(t.coord));
}

/**
 * The player's own ports that can still berth a ship — the naval mirror of `deployTargets`:
 * a port is a valid target while it holds fewer than 2 staged ships and the player has a
 * ship in reserve to stage. Unlike `deployTargets`, the reserve check lives here: the navy
 * reserve is the only thing that makes a port worth staging, so an empty pool yields no
 * targets at all.
 */
export function navalDeployTargets(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'playing' || state.players[player].ships <= 0) return [];
  return state.board
    .filter((t) => t.port === player && t.ships < 2)
    .map((t) => coordKey(t.coord));
}

/**
 * Enemy port tiles `player` can attack with staged ships right now — the naval
 * mirror of `attackableTargets(state, player, 1)`: the target must be an enemy
 * port, and at least one of the player's own ports beside it must hold a staged
 * ship (the ship that makes the crossing falls whether it takes the port or not).
 * Sea tiles are never targets — they hold no port and no garrison, so there is
 * nothing to capture there; the invasion crosses water but lands on a wharf.
 */
export function navalInvadeTargets(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'playing') return [];
  return state.board
    .filter((t) => t.port !== null && t.port !== player)
    .filter((t) =>
      state.board.some((o) => o.port === player && o.ships > 0 && isAdjacent(o.coord, t.coord)),
    )
    .map((t) => coordKey(t.coord));
}

/**
 * Enemy port tiles `player` can raze right now — the naval extension of ONSLAUGHT:
 * three staged strengths in total (deployed units and ships combined, mirroring
 * how `attackableTargets` counts deployed units for a building raze) must sit on
 * the player's own tiles adjacent to the enemy port. Razing destroys the port and
 * scatters its ships, killing sea traversal from that tile.
 */
export function portRazeTargets(state: GameState, player: PlayerId): string[] {
  if (state.phase !== 'playing') return [];
  return state.board
    .filter((t) => t.port !== null && t.port !== player)
    .filter((t) => {
      const staged = state.board.reduce((sum, o) => {
        if (!isAdjacent(o.coord, t.coord)) return sum;
        if (o.building?.owner === player) sum += o.deployed;
        if (o.port === player) sum += o.ships;
        return sum;
      }, 0);
      return staged >= 3;
    })
    .map((t) => coordKey(t.coord));
}

/**
 * The lose-the-sea rule: a player with zero ports cannot traverse the sea — the
 * naval mirror of the land wipe-out rule (`wipedOut`): lose your last settlement
 * and you lose the realm; lose your last port and the water is closed to you.
 *
 * Milestone-5 hook point: sea traversal (ships moving between ports over water)
 * does not exist in the reducer yet. When it lands, gate the traversal action on
 * this predicate and surface the closure in the HUD message. Today the rule is
 * already enforced where it bites: staged ships only exist at ports, so a
 * portless player can neither stage a navy nor launch NAVAL_INVADE, and the
 * raze/capture paths announce the closure the moment a player's last port falls.
 */
export const canTraverseSea = (state: GameState, player: PlayerId): boolean =>
  state.board.some((t) => t.port === player);

/** Enemy tiles the player can attack right now: adjacent to their buildings, with at least `need` of the player's units deployed alongside. */
export function attackableTargets(state: GameState, player: PlayerId, need: number): string[] {
  if (state.phase !== 'playing') return [];
  return invadeTargets(state, player).filter((key) => {
    const tile = state.board.find((t) => coordKey(t.coord) === key)!;
    const staged = state.board.reduce(
      (sum, o) => sum + (o.building?.owner === player && isAdjacent(o.coord, tile.coord) ? o.deployed : 0),
      0,
    );
    return staged >= need;
  });
}

export function canUpgrade(state: GameState, player: PlayerId, tileKey: string, to: BuildingType): boolean {
  if (state.phase !== 'playing') return false;
  const tile = state.board.find((t) => coordKey(t.coord) === tileKey);
  if (!tile?.building || tile.building.owner !== player) return false;
  if (NEXT_BUILDING[tile.building.type] !== to) return false;
  return canAfford(state.players[player], to);
}
