# Settlers of the Realm 🏰

A two-player hex board game in the spirit of Catan. Place your farms, roll
the dice, play cards, negotiate trades, and outbuild your opponent. Two ways to
take the realm: reach **10 victory points**, or strip your opponent of **every
building**. The AI opponent builds, blocks your best
tiles with the bandit, plays cards with intent, and haggles with you over
resources: it sells what it sits on in surplus, guards what it lacks, and
dangles deals of its own when it smells an opportunity.

Play it: **https://philcali.github.io/settlers/** (or run locally — see below)

## Features

- **Three board shapes**, chosen when a match starts — all land-only:
  - **Classic** — the 19-tile hex flower: room to manoeuvre on every side
  - **Large** — 37 tiles: more room, but the far side stays quiet for longer
  - **Corridor** — 15 tiles: two rooms joined by a single-file passage. The isthmus
    is the only route between them, so holding it *is* the game
- **Sea-faring options** *(designed 2026-12-30, not yet built)* — a second picker
  row underneath the shape selection; sea is an additive layer, never a shape of
  its own. The land-only shapes carry **no sea at all** — the always-on checkered
  fringe goes away; water exists only when the player picks a sea mode. Three modes:
  - **Island** — sea wraps around Classic in a C: land stays one connected mass,
    the coast rings the outside
  - **Continents** — a channel split through the board: two landmasses, each with
    its own coast and port economy
  - **Corridor-flood** — sea fills the corridor's isthmus passage, inverting the
    hold-the-isthmus game into a naval one: the halves connect by ship via ports,
    not by walking, and the lose-your-last-port rule gets real teeth
  No new rules beyond sea placement — the existing coastal-port, naval-invasion,
  and depredation rules do the work; the geography *is* the mechanic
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
  target: a 1d6 roll must **strictly beat** its garrison — farm 1, manor 2, castle 3, +1
  while the bandit sits there — and tying the garrison repels the attacker. Win and the building flips owner, its stationed
  units wiped out; lose and the unit falls. An **Onslaught** spends three staged
  units to raze an adjacent enemy building outright — no roll, no mercy. The AI
  recruits, deploys, invades, and razes on its own calculus, so your army is both
  sword and shield.
- **Lose your last settlement, lose the realm** — a player holding no buildings
  on the board is wiped out and the match ends immediately. It makes defending a
  building worth something, and it guarantees every match terminates: without it a
  stripped player could neither rebuild nor score and the game ran forever
- **Order budget**: 3 orders per turn, spent on build / upgrade / card / recruit / deploy /
  invade / raze / trade — rolling and ending the turn are free, and unspent orders never carry
  over. Applied to both sides, so expanding, warring, and haggling genuinely compete
- Victory overlay + play-again
- Installable **PWA** with offline support (add to home screen on your phone)
- 142 tests, strict TypeScript, deterministic seeded reducer (no state libs)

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
- **`src/ai.ts`** — decision function over state (returns the next action); it stops spending
  once `ordersLeft.ai` is exhausted, so the AI feels the same squeeze you do.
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
