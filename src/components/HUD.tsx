import { useState } from 'react';
import type { BoardVariant, BuildingType, GameState, PlayerState, Resource, SeaMode } from '../types';
import { SEA_MODES, VARIANTS } from '../board';
import { BANK_RATE, BUILDING_COSTS, ORDERS_PER_TURN, RESOURCE_ART, VICTORY_POINTS } from '../types';
import { PRODUCTION, isDepredated, victoryPoints } from '../rules';
import { Avatar } from './Avatar';
import { Dice } from './Dice';

const RESOURCES: Resource[] = ['wood', 'grain', 'stone', 'ore', 'livestock'];

function PlayerPanel({ state, player }: { state: GameState; player: PlayerState }) {
  const active = state.currentPlayer === player.id && state.phase !== 'ended';
  const vp = victoryPoints(state.board, player.id);
  return (
    <div className={`hud__player hud__player--${player.id}${active ? ' hud__player--active' : ''}`}>
      <div className="hud__name">
        <Avatar player={player.id} /> {player.name}
      </div>
      <div className="hud__resources">
        {RESOURCES.map((r) => (
          <span key={r} className="hud__res" title={r}>
            <img src={RESOURCE_ART[r]} alt={r} />
            <b>{player.resources[r]}</b>
          </span>
        ))}
      </div>
      <div className="hud__stats">
        <span className="hud__stat" title="cards in hand">
          <img src={`${import.meta.env.BASE_URL}assets/cards/back.png`} alt="hand" />
          <b>{player.hand.length}</b>
        </span>
        <span className="hud__stat" title="reserve pool — recruited, not yet deployed">
          ⚔<b>{player.units}</b>
        </span>
        <span className="hud__stat" title="units deployed on your tiles (+1 garrison each)">
          🛡<b>{state.board.reduce((n, t) => n + (t.building?.owner === player.id ? t.deployed : 0), 0)}</b>
        </span>
        <span className="hud__stat" title="navy reserve — commissioned, not yet staged at your ports">
          ⚓<b>{player.ships}</b>
        </span>
        {isDepredated(state, player.id) && (
          <span
            className="hud__stat hud__stat--pirate"
            title="You hold coastal land but no port: the pirates roam your lanes and take 1 resource on every 7. Build a port to end the raids."
          >
            ☠
          </span>
        )}
        {player.id === 'ai' && state.grudge > 0 && (
          <span
            className="hud__stat hud__stat--grudge"
            title={`The AI holds a grudge against you (${state.grudge}): it demands a ${state.grudge}-unit premium on trades with you and targets your tiles more eagerly. Slights: failed invades against it, refused trades, the bandit on its buildings.`}
          >
            💢<b>{state.grudge}</b>
          </span>
        )}
        <span className="hud__stat hud__vp" title="victory points (need 10)">
          ★<b>{vp}</b>
        </span>
      </div>
    </div>
  );
}

interface HUDProps {
  state: GameState;
  rolling: boolean;
  onNewGame: (variant: BoardVariant, seaMode: SeaMode) => void;
  onRoll: () => void;
  onEndTurn: () => void;
}

export function HUD({ state, rolling, onNewGame, onRoll, onEndTurn }: HUDProps) {
  const phaseLabel =
    state.phase === 'setup'
      ? 'Setup'
      : state.phase === 'ended'
        ? state.winner === 'human'
          ? 'You win!'
          : 'AI wins'
        : state.turnPhase;
  const inPlay = state.phase === 'playing';
  const myTurn = inPlay && state.currentPlayer === 'human';
  const canRoll = myTurn && state.dice.individual === null && !rolling;
  const canEnd = myTurn && state.dice.individual !== null && state.robberPending === null && state.piratePending === null;
  return (
    <header className="hud">
      <PlayerPanel state={state} player={state.players.human} />
      <div className="hud__center">
        <h1 className="hud__title">Settlers of the Realm</h1>
        <div className="hud__turn">
          Turn {state.turnCount} · {phaseLabel}
        </div>
        {inPlay && (
          <div
            className={`hud__orders${state.ordersLeft.human === 0 ? ' hud__orders--spent' : ''}`}
            title={`${ORDERS_PER_TURN} orders per turn — build, upgrade, build a port, play a card, recruit, deploy, invade, raze, and trade each cost one. Rolling and ending your turn are free.`}
          >
            <span className="hud__orders-pips">
              {'●'.repeat(state.ordersLeft.human)}
              {'○'.repeat(Math.max(0, ORDERS_PER_TURN - state.ordersLeft.human))}
            </span>{' '}
            {state.ordersLeft.human} order{state.ordersLeft.human === 1 ? '' : 's'} left
          </div>
        )}
        <div className="hud__message">{state.message}</div>
        {inPlay && (
          <div className="hud__actions">
            <Dice faces={state.dice.individual} rolling={rolling} />
            <button type="button" className="hud__btn hud__btn--roll" disabled={!canRoll} onClick={onRoll}>
              {rolling ? 'Rolling…' : 'Roll'}
            </button>
            <button type="button" className="hud__btn" disabled={!canEnd} onClick={onEndTurn}>
              End turn
            </button>
          </div>
        )}
        <HUDMenu state={state} onNewGame={onNewGame} />
      </div>
      <PlayerPanel state={state} player={state.players.ai} />
    </header>
  );
}

const costText = (b: BuildingType) =>
  (Object.entries(BUILDING_COSTS[b]) as [Resource, number][])
    .map(([r, n]) => `${n} ${r}`)
    .join(' + ');

function HUDMenu({ state, onNewGame }: { state: GameState; onNewGame: (variant: BoardVariant, seaMode: SeaMode) => void }) {
  const [open, setOpen] = useState(false);
  const [howto, setHowto] = useState(false);
  const [log, setLog] = useState(false);
  const [variant, setVariant] = useState<BoardVariant>(state.variant);
  const [seaMode, setSeaMode] = useState<SeaMode>(state.seaMode);
  const recent = [...state.log].slice(-8).reverse();

  return (
    <div className="hud__menu">
      <button
        type="button"
        className={`hud__menu__btn${open ? ' hud__menu__btn--open' : ''}`}
        aria-label="Menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ☰
      </button>
      {open && (
        <div className="hud__menu__panel" role="menu">
          <div className="hud__menu__item hud__menu__variant" role="menuitem">
            <span className="hud__menu__label">Board</span>
            <div className="hud__menu__choices">
              {VARIANTS.map((v) => (
                <button
                  key={v.id}
                  type="button"
                  className={`hud__menu__choice${variant === v.id ? ' hud__menu__choice--on' : ''}`}
                  aria-pressed={variant === v.id}
                  title={v.blurb}
                  onClick={() => setVariant(v.id)}
                >
                  {v.label}
                </button>
              ))}
            </div>
          </div>
          <div className="hud__menu__item hud__menu__variant" role="menuitem">
            <span className="hud__menu__label">Sea</span>
            <div className="hud__menu__choices">
              {SEA_MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`hud__menu__choice${seaMode === m.id ? ' hud__menu__choice--on' : ''}`}
                  aria-pressed={seaMode === m.id}
                  title={m.blurb}
                  onClick={() => setSeaMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <button type="button" className="hud__menu__item" role="menuitem" onClick={() => { setOpen(false); onNewGame(variant, seaMode); }}>
            New game
          </button>
          <button
            type="button"
            className={`hud__menu__item${howto ? ' hud__menu__item--open' : ''}`}
            role="menuitem"
            onClick={() => setHowto((h) => !h)}
          >
            How to play {howto ? '▴' : '▾'}
          </button>
          {howto && (
            <div className="hud__menu__help">
              <p>
                <b>Orders:</b> you get {ORDERS_PER_TURN} per turn. Building, upgrading, building a port, playing any
                card, recruiting units or ships, deploying, invading, razing, and every trade each cost one — so the
                interesting question each turn is what <i>not</i> to do. Rolling, moving the bandit or the pirate after
                a 7, answering an offer, and ending your turn are free. Unspent orders do not carry over.
              </p>
              <p>
                Each turn: roll the dice, then spend your orders. Tiles matching your roll pay their
                owner — farm ×{PRODUCTION.farm}, manor ×{PRODUCTION.manor}, castle ×{PRODUCTION.castle}.
              </p>
              <p>
                <b>Boards:</b> pick a shape before starting. Classic is the 19-tile flower. Large runs 37.
                The Corridor is 15 — two rooms joined by a single-file passage, where the isthmus is the
                only way across and whoever holds it decides when the war happens.
              </p>
              <p>
                Roll 7: you steal 1 of their resources, then move the bandit onto one of the opponent&apos;s
                tiles — it blocks that tile until it moves again. The same 7 also sets the <b>pirate</b> loose:
                place it on any sea hex. While you own coastal land but no port, a pirate beside your coast
                plunders 1 resource from you on every 7 — build a port and the raids stop.
              </p>
              <p>
                Buildings must touch your existing ones. Farm: {costText('farm')}. Manor (+1★):{' '}
                {costText('manor')}. Castle (+2★): {costText('castle')}.
              </p>
              <p>
                <b>Army:</b> recruit a unit for 1 ore + 1 wood (at most one per building you own, per turn) — recruits
                join your reserve pool. Deploy teleports a reserve unit onto one of your buildings (max 2 per tile):
                each deployed unit adds +1 to that tile&apos;s garrison and stages it for war. Invade spends one staged
                unit from a tile touching the target: a 1d6 roll must <b>strictly beat</b> its garrison — farm 1,
                manor 2, castle 3, +1 while the bandit sits there — and tying it repels the attacker. Win and the building is yours, its stationed units wiped
                out; lose and the unit falls. An Onslaught spends three staged units to raze an adjacent enemy building
                outright — no roll, no mercy.
              </p>
              <p>
                <b>Navy:</b> build a <b>Port</b> on any coastal tile (1 wood + 1 stone) — no wharf, no fleet:
                ships are commissioned (1 wood + 1 ore, a unit&apos;s price) only if you own a port, and staged
                there (max 2 per port) they both guard the wharf and power a <b>Naval</b>-invade of an adjacent
                enemy port: the same 1d6 must <b>strictly beat</b> its garrison — the ships staged there — or the
                ship falls; win and the port, and its whole navy, are yours. Onslaught also razes ports: three
                staged strengths (units + ships combined) destroy a wharf outright. A player with no ports cannot
                take to the sea at all — the lose-the-sea rule, the naval mirror of the wipe-out loss.
              </p>
              <p>
                <b>Trade:</b> the Market swaps any {BANK_RATE} resources for 1 of your choice. You can also negotiate with
                the AI — it weighs your offer against its building plans, sells what it sits on in surplus, guards
                what it is short on, and sometimes counter-offers. Its own offers leak its plans: whatever it dangles
                is what it does not need.
              </p>
              <p>
                First to {VICTORY_POINTS}★ (manor +1, castle +2) wins the realm — or take it the other way: hold no
                buildings and you are wiped out, and the match ends where your last settlement fell. Defend, or lose.
              </p>
            </div>
          )}
          <button
            type="button"
            className={`hud__menu__item${log ? ' hud__menu__item--open' : ''}`}
            role="menuitem"
            onClick={() => setLog((l) => !l)}
          >
            Game log {log ? '▴' : '▾'}
          </button>
          {log && (
            <div className="hud__menu__help">
              {recent.length === 0 ? (
                <p className="hud__menu__muted">Nothing yet.</p>
              ) : (
                recent.map((e, i) => (
                  <p key={i} className="hud__menu__logline">
                    <b>T{e.turn}</b> {e.player === 'human' ? 'You' : e.player === 'ai' ? 'AI' : '·'} {e.action}
                  </p>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
