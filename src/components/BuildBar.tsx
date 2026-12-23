import type { BuildingType, GameState, Resource, WarMode } from '../types';
import { BUILDING_COSTS, BUILDING_POINTS, RECRUIT_COST, RESOURCE_ART } from '../types';
import { buildTargets, fortifyTargets, invadeTargets, PRODUCTION } from '../rules';
import { canPay } from '../trade';

const BUILD_INFO: Record<BuildingType, { hint: string }> = {
  farm: { hint: 'new settlement' },
  manor: { hint: 'upgrade one of your farms' },
  castle: { hint: 'upgrade one of your manors' },
};

const ORDER: BuildingType[] = ['farm', 'manor', 'castle'];

interface BuildBarProps {
  state: GameState;
  mode: BuildingType | null;
  onMode: (mode: BuildingType | null) => void;
  onRecruit: () => void;
  warMode: WarMode | null;
  onWarMode: (mode: WarMode | null) => void;
}

/**
 * Build/upgrade controls shown while the game is in play.
 * Selecting a building highlights the legal tiles on the board; tapping one commits the action.
 * Buttons are disabled unless it's your turn and at least one legal target exists (which also
 * implies you can afford the cost, since buildTargets checks canAfford).
 */
export function BuildBar({ state, mode, onMode, onRecruit, warMode, onWarMode }: BuildBarProps) {
  const myTurn = state.phase === 'playing' && state.currentPlayer === 'human';
  const p = state.players.human;
  const owned = state.board.filter((t) => t.building?.owner === 'human').length;
  const canRecruit = myTurn && canPay(p, RECRUIT_COST) && p.recruitedThisTurn < owned;
  const canInvade = myTurn && p.units > 0 && invadeTargets(state, 'human').length > 0;
  const canFortify = myTurn && p.units > 0 && fortifyTargets(state, 'human').length > 0;
  const canRaze = myTurn && p.units >= 3 && invadeTargets(state, 'human').length > 0;
  return (
    <div className="buildbar">
      {ORDER.map((b) => {
        const targets = buildTargets(state, 'human', b);
        const enabled = myTurn && targets.length > 0;
        const active = mode === b;
        return (
          <button
            key={b}
            type="button"
            className={`buildbar__btn${active ? ' buildbar__btn--active' : ''}`}
            disabled={!enabled}
            title={enabled ? `${BUILD_INFO[b].hint} — tap a glowing tile` : 'no legal targets right now'}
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
      <button
        type="button"
        className="buildbar__btn"
        disabled={!canRecruit}
        title={canRecruit ? 'Raise a unit for the invasion' : 'no recruitment right now'}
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
        className={`buildbar__btn${warMode === 'invade' ? ' buildbar__btn--active' : ''}`}
        disabled={!canInvade}
        title={canInvade ? 'Tap a glowing enemy tile to commit a unit' : 'no invasion targets right now'}
        onClick={() => onWarMode(warMode === 'invade' ? null : 'invade')}
      >
        <span className="buildbar__name">
          Invade <span className="buildbar__prod">⚔{p.units}</span>
        </span>
        <span className="buildbar__cost">garrison: farm 1 · manor 2 · castle 3</span>
      </button>
      <button
        type="button"
        className={`buildbar__btn${warMode === 'fortify' ? ' buildbar__btn--active' : ''}`}
        disabled={!canFortify}
        title={canFortify ? 'Tap one of your glowing buildings: 1 unit → +1 garrison (max +2)' : 'no buildings to fortify right now'}
        onClick={() => onWarMode(warMode === 'fortify' ? null : 'fortify')}
      >
        <span className="buildbar__name">
          Fortify <span className="buildbar__prod">⚔{p.units}</span>
        </span>
        <span className="buildbar__cost">1 unit → +1 garrison</span>
      </button>
      <button
        type="button"
        className={`buildbar__btn${warMode === 'onslaught' ? ' buildbar__btn--active' : ''}`}
        disabled={!canRaze}
        title={canRaze ? 'Tap a glowing enemy building to raze it' : 'need 3 units and an adjacent enemy building'}
        onClick={() => onWarMode(warMode === 'onslaught' ? null : 'onslaught')}
      >
        <span className="buildbar__name">
          Raze <span className="buildbar__prod">⚔{p.units}</span>
        </span>
        <span className="buildbar__cost">3 units → destroy a building</span>
      </button>
    </div>
  );
}
