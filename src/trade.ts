import type { GameState, PlayerId, PlayerState, Resource, TradeOffer } from './types';
import { RESOURCES } from './types';

export type Side = Partial<Record<Resource, number>>;

/** The other side of the table. */
export const otherPlayer = (p: PlayerId): PlayerId => (p === 'human' ? 'ai' : 'human');

/** Total number of resources on one side of an offer. */
export function offerCount(side: Side): number {
  return RESOURCES.reduce((n, r) => n + (side[r] ?? 0), 0);
}

/** Can `player` hand over every resource on the given side? */
export function canPay(player: PlayerState, side: Side): boolean {
  return RESOURCES.every((r) => player.resources[r] >= (side[r] ?? 0));
}

/** Drop zero/negative/NaN entries so a malformed offer can never mint resources. */
export function sanitizeSide(side: Side): Side {
  const out: Side = {};
  for (const r of RESOURCES) {
    const n = side[r] ?? 0;
    if (Number.isFinite(n) && n > 0) out[r] = Math.floor(n);
  }
  return out;
}

/** "2 wood + 1 grain" — a human-readable offer side ('nothing' when empty). */
export function fmtSide(side: Side): string {
  const parts = RESOURCES.filter((r) => (side[r] ?? 0) > 0).map((r) => `${side[r]} ${r}`);
  return parts.length > 0 ? parts.join(' + ') : 'nothing';
}

/**
 * Carry out an offer: the proposer hands over `give` and receives `receive`.
 * Both sides must already be validated as affordable (the reducer in game.ts does that).
 */
export function executeOffer(state: GameState, offer: TradeOffer): GameState {
  const to = otherPlayer(offer.from);
  const shift = (player: PlayerState, pay: Side, gain: Side): PlayerState => {
    const resources = { ...player.resources };
    for (const r of RESOURCES) resources[r] = resources[r] - (pay[r] ?? 0) + (gain[r] ?? 0);
    return { ...player, resources };
  };
  return {
    ...state,
    players: {
      ...state.players,
      [offer.from]: shift(state.players[offer.from], offer.give, offer.receive),
      [to]: shift(state.players[to], offer.receive, offer.give),
    },
  };
}
