import { describe, expect, it } from 'vitest';
import { createGame, reduce } from './game';
import { fullSetup } from './testutil';
import { aiDecide } from './ai';
import { attackableTargets, buildTargets, deployTargets, robberTargets } from './rules';
import { canPay } from './trade';
import { mulberry32 } from './rng';
import { neighbors } from './board';
import { ORDERS_PER_TURN, coordKey } from './types';
import { RECRUIT_COST } from './types';
import type { GameAction, GameState, PlayerId, Resource } from './types';

const RICH: Record<Resource, number> = { wood: 9, stone: 9, grain: 9, ore: 9, livestock: 9 };

const withPlayer = (s: GameState, pid: PlayerId, patch: Partial<GameState['players']['human']>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], ...patch } },
});

/** A state where `pid` can afford anything, on the human's turn. */
const rich = (s: GameState, pid: PlayerId = 'human'): GameState => withPlayer(s, pid, { resources: { ...RICH } });

const orders = (s: GameState, pid: PlayerId): number => s.ordersLeft[pid];

const keyOf = (s: GameState, pid: PlayerId): string => coordKey(s.board.find((t) => t.building?.owner === pid)!.coord);

/** Empty land tiles (not desert, not sea) touching one of `pid`'s buildings — legal ground for a new farm. */
const farmSpots = (s: GameState, pid: PlayerId): string[] =>
  s.board
    .filter(
      (t) =>
        !t.building &&
        t.province !== 'desert' &&
        t.province !== 'sea' &&
        s.board.some(
          (o) => o.building?.owner === pid && neighbors(o.coord).some((n) => n.q === t.coord.q && n.r === t.coord.r),
        ),
    )
    .map((t) => coordKey(t.coord));

describe('the order budget', () => {
  it('opens every turn with a full budget for both players', () => {
    const s = fullSetup();
    expect(orders(s, 'human')).toBe(ORDERS_PER_TURN);
    expect(orders(s, 'ai')).toBe(ORDERS_PER_TURN);
  });

  it('spends exactly one per action, across build, upgrade, deploy, card, and trade', () => {
    let s = rich(fullSetup());
    expect(orders(s, 'human')).toBe(ORDERS_PER_TURN);

    const [spot] = farmSpots(s, 'human');
    s = reduce(s, { type: 'BUILD', player: 'human', tileKey: spot, building: 'farm' });
    expect(orders(s, 'human')).toBe(2);

    s = reduce(s, { type: 'UPGRADE', player: 'human', tileKey: spot, to: 'manor' });
    expect(orders(s, 'human')).toBe(1);

    s = reduce(withPlayer(s, 'human', { units: 1 }), { type: 'DEPLOY', player: 'human', tileKey: spot });
    expect(orders(s, 'human')).toBe(0);

    // The budget is now gone: a card and a market trade are both refused.
    const withCard = withPlayer(s, 'human', { hand: [{ id: 'wood-0', type: 'resource', subtype: 'wood' }] });
    expect(reduce(withCard, { type: 'PLAY_CARD', player: 'human', cardId: 'wood-0', seed: 1 }).players.human.hand).toHaveLength(1);
    const banked = reduce(s, { type: 'BANK_TRADE', player: 'human', give: { wood: 3 }, receive: 'ore' });
    expect(banked.players.human.resources).toEqual(s.players.human.resources);
    expect(orders(banked, 'human')).toBe(0);
  });

  it('caps card play at the budget, where it used to be unlimited', () => {
    const cards = Array.from({ length: 5 }, (_, i) => ({ id: `wood-${i}`, type: 'resource' as const, subtype: 'wood' }));
    let s = withPlayer(rich(fullSetup()), 'human', { hand: cards });
    for (let i = 0; i < ORDERS_PER_TURN; i++) {
      s = reduce(s, { type: 'PLAY_CARD', player: 'human', cardId: cards[i]!.id, seed: 1 });
    }
    expect(s.players.human.hand).toHaveLength(5 - ORDERS_PER_TURN);
    expect(orders(s, 'human')).toBe(0);
    const extra = reduce(s, { type: 'PLAY_CARD', player: 'human', cardId: cards[4]!.id, seed: 1 });
    expect(extra.players.human.hand).toHaveLength(5 - ORDERS_PER_TURN);
    expect(extra.message).toMatch(/no orders left/i);
  });

  it('enforces the budget once spent, and says why', () => {
    const s = rich(fullSetup());
    let drained = s;
    for (let i = 0; i < ORDERS_PER_TURN; i++) {
      // Each build opens new legal ground, so re-read the board every time.
      const [spot] = farmSpots(drained, 'human');
      expect(spot).toBeDefined();
      drained = reduce(drained, { type: 'BUILD', player: 'human', tileKey: spot!, building: 'farm' });
    }
    expect(orders(drained, 'human')).toBe(0);
    expect(farmSpots(drained, 'human').length).toBeGreaterThan(0); // legal ground still exists — the budget is what refuses it
    const before = drained.players.human.resources;
    const refused = reduce(drained, { type: 'BUILD', player: 'human', tileKey: farmSpots(drained, 'human')[0]!, building: 'farm' });
    expect(refused.players.human.resources).toEqual(before);
    expect(refused.message).toMatch(/no orders left/i);
  });

  it('charges for a proposal even when the AI refuses it', () => {
    const s = rich(fullSetup());
    const after = reduce(s, { type: 'PROPOSE_TRADE', player: 'human', offer: { from: 'human', give: { stone: 1 }, receive: { wood: 1 } } });
    expect(orders(after, 'human')).toBe(ORDERS_PER_TURN - 1);
  });

  it('charges the AI the same budget as the human', () => {
    const s = { ...rich(fullSetup(), 'ai'), currentPlayer: 'ai' as const };
    const after = reduce(s, { type: 'RECRUIT', player: 'ai' });
    expect(orders(after, 'ai')).toBe(ORDERS_PER_TURN - 1);
    expect(orders(after, 'human')).toBe(ORDERS_PER_TURN); // untouched
  });

  it('does not charge for actions that were already illegal', () => {
    const s = rich(fullSetup());
    expect(reduce(s, { type: 'BUILD', player: 'human', tileKey: keyOf(s, 'human'), building: 'farm' })).toBe(s);
    expect(orders(s, 'human')).toBe(ORDERS_PER_TURN);
  });

  it('refills the incoming player without carrying unspent orders over', () => {
    let s = rich(fullSetup());
    s = reduce(s, { type: 'BUILD', player: 'human', tileKey: farmSpots(s, 'human')[0]!, building: 'farm' });
    expect(orders(s, 'human')).toBe(ORDERS_PER_TURN - 1);

    s = reduce(s, { type: 'ADVANCE_TURN', seed: 1 }); // the AI plays
    expect(s.currentPlayer).toBe('ai');
    expect(orders(s, 'human')).toBe(ORDERS_PER_TURN - 1); // frozen while the AI acts

    s = reduce(s, { type: 'ADVANCE_TURN', seed: 1 }); // back to the human
    expect(orders(s, 'human')).toBe(ORDERS_PER_TURN); // refilled, not accumulated
  });

  it('leaves rolling, the bandit, and answering an offer free', () => {
    let s = rich(fullSetup());
    expect(orders(reduce(s, { type: 'ROLL_DICE', value: 8, individual: [4, 4], seed: 1 }), 'human')).toBe(ORDERS_PER_TURN);

    const robbed = { ...s, robberPending: 'human' as const };
    const target = robbed.board.find((t) => t.building?.owner === 'ai')!;
    const moved = reduce(robbed, { type: 'MOVE_BANDIT', player: 'human', tileKey: coordKey(target.coord) });
    expect(orders(moved, 'human')).toBe(ORDERS_PER_TURN);

    const offered = {
      ...rich(rich(fullSetup(), 'ai'), 'human'),
      pendingOffer: { from: 'ai' as const, give: { wood: 1 }, receive: { stone: 1 } },
    };
    const answered = reduce(offered, { type: 'RESPOND_TRADE', player: 'human', accept: true });
    expect(orders(answered, 'human')).toBe(ORDERS_PER_TURN);
    expect(answered.players.human.resources.wood).toBe(RICH.wood + 1);
  });

  it('makes the AI stop acting the moment its budget runs out', () => {
    const s = { ...rich(fullSetup(), 'ai'), currentPlayer: 'ai' as const };
    expect(aiDecide(s)?.type).toBe('UPGRADE'); // it can afford a manor and still has orders
    const broke = { ...s, ordersLeft: { ...s.ordersLeft, ai: 0 } };
    expect(aiDecide(broke)?.type).toBe('ROLL_DICE'); // nothing left to spend: roll and pass
  });
});

describe('game progress under the budget', () => {
  // A head-on match between two greedy policies. This guards the mechanic we just added:
  // an order budget that is too tight (or a rule that gates the wrong actions) would show
  // up here as games that never reach a winner.
  const humanPolicy = (s: GameState): GameAction | null => {
    if (s.phase !== 'playing' || s.currentPlayer !== 'human') return null;
    if (s.robberPending === 'human') {
      const keys = robberTargets(s, 'human');
      return keys.length > 0 ? { type: 'MOVE_BANDIT', player: 'human', tileKey: keys[0]! } : null;
    }
    if (s.dice.individual !== null) return { type: 'ADVANCE_TURN', seed: 1 };
    if (s.ordersLeft.human <= 0) return { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 1 };
    const castle = buildTargets(s, 'human', 'castle');
    if (castle.length > 0) return { type: 'UPGRADE', player: 'human', tileKey: castle[0]!, to: 'castle' };
    const manor = buildTargets(s, 'human', 'manor');
    if (manor.length > 0) return { type: 'UPGRADE', player: 'human', tileKey: manor[0]!, to: 'manor' };
    const farm = buildTargets(s, 'human', 'farm');
    if (farm.length > 0) return { type: 'BUILD', player: 'human', tileKey: farm[0]!, building: 'farm' };
    const owned = s.board.filter((t) => t.building?.owner === 'human').length;
    if (canPay(s.players.human, RECRUIT_COST) && s.players.human.recruitedThisTurn < owned) {
      return { type: 'RECRUIT', player: 'human' };
    }
    const inv = attackableTargets(s, 'human', 1);
    if (inv.length > 0) return { type: 'INVADE', player: 'human', tileKey: inv[0]!, seed: 1 };
    if (s.players.human.units > 0 && deployTargets(s, 'human').length > 0) {
      return { type: 'DEPLOY', player: 'human', tileKey: deployTargets(s, 'human')[0]! };
    }
    return { type: 'ROLL_DICE', value: 7, individual: [3, 4], seed: 1 };
  };

  /** Play one game to completion (or to the action cap) with a deterministic dice stream. */
  const play = (seed: number, cap = 3000): GameState => {
    const rng = mulberry32(seed);
    let s = createGame(seed);
    while (s.phase === 'setup') {
      const spot = s.board.find((t) => !t.building && t.province !== 'desert' && t.province !== 'sea')!;
      s = reduce(s, { type: 'PLACE_BUILDING', player: s.currentPlayer, tileKey: coordKey(spot.coord) });
    }
    for (let i = 0; i < cap && s.phase !== 'ended'; i++) {
      const decided = s.currentPlayer === 'human' ? humanPolicy(s) : aiDecide(s);
      if (!decided) break;
      // The policies hand back ROLL_DICE placeholders; roll real dice, as App.tsx does.
      const action =
        decided.type === 'ROLL_DICE'
          ? (() => { const a = 1 + Math.floor(rng() * 6), b = 1 + Math.floor(rng() * 6); return { ...decided, value: a + b, individual: [a, b] as [number, number] }; })()
          : decided;
      const next = reduce(s, action);
      if (next === s) break;
      s = next;
    }
    return s;
  };

  it('lets both sides act every turn — the budget refills rather than draining away', () => {
    let s = createGame(11);
    while (s.phase === 'setup') {
      const spot = s.board.find((t) => !t.building && t.province !== 'desert' && t.province !== 'sea')!;
      s = reduce(s, { type: 'PLACE_BUILDING', player: s.currentPlayer, tileKey: coordKey(spot.coord) });
    }
    const seen = new Set<number>();
    for (let i = 0; i < 40 && s.phase === 'playing'; i++) {
      seen.add(s.ordersLeft.human);
      s = reduce(s, { type: 'ADVANCE_TURN', seed: 1 });
    }
    expect(seen).toEqual(new Set([ORDERS_PER_TURN]));
  });

  it('does not deadlock: nearly every head-on match reaches a winner', () => {
    const GAMES = 60;
    let ended = 0;
    for (let seed = 1; seed <= GAMES; seed++) {
      if (play(seed).phase === 'ended') ended++;
    }
    // Losing your last settlement now ends the match, so the old permanent stall — a wiped
    // player who could neither rebuild nor score — is gone. What remains is rarer and is a
    // board-geometry problem, not an economic one: once every tile touching a player's
    // buildings is occupied they have no legal move left, and if neither side can score the
    // match runs on. That residual is ~1.7% of games; this guards against it growing.
    expect(ended).toBeGreaterThanOrEqual(Math.ceil(GAMES * 0.9));
  });
});
