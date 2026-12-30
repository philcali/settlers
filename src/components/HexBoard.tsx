import { HEX_SIZE, hexPoints, hexToPixel } from '../board';
import type { Tile } from '../types';
import { coordKey } from '../types';
import { garrisonOf } from '../rules';

const TILE_ART: Record<string, string> = {
  forest: `${import.meta.env.BASE_URL}assets/tiles/forest.png`,
  quarry: `${import.meta.env.BASE_URL}assets/tiles/quarry.png`,
  farmland: `${import.meta.env.BASE_URL}assets/tiles/farmland.png`,
  mine: `${import.meta.env.BASE_URL}assets/tiles/mine.png`,
  pasture: `${import.meta.env.BASE_URL}assets/tiles/pasture.png`,
  desert: `${import.meta.env.BASE_URL}assets/tiles/desert.png`,
};

const BUILDING_SPRITE: Record<string, Record<string, string>> = {
  farm: { human: `${import.meta.env.BASE_URL}assets/buildings/farm-human.png`, ai: `${import.meta.env.BASE_URL}assets/buildings/farm-ai.png` },
  manor: { human: `${import.meta.env.BASE_URL}assets/buildings/manor-human.png`, ai: `${import.meta.env.BASE_URL}assets/buildings/manor-ai.png` },
  castle: { human: `${import.meta.env.BASE_URL}assets/buildings/castle-human.png`, ai: `${import.meta.env.BASE_URL}assets/buildings/castle-ai.png` },
};

interface HexBoardProps {
  tiles: Tile[];
  selectable?: boolean;
  /** Tile keys to glow (e.g. the tiles that produced on the last roll). */
  highlight?: string[];
  /** Tile keys where the current build/upgrade action would be legal. */
  targets?: string[];
  onTileClick?: (key: string) => void;
}

/** Padding around the board extent, for the highlight glow. */
const PAD = 8;

export function HexBoard({ tiles, selectable = false, highlight, targets, onTileClick }: HexBoardProps) {
  // Size the viewport to the board actually on offer. The old fixed extent was tuned for
  // the 19-tile flower, so it cropped the large board and letterboxed the corridor.
  const pts = tiles.map((t) => hexToPixel(t.coord));
  const hw = (Math.sqrt(3) / 2) * HEX_SIZE;
  const minX = Math.min(...pts.map((p) => p.x)) - hw - PAD;
  const maxX = Math.max(...pts.map((p) => p.x)) + hw + PAD;
  const minY = Math.min(...pts.map((p) => p.y)) - HEX_SIZE - PAD;
  const maxY = Math.max(...pts.map((p) => p.y)) + HEX_SIZE + PAD;
  const W = maxX - minX;
  const H = maxY - minY;
  return (
    <svg className="hexboard" viewBox={`${minX} ${minY} ${W} ${H}`} role="img" aria-label="Game board">
      {tiles.map((tile) => {
        const key = coordKey(tile.coord);
        const { x, y } = hexToPixel(tile.coord);
        const classes = ['hex'];
        if (selectable) classes.push('hex--selectable');
        if (highlight?.includes(key)) classes.push('hex--highlight');
        if (targets?.includes(key)) classes.push('hex--target');
        return (
          <g
            key={key}
            className={classes.join(' ')}
            transform={`translate(${x.toFixed(2)} ${y.toFixed(2)})`}
            onClick={() => onTileClick?.(key)}
          >
            {tile.province === 'sea' ? (
              // No tile art for water — paint the hex instead of leaving a hole in the board.
              <polygon points={hexPoints()} className="hex-sea" />
            ) : (
              <image
                href={TILE_ART[tile.province]}
                x={(-Math.sqrt(3) / 2) * HEX_SIZE}
                y={-HEX_SIZE}
                width={Math.sqrt(3) * HEX_SIZE}
                height={2 * HEX_SIZE}
                preserveAspectRatio="none"
              />
            )}
            {tile.numberToken !== null && (
              <g className="token">
                <circle cy={-HEX_SIZE + 22} r={14} />
                <text y={-HEX_SIZE + 22} dominantBaseline="central" textAnchor="middle">
                  {tile.numberToken}
                </text>
              </g>
            )}
            {tile.hasBandit && (
              <g className="bandit" transform={`translate(0 ${-HEX_SIZE * 0.25})`}>
                <circle r={10} />
                <text dominantBaseline="central" textAnchor="middle">✕</text>
              </g>
            )}
            {tile.hasPirates && (
              // Sea hexes carry no art, token, or building — the marker sits dead centre.
              <g className="pirate">
                <circle r={10} />
                <text dominantBaseline="central" textAnchor="middle">☠</text>
              </g>
            )}
            {tile.building && (
              <g className={`building building--${tile.building.owner}`} transform="translate(0 16)">
                <image
                  href={BUILDING_SPRITE[tile.building.type][tile.building.owner]}
                  x={-24}
                  y={-24}
                  width={48}
                  height={48}
                  preserveAspectRatio="xMidYMid meet"
                />
              </g>
            )}
            {tile.building && (
              <g
                className="garrison"
                transform={`translate(${(Math.sqrt(3) / 2) * HEX_SIZE - 16} ${HEX_SIZE - 20})`}
              >
                <circle r={10} />
                <text dominantBaseline="central" textAnchor="middle">
                  {garrisonOf(tile)}
                </text>
              </g>
            )}
            {tile.port && (
              // Port marker: an anchor badge in the bottom-left corner, mirroring the
              // garrison badge's bottom-right spot, tinted by the port's owner. Placeholder
              // art — real dock sprites are a separate bead.
              <g
                className={`port port--${tile.port}`}
                transform={`translate(${-(Math.sqrt(3) / 2) * HEX_SIZE + 16} ${HEX_SIZE - 20})`}
              >
                <circle r={10} />
                <text dominantBaseline="central" textAnchor="middle">⚓</text>
              </g>
            )}
          </g>
        );
      })}
    </svg>
  );
}
