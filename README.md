# Settlers of the Realm 🏰

A two-player hex board game in the spirit of Catan. Place your farms, roll
the dice, play cards, negotiate trades, and outbuild your opponent — first to
**10 victory points** takes the realm. The AI opponent builds, blocks your best
tiles with the bandit, plays cards with intent, and haggles with you over
resources: it sells what it sits on in surplus, guards what it lacks, and
dangles deals of its own when it smells an opportunity.

Play it: **https://philcali.github.io/settlers/** (or run locally — see below)

## Features

- 19-tile hex board with number tokens, provinces, and the desert
- Build chain: **farm → manor → castle** (×1 / ×2 / ×3 production on matching rolls)
- 104-card deck — resource gains, crusades, plagues, spy networks,
  mercenary companies (and the bandit they move), harvests, famines, relic hunts,
  plus army cards: conscription, desertion, treason
- Roll a **7**: steal one of the opponent's resources, then *you* place the
  bandit on one of their tiles (Catan-style)
- AI opponent: token-aware building/upgrading, targeted robber, card play
- **Trade**: bank market at 3:1, plus negotiation with the AI — propose any
  deal and the AI evaluates it by its marginal need (sells surplus, guards
  shortages, may counter with a deal of its own); the AI also proposes trades
  to *you* on its turn, so watch what it stockpiles
- **Army & forward deployment**: recruit units (1 ore + 1 wood, at most one per
  owned building per turn) into a reserve pool, then **Deploy** them onto your own
  buildings (max 2 per tile) — every deployed unit adds +1 to that tile's garrison
  and stages it for war. **Invade** spends one staged unit from a tile touching the
  target: a 1d6 roll must meet or beat its garrison (farm 1, manor 2, castle 3,
  +1 while the bandit sits there). Win and the building flips owner, its stationed
  units wiped out; lose and the unit falls. An **Onslaught** spends three staged
  units to raze an adjacent enemy building outright — no roll, no mercy. The AI
  recruits, deploys, invades, and razes on its own calculus, so your army is both
  sword and shield.
- Victory overlay + play-again
- Installable **PWA** with offline support (add to home screen on your phone)
- 117 tests, strict TypeScript, deterministic seeded reducer (no state libs)

## Local development

```sh
npm install
npm run dev        # http://localhost:5199/settlers/ (also on LAN)
npm test           # vitest
npm run typecheck  # tsc --noEmit
npm run build      # production bundle in dist/
npm run preview    # serve the production build
```

## Architecture

- **`src/rules.ts`** — pure game rules (board math, production, robber, VP,
  garrison, deploy/attack targets). No React.
- **`src/game.ts`** — the reducer: every action is pure; randomness is
  injected via a `seed` field and `mulberry32`, so games are reproducible
  and testable.
- **`src/ai.ts`** — decision function over state (returns the next action).
- **`src/trade.ts`** — pure trade helpers (offer sanitizing, affordability, execution).
- **`src/cards.ts`** — card effects, also pure.
- **`src/components/`** — thin React views (HexBoard, HUD, Hand, BuildBar, Dice, TradePanel, VictoryOverlay).
- **`src/styles.css`** — hand-rolled CSS, responsive down to phone widths.

## Deployment

GitHub Pages (sub-path aware): `base: '/settlers/'` in `vite.config.ts` must
match the repo name, and all public assets are referenced through
`import.meta.env.BASE_URL`. The Actions workflow (`.github/workflows/deploy.yml`)
builds and deploys `dist/` on every push to `main`. Repo Pages source must be
set to **GitHub Actions**.
