// --- Core types ---

export type Province = 'forest' | 'quarry' | 'farmland' | 'mine' | 'pasture' | 'desert' | 'sea';
/** The provinces that yield a resource on a matching roll — everything but desert and sea. */
export type LandProvince = Exclude<Province, 'desert' | 'sea'>;
export type Resource = 'wood' | 'stone' | 'grain' | 'ore' | 'livestock';
export type BuildingType = 'farm' | 'manor' | 'castle';
export type CardType = 'resource' | 'title' | 'event';
export type PlayerId = 'human' | 'ai';

/**
 * Board shape chosen when a match starts. Each variant is a distinct set of hex
 * coords, not just a different count — see `variantCoords` in board.ts.
 */
export type BoardVariant = 'classic' | 'large' | 'corridor';
/**
 * Sea-faring layer chosen alongside the shape: how much water the board carries,
 * if any. The shapes stay land-only — sea is an additive layer on top, placed by
 * `variantSeas` in board.ts. 'none' is the default: no water at all.
 */
export type SeaMode = 'none' | 'island' | 'continents' | 'corridor-flood';
export type GamePhase = 'setup' | 'playing' | 'ended';
export type TurnPhase = 'draw' | 'play' | 'build' | 'roll';

export interface Coord {
  q: number;
  r: number;
}

export const coordKey = (c: Coord): string => `${c.q},${c.r}`;

export const keyToCoord = (key: string): Coord => {
  const [q, r] = key.split(',').map(Number);
  return { q, r };
};

// --- Board ---

export interface Building {
  type: BuildingType;
  owner: PlayerId;
}

export interface Tile {
  coord: Coord;
  province: Province;
  numberToken: number | null;
  building: Building | null;
  hasBandit: boolean;
  /**
   * The pirate flag — the naval analog of `hasBandit`, kept as its own field
   * rather than reused: the bandit is land-only (`robberTargets` never proposes
   * a sea tile) and the pirate is sea-only (`pirateTargets`), so sharing one
   * flag would force every reader to disambiguate by province. Exactly one
   * pirate exists on the board at a time — `movePirate` clears every other
   * tile. It sits on a sea tile, blocks traversal there (once sea traversal
   * lands), and its presence beside a portless player's coast is what makes
   * depredation fire (see `depredationSteal` in rules.ts).
   */
  hasPirates: boolean;
  /** Units of the owner's army stationed here (max 2). Each adds +1 to the garrison. */
  deployed: number;
  /**
   * Ships of the port owner's navy staged here (max 2) — the naval mirror of `deployed`.
   * Only meaningful where `port` is set; always 0 on tiles without a port. Each staged
   * ship adds +1 to the port's defensive strength (see `portGarrisonOf` in rules.ts).
   */
  ships: number;
  /**
   * Who owns the port on this tile, if anyone. Ports are infrastructure, not part of the
   * BuildingType chain: they sit on coastal land tiles only, one per tile, and pay no
   * victory points. Sea tiles never hold one.
   */
  port: PlayerId | null;
}

// --- Cards & deck ---

export interface Card {
  id: string;
  type: CardType;
  subtype: string;
}

export interface Deck {
  cards: Card[];
  discard: Card[];
}

// --- Players ---

export interface PlayerState {
  id: PlayerId;
  name: string;
  resources: Record<Resource, number>;
  hand: Card[];
  /** Reserve pool: recruited units waiting to be forward-deployed. */
  units: number;
  /**
   * Navy reserve: ships waiting to be staged at ports.
   *
   * Model choice — a separate typed counter, not one pooled count with a type flag:
   * the reserve here is a flat number per unit kind, and ships differ from land units
   * in every rule that touches them (where they deploy — ports, not buildings; the
   * per-tile cap; their recruitment cost, SHIP_COST). Keeping `ships` beside `units` mirrors
   * the existing shape, keeps every `units` call site untouched, and makes the two
   * pools impossible to confuse at a glance. A single pooled count with a flag would
   * force every reader to disambiguate for no gameplay gain.
   */
  ships: number;
  /** Units recruited so far this turn (capped at one per owned building). */
  recruitedThisTurn: number;
}

// --- Trade ---

/**
 * An offer between the two players, always written from the proposer's point of
 * view: `give` is what the proposer hands over, `receive` what they ask for.
 */
export interface TradeOffer {
  from: PlayerId;
  give: Partial<Record<Resource, number>>;
  receive: Partial<Record<Resource, number>>;
}

// --- Game state ---

export interface DiceState {
  value: number | null;
  individual: [number, number] | null;
}

export interface LogEntry {
  turn: number;
  player: PlayerId | null;
  action: string;
}

export interface RevealState {
  by: PlayerId;
  cards: Card[];
  nonce: number;
}

export interface GameState {
  phase: GamePhase;
  turnPhase: TurnPhase;
  currentPlayer: PlayerId;
  placementsLeft: Record<PlayerId, number>;
  players: Record<PlayerId, PlayerState>;
  board: Tile[];
  dice: DiceState;
  deck: Deck;
  turnCount: number;
  winner: PlayerId | null;
  message: string | null;
  log: LogEntry[];
  /** Seed the game was created with (kept for deterministic derivations). */
  seed: number;
  /** Latest Spy Network reveal (null if none yet). */
  reveal: RevealState | null;
  /** Set when the AI has already played a card this turn (AI plays at most one). */
  aiPlayedCard: boolean;
  /** Who still has to place the bandit after rolling a 7 (null when nobody does). */
  robberPending: PlayerId | null;
  /**
   * Who still has to place the pirate after rolling a 7 — the naval mirror of
   * `robberPending`, set and cleared on exactly the same beats: the 7 raises
   * both, MOVE_BANDIT/MOVE_PIRATE clear theirs, and ADVANCE_TURN auto-places
   * any pending piece as a last resort so a turn can never get stuck.
   */
  piratePending: PlayerId | null;
  /** The AI's latest offer awaiting the human's answer (null when none is pending). */
  pendingOffer: TradeOffer | null;
  /** Set when the AI has already proposed a trade this turn (AI proposes at most one). */
  aiOfferedTrade: boolean;
  /** Set when the AI has already invaded this turn (AI invades at most once per turn). */
  aiInvaded: boolean;
  /** Orders each player may still spend this turn; refilled for the incoming player on ADVANCE_TURN. */
  ordersLeft: Record<PlayerId, number>;
  /** The board shape this match is playing on. */
  variant: BoardVariant;
  /** The sea-faring layer this match is playing on (see `variantSeas`). */
  seaMode: SeaMode;
  /**
   * Grudge: how much the AI remembers being wronged by the human. One axis, no
   * decay — +1 per slight (failed invasion against the AI, a trade refusal, the
   * bandit placed on an AI building). The AI prices the human worse in trade and
   * targets the human's tiles more eagerly as it climbs. Mirror-image: the human's
   * grudge against the AI is the same count read from the other side and grants an
   * invade-die bonus. Visible to the player in the HUD.
   */
  grudge: number;
}

// --- Actions ---

/** Targeting mode for order-spending actions: pick a glowing tile, then commit INVADE / DEPLOY / ONSLAUGHT / NAVAL_INVADE / BUILD_PORT / ship staging. The sea modes reuse the land mechanism — glow the legal tiles, tap one. */
export type WarMode = 'invade' | 'deploy' | 'onslaught' | 'naval-invade' | 'build-port' | 'stage-ship';

export type GameAction =
  | { type: 'NEW_GAME'; seed: number; variant?: BoardVariant; seaMode?: SeaMode }
  | { type: 'PLACE_BUILDING'; player: PlayerId; tileKey: string }
  | { type: 'ADD_RESOURCES'; player: PlayerId; resources: Partial<Record<Resource, number>> }
  | { type: 'REMOVE_RESOURCES'; player: PlayerId; resources: Partial<Record<Resource, number>> }
  | { type: 'DRAW_CARDS'; player: PlayerId; count: number; seed: number }
  | { type: 'BUILD'; player: PlayerId; tileKey: string; building: BuildingType }
  | { type: 'UPGRADE'; player: PlayerId; tileKey: string; to: BuildingType }
  /** Build a port on a coastal tile: PORT_COST in resources, one order, one port per tile. */
  | { type: 'BUILD_PORT'; player: PlayerId; tileKey: string }
  | { type: 'SET_TURN_PHASE'; phase: TurnPhase }
  /** Swaps players, resets the dice, and the new player draws one card. */
  | { type: 'ADVANCE_TURN'; seed: number }
  | { type: 'PLAY_CARD'; player: PlayerId; cardId: string; seed: number }
  | { type: 'ROLL_DICE'; value: number; individual: [number, number]; seed: number }
  /** Places the bandit (after a 7) onto one of the roller's legal tiles. */
  | { type: 'MOVE_BANDIT'; player: PlayerId; tileKey: string }
  /** Places the pirate (after a 7) onto one of the sea tiles — the naval mirror of MOVE_BANDIT. */
  | { type: 'MOVE_PIRATE'; player: PlayerId; tileKey: string }
  /** Bank trade: hand over exactly BANK_RATE resources, receive one of any kind. */
  | { type: 'BANK_TRADE'; player: PlayerId; give: Partial<Record<Resource, number>>; receive: Resource }
  /** Propose a trade. player='human' → the AI answers at once; player='ai' → the offer waits for the human. */
  | { type: 'PROPOSE_TRADE'; player: PlayerId; offer: TradeOffer }
  /** The human answers the AI's pending offer. */
  | { type: 'RESPOND_TRADE'; player: PlayerId; accept: boolean }
  /**
   * Raise one unit at the cost of RECRUIT_COST (capped at one per owned
   * building per turn). With `ship: true`, commissions one ship at SHIP_COST
   * instead — the naval mirror, gated on the player owning at least one port.
   */
  | { type: 'RECRUIT'; player: PlayerId; ship?: boolean }
  /**
   * Forward-deploy: teleport one reserve unit onto one of the player's own buildings
   * (max 2 stationed per tile). With `ship: true`, stages one reserve ship at the
   * player's own port instead (max 2 ships per port).
   */
  | { type: 'DEPLOY'; player: PlayerId; tileKey: string; ship?: boolean }
  /** Commit one deployed unit against an adjacent enemy building; a seeded roll decides capture or loss. */
  | { type: 'INVADE'; player: PlayerId; tileKey: string; seed: number }
  /**
   * Commit one staged ship against an adjacent enemy port — the naval mirror of
   * INVADE: a seeded 1d6 must strictly beat the port's garrison (its staged ships)
   * or the attack is repelled and the ship falls. Win and the port flips to the
   * attacker, its staged ships captured into the attacker's navy reserve.
   */
  | { type: 'NAVAL_INVADE'; player: PlayerId; tileKey: string; seed: number }
  /**
   * Spend three staged strengths to raze an adjacent enemy target outright: three
   * deployed units destroy an enemy building, or three combined (units + ships)
   * destroy an enemy port.
   */
  | { type: 'ONSLAUGHT'; player: PlayerId; tileKey: string }
  | { type: 'SET_MESSAGE'; message: string | null };

// --- Static game data ---

export const RESOURCES: Resource[] = ['wood', 'stone', 'grain', 'ore', 'livestock'];

export const PROVINCE_RESOURCE: Record<LandProvince, Resource> = {
  forest: 'wood',
  quarry: 'stone',
  farmland: 'grain',
  mine: 'ore',
  pasture: 'livestock',
};

export const BUILDING_COSTS: Record<BuildingType, Partial<Record<Resource, number>>> = {
  farm: { wood: 2, grain: 1 },
  manor: { stone: 3, ore: 2, grain: 2 },
  castle: { stone: 4, ore: 4, livestock: 3, grain: 3 },
};

export const BUILDING_POINTS: Record<BuildingType, number> = {
  farm: 0,
  manor: 1,
  castle: 2,
};

/** Cost of raising a single unit (arms + armor). */
export const RECRUIT_COST: Partial<Record<Resource, number>> = { ore: 1, wood: 1 };

/**
 * Cost of commissioning a single ship — the naval mirror of RECRUIT_COST, at
 * parity with it: one order, same price, but raised against the navy pool
 * instead of the land one. Unlike a unit, a ship needs a wharf to be raised at
 * all: the reducer gates ship recruitment on the player owning at least one
 * port, so the navy grows from the coast outward — no port, no fleet.
 */
export const SHIP_COST: Partial<Record<Resource, number>> = { wood: 1, ore: 1 };

/**
 * Cost of a port. Deliberately independent of the BUILDING_COSTS chain: ports are
 * infrastructure on coastal tiles, not settlements on the farm → manor → castle path.
 * 1 wood + 1 stone — cheap enough to reward settling the coast, dear enough that it
 * competes with a farm for the same two resources.
 */
export const PORT_COST: Partial<Record<Resource, number>> = { wood: 1, stone: 1 };

/** Passive defense a building lends its tile against invaders; the bandit adds +1 on top. */
export const GARRISON: Record<BuildingType, number> = { farm: 1, manor: 2, castle: 3 };

/** Bank trades: hand over exactly this many resources (any mix) to receive one of your choice. */
export const BANK_RATE = 3;

export const VICTORY_POINTS = 10;

/**
 * Orders a player may spend on their turn. Every meaningful action — build, upgrade,
 * play a card, recruit, deploy, invade, raze, and any trade — costs exactly one, so
 * the budget forces a choice between expanding, warring, and haggling. Rolling, moving
 * the bandit or the pirate after a 7, answering an AI offer, and ending the turn are free.
 */
export const ORDERS_PER_TURN = 3;

export interface CardSpec {
  type: CardType;
  subtype: string;
  count: number;
}

export const CARD_SPECS: CardSpec[] = [
  { type: 'resource', subtype: 'wood', count: 12 },
  { type: 'resource', subtype: 'stone', count: 12 },
  { type: 'resource', subtype: 'grain', count: 12 },
  { type: 'resource', subtype: 'ore', count: 12 },
  { type: 'resource', subtype: 'livestock', count: 12 },
  { type: 'title', subtype: 'royal-decree', count: 4 },
  { type: 'title', subtype: 'plague', count: 4 },
  { type: 'title', subtype: 'crusade', count: 4 },
  { type: 'title', subtype: 'spy-network', count: 4 },
  { type: 'title', subtype: 'mercenary-company', count: 4 },
  { type: 'event', subtype: 'harvest-festival', count: 4 },
  { type: 'event', subtype: 'famine', count: 4 },
  { type: 'event', subtype: 'relic-hunt', count: 4 },
  { type: 'event', subtype: 'conscription', count: 4 },
  { type: 'event', subtype: 'desertion', count: 4 },
  { type: 'event', subtype: 'treason', count: 4 },
];

export const RESOURCE_ART: Record<Resource, string> = {
  wood: `${import.meta.env.BASE_URL}assets/cards/resource-wood.png`,
  stone: `${import.meta.env.BASE_URL}assets/cards/resource-stone.png`,
  grain: `${import.meta.env.BASE_URL}assets/cards/resource-grain.png`,
  ore: `${import.meta.env.BASE_URL}assets/cards/resource-ore.png`,
  livestock: `${import.meta.env.BASE_URL}assets/cards/resource-livestock.png`,
};

export const CARD_ART: Record<string, string> = {
  ...RESOURCE_ART,
  'royal-decree': `${import.meta.env.BASE_URL}assets/cards/title-royal-decree.png`,
  plague: `${import.meta.env.BASE_URL}assets/cards/title-plague.png`,
  crusade: `${import.meta.env.BASE_URL}assets/cards/title-crusade.png`,
  'spy-network': `${import.meta.env.BASE_URL}assets/cards/title-spy-network.png`,
  'mercenary-company': `${import.meta.env.BASE_URL}assets/cards/title-mercenary-company.png`,
  'harvest-festival': `${import.meta.env.BASE_URL}assets/cards/event-harvest-festival.png`,
  famine: `${import.meta.env.BASE_URL}assets/cards/event-famine.png`,
  'relic-hunt': `${import.meta.env.BASE_URL}assets/cards/event-relic-hunt.png`,
  conscription: `${import.meta.env.BASE_URL}assets/cards/event-conscription.png`,
  desertion: `${import.meta.env.BASE_URL}assets/cards/event-desertion.png`,
  treason: `${import.meta.env.BASE_URL}assets/cards/event-treason.png`,
};
