import type { BuildingType, Card, GameAction, GameState, PlayerId, Resource, TradeOffer } from './types';
import { BUILDING_COSTS, BUILDING_POINTS, RECRUIT_COST, SHIP_COST, RESOURCES, coordKey } from './types';
import { PRODUCTION, attackableTargets, buildTargets, canBuildPort, deployTargets, garrisonOf, invadeTargets, isAdjacent, isDepredated, navalDeployTargets, navalInvadeTargets, portGarrisonOf, portRazeTargets, robberTargets } from './rules';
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
  // Grudge targeting: the higher the AI's grudge, the more eagerly it strikes the
  // human's buildings — at grudge >= 3 it will take a garrison-4 target it would
  // normally refuse, betting its anger beats the odds. Below that, value-first.
  const eager = state.grudge >= 3;
  return [...targets].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    if (eager) {
      // Prefer the human's highest-value buildings regardless of garrison.
      const pa = BUILDING_POINTS[ta.building!.type];
      const pb = BUILDING_POINTS[tb.building!.type];
      if (pb !== pa) return pb - pa;
      return garrisonOf(ta) - garrisonOf(tb);
    }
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

// --- Seafaring ---
//
// The sea theater, decided with the same token-aware calculus as the land one and
// scaled to water: ports are infrastructure (they queue behind the building chain
// in `aiDecide`, so victory points come first), ships are raised against a wharf,
// and every naval action mirrors its land counterpart — NAVAL_INVADE for INVADE,
// the port raze for the building raze, staging for forward deployment.

/** How many ports `player` owns — the wharf count that gates the navy. */
const portCountOf = (state: GameState, player: PlayerId): number =>
  state.board.filter((t) => t.port === player).length;

/** `player`'s total navy: reserve ships plus every ship staged at their ports. */
const navySizeOf = (state: GameState, player: PlayerId): number =>
  state.players[player].ships + state.board.reduce((n, t) => n + (t.port === player ? t.ships : 0), 0);

/**
 * Port plan: the best coastal tile the AI could build a port on right now — null
 * when it cannot pay PORT_COST, no portless coastal tile remains, or the AI has
 * no reason to want a port. A port is infrastructure, not victory points: the AI
 * only spends the order when it has a strategic reason — it is depredated (coastal
 * buildings, no port: the pirates are bleeding it), or it already owns a port and
 * wants to expand its navy (more wharves = more ships). Token-aware targeting:
 * among the legal tiles it picks the best number, so a wharf goes up on the most
 * productive stretch of coast.
 */
export function aiWantsPort(state: GameState): string | null {
  // Strategic reason to want a port: depredation (stop the bleed) or navy
  // expansion (already has a wharf, wants more). An AI with no coastal
  // holdings and no ports has no reason to build one — it is inland.
  const depredated = isDepredated(state, 'ai');
  const hasPort = state.board.some((t) => t.port === 'ai');
  if (!depredated && !hasPort) return null;
  const targets = state.board
    .filter((t) => canBuildPort(state, 'ai', coordKey(t.coord)))
    .map((t) => coordKey(t.coord));
  if (targets.length === 0) return null;
  return bestTile(state, targets);
}

/**
 * The naval mirror of `aiWantsRecruit`: commission a ship when the purse allows
 * SHIP_COST, the AI owns at least one port (no wharf, no fleet — the gate the
 * reducer enforces), and its total navy (reserve + staged) is still small.
 * The cap is a flat four, the naval counterpart of the land army's flat six:
 * a bounded standing navy, so sea spending never crowds out the victory-point
 * race — the AI feels the same 3-order squeeze the human does.
 */
export function aiWantsShip(state: GameState): boolean {
  const p = state.players.ai;
  if (!canPay(p, SHIP_COST)) return false;
  if (portCountOf(state, 'ai') === 0) return false;
  return navySizeOf(state, 'ai') < 4;
}

/**
 * Naval invasion plan — the mirror of `aiInvasionTarget`: commit a staged ship
 * against an adjacent enemy port, at most once per turn (the `aiInvaded` flag is
 * shared with the land invasion). A port's garrison is its staged ships (0–2), so
 * every legal target is beatable with odds ≥ 2/3 — no garrison filter is needed,
 * unlike the land plan. Among the targets prefer the richest navy prize (the
 * highest garrison: a capture takes the defender's staged ships into the
 * attacker's reserve), ties broken by board order.
 */
export function aiNavalInvasionTarget(state: GameState): string | null {
  if (state.aiInvaded) return null;
  const targets = navalInvadeTargets(state, 'ai');
  if (targets.length === 0) return null;
  return [...targets].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    return portGarrisonOf(tb) - portGarrisonOf(ta); // richest first; stable for ties
  })[0]!;
}

/**
 * Port raze plan — the naval extension of `aiWantsOnslaught`: with three combined
 * staged strengths (units + ships) beside an enemy port, ONSLAUGHT destroys the
 * wharf outright — no roll, no mercy. Highest garrison first: a raze scatters the
 * defender's navy, so the bigger it is, the more the AI denies. Ties by board order.
 */
export function aiWantsPortRaze(state: GameState): string | null {
  const targets = portRazeTargets(state, 'ai');
  if (targets.length === 0) return null;
  return [...targets].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    return portGarrisonOf(tb) - portGarrisonOf(ta); // richest first; stable for ties
  })[0]!;
}

/**
 * Forward deployment, naval mirror: with ships in reserve and no profitable naval
 * invasion on the table, stage them at the AI's own ports — the same "deploy now,
 * invade next" policy `aiWantsDeploy` runs on land. Ports beside an enemy port rank
 * first (staging there is what makes a crossing possible); among equals, the
 * emptiest berth first, then board order.
 */
export function aiWantsShipDeploy(state: GameState): string | null {
  const p = state.players.ai;
  if (p.ships < 1) return null;
  if (aiNavalInvasionTarget(state) !== null) return null;
  const candidates = navalDeployTargets(state, 'ai');
  if (candidates.length === 0) return null;
  const enemyPorts = state.board.filter((t) => t.port !== null && t.port !== 'ai');
  const besideEnemy = (key: string): boolean => {
    const t = state.board.find((x) => coordKey(x.coord) === key)!;
    return enemyPorts.some((e) => isAdjacent(e.coord, t.coord));
  };
  return [...candidates].sort((a, b) => {
    const ta = state.board.find((t) => coordKey(t.coord) === a)!;
    const tb = state.board.find((t) => coordKey(t.coord) === b)!;
    const ba = besideEnemy(a) ? 0 : 1;
    const bb = besideEnemy(b) ? 0 : 1;
    if (ba !== bb) return ba - bb; // invasion staging grounds first
    return ta.ships - tb.ships; // emptiest berth first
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

    // Sea infrastructure queues behind the building chain: victory points first,
    // wharves when there is nothing else to buy. This is also the AI's depredation
    // valve — a portless coastal AI stops the pirate bleed the moment its chain runs dry.
    const port = aiWantsPort(state);
    if (port) return { type: 'BUILD_PORT', player: 'ai', tileKey: port };

    // Raise troops, then invade — both before trading, since war beats haggling.
    // The navy gets its own slot ahead of the land recruit: the ship cap (a flat
    // four, mirroring the army's flat six) is the stricter of the two growth caps,
    // so when both are wanted the AI funds the fleet first and the land reserve
    // takes what is left — the same squeeze the human feels, expressed as a
    // priority instead of a budget fight.
    if (aiWantsShip(state)) return { type: 'RECRUIT', player: 'ai', ship: true };
    if (aiWantsRecruit(state)) return { type: 'RECRUIT', player: 'ai' };
    const invade = aiInvasionTarget(state);
    if (invade) return { type: 'INVADE', player: 'ai', tileKey: invade, seed: 0 };
    const naval = aiNavalInvasionTarget(state);
    if (naval) return { type: 'NAVAL_INVADE', player: 'ai', tileKey: naval, seed: 0 };

    // Overwhelm an entrenched target, or forward-deploy when war stalls.
    const raze = aiWantsOnslaught(state);
    if (raze) return { type: 'ONSLAUGHT', player: 'ai', tileKey: raze };
    const razePort = aiWantsPortRaze(state);
    if (razePort) return { type: 'ONSLAUGHT', player: 'ai', tileKey: razePort };
    const dep = aiWantsDeploy(state);
    if (dep) return { type: 'DEPLOY', player: 'ai', tileKey: dep };
    const shipDep = aiWantsShipDeploy(state);
    if (shipDep) return { type: 'DEPLOY', player: 'ai', tileKey: shipDep, ship: true };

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
  // Grudge pricing: the AI demands an escalating premium from a player it holds a
  // grudge against. Each point of grudge raises the bar by one unit of desired
  // value — at grudge 0 the plain gained > paid rule stands; at grudge 2 the human
  // must overpay by 2 before the AI accepts.
  const premium = state.grudge;
  if (gained > paid + premium) {
    return { verdict: 'accept', reason: 'the deal advances the AI’s plans' };
  }

  // A wash or a loss for the AI: refuse — and possibly counter with a deal of its own.
  const counter = aiTradeProposal(state);
  if (counter) {
    return {
      verdict: 'counter',
      counter,
      reason:
        premium > 0
          ? `it remembers your grudges — it would rather trade ${fmtSide(counter.give)} for ${fmtSide(counter.receive)}`
          : `it would rather trade ${fmtSide(counter.give)} for ${fmtSide(counter.receive)}`,
    };
  }
  return {
    verdict: 'reject',
    reason: premium > 0 ? 'it holds a grudge and sees no gain in the deal' : 'it sees no gain in the deal',
  };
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
