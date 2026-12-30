import { useState } from 'react';
import type { BuildingType, GameState, Resource, WarMode } from '../types';
import { BUILDING_COSTS, BUILDING_POINTS, PORT_COST, RECRUIT_COST, SHIP_COST, RESOURCE_ART, coordKey } from '../types';
import { attackableTargets, buildTargets, canBuildPort, deployTargets, navalDeployTargets, navalInvadeTargets, portRazeTargets, PRODUCTION } from '../rules';
import { canPay } from '../trade';

const BUILD_INFO: Record<BuildingType, { hint: string }> = {
  farm: { hint: 'new settlement' },
  manor: { hint: 'upgrade one of your farms' },
  castle: { hint: 'upgrade one of your manors' },
};

const ORDER: BuildingType[] = ['farm', 'manor', 'castle'];

type Tab = 'build' | 'army' | 'sea' | 'trade';

const TABS: { id: Tab; label: string }[] = [
  { id: 'build', label: 'Build' },
  { id: 'army', label: 'Army' },
  { id: 'sea', label: 'Sea' },
  { id: 'trade', label: 'Trade' },
];

interface BuildBarProps {
  state: GameState;
  mode: BuildingType | null;
  onMode: (mode: BuildingType | null) => void;
  onRecruit: () => void;
  onCommissionShip: () => void;
  warMode: WarMode | null;
  onWarMode: (mode: WarMode | null) => void;
  onTrade: () => void;
}

/**
 * Tabbed command bar shown while the game is in play: Build | Army | Sea | Trade.
 * Build: selecting a building highlights the legal tiles on the board; tapping one commits the action.
 * Army: the land war — recruit, deploy, invade, and raze orders. Sea: the sea war —
 * build a port, commission a ship, stage it at a wharf, and naval-invade an enemy port.
 * Trade: opens the market / AI trade panel.
 * Action buttons are disabled unless it's your turn and at least one legal target exists (which also
 * implies you can afford the cost, since buildTargets checks canAfford).
 */
export function BuildBar({ state, mode, onMode, onRecruit, onCommissionShip, warMode, onWarMode, onTrade }: BuildBarProps) {
  const [tab, setTab] = useState<Tab>('build');
  const myTurn = state.phase === 'playing' && state.currentPlayer === 'human';
  // Every button below spends an order; with none left they are all dark.
  const hasOrders = myTurn && state.ordersLeft.human > 0;
  const broke = myTurn && state.ordersLeft.human === 0;
  const p = state.players.human;
  const owned = state.board.filter((t) => t.building?.owner === 'human').length;
  const canRecruit = hasOrders && canPay(p, RECRUIT_COST) && p.recruitedThisTurn < owned;
  const canInvade = hasOrders && attackableTargets(state, 'human', 1).length > 0;
  const canNaval = hasOrders && navalInvadeTargets(state, 'human').length > 0;
  const canDeploy = hasOrders && p.units > 0 && deployTargets(state, 'human').length > 0;
  const canRaze = hasOrders && (attackableTargets(state, 'human', 3).length > 0 || portRazeTargets(state, 'human').length > 0);
  const stagedShips = state.board.reduce((n, t) => n + (t.port === 'human' ? t.ships : 0), 0);
  // Sea tab: a port needs a coastal tile and the purse; a ship needs a wharf of
  // your own (no port, no fleet) and the purse; staging needs reserve ships.
  const canPort = hasOrders && state.board.some((t) => canBuildPort(state, 'human', coordKey(t.coord)));
  const canCommission = hasOrders && canPay(p, SHIP_COST) && state.board.some((t) => t.port === 'human');
  const canStage = hasOrders && navalDeployTargets(state, 'human').length > 0;
  return (
    <div className="buildbar">
      <div className="buildbar__tabs" role="tablist" aria-label="Commands">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`buildbar__tab${tab === t.id ? ' buildbar__tab--active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {t.id === 'trade' && state.pendingOffer && (
              <span className="hud__dot" aria-label="the AI has an offer waiting" />
            )}
          </button>
        ))}
      </div>
      <div className="buildbar__panel" role="tabpanel">
        {tab === 'build' &&
          ORDER.map((b) => {
            const targets = buildTargets(state, 'human', b);
            const enabled = hasOrders && targets.length > 0;
            const active = mode === b;
            return (
              <button
                key={b}
                type="button"
                className={`buildbar__btn${active ? ' buildbar__btn--active' : ''}`}
                disabled={!enabled}
                title={enabled ? `${BUILD_INFO[b].hint} — tap a glowing tile (1 order)` : broke ? 'no orders left this turn' : 'no legal targets right now'}
                onClick={() => onMode(active ? null : b)}
              >
                <span className="buildbar__name">
                  {b.charAt(0).toUpperCase() + b.slice(1)}
                  <span className="buildbar__prod">×{PRODUCTION[b]}</span>
                  {b !== 'farm' && <span className="buildbar__vp">+{BUILDING_POINTS[b]}★</span>}
                </span>
                <span className="buildbar__cost">
                  {(Object.entries(BUILDING_COSTS[b]) as [Resource, number][]).map(([r, n]) => (
                    <span key={r} className="buildbar__res" title={r}>
                      <img src={RESOURCE_ART[r]} alt={r} />
                      {n}
                    </span>
                  ))}
                </span>
              </button>
            );
          })}
        {tab === 'army' && (
          <>
            <button
              type="button"
              className="buildbar__btn"
              disabled={!canRecruit}
              title={canRecruit ? 'Raise a reserve unit (1 order)' : broke ? 'no orders left this turn' : 'no recruitment right now'}
              onClick={onRecruit}
            >
              <span className="buildbar__name">
                Recruit <span className="buildbar__prod">⚔{p.units}</span>
              </span>
              <span className="buildbar__cost">
                {(Object.entries(RECRUIT_COST) as [Resource, number][]).map(([r, n]) => (
                  <span key={r} className="buildbar__res" title={r}>
                    <img src={RESOURCE_ART[r]} alt={r} />
                    {n}
                  </span>
                ))}
              </span>
            </button>
            <button
              type="button"
              className={`buildbar__btn${warMode === 'deploy' ? ' buildbar__btn--active' : ''}`}
              disabled={!canDeploy}
              title={canDeploy ? 'Tap one of your glowing buildings: 1 reserve unit → +1 garrison (max 2 per tile, 1 order)' : broke ? 'no orders left this turn' : 'no reserve units to deploy'}
              onClick={() => onWarMode(warMode === 'deploy' ? null : 'deploy')}
            >
              <span className="buildbar__name">
                Deploy <span className="buildbar__prod">⚔{p.units}</span>
              </span>
              <span className="buildbar__cost">1 reserve unit → +1 garrison</span>
            </button>
            <button
              type="button"
              className={`buildbar__btn${warMode === 'invade' ? ' buildbar__btn--active' : ''}`}
              disabled={!canInvade}
              title={canInvade ? 'Tap a glowing enemy tile to commit a staged unit (1 order)' : broke ? 'no orders left this turn' : 'no staged units beside an enemy building'}
              onClick={() => onWarMode(warMode === 'invade' ? null : 'invade')}
            >
              <span className="buildbar__name">
                Invade <span className="buildbar__prod">⚔{p.units}</span>
              </span>
              <span className="buildbar__cost">1 staged unit → capture</span>
            </button>
            <button
              type="button"
              className={`buildbar__btn${warMode === 'onslaught' ? ' buildbar__btn--active' : ''}`}
              disabled={!canRaze}
              title={canRaze ? 'Tap a glowing enemy building or port to raze it (1 order)' : broke ? 'no orders left this turn' : 'need 3 staged strengths beside an enemy building or port'}
              onClick={() => onWarMode(warMode === 'onslaught' ? null : 'onslaught')}
            >
              <span className="buildbar__name">
                Raze <span className="buildbar__prod">⚔{p.units}</span>
              </span>
              <span className="buildbar__cost">3 staged → destroy a building or port</span>
            </button>
          </>
        )}
        {tab === 'sea' && (
          <>
            <button
              type="button"
              className={`buildbar__btn${warMode === 'build-port' ? ' buildbar__btn--active' : ''}`}
              disabled={!canPort}
              title={canPort ? 'Tap a glowing coastal tile to build a port (1 order)' : broke ? 'no orders left this turn' : 'no legal coastal tile — or not enough wood + stone'}
              onClick={() => onWarMode(warMode === 'build-port' ? null : 'build-port')}
            >
              <span className="buildbar__name">
                Port <span className="buildbar__prod">⚓{state.board.filter((t) => t.port === 'human').length}</span>
              </span>
              <span className="buildbar__cost">
                {(Object.entries(PORT_COST) as [Resource, number][]).map(([r, n]) => (
                  <span key={r} className="buildbar__res" title={r}>
                    <img src={RESOURCE_ART[r]} alt={r} />
                    {n}
                  </span>
                ))}
              </span>
            </button>
            <button
              type="button"
              className="buildbar__btn"
              disabled={!canCommission}
              title={canCommission ? 'Commission a reserve ship (1 order) — a wharf of your own is the prerequisite' : broke ? 'no orders left this turn' : 'no port of your own, or not enough wood + ore'}
              onClick={onCommissionShip}
            >
              <span className="buildbar__name">
                Commission <span className="buildbar__prod">⚓{p.ships}</span>
              </span>
              <span className="buildbar__cost">
                {(Object.entries(SHIP_COST) as [Resource, number][]).map(([r, n]) => (
                  <span key={r} className="buildbar__res" title={r}>
                    <img src={RESOURCE_ART[r]} alt={r} />
                    {n}
                  </span>
                ))}
              </span>
            </button>
            <button
              type="button"
              className={`buildbar__btn${warMode === 'stage-ship' ? ' buildbar__btn--active' : ''}`}
              disabled={!canStage}
              title={canStage ? 'Tap one of your glowing ports: 1 reserve ship → +1 naval garrison (max 2 per port, 1 order)' : broke ? 'no orders left this turn' : 'no reserve ships to stage'}
              onClick={() => onWarMode(warMode === 'stage-ship' ? null : 'stage-ship')}
            >
              <span className="buildbar__name">
                Stage <span className="buildbar__prod">⚓{p.ships}</span>
              </span>
              <span className="buildbar__cost">1 reserve ship → +1 naval garrison</span>
            </button>
            <button
              type="button"
              className={`buildbar__btn${warMode === 'naval-invade' ? ' buildbar__btn--active' : ''}`}
              disabled={!canNaval}
              title={canNaval ? 'Tap a glowing enemy port to commit a staged ship (1 order)' : broke ? 'no orders left this turn' : 'no staged ships beside an enemy port'}
              onClick={() => onWarMode(warMode === 'naval-invade' ? null : 'naval-invade')}
            >
              <span className="buildbar__name">
                Naval <span className="buildbar__prod">⚓{stagedShips}</span>
              </span>
              <span className="buildbar__cost">1 staged ship → take a port</span>
            </button>
          </>
        )}
        {tab === 'trade' && (
          <button
            type="button"
            className={`buildbar__btn${state.pendingOffer ? ' buildbar__btn--notif' : ''}`}
            onClick={onTrade}
            title={state.pendingOffer ? 'The AI has an offer for you' : 'Trade at the market and with the AI'}
          >
            <span className="buildbar__name">
              Trade
              {state.pendingOffer && <span className="hud__dot" aria-label="the AI has an offer waiting" />}
            </span>
          </button>
        )}
      </div>
    </div>
  );
}