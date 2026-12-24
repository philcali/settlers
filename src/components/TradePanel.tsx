import { useState } from 'react';
import type { GameState, Resource, TradeOffer } from '../types';
import { BANK_RATE, RESOURCES, RESOURCE_ART } from '../types';
import { canPay, fmtSide, offerCount, type Side } from '../trade';
import { Avatar } from './Avatar';

interface TradePanelProps {
  state: GameState;
  onClose: () => void;
  onBankTrade: (give: Side, receive: Resource) => void;
  onPropose: (offer: TradeOffer) => void;
  onRespond: (accept: boolean) => void;
}

const bump = (side: Side, r: Resource, delta: number): Side => ({
  ...side,
  [r]: Math.max(0, (side[r] ?? 0) + delta),
});

function Chips({
  side,
  onBump,
  canAdd,
}: {
  side: Side;
  onBump: (r: Resource, delta: number) => void;
  canAdd: (r: Resource) => boolean;
}) {
  return (
    <div className="trade__chips">
      {RESOURCES.map((r) => {
        const n = side[r] ?? 0;
        return (
          <span key={r} className={`trade__chip${n > 0 ? ' trade__chip--on' : ''}`} title={r}>
            <img src={RESOURCE_ART[r]} alt={r} />
            <b>{n}</b>
            <button type="button" aria-label={`Add ${r}`} disabled={!canAdd(r)} onClick={() => onBump(r, 1)}>
              +
            </button>
            <button type="button" aria-label={`Remove ${r}`} disabled={n === 0} onClick={() => onBump(r, -1)}>
              −
            </button>
          </span>
        );
      })}
    </div>
  );
}

/**
 * The trading table: a 3:1 market, a negotiable offer to the AI, and whatever offer
 * the AI is currently dangling. Everything is visible; the AI's answers arrive via
 * the status line (state.message) and the pending-offer banner.
 */
export function TradePanel({ state, onClose, onBankTrade, onPropose, onRespond }: TradePanelProps) {
  const [give, setGive] = useState<Side>({});
  const [ask, setAsk] = useState<Side>({});
  const [bankGive, setBankGive] = useState<Side>({});
  const [bankGet, setBankGet] = useState<Resource | null>(null);

  const myTurn = state.phase === 'playing' && state.currentPlayer === 'human';
  const hasOrders = myTurn && state.ordersLeft.human > 0;
  const mine = state.players.human.resources;
  const pending = state.pendingOffer;
  const bankTotal = offerCount(bankGive);
  const bankReady = hasOrders && bankTotal === BANK_RATE && bankGet !== null;
  const proposeReady = hasOrders && offerCount(give) > 0 && canPay(state.players.human, give);

  return (
    <div className="trade" role="dialog" aria-modal="true" aria-label="Trade">
      <div className="trade__card">
        <header className="trade__head">
          <h2>Trade</h2>
          <button type="button" className="trade__close" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </header>
        <p className="trade__status" aria-live="polite">
          {state.message}
        </p>

        {pending && (
          <section className="trade__section trade__section--offer">
            <h3>
              <Avatar player="ai" /> The AI offers
            </h3>
            <p className="trade__offerline">
              You get <b>{fmtSide(pending.give)}</b> — you give <b>{fmtSide(pending.receive)}</b>
            </p>
            <div className="trade__row">
              <button
                type="button"
                className="trade__btn trade__btn--go"
                disabled={!myTurn || !canPay(state.players.human, pending.receive)}
                onClick={() => onRespond(true)}
              >
                Accept
              </button>
              <button type="button" className="trade__btn" disabled={!myTurn} onClick={() => onRespond(false)}>
                Decline
              </button>
            </div>
          </section>
        )}

        <section className="trade__section">
          <h3>Negotiate with the AI</h3>
          <p className="trade__hint">
            The AI weighs your offer against its building plans: it sells surplus and guards shortages. Proposing
            costs an order — even when the AI refuses.
          </p>
          <span className="trade__label">You give</span>
          <Chips side={give} onBump={(r, d) => setGive((s) => bump(s, r, d))} canAdd={(r) => hasOrders && (give[r] ?? 0) < mine[r]} />
          <span className="trade__label">You ask for</span>
          <Chips side={ask} onBump={(r, d) => setAsk((s) => bump(s, r, d))} canAdd={() => hasOrders} />
          <div className="trade__row">
            <button type="button" className="trade__btn trade__btn--go" disabled={!proposeReady} onClick={() => onPropose({ from: 'human', give, receive: ask })}>
              Propose
            </button>
          </div>
        </section>

        <section className="trade__section">
          <h3>
            Market — {BANK_RATE}:1 <span className="trade__count">({bankTotal}/{BANK_RATE})</span>
          </h3>
          <p className="trade__hint">Give any {BANK_RATE} resources, receive one of your choice.</p>
          <Chips
            side={bankGive}
            onBump={(r, d) => setBankGive((s) => bump(s, r, d))}
            canAdd={(r) => hasOrders && bankTotal < BANK_RATE && (bankGive[r] ?? 0) < mine[r]}
          />
          <span className="trade__label">Receive</span>
          <div className="trade__picks">
            {RESOURCES.map((r) => (
              <button
                key={r}
                type="button"
                className={`trade__pick${bankGet === r ? ' trade__pick--on' : ''}`}
                disabled={!myTurn || bankTotal !== BANK_RATE}
                onClick={() => setBankGet((g) => (g === r ? null : r))}
                title={r}
              >
                <img src={RESOURCE_ART[r]} alt={r} />
              </button>
            ))}
          </div>
          <div className="trade__row">
            <button
              type="button"
              className="trade__btn trade__btn--go"
              disabled={!bankReady}
              onClick={() => {
                if (bankGet) {
                  onBankTrade(bankGive, bankGet);
                  setBankGive({});
                  setBankGet(null);
                }
              }}
            >
              Trade
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}
