import { describe, expect, it } from 'vitest';
import { createGame, reduce } from './game';
import { fullSetup } from './testutil';
import {
  aiDecide,
  aiNavalInvasionTarget,
  aiWantsPort,
  aiWantsPortRaze,
  aiWantsShip,
  aiWantsShipDeploy,
} from './ai';
import {
  attackableTargets,
  buildTargets,
  canBuildPort,
  canTraverseSea,
  deployTargets,
  isDepredated,
  navalInvadeTargets,
  portRazeTargets,
  robberTargets,
} from './rules';
import { canPay } from './trade';
import { ORDERS_PER_TURN, RECRUIT_COST, SHIP_COST, coordKey } from './types';
import type { GameAction, GameState, PlayerId, Province, Resource, Tile } from './types';
import { mulberry32 } from './rng';

const withPlayer = (s: GameState, pid: PlayerId, patch: Partial<GameState['players']['human']>): GameState => ({
  ...s,
  players: { ...s.players, [pid]: { ...s.players[pid], ...patch } },
});

const RICH: Record<Resource, number> = { wood: 9, stone: 9, grain: 9, ore: 9, livestock: 9 };
const ZEROED: Record<Resource, number> = { wood: 0, stone: 0, grain: 0, ore: 0, livestock: 0 };

const zeroed = (s: GameState): GameState => withPlayer(s, 'ai', { resources: { ...ZEROED } });

/** Ensure it is the AI's turn. */
const aiTurn = (s: GameState): GameState =>
  s.currentPlayer === 'ai' ? s : reduce(s, { type: 'ADVANCE_TURN', seed: 1 });

const mk = (q: number, r: number, province: Province): Tile => ({
  coord: { q, r },
  province,
  numberToken: null,
  building: null,
  port: null,
  hasBandit: false,
  hasPirates: false,
  deployed: 0,
  ships: 0,
});

/**
 * A hand-built board for the sea tests: the human's port tile at (0,0) and the
 * AI's at (1,0) touch, ringed by sea and inland fillers — the same five-tile
 * shape the navy and naval tests use.
 */
const synthBoard = (): Tile[] => [
  mk(0, 0, 'forest'), // coastal — touches the sea at (0,-1) and (-1,0)
  mk(0, -1, 'sea'),
  mk(-1, 0, 'sea'),
  mk(1, 0, 'farmland'), // adjacent to (0,0): a staged ship here can invade it
  mk(0, 1, 'pasture'),
];

/** A playing-phase state on the synthetic board, human to move (fullSetup's turn). */
const synth = (): GameState => ({ ...fullSetup(), board: synthBoard() });

/** The tile at `key`, asserted to exist. */
const tileAt = (s: GameState, key: string): Tile => s.board.find((t) => coordKey(t.coord) === key)!;

/** The AI's purse, patched directly. */
const aiRes = (s: GameState, res: Partial<Record<Resource, number>>): GameState =>
  withPlayer(s, 'ai', { resources: { ...s.players.ai.resources, ...res } });

describe('RECRUIT ship', () => {
  it('pays SHIP_COST, adds a reserve ship, and spends one order', () => {
    const s = withPlayer(synth(), 'human', { resources: { ...RICH } });
    const ported = {
      ...s,
      board: s.board.map((t) => (coordKey(t.coord) === '0,0' ? { ...t, port: 'human' as const } : t)),
    };
    const r1 = reduce(ported, { type: 'RECRUIT', player: 'human', ship: true });
    expect(r1).not.toBe(ported);
    expect(r1.players.human.ships).toBe(1);
    expect(r1.players.human.units).toBe(0); // the land reserve is untouched
    expect(r1.players.human.resources.wood).toBe(RICH.wood - (SHIP_COST.wood ?? 0));
    expect(r1.players.human.resources.ore).toBe(RICH.ore - (SHIP_COST.ore ?? 0));
    expect(r1.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
    expect(r1.message).toMatch(/commission a ship/i);
    expect(r1.log.some((e) => e.player === 'human' && e.action === 'commissioned a ship')).toBe(true);
  });

  it('refuses without a port, without the cost, and off turn', () => {
    // The purse covers SHIP_COST but there is no wharf: the port gate refuses.
    const portless = aiTurn(aiRes(synth(), { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 }));
    expect(reduce(portless, { type: 'RECRUIT', player: 'ai', ship: true })).toBe(portless);
    // A wharf exists but the purse does not cover the ship.
    const poor = aiTurn(
      aiRes(
        {
          ...synth(),
          board: synthBoard().map((t) => (coordKey(t.coord) === '0,0' ? { ...t, port: 'ai' as const } : t)),
        },
        ZEROED,
      ),
    );
    expect(reduce(poor, { type: 'RECRUIT', player: 'ai', ship: true })).toBe(poor);
    // Off turn: the AI cannot recruit on the human's turn.
    const s = synth();
    expect(reduce(s, { type: 'RECRUIT', player: 'ai', ship: true })).toBe(s);
  });

  it('refuses when the order budget is spent, and says why', () => {
    const s = {
      ...withPlayer(synth(), 'human', { resources: { ...RICH } }),
      ordersLeft: { human: 0, ai: ORDERS_PER_TURN },
      board: synthBoard().map((t) => (coordKey(t.coord) === '0,0' ? { ...t, port: 'human' as const } : t)),
    };
    const refused = reduce(s, { type: 'RECRUIT', player: 'human', ship: true });
    expect(refused.players.human.ships).toBe(0); // reserve untouched
    expect(refused.message).toMatch(/no orders left/i);
  });
});

describe('AI seafaring policy', () => {
  it('aiWantsPort names a legal coastal tile when the purse allows, and null when it does not', () => {
    const s = aiTurn(aiRes(fullSetup(7, 'classic', 'island'), { wood: 1, stone: 1, grain: 0, ore: 0, livestock: 0 }));
    const key = aiWantsPort(s);
    expect(key).not.toBeNull();
    expect(canBuildPort(s, 'ai', key!)).toBe(true);
    expect(aiWantsPort(zeroed(aiTurn(fullSetup(7, 'classic', 'island'))))).toBeNull(); // can't pay
  });

  it('aiWantsShip follows the recruit calculus: cost, a wharf, and a flat navy cap', () => {
    expect(aiWantsShip(zeroed(aiTurn(fullSetup())))).toBe(false); // can't pay
    const withPort = aiTurn(
      aiRes(
        {
          ...fullSetup(),
          board: fullSetup().board.map((t) => (t.building?.owner === 'ai' ? { ...t, port: 'ai' as const } : t)),
        },
        { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 },
      ),
    );
    expect(aiWantsShip(withPort)).toBe(true); // can pay, owns a wharf, navy empty
    // The cap is a flat four ships: three still commissions, four closes it.
    expect(aiWantsShip(withPlayer(withPort, 'ai', { ships: 3 }))).toBe(true);
    expect(aiWantsShip(withPlayer(withPort, 'ai', { ships: 4 }))).toBe(false);
    // No wharf, no fleet — even with a full purse.
    const portless = aiTurn(aiRes(fullSetup(), { wood: 9, stone: 9, grain: 9, ore: 9, livestock: 9 }));
    expect(aiWantsShip(portless)).toBe(false);
  });

  it('aiNavalInvasionTarget picks the enemy port beside a staged ship, and yields once invaded', () => {
    const s = aiTurn(synth());
    expect(aiNavalInvasionTarget(s)).toBeNull(); // nothing staged anywhere
    const staged = {
      ...s,
      board: s.board.map((t) => {
        const key = coordKey(t.coord);
        if (key === '0,0') return { ...t, port: 'human' as const, ships: 0 };
        if (key === '1,0') return { ...t, port: 'ai' as const, ships: 1 };
        return t;
      }),
    };
    expect(navalInvadeTargets(staged, 'ai')).toEqual(['0,0']);
    expect(aiNavalInvasionTarget(staged)).toBe('0,0');
    expect(aiNavalInvasionTarget({ ...staged, aiInvaded: true })).toBeNull();
  });

  it('aiNavalInvasionTarget prefers the richest navy prize: the highest-garrison port first', () => {
    // The AI's staged port at (1,0) touches two human ports: (0,0) holding 2
    // ships and (1,-1) holding none. Capture takes the defender's garrison, so
    // the AI goes for the richer one.
    const s = aiTurn({
      ...synth(),
      board: [...synthBoard(), mk(1, -1, 'pasture')].map((t) => {
        const key = coordKey(t.coord);
        if (key === '0,0') return { ...t, port: 'human' as const, ships: 2 };
        if (key === '1,0') return { ...t, port: 'ai' as const, ships: 1 };
        if (key === '1,-1') return { ...t, port: 'human' as const, ships: 0 };
        return t;
      }),
    });
    expect(navalInvadeTargets(s, 'ai').sort()).toEqual(['0,0', '1,-1'].sort());
    expect(aiNavalInvasionTarget(s)).toBe('0,0');
  });

  it('aiWantsPortRaze needs three combined staged strengths beside an enemy port', () => {
    // The human's port at (0,0); the AI flanks it with a farm holding `far1`
    // deployed units at (1,0) and one holding `farm2` at (1,-1).
    const mkBoard = (far1: number, farm2: number): GameState => ({
      ...synth(),
      board: synthBoard()
        .concat([mk(1, -1, 'mine')])
        .map((t) => {
          const key = coordKey(t.coord);
          if (key === '0,0') return { ...t, port: 'human' as const };
          if (key === '1,0') return { ...t, building: { type: 'farm' as const, owner: 'ai' as const }, deployed: far1 };
          if (key === '1,-1') return { ...t, building: { type: 'farm' as const, owner: 'ai' as const }, deployed: farm2 };
          return t;
        }),
    });
    expect(aiWantsPortRaze(mkBoard(1, 0))).toBeNull(); // one staged strength
    expect(aiWantsPortRaze(mkBoard(2, 0))).toBeNull(); // two
    expect(aiWantsPortRaze(mkBoard(2, 1))).toBe('0,0'); // three — the wharf falls
    expect(portRazeTargets(mkBoard(2, 1), 'ai')).toEqual(['0,0']);
  });

  it('aiWantsShipDeploy stages reserve ships only while no naval invasion is on the table', () => {
    expect(aiWantsShipDeploy(aiTurn(synth()))).toBeNull(); // no reserve ships
    const staged = aiTurn(
      withPlayer(
        {
          ...synth(),
          board: synthBoard().map((t) => (coordKey(t.coord) === '0,0' ? { ...t, port: 'ai' as const } : t)),
        },
        'ai',
        { ships: 1 },
      ),
    );
    expect(aiWantsShipDeploy(staged)).toBe('0,0'); // the AI's own berth, below the cap
    // With a ship staged beside an enemy port, the invasion fires instead: staging stands down.
    const invadable = {
      ...staged,
      board: staged.board.map((t) => {
        const key = coordKey(t.coord);
        if (key === '0,0') return { ...t, ships: 1 }; // the AI stages a ship at its port
        if (key === '1,0') return { ...t, port: 'human' as const }; // an enemy port beside it
        return t;
      }),
    };
    expect(aiNavalInvasionTarget(invadable)).toBe('1,0');
    expect(aiWantsShipDeploy(invadable)).toBeNull();
  });
});

describe('aiDecide — the sea theater', () => {
  it('builds a port when the building chain is exhausted, ending its depredation', () => {
    // The AI holds coastal farms but no port (depredated), and its purse can no
    // longer afford any building: a farm needs 2 wood, a manor 3 stone — but a
    // port needs only 1 wood + 1 stone. The port is the depredation valve.
    const s = aiTurn(aiRes(fullSetup(7, 'classic', 'island'), { wood: 1, stone: 1, grain: 0, ore: 0, livestock: 0 }));
    expect(isDepredated(s, 'ai')).toBe(true); // coastal holdings, no port
    const a = aiDecide(s);
    expect(a?.type).toBe('BUILD_PORT');
    if (a?.type !== 'BUILD_PORT') return;
    expect(canBuildPort(s, 'ai', a.tileKey)).toBe(true);
    const after = reduce(s, a);
    expect(after.board.some((t) => t.port === 'ai')).toBe(true);
    expect(isDepredated(after, 'ai')).toBe(false); // the raids stop
  });

  it('funds the fleet first when both raises are wanted, and falls back to the land recruit at the cap', () => {
    // The AI can pay for a unit and a ship, owns buildings (the land cap allows
    // a recruit), and holds a wharf: the navy's slot comes first in the priority
    // order, so the ship is commissioned ahead of the land unit.
    const s = aiTurn(
      aiRes(
        {
          ...fullSetup(),
          board: fullSetup().board.map((t) => (t.building?.owner === 'ai' ? { ...t, port: 'ai' as const } : t)),
        },
        { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 },
      ),
    );
    const a = aiDecide(s);
    expect(a?.type).toBe('RECRUIT');
    if (a?.type !== 'RECRUIT') return;
    expect(a.ship).toBe(true); // the fleet's slot wins the race
    const after = reduce(s, a);
    expect(after.players.ai.ships).toBe(1);
    expect(after.ordersLeft.ai).toBe(ORDERS_PER_TURN - 1);
    // The land recruit still fires when the navy is at its cap: the cap is a
    // flat four ships, so a reserve of four closes the ship branch and the land
    // recruit takes the order (with the purse restored — commissioning had
    // emptied it).
    const capped = withPlayer(after, 'ai', { ships: 4, resources: { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 } });
    const land = aiDecide(capped);
    expect(land?.type).toBe('RECRUIT');
    if (land?.type === 'RECRUIT') expect(land.ship).toBeUndefined();
  });

  it('launches a naval invasion when staged ships sit beside an enemy port — at most once per turn', () => {
    const s = aiTurn(
      zeroed({
        ...synth(),
        board: synthBoard().map((t) => {
          const key = coordKey(t.coord);
          if (key === '0,0') return { ...t, port: 'human' as const, ships: 0 };
          if (key === '1,0') return { ...t, port: 'ai' as const, ships: 1 };
          return t;
        }),
      }),
    );
    const a = aiDecide(s);
    expect(a?.type).toBe('NAVAL_INVADE');
    if (a?.type !== 'NAVAL_INVADE') return;
    expect(a.tileKey).toBe('0,0');
    expect(navalInvadeTargets(s, 'ai')).toContain(a.tileKey); // the reducer would accept it
    const after = reduce(s, a);
    expect(after).not.toBe(s); // legal: the state moved
    expect(after.aiInvaded).toBe(true);
    // The human port's garrison was zero, so any roll takes it — and the AI's
    // invasion budget is spent for the turn, exactly like the land invasion.
    expect(tileAt(after, '0,0').port).toBe('ai');
    expect(aiDecide(after)?.type).not.toBe('NAVAL_INVADE');
  });

  it('razes an enemy port with three staged strengths when no naval invasion is available', () => {
    // The human's port at (0,0); the AI flanks it with deployed units only (no
    // ships), so the port raze is on the table and the naval invasion is not.
    const s = aiTurn(
      zeroed({
        ...synth(),
        board: synthBoard()
          .concat([mk(1, -1, 'mine')])
          .map((t) => {
            const key = coordKey(t.coord);
            if (key === '0,0') return { ...t, port: 'human' as const };
            if (key === '1,0') return { ...t, building: { type: 'farm' as const, owner: 'ai' as const }, deployed: 2 };
            if (key === '1,-1') return { ...t, building: { type: 'farm' as const, owner: 'ai' as const }, deployed: 1 };
            return t;
          }),
      }),
    );
    expect(navalInvadeTargets(s, 'ai')).toEqual([]); // the AI stages no ships
    const a = aiDecide(s);
    expect(a?.type).toBe('ONSLAUGHT');
    if (a?.type !== 'ONSLAUGHT') return;
    expect(a.tileKey).toBe('0,0');
    const after = reduce(s, a);
    expect(tileAt(after, '0,0').port).toBeNull(); // the wharf is destroyed
    expect(tileAt(after, '0,0').ships).toBe(0);
    expect(canTraverseSea(after, 'human')).toBe(false); // …and the sea is closed to the human
  });

  it('stages reserve ships at its own port when no naval invasion is on the table', () => {
    const s = aiTurn(
      zeroed(
        withPlayer(
          {
            ...synth(),
            board: synthBoard().map((t) => (coordKey(t.coord) === '0,0' ? { ...t, port: 'ai' as const } : t)),
          },
          'ai',
          { ships: 1 },
        ),
      ),
    );
    const a = aiDecide(s);
    expect(a?.type).toBe('DEPLOY');
    if (a?.type !== 'DEPLOY') return;
    expect(a.ship).toBe(true);
    expect(a.tileKey).toBe('0,0');
    const after = reduce(s, a);
    expect(tileAt(after, '0,0').ships).toBe(1);
    expect(after.players.ai.ships).toBe(0); // the reserve gave one ship up
    expect(after.ordersLeft.ai).toBe(ORDERS_PER_TURN - 1);
  });
});

describe('the sea theater, end to end', () => {
  it('a human can build a port, commission a ship, stage it, and naval-invade — and the AI answers in kind', () => {
    // The human's turn one: port (1 order), commission (1 order), stage (1 order) —
    // the whole 3-order squeeze spent on the navy.
    let s = withPlayer(synth(), 'human', { resources: { wood: 2, stone: 1, grain: 1, ore: 1, livestock: 0 } });
    s = reduce(s, { type: 'BUILD_PORT', player: 'human', tileKey: '0,0' });
    expect(tileAt(s, '0,0').port).toBe('human');
    s = reduce(s, { type: 'RECRUIT', player: 'human', ship: true });
    expect(s.players.human.ships).toBe(1);
    s = reduce(s, { type: 'DEPLOY', player: 'human', tileKey: '0,0', ship: true });
    expect(tileAt(s, '0,0').ships).toBe(1);
    expect(s.ordersLeft.human).toBe(0);
    expect(canTraverseSea(s, 'human')).toBe(true); // the sea is open to the human

    // The AI answers in kind on its turn: with a wharf and the purse, its policy
    // raises a ship of its own — the fleet's slot comes first in its priority
    // order, so the commission beats the land recruit.
    const aiPorted = aiTurn(
      aiRes(
        {
          ...s,
          board: s.board.map((t) => (coordKey(t.coord) === '1,0' ? { ...t, port: 'ai' as const } : t)),
        },
        { wood: 1, stone: 0, grain: 0, ore: 1, livestock: 0 },
      ),
    );
    const a = aiDecide(aiPorted);
    expect(a?.type).toBe('RECRUIT');
    if (a?.type === 'RECRUIT') expect(a.ship).toBe(true);

    // Turn two: the human's staged ship takes the AI's undefended port.
    const humanTurn = reduce(aiPorted, { type: 'ADVANCE_TURN', seed: 1 });
    expect(humanTurn.currentPlayer).toBe('human');
    expect(humanTurn.ordersLeft.human).toBe(ORDERS_PER_TURN);
    const raid = reduce(humanTurn, { type: 'NAVAL_INVADE', player: 'human', tileKey: '1,0', seed: 1 });
    expect(tileAt(raid, '1,0').port).toBe('human'); // the wharf is taken
    expect(raid.ordersLeft.human).toBe(ORDERS_PER_TURN - 1);
  });
});

describe('seeded games: the AI plays the sea legally', () => {
  // A head-on match between the sea-aware AI and a scripted human policy that
  // builds like the orders.test one but also raises a port when it can afford
  // one — so enemy ports exist for the AI to hunt. Every AI decision must be
  // reducer-legal: a legal action always moves the state, an illegal one is
  // refused with the identical object.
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
    const portTile = s.board.find((t) => canBuildPort(s, 'human', coordKey(t.coord)));
    if (portTile) return { type: 'BUILD_PORT', player: 'human', tileKey: coordKey(portTile.coord) };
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

  /** Play one game to completion (or the action cap) with a deterministic dice stream. */
  const play = (seed: number, cap = 3000): { s: GameState; illegal: string[]; sea: Record<string, number> } => {
    const rng = mulberry32(seed);
    let s = createGame(seed, 'classic', 'island'); // the sea theater needs water to play on
    while (s.phase === 'setup') {
      const spot = s.board.find((t) => !t.building && t.province !== 'desert' && t.province !== 'sea')!;
      s = reduce(s, { type: 'PLACE_BUILDING', player: s.currentPlayer, tileKey: coordKey(spot.coord) });
    }
    const illegal: string[] = [];
    const sea: Record<string, number> = {};
    const countSea = (action: GameAction) => {
      if (action.type === 'BUILD_PORT') sea.port = (sea.port ?? 0) + 1;
      if (action.type === 'RECRUIT' && action.ship) sea.ship = (sea.ship ?? 0) + 1;
      if (action.type === 'NAVAL_INVADE') sea.naval = (sea.naval ?? 0) + 1;
      if (action.type === 'ONSLAUGHT') sea.razed = (sea.razed ?? 0) + 1;
      if (action.type === 'DEPLOY' && action.ship) sea.staged = (sea.staged ?? 0) + 1;
    };
    for (let i = 0; i < cap && s.phase !== 'ended'; i++) {
      const decided = s.currentPlayer === 'human' ? humanPolicy(s) : aiDecide(s);
      if (!decided) break;
      const action =
        decided.type === 'ROLL_DICE'
          ? (() => { const a = 1 + Math.floor(rng() * 6), b = 1 + Math.floor(rng() * 6); return { ...decided, value: a + b, individual: [a, b] as [number, number] }; })()
          : decided;
      if (s.currentPlayer === 'ai') countSea(action);
      const next = reduce(s, action);
      if (next === s) {
        if (s.currentPlayer === 'ai') {
          const extra = 'tileKey' in action ? ` ${action.tileKey}` : 'ship' in action && action.ship ? ' ship' : '';
          illegal.push(`${action.type}${extra}`);
        }
        break;
      }
      s = next;
    }
    return { s, illegal, sea };
  };

  it('makes only legal moves — and plays the sea — over 40 seeded games', () => {
    const GAMES = 40;
    const totals: Record<string, number> = { port: 0, ship: 0, staged: 0, naval: 0 };
    let ended = 0;
    for (let seed = 1; seed <= GAMES; seed++) {
      const { s, illegal, sea } = play(seed);
      expect(illegal, `seed ${seed}: the AI made an illegal action`).toEqual([]);
      if (s.phase === 'ended') ended++;
      for (const k of Object.keys(totals)) totals[k] = (totals[k] ?? 0) + (sea[k] ?? 0);
    }
    // The sea theater is alive: across these games the AI built ports and
    // commissioned ships. (Naval invades and port razes need enemy ports beside
    // the AI's own wharf — geometry not every board offers; what this guards is
    // that every action the AI did take was legal.)
    expect(totals.port ?? 0, 'the AI never built a port').toBeGreaterThan(0);
    expect(totals.ship ?? 0, 'the AI never commissioned a ship').toBeGreaterThan(0);
    expect(ended).toBeGreaterThanOrEqual(Math.ceil(GAMES * 0.9));
  });
});