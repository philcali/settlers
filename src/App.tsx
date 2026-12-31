import { useEffect, useReducer, useState } from 'react';
import { createGame, reduce } from './game';
import { aiDecide } from './ai';
import { attackableTargets, buildTargets, canBuildPort, deployTargets, navalDeployTargets, navalInvadeTargets, pirateTargets, portRazeTargets, robberTargets } from './rules';
import type { BuildingType, Resource, TradeOffer, WarMode } from './types';
import { coordKey } from './types';
import type { Side } from './trade';
import { BuildBar } from './components/BuildBar';
import { Hand } from './components/Hand';
import { HexBoard } from './components/HexBoard';
import { HUD } from './components/HUD';
import { TradePanel } from './components/TradePanel';
import { VictoryOverlay } from './components/VictoryOverlay';

const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

export default function App() {
  const [state, dispatch] = useReducer(reduce, null, () => createGame(randomSeed()));
  const [rolling, setRolling] = useState(false);
  const [flash, setFlash] = useState<string[]>([]);
  const [buildMode, setBuildMode] = useState<BuildingType | null>(null);
  const [tradeOpen, setTradeOpen] = useState(false);
  const [warMode, setWarMode] = useState<WarMode | null>(null);

  // Drop build / war mode and the trade panel when the turn passes or the game restarts
  useEffect(() => {
    setBuildMode(null);
    setWarMode(null);
    setTradeOpen(false);
  }, [state.currentPlayer, state.phase]);

  // AI setup: place its farms after a short beat
  useEffect(() => {
    if (state.phase !== 'setup' || state.currentPlayer !== 'ai') return;
    const timer = setTimeout(() => {
      const empties = state.board.filter((t) => !t.building && t.province !== 'desert' && t.province !== 'sea');
      const tile = empties[Math.floor(Math.random() * empties.length)];
      if (tile) dispatch({ type: 'PLACE_BUILDING', player: 'ai', tileKey: coordKey(tile.coord) });
    }, 900);
    return () => clearTimeout(timer);
  }, [state]);

  // AI turn: one visible, paced action at a time (build/upgrade → card → roll → advance)
  useEffect(() => {
    if (state.phase !== 'playing' || state.currentPlayer !== 'ai') return;
    const decision = aiDecide(state);
    if (!decision) return;
    const delay =
      decision.type === 'ADVANCE_TURN' ? 1600 : decision.type === 'ROLL_DICE' ? 1300 : 1100;
    const timer = setTimeout(() => {
      switch (decision.type) {
        case 'ADVANCE_TURN':
          dispatch({ type: 'ADVANCE_TURN', seed: randomSeed() });
          break;
        case 'PLAY_CARD':
          dispatch({ type: 'PLAY_CARD', player: 'ai', cardId: decision.cardId, seed: randomSeed() });
          break;
        case 'MOVE_BANDIT':
          dispatch({ type: 'MOVE_BANDIT', player: 'ai', tileKey: decision.tileKey });
          break;
        case 'INVADE':
          dispatch({ type: 'INVADE', player: 'ai', tileKey: decision.tileKey, seed: randomSeed() });
          break;
        case 'NAVAL_INVADE':
          dispatch({ type: 'NAVAL_INVADE', player: 'ai', tileKey: decision.tileKey, seed: randomSeed() });
          break;
        case 'ROLL_DICE': {
          const a = 1 + Math.floor(Math.random() * 6);
          const b = 1 + Math.floor(Math.random() * 6);
          dispatch({ type: 'ROLL_DICE', value: a + b, individual: [a, b], seed: randomSeed() });
          break;
        }
        default:
          dispatch(decision); // BUILD / UPGRADE / BUILD_PORT / RECRUIT / ONSLAUGHT / DEPLOY — seedless actions
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [state]);

  // Briefly glow the tiles that produced on the latest roll
  useEffect(() => {
    if (state.dice.individual === null) {
      setFlash([]);
      return;
    }
    const value = state.dice.value!;
    if (value === 7) {
      setFlash([]);
      return;
    }
    setFlash(
      state.board
        .filter((t) => t.numberToken === value && t.building && !t.hasBandit)
        .map((t) => coordKey(t.coord)),
    );
    const timer = setTimeout(() => setFlash([]), 2000);
    return () => clearTimeout(timer);
  }, [state.dice.individual, state.board]);

  const handleRoll = () => {
    if (state.phase !== 'playing' || state.currentPlayer !== 'human' || state.dice.individual !== null || rolling)
      return;
    const a = 1 + Math.floor(Math.random() * 6);
    const b = 1 + Math.floor(Math.random() * 6);
    setRolling(true);
    window.setTimeout(() => {
      dispatch({ type: 'ROLL_DICE', value: a + b, individual: [a, b], seed: randomSeed() });
      setRolling(false);
    }, 800);
  };

  const handlePlayCard = (cardId: string) => {
    if (state.phase !== 'playing' || state.currentPlayer !== 'human') return;
    dispatch({ type: 'PLAY_CARD', player: 'human', cardId, seed: randomSeed() });
  };

  const handleTileClick = (key: string) => {
    if (state.phase === 'setup' && state.currentPlayer === 'human') {
      dispatch({ type: 'PLACE_BUILDING', player: 'human', tileKey: key });
      return;
    }
    if (state.phase === 'playing' && state.piratePending === 'human' && pirateTargets(state).includes(key)) {
      dispatch({ type: 'MOVE_PIRATE', player: 'human', tileKey: key });
      setBuildMode(null);
      return;
    }
    if (state.phase === 'playing' && state.robberPending === 'human') {
      dispatch({ type: 'MOVE_BANDIT', player: 'human', tileKey: key });
      setBuildMode(null);
      return;
    }
    if (warMode && state.phase === 'playing' && state.currentPlayer === 'human') {
      if (warMode === 'invade') dispatch({ type: 'INVADE', player: 'human', tileKey: key, seed: randomSeed() });
      else if (warMode === 'deploy') dispatch({ type: 'DEPLOY', player: 'human', tileKey: key });
      else if (warMode === 'naval-invade') dispatch({ type: 'NAVAL_INVADE', player: 'human', tileKey: key, seed: randomSeed() });
      else if (warMode === 'build-port') dispatch({ type: 'BUILD_PORT', player: 'human', tileKey: key });
      else if (warMode === 'stage-ship') dispatch({ type: 'DEPLOY', player: 'human', tileKey: key, ship: true });
      else dispatch({ type: 'ONSLAUGHT', player: 'human', tileKey: key });
      setWarMode(null);
      return;
    }
    if (buildMode && state.phase === 'playing' && state.currentPlayer === 'human') {
      if (buildMode === 'farm') dispatch({ type: 'BUILD', player: 'human', tileKey: key, building: 'farm' });
      else dispatch({ type: 'UPGRADE', player: 'human', tileKey: key, to: buildMode });
      setBuildMode(null);
    }
  };

  const handleBuildMode = (mode: BuildingType | null) => {
    setBuildMode(mode);
    setWarMode(null);
    dispatch({
      type: 'SET_MESSAGE',
      message: mode
        ? `${mode === 'farm' ? 'Build' : 'Upgrade'} mode — tap a glowing tile to place your ${mode}.`
        : 'Build mode cancelled.',
    });
  };

  const handleRecruit = () => dispatch({ type: 'RECRUIT', player: 'human' });

  const handleCommissionShip = () => dispatch({ type: 'RECRUIT', player: 'human', ship: true });

  const WAR_MESSAGES: Record<WarMode, string> = {
    invade: 'Invade mode — tap a glowing enemy tile to commit a staged unit.',
    deploy: 'Deploy mode — tap one of your glowing buildings: 1 reserve unit → +1 garrison (max 2).',
    'naval-invade': 'Naval invade — tap a glowing enemy port to commit a staged ship (1d6 must strictly beat its garrison).',
    onslaught: 'Onslaught mode — tap a glowing enemy building or port to raze it (3 staged strengths).',
    'build-port': 'Port mode — tap a glowing coastal tile to build a port (1 wood + 1 stone, 1 order).',
    'stage-ship': 'Stage mode — tap one of your glowing ports: 1 reserve ship → +1 naval garrison (max 2 per port).',
  };

  const handleWarMode = (mode: WarMode | null) => {
    setWarMode(mode);
    setBuildMode(null);
    dispatch({
      type: 'SET_MESSAGE',
      message: mode ? WAR_MESSAGES[mode] : 'War mode cancelled.',
    });
  };

  const handleBankTrade = (give: Side, receive: Resource) =>
    dispatch({ type: 'BANK_TRADE', player: 'human', give, receive });

  const handlePropose = (offer: TradeOffer) => dispatch({ type: 'PROPOSE_TRADE', player: 'human', offer });

  const handleRespond = (accept: boolean) => dispatch({ type: 'RESPOND_TRADE', player: 'human', accept });

  const robberActive = state.phase === 'playing' && state.robberPending === 'human';
  const pirateActive = state.phase === 'playing' && state.piratePending === 'human';
  const warActive = warMode !== null && state.phase === 'playing' && state.currentPlayer === 'human';
  // A 7 raises both pieces: glow the bandit's land targets and the pirate's sea tiles together.
  const targets = robberActive || pirateActive
    ? [...(robberActive ? robberTargets(state, 'human') : []), ...(pirateActive ? pirateTargets(state) : [])]
    : warActive && warMode === 'invade'
      ? attackableTargets(state, 'human', 1)
      : warActive && warMode === 'naval-invade'
        ? navalInvadeTargets(state, 'human')
        : warActive && warMode === 'onslaught'
          ? [...new Set([...attackableTargets(state, 'human', 3), ...portRazeTargets(state, 'human')])]
          : warActive && warMode === 'build-port'
            ? state.board.filter((t) => canBuildPort(state, 'human', coordKey(t.coord))).map((t) => coordKey(t.coord))
            : warActive && warMode === 'stage-ship'
              ? navalDeployTargets(state, 'human')
              : warActive && warMode === 'deploy'
                ? deployTargets(state, 'human')
                : buildMode && state.phase === 'playing' && state.currentPlayer === 'human'
                  ? buildTargets(state, 'human', buildMode)
                  : [];

  return (
    <div className="app">
      <HUD
        state={state}
        rolling={rolling}
        onNewGame={(variant, seaMode) => dispatch({ type: 'NEW_GAME', seed: randomSeed(), variant, seaMode })}
        onRoll={handleRoll}
        onEndTurn={() => dispatch({ type: 'ADVANCE_TURN', seed: randomSeed() })}
      />
      <main className="app__board">
        <HexBoard
          tiles={state.board}
          selectable={state.phase === 'setup' && state.currentPlayer === 'human'}
          highlight={flash}
          targets={targets}
          onTileClick={handleTileClick}
        />
      </main>
      {state.phase === 'playing' && (
        <BuildBar
          state={state}
          mode={buildMode}
          onMode={handleBuildMode}
          onRecruit={handleRecruit}
          onCommissionShip={handleCommissionShip}
          warMode={warMode}
          onWarMode={handleWarMode}
          onTrade={() => setTradeOpen(true)}
        />
      )}
      <Hand state={state} onPlayCard={handlePlayCard} />
      {tradeOpen && (
        <TradePanel
          state={state}
          onClose={() => setTradeOpen(false)}
          onBankTrade={handleBankTrade}
          onPropose={handlePropose}
          onRespond={handleRespond}
        />
      )}
      <VictoryOverlay state={state} onPlayAgain={() => dispatch({ type: 'NEW_GAME', seed: randomSeed(), variant: state.variant, seaMode: state.seaMode })} />
    </div>
  );
}
