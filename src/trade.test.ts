import { describe, expect, it } from 'vitest';
import { reduce } from './game';
import { fullSetup } from './testutil';
import { aiDecide, aiDesire, aiTradeProposal, evaluateAiTrade, possibleGoals } from './ai';
import { canPay, executeOffer, fmtSide, offerCount, sanitizeSide } from './trade';
import type { GameState, PlayerId, Resource, TradeOffer } from './types';
import { coordKey } from './types';

const withRes = (s: GameState, pid: PlayerId, res: Partial<Record<Resource, number>>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], resources: { ...s.players[pid].resources, ...res } } },
});

const zeroedAi = (s: GameState): GameState =>
  withRes(s, 'ai', { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 });

const aiTurn = (s: GameState): GameState =>
  s.currentPlayer === 'ai' ? s : reduce(s, { type: 'ADVANCE_TURN', seed: 1 });

const offer = (give: TradeOffer['give'], receive: TradeOffer['receive']): TradeOffer => ({ from: 'human', give, receive });

describe('trade helpers', () => {
  it('counts, checks, sanitizes, and formats offer sides', () => {
    expect(offerCount({ wood: 2, grain: 1 })).toBe(3);
    expect(offerCount({})).toBe(0);
    expect(canPay({ id: 'human', name: 'You', resources: { wood: 2, stone: 1, grain: 1, ore: 0, livestock: 0 }, hand: [], units: 0, ships: 0, recruitedThisTurn: 0 }, { wood: 2 })).toBe(true);
    expect(canPay({ id: 'human', name: 'You', resources: { wood: 2, stone: 1, grain: 1, ore: 0, livestock: 0 }, hand: [], units: 0, ships: 0, recruitedThisTurn: 0 }, { wood: 3 })).toBe(false);
    expect(sanitizeSide({ wood: -1, stone: 0, grain: 1.7, ore: NaN, livestock: 2 })).toEqual({ grain: 1, livestock: 2 });
    expect(fmtSide({ wood: 2, grain: 1 })).toBe('2 wood + 1 grain');
    expect(fmtSide({})).toBe('nothing');
  });

  it('executeOffer moves both sides between the players', () => {
    const s = fullSetup();
    const next = executeOffer(s, { from: 'human', give: { wood: 1 }, receive: { stone: 1 } });
    expect(next.players.human.resources.wood).toBe(s.players.human.resources.wood - 1);
    expect(next.players.human.resources.stone).toBe(s.players.human.resources.stone + 1);
    expect(next.players.ai.resources.wood).toBe(s.players.ai.resources.wood + 1);
    expect(next.players.ai.resources.stone).toBe(s.players.ai.resources.stone - 1);
  });
});

describe('aiDesire & possibleGoals', () => {
  it('lists the goals an AI could structurally pursue', () => {
    const s = fullSetup();
    expect(possibleGoals(s, 'ai').sort()).toEqual(['farm', 'manor']);
    expect(possibleGoals(s, 'human').sort()).toEqual(['farm', 'manor']);
  });

  it('gains the castle goal once the AI owns a manor', () => {
    let s = withRes(fullSetup(), 'ai', { stone: 3, ore: 2, grain: 2 });
    const farm = s.board.find((t) => t.building?.owner === 'ai')!;
    s = reduce(s, { type: 'UPGRADE', player: 'ai', tileKey: coordKey(farm.coord), to: 'manor' });
    expect(possibleGoals(s, 'ai').sort()).toEqual(['castle', 'farm', 'manor']);
  });

  it('weights desire by goal value: a stocked resource is surplus (desire 0)', () => {
    // Starter bundle: wood 2 covers the farm, grain 1 covers the farm but not the manor.
    const desire = aiDesire(fullSetup());
    expect(desire.wood).toBe(0); // farm needs 2, AI holds 2 → surplus
    expect(desire.grain).toBe(2); // manor needs 2, AI holds 1 → short (weight 2)
    expect(desire.stone).toBe(2); // manor needs 3, AI holds 1 → short
    expect(desire.ore).toBe(2); // manor needs 2, AI holds 0 → short
    expect(desire.livestock).toBe(0); // no castle goal yet → nothing wants it
  });

  it('a broke AI desires everything its goals ask for', () => {
    const desire = aiDesire(zeroedAi(fullSetup()));
    expect(desire).toEqual({ wood: 1, stone: 2, grain: 3, ore: 2, livestock: 0 });
    // wood: farm(1). grain: farm(1)+manor(2). stone/ore: manor(2). livestock: no castle goal.
  });
});

describe('evaluateAiTrade', () => {
  it('accepts a trade that fills a goal slot it is short on', () => {
    // AI holds wood 2 (surplus for the farm), stone 1 (short for the manor).
    // Offering stone → wood is pure gain for the AI: gained desire(stone)=2 > paid desire(wood)=0.
    const s = fullSetup();
    expect(evaluateAiTrade(s, offer({ stone: 1 }, { wood: 1 })).verdict).toBe('accept');
  });

  it('refuses to hand over a shortage for a surplus', () => {
    // AI wants stone (desire 2) and would give up wood (desire 0): stone for wood is a loss.
    const s = fullSetup();
    const v = evaluateAiTrade(s, offer({ wood: 3 }, { stone: 1 }));
    expect(v.verdict).not.toBe('accept');
  });

  it('refuses an offer it cannot pay', () => {
    const s = zeroedAi(fullSetup());
    const v = evaluateAiTrade(s, offer({ wood: 1 }, { ore: 5 }));
    expect(v.verdict).toBe('reject');
    expect(v.reason).toMatch(/has not got/);
  });
});

describe('aiTradeProposal', () => {
  it('dangles its biggest surplus for its most-wanted shortage', () => {
    // Starter AI: wood 2 is surplus (farm covered), grain/stone/ore are wanted.
    // The human holds stone and grain; grain has the highest desire tie-break… both are 2, RESOURCES order picks stone.
    const proposal = aiTradeProposal(fullSetup());
    expect(proposal).toEqual({ from: 'ai', give: { wood: 1 }, receive: { stone: 1 } });
  });

  it('stays silent once it has offered this turn, or when it holds no surplus', () => {
    expect(aiTradeProposal({ ...fullSetup(), aiOfferedTrade: true })).toBeNull();
    expect(aiTradeProposal(zeroedAi(fullSetup()))).toBeNull(); // nothing above cost → no surplus
  });
});

describe('BANK_TRADE', () => {
  it('swaps exactly 3 resources for 1 of choice, on your turn', () => {
    const s = fullSetup(); // human: wood 2, stone 1, grain 1
    const s2 = reduce(s, { type: 'BANK_TRADE', player: 'human', give: { wood: 2, stone: 1 }, receive: 'ore' });
    expect(s2.players.human.resources).toMatchObject({ wood: 0, stone: 0, ore: 1 });
    expect(s2.message).toMatch(/market/i);
  });

  it('rejects wrong totals, unaffordable give, and off-turn trades', () => {
    const s = fullSetup();
    expect(reduce(s, { type: 'BANK_TRADE', player: 'human', give: { wood: 2 }, receive: 'ore' })).toBe(s); // 2 ≠ 3
    expect(reduce(s, { type: 'BANK_TRADE', player: 'human', give: { wood: 3 }, receive: 'ore' })).toBe(s); // only holds 2
    const t = aiTurn(s);
    expect(reduce(t, { type: 'BANK_TRADE', player: 'human', give: { wood: 2, stone: 1 }, receive: 'ore' })).toBe(t);
    const setup = { ...fullSetup(), phase: 'setup' as const };
    expect(reduce(setup, { type: 'BANK_TRADE', player: 'human', give: { wood: 2, stone: 1 }, receive: 'ore' })).toBe(setup);
  });
});

describe('PROPOSE_TRADE (human → AI)', () => {
  it('executes an accepted trade immediately', () => {
    const s = fullSetup();
    const s2 = reduce(s, { type: 'PROPOSE_TRADE', player: 'human', offer: offer({ stone: 1 }, { wood: 1 }) });
    expect(s2.players.human.resources).toMatchObject({ stone: 0, wood: 3 });
    expect(s2.players.ai.resources).toMatchObject({ stone: 2, wood: 1 });
    expect(s2.message).toMatch(/Trade struck/i);
    expect(s2.log.at(-1)?.action).toMatch(/traded with the AI/);
  });

  it('refuses a losing offer without moving resources', () => {
    const s = zeroedAi(fullSetup()); // broke AI: no surplus → no counter either
    const s2 = reduce(s, { type: 'PROPOSE_TRADE', player: 'human', offer: offer({ wood: 1 }, { grain: 1 }) });
    expect(s2.players).toBe(s.players);
    expect(s2.message).toMatch(/refuses/i);
  });

  it('ignores proposals off-turn', () => {
    const s = aiTurn(fullSetup());
    expect(reduce(s, { type: 'PROPOSE_TRADE', player: 'human', offer: offer({ stone: 1 }, { wood: 1 }) })).toBe(s);
  });

  it('turns a refused offer into the AI’s own counter-offer, which the human can accept', () => {
    const s = fullSetup();
    // wood-for-stone is a loss for the AI (it wants stone, wood is surplus) → it counters with its own deal.
    const s2 = reduce(s, { type: 'PROPOSE_TRADE', player: 'human', offer: offer({ wood: 2 }, { stone: 1 }) });
    expect(s2.pendingOffer).toEqual({ from: 'ai', give: { wood: 1 }, receive: { stone: 1 } });
    expect(s2.message).toMatch(/counters/i);

    // Accepting the counter moves resources both ways and clears the pending offer.
    const s3 = reduce(s2, { type: 'RESPOND_TRADE', player: 'human', accept: true });
    expect(s3.pendingOffer).toBeNull();
    expect(s3.players.human.resources).toMatchObject({ wood: 3, stone: 0 });
    expect(s3.players.ai.resources).toMatchObject({ wood: 1, stone: 2 });
  });
});

describe('PROPOSE_TRADE (AI → human)', () => {
  it('the AI dangles at most one offer per turn', () => {
    const s = aiTurn(fullSetup());
    const aiOffer: TradeOffer = { from: 'ai', give: { wood: 1 }, receive: { stone: 1 } };
    const s2 = reduce(s, { type: 'PROPOSE_TRADE', player: 'ai', offer: aiOffer });
    expect(s2.pendingOffer).toEqual(aiOffer);
    expect(s2.aiOfferedTrade).toBe(true);
    expect(reduce(s2, { type: 'PROPOSE_TRADE', player: 'ai', offer: aiOffer })).toBe(s2);
  });

  it('aiDecide proposes a trade when the AI sits on a surplus it cannot use', () => {
    // Wood 5 is surplus (farm only asks 2); grain is wanted and the human holds some.
    const s = withRes(aiTurn(fullSetup()), 'ai', { wood: 5, stone: 0, grain: 0, ore: 0, livestock: 0 });
    const a = aiDecide(s);
    expect(a?.type).toBe('PROPOSE_TRADE');
    if (a?.type !== 'PROPOSE_TRADE') return;
    expect(a.offer.from).toBe('ai');
    expect(a.offer.give).toEqual({ wood: 1 });
    expect(a.offer.receive).toEqual({ grain: 1 }); // grain has the highest desire (farm+manor)
  });

  it('ADVANCE_TURN lets the AI offer again next turn', () => {
    const s = { ...fullSetup(), aiOfferedTrade: true };
    expect(reduce(s, { type: 'ADVANCE_TURN', seed: 1 }).aiOfferedTrade).toBe(false);
  });
});

describe('RESPOND_TRADE', () => {
  const pending = (s: GameState): GameState => ({
    ...s,
    pendingOffer: { from: 'ai', give: { wood: 1 }, receive: { stone: 1 } },
  });

  it('accepting moves resources and clears the offer', () => {
    const s = pending(fullSetup());
    const s2 = reduce(s, { type: 'RESPOND_TRADE', player: 'human', accept: true });
    expect(s2.pendingOffer).toBeNull();
    expect(s2.players.human.resources).toMatchObject({ wood: 3, stone: 0 });
    expect(s2.players.ai.resources).toMatchObject({ wood: 1, stone: 2 });
  });

  it('declining clears the offer without moving resources', () => {
    const s = pending(fullSetup());
    const s2 = reduce(s, { type: 'RESPOND_TRADE', player: 'human', accept: false });
    expect(s2.pendingOffer).toBeNull();
    expect(s2.players).toBe(s.players);
  });

  it('is ignored off-turn and when nothing is pending', () => {
    const s = pending(aiTurn(fullSetup()));
    expect(reduce(s, { type: 'RESPOND_TRADE', player: 'human', accept: true })).toBe(s);
    const fresh = fullSetup();
    expect(reduce(fresh, { type: 'RESPOND_TRADE', player: 'human', accept: true })).toBe(fresh);
  });

  it('reneges when the AI’s stockpile changed before the human could accept', () => {
    const s = pending(fullSetup());
    const stole = withRes(s, 'ai', { wood: 0 }); // e.g. a 7-roll cleaned the AI out
    const s2 = reduce(stole, { type: 'RESPOND_TRADE', player: 'human', accept: true });
    expect(s2.pendingOffer).toBeNull();
    expect(s2.message).toMatch(/reneges/i);
    expect(s2.players).toBe(stole.players);
  });
});
