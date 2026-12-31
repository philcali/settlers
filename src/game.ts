import type {
  BoardVariant,
  BuildingType,
  GameAction,
  GameState,
  LogEntry,
  PlayerId,
  PlayerState,
  Resource,
  SeaMode,
  Tile,
  TradeOffer,
} from './types';
import { BUILDING_COSTS, ORDERS_PER_TURN, PORT_COST, RECRUIT_COST, SHIP_COST, RESOURCES, BANK_RATE, coordKey, keyToCoord } from './types';
import { generateBoard } from './board';
import { draw, newDeck } from './deck';
import { mulberry32 } from './rng';
import { applyCard, cardName, describeCard } from './cards';
import {
  attackableTargets,
  canBuild,
  canBuildPort,
  canTraverseSea,
  canUpgrade,
  checkWinner,
  depredationSteal,
  garrisonOf,
  isAdjacent,
  moveBandit,
  movePirate,
  navalInvadeTargets,
  pirateTargets,
  portGarrisonOf,
  portRazeTargets,
  robberSteal,
  robberTargets,
  rollBeatsGarrison,
  rollYields,
} from './rules';
import { evaluateAiTrade } from './ai';
import { canPay, executeOffer, fmtSide, offerCount, sanitizeSide } from './trade';

const STARTER: Partial<Record<Resource, number>> = { wood: 2, stone: 1, grain: 1 };

/**
 * Remove `n` deployed units from the player's own tiles adjacent to `aroundKey` — the
 * staged troops that "move into the fight." Returns null when fewer than `n` are staged.
 */
function consumeDeployed(board: Tile[], player: PlayerId, aroundKey: string, n: number): Tile[] | null {
  const around = keyToCoord(aroundKey);
  let left = n;
  const next = board.map((t) => {
    if (left > 0 && t.building?.owner === player && t.deployed > 0 && isAdjacent(t.coord, around)) {
      const take = Math.min(t.deployed, left);
      left -= take;
      return { ...t, deployed: t.deployed - take };
    }
    return t;
  });
  return left === 0 ? next : null;
}

/**
 * Remove `n` staged ships from the player's own ports adjacent to `aroundKey` —
 * the naval mirror of `consumeDeployed`: the ships that "make the crossing."
 * Returns null when fewer than `n` are staged (callers gate on the target lists
 * first, so the null branch is unreachable in practice).
 */
function consumeShips(board: Tile[], player: PlayerId, aroundKey: string, n: number): Tile[] | null {
  const around = keyToCoord(aroundKey);
  let left = n;
  const next = board.map((t) => {
    if (left > 0 && t.port === player && t.ships > 0 && isAdjacent(t.coord, around)) {
      const take = Math.min(t.ships, left);
      left -= take;
      return { ...t, ships: t.ships - take };
    }
    return t;
  });
  return left === 0 ? next : null;
}

/**
 * Remove `n` staged strengths in total — deployed units first, then ships — from
 * the player's own tiles adjacent to `aroundKey`. The combined pool is what a
 * port raze demands ("3 staged units/ships"): land troops can escort the raze by
 * standing on the shore beside the wharf. Returns null when fewer than `n` are staged.
 */
function consumeStaged(board: Tile[], player: PlayerId, aroundKey: string, n: number): Tile[] | null {
  const around = keyToCoord(aroundKey);
  let left = n;
  const next = board.map((t) => {
    if (left === 0) return t;
    const ownsGround = t.building?.owner === player;
    const ownsPort = t.port === player;
    if ((!ownsGround && !ownsPort) || !isAdjacent(t.coord, around)) return t;
    const takeUnits = ownsGround ? Math.min(t.deployed, left) : 0;
    left -= takeUnits;
    const takeShips = ownsPort ? Math.min(t.ships, left) : 0;
    left -= takeShips;
    if (takeUnits === 0 && takeShips === 0) return t;
    return { ...t, deployed: t.deployed - takeUnits, ships: t.ships - takeShips };
  });
  return left === 0 ? next : null;
}

/** The lose-the-sea consequence, surfaced in the HUD message the moment a player's last port falls. */
const seaClosedNote = (victim: PlayerId): string =>
  victim === 'human' ? 'The sea is closed to you — no ports left.' : 'The sea is closed to the AI — no ports left.';

export function createGame(seed: number, variant: BoardVariant = 'classic', seaMode: SeaMode = 'none'): GameState {
  const rng = mulberry32(seed);
  const board = generateBoard(variant, seaMode, rng).map((t) => (t.province === 'desert' ? { ...t, hasBandit: true } : t));
  const empty = (): Record<Resource, number> => ({ wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 });
  return {
    phase: 'setup',
    turnPhase: 'roll',
    currentPlayer: 'human',
    placementsLeft: { human: 2, ai: 2 },
    players: {
      human: { id: 'human', name: 'You', resources: empty(), hand: [], units: 0, ships: 0, recruitedThisTurn: 0 },
      ai: { id: 'ai', name: 'AI', resources: empty(), hand: [], units: 0, ships: 0, recruitedThisTurn: 0 },
    },
    board,
    dice: { value: null, individual: null },
    deck: newDeck(rng),
    turnCount: 1,
    winner: null,
    message: 'Setup: place 2 farms each. Click a tile to place yours.',
    log: [],
    seed,
    reveal: null,
    aiPlayedCard: false,
    robberPending: null,
    piratePending: null,
    pendingOffer: null,
    aiOfferedTrade: false,
    aiInvaded: false,
    ordersLeft: { human: ORDERS_PER_TURN, ai: ORDERS_PER_TURN },
    variant,
    seaMode,
    grudge: 0,
  };
}

function pushLog(state: GameState, player: PlayerId | null, action: string): LogEntry[] {
  return [...state.log.slice(-49), { turn: state.turnCount, player, action }];
}

function addStarter(p: PlayerState): PlayerState {
  const resources = { ...p.resources };
  for (const [res, n] of Object.entries(STARTER) as [Resource, number][]) resources[res] += n;
  return { ...p, resources };
}

/** Does `player` still have an order to spend this turn? */
const hasOrder = (state: GameState, player: PlayerId): boolean => state.ordersLeft[player] > 0;

/** Consume one order from `player`'s budget. Only ever called once an action is known legal. */
function spendOrder(state: GameState, player: PlayerId): GameState {
  return { ...state, ordersLeft: { ...state.ordersLeft, [player]: Math.max(0, state.ordersLeft[player] - 1) } };
}

/** How the match ended, worded for whoever lost it — a wipe-out is called out explicitly. */
function endMessage(winner: PlayerId, board: Tile[]): string {
  const loser: PlayerId = winner === 'human' ? 'ai' : 'human';
  const wiped = !board.some((t) => t.building?.owner === loser);
  if (winner === 'human') {
    return wiped ? 'The AI has lost its last settlement — you take the realm! 🎉' : 'You win! 🎉';
  }
  return wiped ? 'Your last settlement has fallen — the AI takes the realm.' : 'The AI wins this time.';
}

/** The refusal shown when an order-costing action is attempted with an empty budget. */
const noOrders = (state: GameState): GameState => ({
  ...state,
  message: `No orders left this turn — ${ORDERS_PER_TURN} per turn. End your turn to refill.`,
});

function placeBuilding(
  state: GameState,
  player: PlayerId,
  tileKey: string,
  type: BuildingType,
): GameState {
  const cost = BUILDING_COSTS[type];
  const resources = { ...state.players[player].resources };
  for (const [res, n] of Object.entries(cost) as [Resource, number][]) resources[res] -= n;
  const board = state.board.map((t) =>
    coordKey(t.coord) === tileKey ? { ...t, building: { type, owner: player } } : t,
  );
  const winner = checkWinner({ ...state, board });
  return {
    ...state,
    board,
    players: { ...state.players, [player]: { ...state.players[player], resources } },
    phase: winner ? 'ended' : state.phase,
    winner,
    message: winner ? endMessage(winner, board) : `${player === 'human' ? 'You' : 'AI'} built a ${type}.`,
    log: pushLog(state, player, `built ${type} at ${tileKey}`),
  };
}

export function reduce(state: GameState, action: GameAction): GameState {
  switch (action.type) {
    case 'NEW_GAME':
      return createGame(action.seed, action.variant ?? 'classic', action.seaMode ?? 'none');

    case 'PLACE_BUILDING': {
      const { player, tileKey } = action;
      if (state.phase !== 'setup' || state.currentPlayer !== player) return state;
      if (state.placementsLeft[player] <= 0) return state;
      const tile = state.board.find((t) => coordKey(t.coord) === tileKey);
      if (!tile || tile.building || tile.province === 'desert' || tile.province === 'sea') return state;

      const placementsLeft = { ...state.placementsLeft, [player]: state.placementsLeft[player] - 1 };
      const board = state.board.map((t) =>
        coordKey(t.coord) === tileKey ? { ...t, building: { type: 'farm' as const, owner: player } } : t,
      );
      const log = pushLog(state, player, `placed farm at ${tileKey}`);

      if (placementsLeft.human === 0 && placementsLeft.ai === 0) {
        const rng = mulberry32(state.seed + 0x5eed);
        let deck = state.deck;
        let human = addStarter(state.players.human);
        let ai = addStarter(state.players.ai);
        const dh = draw(deck, 2, rng);
        deck = dh.deck;
        human = { ...human, hand: [...human.hand, ...dh.drawn] };
        const da = draw(deck, 2, rng);
        deck = da.deck;
        ai = { ...ai, hand: [...ai.hand, ...da.drawn] };
        return {
          ...state,
          board,
          placementsLeft,
          phase: 'playing',
          turnPhase: 'roll',
          currentPlayer: 'human',
          players: { human, ai },
          deck,
          message: 'Setup complete — starter resources granted. Roll the dice!',
          ordersLeft: { human: ORDERS_PER_TURN, ai: ORDERS_PER_TURN },
          log: [...log, { turn: state.turnCount, player: null, action: 'both players drew 2 cards' }],
        };
      }

      const next: PlayerId = player === 'human' ? 'ai' : 'human';
      const message =
        next === 'ai'
          ? 'AI is placing a farm…'
          : placementsLeft.human === 1
            ? 'Place your second farm.'
            : 'Place your first farm.';
      return { ...state, board, placementsLeft, currentPlayer: next, message, log };
    }

    case 'ADD_RESOURCES':
    case 'REMOVE_RESOURCES': {
      const { player, resources } = action;
      const sign = action.type === 'ADD_RESOURCES' ? 1 : -1;
      const next = { ...state.players[player].resources };
      for (const [res, n] of Object.entries(resources) as [Resource, number][]) {
        next[res] = Math.max(0, next[res] + sign * n);
      }
      return {
        ...state,
        players: { ...state.players, [player]: { ...state.players[player], resources: next } },
      };
    }

    case 'DRAW_CARDS': {
      const { player, count, seed } = action;
      const result = draw(state.deck, count, mulberry32(seed));
      if (result.drawn.length === 0) return state;
      return {
        ...state,
        deck: result.deck,
        players: {
          ...state.players,
          [player]: { ...state.players[player], hand: [...state.players[player].hand, ...result.drawn] },
        },
        log: pushLog(state, player, `drew ${result.drawn.length} card${result.drawn.length === 1 ? '' : 's'}`),
      };
    }

    case 'BUILD': {
      if (!canBuild(state, action.player, action.tileKey, action.building)) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      return spendOrder(placeBuilding(state, action.player, action.tileKey, action.building), action.player);
    }

    case 'UPGRADE': {
      if (!canUpgrade(state, action.player, action.tileKey, action.to)) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const next = placeBuilding(state, action.player, action.tileKey, action.to);
      if (next === state || next.winner) return spendOrder(next, action.player);
      return spendOrder({ ...next, message: `${action.player === 'human' ? 'You' : 'AI'} upgraded to a ${action.to}.` }, action.player);
    }

    case 'BUILD_PORT': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      if (!canBuildPort(state, action.player, action.tileKey)) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const resources = { ...state.players[action.player].resources };
      for (const [res, n] of Object.entries(PORT_COST) as [Resource, number][]) resources[res] -= n;
      const board = state.board.map((t) =>
        coordKey(t.coord) === action.tileKey ? { ...t, port: action.player } : t,
      );
      const who = action.player === 'human' ? 'You' : 'The AI';
      return spendOrder(
        {
          ...state,
          board,
          players: { ...state.players, [action.player]: { ...state.players[action.player], resources } },
          message: `${who} built a port — ${fmtSide(PORT_COST)} paid.`,
          log: pushLog(state, action.player, `built a port at ${action.tileKey}`),
        },
        action.player,
      );
    }

    case 'MOVE_BANDIT': {
      if (state.phase !== 'playing' || state.robberPending !== action.player) return state;
      if (!robberTargets(state, action.player).includes(action.tileKey)) return state;
      const next = moveBandit(state, action.tileKey);
      const tile = state.board.find((t) => coordKey(t.coord) === action.tileKey);
      const who = action.player === 'human' ? 'You' : 'AI';
      // Grudge: the human parking the bandit on an AI building is a slight the AI remembers.
      const banditSlight = action.player === 'human' && tile?.building?.owner === 'ai';
      return {
        ...next,
        grudge: next.grudge + (banditSlight ? 1 : 0),
        robberPending: null,
        message: tile?.province ? `${who} moved the bandit onto the ${tile.province}.` : `${who} moved the bandit.`,
        log: pushLog(state, action.player, `moved the bandit to ${action.tileKey}`),
      };
    }

    case 'MOVE_PIRATE': {
      // The naval mirror of MOVE_BANDIT, on exactly the same beats: a 7 raises
      // piratePending, the roller chooses among the sea tiles, and the flag
      // clears. Free, like the bandit move — the 7 already cost the roll.
      if (state.phase !== 'playing' || state.piratePending !== action.player) return state;
      if (!pirateTargets(state).includes(action.tileKey)) return state;
      const next = movePirate(state, action.tileKey);
      const who = action.player === 'human' ? 'You' : 'AI';
      return {
        ...next,
        piratePending: null,
        message: `${who} moved the pirate onto open water.`,
        log: pushLog(state, action.player, `moved the pirate to ${action.tileKey}`),
      };
    }

    case 'SET_TURN_PHASE':
      return { ...state, turnPhase: action.phase };

    case 'ADVANCE_TURN': {
      if (state.phase !== 'playing') return state;
      let base = state;
      // The bandit must be placed before the turn can pass; as a last resort drop it on
      // its first legal tile so a turn can never get stuck. The pirate gets the same
      // treatment — its legal tiles are the sea, and there is always at least one.
      if (state.robberPending !== null) {
        const keys = robberTargets(state, state.robberPending);
        if (keys.length > 0) base = moveBandit(base, keys[0]!);
      }
      if (base.piratePending !== null) {
        const keys = pirateTargets(base);
        if (keys.length > 0) base = movePirate(base, keys[0]!);
      }
      const next: PlayerId = base.currentPlayer === 'human' ? 'ai' : 'human';
      const drawn = draw(base.deck, 1, mulberry32(action.seed));
      return {
        ...base,
        currentPlayer: next,
        turnPhase: 'roll',
        turnCount: next === 'human' ? base.turnCount + 1 : base.turnCount,
        dice: { value: null, individual: null },
        deck: drawn.deck,
        robberPending: null,
        piratePending: null,
        aiPlayedCard: false,
        aiOfferedTrade: false,
        aiInvaded: false,
        ordersLeft: { ...base.ordersLeft, [next]: ORDERS_PER_TURN },
        players: {
          ...base.players,
          [next]: { ...base.players[next], hand: [...base.players[next].hand, ...drawn.drawn], recruitedThisTurn: 0 },
        },
        message: next === 'ai' ? 'AI is taking its turn…' : 'Your turn — roll the dice!',
        log: pushLog(base, next, 'drew a card'),
      };
    }

    case 'PLAY_CARD': {
      const { player, cardId, seed } = action;
      if (state.phase !== 'playing' || state.currentPlayer !== player) return state;
      const card = state.players[player].hand.find((c) => c.id === cardId);
      if (!card) return state;
      if (!hasOrder(state, player)) return noOrders(state);
      const rng = mulberry32(seed);
      const next = applyCard(state, player, card, rng);
      const who = player === 'human' ? 'You' : 'AI';
      return spendOrder(
        {
          ...next,
          aiPlayedCard: player === 'ai' ? true : state.aiPlayedCard,
          message: `${who} played ${cardName(card)} — ${describeCard(card, state, player)}.`,
          log: pushLog(state, player, `played ${cardName(card)}`),
        },
        player,
      );
    }

    case 'ROLL_DICE': {
      if (state.phase !== 'playing' || state.dice.individual !== null) return state;
      const { value, individual, seed } = action;

      if (value === 7) {
        const rng = mulberry32(seed);
        const robbed = robberSteal(state, state.currentPlayer, rng);
        // Depredation: the 7-roll is the trigger that stands in for a traverser
        // passing a pirate-occupied lane (the real hook point lands with sea
        // traversal in milestone 4/5 — see `depredationSteal` in rules.ts).
        // Each player the predicate catches loses exactly 1 resource, if the
        // pirates are roaming lanes beside their coast and they hold ≥2 in total.
        let depredated = robbed.next;
        const plundered: string[] = [];
        for (const pid of ['human', 'ai'] as const) {
          const r = depredationSteal(depredated, pid, rng);
          depredated = r.next;
          if (r.stole) plundered.push(`1 ${r.stole} from ${pid === 'human' ? 'you' : 'the AI'}`);
        }
        const youRoll = state.currentPlayer === 'human';
        const stealMsg = robbed.stole
          ? `${youRoll ? 'You' : 'The AI'} stole 1 ${robbed.stole} from ${youRoll ? 'the AI' : 'you'}.`
          : 'There was too little to steal.';
        const depMsg = plundered.length > 0 ? ` Pirates took ${plundered.join(' and ')}.` : '';
        const message = youRoll
          ? `Rolled 7 — ${stealMsg}${depMsg} Tap glowing tiles to move the bandit and the pirates.`
          : `Rolled 7 — ${stealMsg}${depMsg} The AI is moving the bandit and the pirates…`;
        return {
          ...depredated,
          dice: { value, individual },
          turnPhase: 'build',
          robberPending: state.currentPlayer,
          piratePending: state.currentPlayer,
          message,
          log: pushLog(
            state,
            state.currentPlayer,
            `rolled 7${robbed.stole ? `, stole ${robbed.stole}` : ''}${plundered.length ? `, depredated (${plundered.length})` : ''}`,
          ),
        };
      }

      const gains = rollYields(state.board, value);

      const players = { ...state.players };
      const parts: string[] = [];
      for (const pid of ['human', 'ai'] as const) {
        const g = gains[pid];
        const entries = Object.entries(g) as [Resource, number][];
        if (entries.length === 0) continue;
        const resources = { ...players[pid].resources };
        for (const [res, n] of entries) resources[res] += n;
        players[pid] = { ...players[pid], resources };
        parts.push(`${pid === 'human' ? 'You' : 'AI'}: +${entries.map(([res, n]) => `${n} ${res}`).join(', ')}`);
      }

      const blocked = state.board.filter((t) => t.hasBandit && t.numberToken === value && t.building).length;
      const desc =
        parts.length > 0 ? parts.join(' · ') : `nobody produced${blocked ? ` (robber blocks ${blocked})` : ''}`;

      return {
        ...state,
        dice: { value, individual },
        players,
        turnPhase: 'build',
        message: `Rolled ${value} (${individual[0]}+${individual[1]}) — ${desc}.`,
        log: pushLog(state, state.currentPlayer, `rolled ${value} (${individual[0]}+${individual[1]})`),
      };
    }

    case 'BANK_TRADE': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      const give = sanitizeSide(action.give);
      if (offerCount(give) !== BANK_RATE) return state;
      if (!canPay(state.players[action.player], give)) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const resources = { ...state.players[action.player].resources };
      for (const r of RESOURCES) resources[r] -= give[r] ?? 0;
      resources[action.receive] += 1;
      const who = action.player === 'human' ? 'You' : 'The AI';
      return spendOrder(
        {
          ...state,
          players: { ...state.players, [action.player]: { ...state.players[action.player], resources } },
          message: `${who} traded at the market: ${fmtSide(give)} → 1 ${action.receive}.`,
          log: pushLog(state, action.player, `market trade: ${fmtSide(give)} → 1 ${action.receive}`),
        },
        action.player,
      );
    }

    case 'PROPOSE_TRADE': {
      if (state.phase !== 'playing') return state;
      const offer: TradeOffer = {
        from: action.player,
        give: sanitizeSide(action.offer.give),
        receive: sanitizeSide(action.offer.receive),
      };

      if (action.player === 'human') {
        if (state.currentPlayer !== 'human') return state;
        if (!canPay(state.players.human, offer.give)) {
          return { ...state, message: 'You cannot afford that offer.' };
        }
        // Proposing costs an order whatever the AI answers: the refusal itself is information,
        // so probing the AI's wants cannot be done for free.
        if (!hasOrder(state, 'human')) return noOrders(state);
        const v = evaluateAiTrade(state, offer);
        if (v.verdict === 'accept') {
          const next = executeOffer(state, offer);
          return spendOrder(
            {
              ...next,
              message: `Trade struck — you gave ${fmtSide(offer.give)} and received ${fmtSide(offer.receive)}.`,
              log: pushLog(state, 'human', `traded with the AI: ${fmtSide(offer.give)} → ${fmtSide(offer.receive)}`),
            },
            'human',
          );
        }
        if (v.verdict === 'counter') {
          return spendOrder(
            {
              ...state,
              pendingOffer: v.counter ?? null,
              message: `The AI counters: ${v.reason}.`,
              log: pushLog(state, 'human', `proposed a trade; the AI countered with ${fmtSide(v.counter?.receive ?? {})}`),
            },
            'human',
          );
        }
        return spendOrder(
          {
            ...state,
            // Grudge: a trade refusal is a slight the AI remembers — it raised the
            // bar on the human's offer, and the human feels the price hike.
            grudge: state.grudge + 1,
            message: `The AI refuses — ${v.reason}.`,
            log: pushLog(state, 'human', `proposed a trade; the AI refused (${v.reason})`),
          },
          'human',
        );
      }

      // The AI dangles an offer; the human answers it on their own turn.
      if (state.currentPlayer !== 'ai' || state.aiOfferedTrade) return state;
      if (!hasOrder(state, 'ai')) return noOrders(state);
      return spendOrder(
        {
          ...state,
          pendingOffer: offer,
          aiOfferedTrade: true,
          message: `The AI offers ${fmtSide(offer.give)} for ${fmtSide(offer.receive)} — answer it from the Trade panel.`,
          log: pushLog(state, 'ai', `offers ${fmtSide(offer.give)} for ${fmtSide(offer.receive)}`),
        },
        'ai',
      );
    }

    case 'RESPOND_TRADE': {
      if (state.phase !== 'playing' || state.currentPlayer !== 'human') return state;
      const offer = state.pendingOffer;
      if (!offer || offer.from !== 'ai') return state;
      if (!action.accept) {
        return {
          ...state,
          pendingOffer: null,
          message: 'You decline the AI’s offer.',
          log: pushLog(state, 'human', 'declined the AI’s offer'),
        };
      }
      // Accepting re-checks both purses: stockpiles may have moved since the offer was made.
      if (!canPay(state.players.ai, offer.give) || !canPay(state.players.human, offer.receive)) {
        const why = !canPay(state.players.ai, offer.give)
          ? 'The AI reneges — its stockpile changed before you could accept.'
          : 'You cannot pay your side of the offer.';
        return { ...state, pendingOffer: null, message: why, log: pushLog(state, null, 'an offer fell through') };
      }
      const next = executeOffer(state, offer);
      return {
        ...next,
        pendingOffer: null,
        message: `Trade struck — you received ${fmtSide(offer.give)} and gave ${fmtSide(offer.receive)}.`,
        log: pushLog(state, 'human', `accepted the AI’s offer: ${fmtSide(offer.receive)} → ${fmtSide(offer.give)}`),
      };
    }

    case 'RECRUIT': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      const p = state.players[action.player];
      if (action.ship) {
        // The naval mirror of the land path below: SHIP_COST per ship, and a
        // wharf is the prerequisite — a player with no ports cannot raise a
        // navy at all (the lose-the-sea rule, enforced at the recruitment
        // gate). No per-turn cap here: the order budget (3 per turn) already
        // paces growth, and the per-port cap of 2 paced staging.
        if (!canPay(p, SHIP_COST)) return state;
        const ports = state.board.filter((t) => t.port === action.player).length;
        if (ports === 0) return state;
        if (!hasOrder(state, action.player)) return noOrders(state);
        const resources = { ...p.resources };
        for (const [res, n] of Object.entries(SHIP_COST) as [Resource, number][]) resources[res] -= n;
        const who = action.player === 'human' ? 'You' : 'The AI';
        return spendOrder(
          {
            ...state,
            players: {
              ...state.players,
              [action.player]: { ...p, resources, ships: p.ships + 1 },
            },
            message: `${who} commission${action.player === 'human' ? '' : 's'} a ship — ${fmtSide(SHIP_COST)} paid.`,
            log: pushLog(state, action.player, 'commissioned a ship'),
          },
          action.player,
        );
      }
      if (!canPay(p, RECRUIT_COST)) return state;
      // One unit per owned building per turn, so armies grow at the pace of expansion.
      const owned = state.board.filter((t) => t.building?.owner === action.player).length;
      if (p.recruitedThisTurn >= owned) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const resources = { ...p.resources };
      for (const [res, n] of Object.entries(RECRUIT_COST) as [Resource, number][]) resources[res] -= n;
      const who = action.player === 'human' ? 'You' : 'The AI';
      return spendOrder(
        {
          ...state,
          players: {
            ...state.players,
            [action.player]: { ...p, resources, units: p.units + 1, recruitedThisTurn: p.recruitedThisTurn + 1 },
          },
          message: `${who} raise${action.player === 'human' ? '' : 's'} a unit — ${fmtSide(RECRUIT_COST)} paid.`,
          log: pushLog(state, action.player, 'recruited a unit'),
        },
        action.player,
      );
    }

    case 'INVADE': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      // Requires staging: at least one of your units must already be deployed on a tile
      // adjacent to the target. The deployed unit is consumed either way — it either
      // takes the tile or falls to the garrison.
      if (!attackableTargets(state, action.player, 1).includes(action.tileKey)) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const staged = consumeDeployed(state.board, action.player, action.tileKey, 1)!;
      const roll = 1 + Math.floor(mulberry32(action.seed)() * 6);
      const tile = state.board.find((t) => coordKey(t.coord) === action.tileKey)!;
      const g = garrisonOf(tile);
      const you = action.player === 'human';
      // Grudge: one counter, one direction — `grudge` is how much the AI remembers
      // being wronged by the human. Slights that raise it: the human's failed
      // invasion against an AI building, the AI refusing a trade, and the human
      // placing the bandit on an AI building. The AI's grudge makes it price the
      // human worse in trade and target the human's tiles more eagerly; the human
      // reads the same count in the HUD as the AI's mood. AI invades that fall
      // raise nothing — the AI does not hold grudges against itself.
      const invadeSlightOnAi = action.player === 'human' && tile.building?.owner === 'ai';
      const grudgeDelta = invadeSlightOnAi ? 1 : 0;
      // The order is spent either way — the staged unit is committed whether it takes the tile or falls.
      const spent = spendOrder(state, action.player);
      const next: GameState = {
        ...spent,
        board: staged,
        grudge: spent.grudge + grudgeDelta,
        aiInvaded: action.player === 'ai' ? true : spent.aiInvaded,
      };
      if (rollBeatsGarrison(roll, g)) {
        // Capture: the owner flips and the tile's stationed units are wiped out.
        const board = staged.map((t) =>
          coordKey(t.coord) === action.tileKey
            ? { ...t, building: { ...t.building!, owner: action.player }, deployed: 0 }
            : t,
        );
        const winner = checkWinner({ ...state, board });
        return {
          ...next,
          board,
          phase: winner ? 'ended' : state.phase,
          winner,
          message: winner
            ? endMessage(winner, board)
            : you
              ? `Your unit takes the ${tile.building!.type}! (${roll} vs garrison ${g})`
              : `The AI's unit takes your ${tile.building!.type}. (${roll} vs garrison ${g})`,
          log: pushLog(state, action.player, `invaded ${action.tileKey} (${roll} vs ${g}) — captured`),
        };
      }
      return {
        ...next,
        message: you
          ? `Your unit falls against the garrison. (${roll} vs ${g})`
          : `The AI loses a unit against your garrison. (${roll} vs ${g})`,
        log: pushLog(state, action.player, `invaded ${action.tileKey} (${roll} vs ${g}) — repelled`),
      };
    }

    case 'NAVAL_INVADE': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      // Requires staging, exactly like INVADE: at least one of the player's ships must
      // be staged at a port adjacent to the target. The staged ship is consumed either
      // way — it either takes the port or falls to the garrison.
      if (!navalInvadeTargets(state, action.player).includes(action.tileKey)) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const consumed = consumeShips(state.board, action.player, action.tileKey, 1)!;
      const roll = 1 + Math.floor(mulberry32(action.seed)() * 6);
      const tile = state.board.find((t) => coordKey(t.coord) === action.tileKey)!;
      const g = portGarrisonOf(tile);
      const you = action.player === 'human';
      // The order is spent either way — the staged ship is committed whether it takes the port or falls.
      const spent = spendOrder(state, action.player);
      const next: GameState = {
        ...spent,
        board: consumed,
        aiInvaded: action.player === 'ai' ? true : spent.aiInvaded,
      };
      if (rollBeatsGarrison(roll, g)) {
        // Capture: the port flips to the attacker and the defender's staged ships are
        // captured into the attacker's navy reserve. There is no other way for a navy
        // to grow — no ship-recruitment action exists — so conquest is how fleets are won.
        // No winner check runs: ports are neither buildings nor victory points, so a
        // capture cannot wipe anyone out or score the realm.
        const board = consumed.map((t) =>
          coordKey(t.coord) === action.tileKey ? { ...t, port: action.player, ships: 0 } : t,
        );
        const victim: PlayerId = you ? 'ai' : 'human';
        const players = {
          ...spent.players,
          [action.player]: { ...spent.players[action.player], ships: spent.players[action.player].ships + g },
        };
        const locked = !canTraverseSea({ ...spent, players, board }, victim);
        return {
          ...next,
          players,
          board,
          message: locked
            ? you
              ? `Your ships take the AI's port — its last. ${seaClosedNote(victim)} (${roll} vs garrison ${g})`
              : `The AI's ships take your port — your last. ${seaClosedNote(victim)} (${roll} vs garrison ${g})`
            : you
              ? `Your ships take the port! (${roll} vs garrison ${g})`
              : `The AI's ships take your port. (${roll} vs garrison ${g})`,
          log: pushLog(state, action.player, `navally invaded ${action.tileKey} (${roll} vs ${g}) — captured`),
        };
      }
      return {
        ...next,
        message: you
          ? `Your ship falls against the port garrison. (${roll} vs ${g})`
          : `The AI loses a ship against your port garrison. (${roll} vs ${g})`,
        log: pushLog(state, action.player, `navally invaded ${action.tileKey} (${roll} vs ${g}) — repelled`),
      };
    }

    case 'DEPLOY': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      const p = state.players[action.player];
      const tile = state.board.find((t) => coordKey(t.coord) === action.tileKey);
      if (action.ship) {
        // Naval deploy: 1 reserve ship → the player's own port, max 2 ships per port.
        // The same shape of checks as the land path below: reserve, then tile legality,
        // then the order budget — an illegal target is refused without charging.
        if (p.ships <= 0) return state;
        if (!tile || tile.port !== action.player || tile.ships >= 2) return state;
        if (!hasOrder(state, action.player)) return noOrders(state);
        const board = state.board.map((t) =>
          coordKey(t.coord) === action.tileKey ? { ...t, ships: t.ships + 1 } : t,
        );
        const you = action.player === 'human';
        return spendOrder(
          {
            ...state,
            board,
            players: { ...state.players, [action.player]: { ...p, ships: p.ships - 1 } },
            message: you
              ? `You stage a ship at your port — naval garrison now ${portGarrisonOf(tile) + 1}.`
              : `The AI stages a ship at its port.`,
            log: pushLog(state, action.player, `staged a ship at port ${action.tileKey}`),
          },
          action.player,
        );
      }
      // Land deploy: 1 reserve unit → the player's own building, max 2 stationed per tile.
      if (p.units <= 0) return state;
      if (!tile?.building || tile.building.owner !== action.player || tile.deployed >= 2) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const board = state.board.map((t) =>
        coordKey(t.coord) === action.tileKey ? { ...t, deployed: t.deployed + 1 } : t,
      );
      const you = action.player === 'human';
      return spendOrder(
        {
          ...state,
          board,
          players: { ...state.players, [action.player]: { ...p, units: p.units - 1 } },
          message: you
            ? `You deploy a unit to your ${tile.building.type} — garrison now ${garrisonOf(tile) + 1}.`
            : `The AI deploys a unit to its ${tile.building.type}.`,
          log: pushLog(state, action.player, `deployed a unit to ${action.tileKey}`),
        },
        action.player,
      );
    }

    case 'ONSLAUGHT': {
      if (state.phase !== 'playing' || state.currentPlayer !== action.player) return state;
      // Requires staging, in two flavours that share this action:
      // — building raze (unchanged): three deployed units on tiles adjacent to an enemy building;
      // — port raze (the naval extension): three staged strengths in total — deployed
      //   units and ships combined — on tiles adjacent to an enemy port. A tile holding
      //   both takes the building path when that is legal, so every pre-existing raze
      //   behaves exactly as it did.
      const razesBuilding = attackableTargets(state, action.player, 3).includes(action.tileKey);
      const razesPort = !razesBuilding && portRazeTargets(state, action.player).includes(action.tileKey);
      if (!razesBuilding && !razesPort) return state;
      if (!hasOrder(state, action.player)) return noOrders(state);
      const you = action.player === 'human';

      if (razesPort) {
        // Port raze: the wharf is destroyed and its ships scattered. Ports are neither
        // buildings nor victory points, so no winner check runs here — but the
        // lose-the-sea consequence surfaces whenever this was the victim's last port.
        const consumed = consumeStaged(state.board, action.player, action.tileKey, 3)!;
        const board = consumed.map((t) =>
          coordKey(t.coord) === action.tileKey ? { ...t, port: null, ships: 0 } : t,
        );
        const victim: PlayerId = you ? 'ai' : 'human';
        const locked = !canTraverseSea({ ...state, board }, victim);
        return spendOrder(
          {
            ...state,
            board,
            message: locked
              ? you
                ? `Your vanguard razes the AI's port — its last. ${seaClosedNote(victim)}`
                : `The AI's vanguard razes your port — your last. ${seaClosedNote(victim)}`
              : you
                ? `Your vanguard razes the AI's port.`
                : `The AI's vanguard razes your port.`,
            log: pushLog(state, action.player, `razed the port at ${action.tileKey} (3 staged)`),
          },
          action.player,
        );
      }

      // Building raze — the existing path, unchanged.
      const staged = consumeDeployed(state.board, action.player, action.tileKey, 3)!;
      const tile = state.board.find((t) => coordKey(t.coord) === action.tileKey)!;
      const board = staged.map((t) =>
        coordKey(t.coord) === action.tileKey ? { ...t, building: null, deployed: 0 } : t,
      );
      // Razing the opponent's last settlement ends the match — this case used to go unchecked.
      const winner = checkWinner({ ...state, board });
      return spendOrder(
        {
          ...state,
          board,
          phase: winner ? 'ended' : state.phase,
          winner,
          message: winner
            ? endMessage(winner, board)
            : you
              ? `Your vanguard razes the ${tile.building!.type}! The tile lies empty.`
              : `The AI's vanguard razes your ${tile.building!.type}.`,
          log: pushLog(state, action.player, `razed ${action.tileKey} (3 deployed units)`),
        },
        action.player,
      );
    }

    case 'SET_MESSAGE':
      return { ...state, message: action.message };
  }
}
