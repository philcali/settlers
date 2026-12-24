import type { BuildingType, Card, GameAction, GameState, PlayerId, Resource, TradeOffer } from './types';
import { BUILDING_COSTS, BUILDING_POINTS, RECRUIT_COST, RESOURCES, coordKey } from './types';
import { PRODUCTION, attackableTargets, buildTargets, deployTargets, garrisonOf, invadeTargets, isAdjacent, robberTargets } from './rules';
import { canPay, fmtSide, sanitizeSide } from './trade';

/** Number of two-dice combinations that hit each token (6/8 best, 2/12 worst). */
export const TOKEN_QUALITY: Record<number, number> = {
  6: 5, 8: 5,
  5: 4, 9: 4,
  4: 3, 10: 3,
  3: 2, 11: 2,
  2: 1, 12: 1,
};

const quality = (state: GameState, key: string): number => {
  const tile = state.board.find((t) => coordKey(t.coord) === key);
  return tile && tile.numberToken !== null ? (TOKEN_QUALITY[tile.numberToken] ?? 0) : 0;
};

/** The most frequent (best) tile among the given keys. */
export function bestTile(state: GameState, keys: string[]): string {
  return [...keys].sort((a, b) => quality(state, b) - quality(state, a))[0]!;
}

/** How much a tile's building produces per hit — what blocking it costs the owner. */
const robberScore = (state: GameState, key: string): number => {
  const tile = state.board.find((t) => coordKey(t.coord) === key);
  if (!tile || tile.numberToken === null || !tile.building) return 0;
  return (TOKEN_QUALITY[tile.numberToken] ?? 0) * PRODUCTION[tile.building.type];
};

/** The opponent tile that hurts them most to block (token frequency × building output). */
export function bestRobberTile(state: GameState, keys: string[]): string {
  return [...keys].sort((a, b) => robberScore(state, b) - robberScore(state, a))[0]!;
}

/**
 * Pick at most one card for the AI to play this turn.
 * Priority: stockpile a resource → self-boost (Crusade/Relic Hunt) →
 * annoy the human (Plague if they hold cards, Mercenary if they have buildings) → Royal Decree.
 * Harvest Festival / Famine / Spy Network are left unplayed (they help the human or are invisible to the AI).
 */
export function pickAiCard(state: GameState): Card | null {
  if (state.aiPlayedCard) return null;
  const hand = state.players.ai.hand;
  const humanHasCards = state.players.human.hand.length > 0;
  const humanHasBuildings = state.board.some((t) => t.building?.owner === 'human');
  const humanHasUnits = state.players.human.units > 0;
  const bySubtype = (subtype: string) => hand.find((c) => c.subtype === subtype) ?? null;
  return (
    hand.find((c) => c.type === 'resource') ??
    bySubtype('conscription') ??
    (humanHasUnits ? bySubtype('treason') ?? bySubtype('desertion') : null) ??
    bySubtype('crusade') ??
    bySubtype('relic-hunt') ??
    (humanHasCards ? bySubtype('plague') : null) ??
    (humanHasBuildings ? bySubtype('mercenary-company') : null) ??
    bySubtype('royal-decree')
  );
}

/**
 * Raise a unit when the purse allows RECRUIT_COST, the per-turn cap (one per owned
 * building) still has room, and the AI's total army (reserve + deployed) is still
 * small (< 6). The old reserve-only check let deployed troops accumulate without
 * bound; the total cap keeps the AI's war pressure comparable to earlier builds.
 */
export function aiWantsRecruit(state: GameState): boolean {
  const p = state.players.ai;
  if ((Object.entries(RECRUIT_COST) as [Resource, number][]).some(([r, n]) => p.resources[r] < n)) return false;
  const owned = state.board.filter((t) => t.building?.owner === 'ai').length;
  if (p.recruitedThisTurn >= owned) return false;
  const deployed = state.board.reduce((n, t) => n + (t.building?.owner === 'ai' ? t.deployed : 0), 0);
  return p.units + deployed < 6;
}

/**
 * Invasion plan: commit a staged unit against the most valuable enemy building whose
 * garrison a 1d6 can beat with odds ≥ 2/3 (garrison ≤ 3). Invasion requires staging —
 * at least one of the AI's units must already sit deployed on a tile adjacent to the
 * target — so reserve alone is not enough. Among such targets prefer the highest VP
 * swing (castle > manor > farm), then the weakest garrison. Null when the AI already
 * invaded this turn or no target is that cheap.
 */
export function aiInvasionTarget(state: GameState): string | null {
  if (state.aiInvaded) return null;
  const targets = attackableTargets(state, 'ai', 1).filter((key) => {
    const tile = state.board.find((t) => coordKey(t.coord) === key)!;
    return garrisonOf(tile) <= 3;
  });
  if (targets.length === 0) return null;
  return [...targets].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    const pa = BUILDING_POINTS[ta.building!.type];
    const pb = BUILDING_POINTS[tb.building!.type];
    if (pb !== pa) return pb - pa;
    return garrisonOf(ta) - garrisonOf(tb);
  })[0]!;
}

/**
 * Onslaught plan: with ≥3 units staged alongside a target, raze the strongest adjacent
 * enemy building — a 1d6 can't beat a garrison of 4+ reliably, but three committed
 * units smash it outright. Highest garrison first, then the richest prize.
 */
export function aiWantsOnslaught(state: GameState): string | null {
  const targets = attackableTargets(state, 'ai', 3).filter((key) => {
    const tile = state.board.find((t) => coordKey(t.coord) === key)!;
    return garrisonOf(tile) >= 4;
  });
  if (targets.length === 0) return null;
  return [...targets].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    const ga = garrisonOf(ta);
    const gb = garrisonOf(tb);
    if (gb !== ga) return gb - ga;
    return BUILDING_POINTS[tb.building!.type] - BUILDING_POINTS[ta.building!.type];
  })[0]!;
}

/**
 * Forward deployment: with units in reserve and no profitable invasion on the table,
 * station troops on the most threatened own tile — the exposed one the human can
 * reach with the richest production behind it. Threatened tiles double as staging
 * grounds for the AI's own invasions of adjacent human buildings, so this policy
 * quietly feeds the war machine: deploy now, invade next turn.
 */
export function aiWantsDeploy(state: GameState): string | null {
  const p = state.players.ai;
  if (p.units < 1) return null;
  if (aiInvasionTarget(state) !== null) return null;
  // Only tiles the human can actually invade are worth stationing troops on.
  const threatened = new Set(invadeTargets(state, 'human'));
  const candidates = deployTargets(state, 'ai').filter((key) => threatened.has(key));
  if (candidates.length === 0) return null;
  return [...candidates].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    const pa = BUILDING_POINTS[ta.building!.type];
    const pb = BUILDING_POINTS[tb.building!.type];
    if (pb !== pa) return pb - pa;
    // Same value: deploy to the weakest link first — it needs the boost most.
    return garrisonOf(ta) - garrisonOf(tb);
  })[0]!;
}

/**
 * Decide the AI's next action for the current state (one action per decision, so each
 * step is visible and paced by the caller). Returns null when the AI should wait.
 *
 * Order-costing actions are only offered while `ordersLeft.ai` lasts; once the budget is
 * spent the AI rolls and passes, exactly as the human must.
 *
 * Placeholders the caller must fill in: the `seed` fields (fresh random seed) and the
 * ROLL_DICE value/individual (the actual dice).
 */
export function aiDecide(state: GameState): GameAction | null {
  if (state.phase !== 'playing' || state.currentPlayer !== 'ai') return null;

  // Rolling a 7 blocks the turn until the bandit is placed.
  if (state.robberPending === 'ai') {
    const keys = robberTargets(state, 'ai');
    if (keys.length > 0) return { type: 'MOVE_BANDIT', player: 'ai', tileKey: bestRobberTile(state, keys) };
    return { type: 'ADVANCE_TURN', seed: 0 }; // no legal tile (should not happen); ADVANCE_TURN handles it
  }

  if (state.dice.individual !== null) return { type: 'ADVANCE_TURN', seed: 0 };

  // Everything below costs an order. When the budget runs out the AI stops acting, rolls,
  // and passes — the same squeeze the human is under.
  if (state.ordersLeft.ai > 0) {
    // Build greedily, highest tier first.
    const castle = buildTargets(state, 'ai', 'castle');
    if (castle.length > 0) return { type: 'UPGRADE', player: 'ai', tileKey: castle[0]!, to: 'castle' };
    const manor = buildTargets(state, 'ai', 'manor');
    if (manor.length > 0) return { type: 'UPGRADE', player: 'ai', tileKey: manor[0]!, to: 'manor' };
    const farm = buildTargets(state, 'ai', 'farm');
    if (farm.length > 0) return { type: 'BUILD', player: 'ai', tileKey: bestTile(state, farm), building: 'farm' };

    // Raise troops, then invade — both before trading, since war beats haggling.
    if (aiWantsRecruit(state)) return { type: 'RECRUIT', player: 'ai' };
    const invade = aiInvasionTarget(state);
    if (invade) return { type: 'INVADE', player: 'ai', tileKey: invade, seed: 0 };

    // Overwhelm an entrenched target, or forward-deploy when war stalls.
    const raze = aiWantsOnslaught(state);
    if (raze) return { type: 'ONSLAUGHT', player: 'ai', tileKey: raze };
    const dep = aiWantsDeploy(state);
    if (dep) return { type: 'DEPLOY', player: 'ai', tileKey: dep };

    // Dangle a trade: sell what it sits on in surplus, ask for what it lacks (at most once per turn).
    const proposal = aiTradeProposal(state);
    if (proposal) return { type: 'PROPOSE_TRADE', player: 'ai', offer: proposal };

    const card = pickAiCard(state);
    if (card) return { type: 'PLAY_CARD', player: 'ai', cardId: card.id, seed: 0 };
  }

  return { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 0 };
}

// --- Trading ---

/**
 * Building types the AI could place right now if it could pay for them — structural
 * possibility, independent of its coffers: a farm needs an empty non-desert tile
 * touching one of its buildings, a manor upgrade needs a farm, a castle needs a manor.
 */
export function possibleGoals(state: GameState, player: PlayerId): BuildingType[] {
  const owned = state.board.filter((t) => t.building?.owner === player);
  const goals = new Set<BuildingType>();
  for (const t of owned) {
    const type = t.building!.type;
    if (type === 'farm') goals.add('manor');
    else if (type === 'manor') goals.add('castle');
  }
  const farmSpot = state.board.some(
    (t) => !t.building && t.province !== 'desert' && owned.some((a) => isAdjacent(a.coord, t.coord)),
  );
  if (farmSpot) goals.add('farm');
  return [...goals];
}

/** Weight of a goal for the AI's purse: worth more the more victory points it carries. */
const goalWeight = (g: BuildingType): number => BUILDING_POINTS[g] + 1;

/**
 * The AI's marginal desire for each resource: the summed weight of every goal it could
 * structurally pursue that it is currently *short* on. Desire 0 means surplus — the AI
 * does not need another unit for any plan — and sells such resources eagerly.
 */
export function aiDesire(state: GameState): Record<Resource, number> {
  const goals = possibleGoals(state, 'ai');
  const have = state.players.ai.resources;
  const desire: Record<Resource, number> = { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 };
  for (const g of goals) {
    const cost = BUILDING_COSTS[g];
    for (const r of RESOURCES) {
      const need = cost[r] ?? 0;
      if (need > 0 && have[r] < need) desire[r] += goalWeight(g);
    }
  }
  return desire;
}

export interface TradeVerdict {
  verdict: 'accept' | 'reject' | 'counter';
  /** The AI's counter-offer (only when verdict === 'counter'). */
  counter?: TradeOffer;
  /** Short human-readable explanation for the message line. */
  reason: string;
}

/**
 * The AI weighs a human's offer by what each side does to its building plans:
 * accept when the trade moves it closer to a goal it could pursue, refuse otherwise —
 * and when it refuses, it may wave the offer aside and dangle a deal of its own
 * (the same proposal it would make on its turn).
 */
export function evaluateAiTrade(state: GameState, offer: TradeOffer): TradeVerdict {
  const give = sanitizeSide(offer.give);
  const receive = sanitizeSide(offer.receive);
  const desire = aiDesire(state);
  const gained = RESOURCES.reduce((n, r) => n + desire[r] * (give[r] ?? 0), 0);
  const paid = RESOURCES.reduce((n, r) => n + desire[r] * (receive[r] ?? 0), 0);

  if (!canPay(state.players.ai, receive)) {
    return { verdict: 'reject', reason: `it has not got ${fmtSide(receive)} to give` };
  }
  if (gained > paid) {
    return { verdict: 'accept', reason: 'the deal advances the AI’s plans' };
  }

  // A wash or a loss for the AI: refuse — and possibly counter with a deal of its own.
  const counter = aiTradeProposal(state);
  if (counter) {
    return {
      verdict: 'counter',
      counter,
      reason: `it would rather trade ${fmtSide(counter.give)} for ${fmtSide(counter.receive)}`,
    };
  }
  return { verdict: 'reject', reason: 'it sees no gain in the deal' };
}

/**
 * The AI's own proposal for the turn, or null: it dangles one unit of a surplus resource
 * (more than any of its goals demands) in exchange for one unit of what it lacks most —
 * but only when the human could actually pay the ask, and at most once per turn.
 */
export function aiTradeProposal(state: GameState): TradeOffer | null {
  if (state.aiOfferedTrade) return null;
  const desire = aiDesire(state);
  const have = state.players.ai.resources;
  const humanHave = state.players.human.resources;
  const surplus = RESOURCES.filter((r) => desire[r] === 0 && have[r] > 0);
  const wants = RESOURCES.filter((r) => desire[r] > 0 && humanHave[r] > 0);
  if (surplus.length === 0 || wants.length === 0) return null;
  // Dangle the biggest pile of surplus; ask for the most-wanted resource the human holds.
  const give = surplus.reduce((best, r) => (have[r] > have[best] ? r : best), surplus[0]!);
  const want = wants.reduce((best, r) => (desire[r] > desire[best] ? r : best), wants[0]!);
  return { from: 'ai', give: { [give]: 1 }, receive: { [want]: 1 } };
}
