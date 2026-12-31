import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import App from './App';
import { BuildBar } from './components/BuildBar';
import { HUD } from './components/HUD';
import { HexBoard } from './components/HexBoard';
import { fullSetup } from './testutil';
import { coordKey } from './types';
import type { GameState } from './types';

/**
 * UI smoke tests: the components are rendered to static markup with
 * `react-dom/server` (already a dependency — no test-library setup needed).
 * Effects never run and events never fire here, so this guards the render
 * path only: wiring, props, and the sea-theater markers the player sees.
 */

const noop = () => {};

describe('UI smoke', () => {
  it('App renders the setup screen without crashing', () => {
    const html = renderToStaticMarkup(<App />);
    expect(html).toContain('Settlers of the Realm');
    expect(html).toContain('Game board'); // the HexBoard's aria-label
    expect(html).toContain('Setup'); // the HUD phase label
  });

  it('BuildBar offers the Sea tab alongside Build | Army | Trade', () => {
    const s = fullSetup();
    const html = renderToStaticMarkup(
      <BuildBar
        state={s}
        mode={null}
        onMode={noop}
        onRecruit={noop}
        onCommissionShip={noop}
        warMode={null}
        onWarMode={noop}
        onTrade={noop}
      />,
    );
    for (const label of ['Build', 'Army', 'Sea', 'Trade']) {
      expect(html).toContain(label);
    }
  });

  it('HUD shows the ship count and the pirate warning for a depredated player', () => {
    // fullSetup(7) with the Island sea layer: both players hold coastal farms and no port — depredated.
    const s = fullSetup(7, 'classic', 'island');
    const html = renderToStaticMarkup(
      <HUD state={s} rolling={false} onNewGame={noop} onRoll={noop} onEndTurn={noop} />,
    );
    expect(html).toContain('⚓'); // the navy-reserve stat
    expect(html).toContain('☠'); // the depredation warning
    expect(html).toContain('navy reserve'); // the stat's tooltip
  });

  it('HexBoard draws the port sprites and the pirate skull', () => {
    const base = fullSetup(7, 'classic', 'island');
    const humanKey = coordKey(base.board.find((t) => t.building?.owner === 'human')!.coord);
    const aiKey = coordKey(base.board.find((t) => t.building?.owner === 'ai')!.coord);
    const seaKey = coordKey(base.board.find((t) => t.province === 'sea')!.coord);
    const s: GameState = {
      ...base,
      board: base.board.map((t) => {
        const key = coordKey(t.coord);
        if (key === humanKey) return { ...t, port: 'human' as const };
        if (key === aiKey) return { ...t, port: 'ai' as const };
        if (key === seaKey) return { ...t, hasPirates: true };
        return t;
      }),
    };
    const html = renderToStaticMarkup(<HexBoard tiles={s.board} />);
    expect(html).toContain('port-human.png'); // the human's harbor sprite
    expect(html).toContain('port-ai.png'); // the AI's harbor sprite
    expect(html).toContain('class="pirate"'); // the skull marker (milestone 3)
    expect(html).toContain('☠');
  });
});