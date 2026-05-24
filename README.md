# DUO DASH — cooperative two-square auto-runner

A Geometry-Dash–style prototype where **two squares run forward together** and
must **cooperate** to clear an obstacle neither can pass alone.

## Run it

Just open **`index.html`** in any modern browser (double-click it). No build step,
no server, no dependencies — plain HTML/CSS/Canvas.

> Optional local server (if your browser blocks `file://`):
> `python -m http.server` then visit `http://localhost:8000`.

## Controls

| Action            | Key            |
|-------------------|----------------|
| Player 1 jump     | `W` or `Space` |
| Player 2 jump     | `↑` Arrow      |
| Restart / retry   | `R`            |
| Toggle Practice   | `P`            |

Both squares move right **automatically and forever** — you only control jumps.

## How to win the level

1. **Warm-up spikes** — jump each square over the spikes with its own key.
2. **Slow portal** — jump **one** square over the purple portal and let the
   **other (trailing) square roll into it**. The portal slows that square and
   then vanishes, so the squares **desync** — one pulls ahead.
3. **Obstacle 1 — Cooperative gate** — the slowed square drifts back onto the
   yellow **pressure plate**, which holds the orange **gate** open. The lead
   square slips through, and the gate then **locks open** so the slowed square
   can follow. (If you *don't* desync — both synced, or you slow the *leader* —
   the squares clump, nobody holds the plate, and you crash.)
4. **Obstacle 2 — Stacking wall** — a **solid wall too tall to jump**. A second
   slow portal slows the **front** square; the faster follower catches up and
   **jumps on top of it**, using it as a step to climb the wall. The moment the
   follower clears the wall, its **top is removed**, leaving a short wall the
   slowed leader can jump over afterward. *(Sequence: slow the leader → stack the
   follower on it → follower climbs & passes → top removed → leader follows.)*
5. **Role-flip section** — teal **Role Flip portals** swap the two squares'
   physics: one becomes **heavy** (slow move, high jump), the other **light**
   (fast move, low jump). The next portal swaps them again. (Spikes here are low
   enough for any role.)
6. **Finish** — both squares reach the flag together.

Two solid types: **spikes and the gate are deadly**; the **wall just blocks**
(so the slow leader can park against it and pass *after* the top is removed —
that's why a single square gets stuck there and you need the stack).

## Role Flip portals (extension)

Touching a **Role Flip portal** (full-height teal zone, one-shot) swaps the
squares' roles for both at once:

- **Heavy** — `speed ×0.72`, `jump ×1.30` (slower but jumps higher).
- **Light** — `speed ×1.30`, `jump ×0.78` (faster but jumps lower).

The pair starts **balanced** (both normal). The first flip assigns heavy/light;
each later flip swaps which square is which. Roles persist until the next portal.
Implemented in `flipRoles()` + the `ROLE` multiplier table; the role flips live
**after** the two tuned co-op obstacles, so they never alter that tuning.

## Practice Mode + checkpoints (extension)

Toggle with the **start-screen checkbox** or the **`P`** key. When on, a death
**respawns both squares (synchronized) at the last checkpoint** instead of
restarting the level — all progress since the checkpoint resets.

Checkpoints are **placed algorithmically** (`computeCheckpoints()`, never
hardcoded): one just *before* each hard section's slow portal (so you keep the
tool needed to solve it), one *after* the gate, one *after* each wall, and one
*after* each role-flip portal — then thinned by a minimum spacing so they aren't
too frequent. On respawn the world is **fast-forwarded** to that point
(`respawnAtCheckpoint()`): portals/flips behind it are consumed, the gate/wall
states and the role assignment are reconstructed — guaranteeing every segment
stays solvable.

## How the required mechanics map to the code (`game.js`)

| Required mechanic | Where |
|---|---|
| **Dual players**, auto-forward, independent jumps | `makePlayer`, horizontal motion + per-square jump in `update` |
| **Speed-desync portal** (one-shot, slows first toucher, then disappears) | `level.portals`, portal block in `update` |
| **Squares are solid to each other** — horizontally *and* vertically | two-pass collision in `update` (rear-behind-front in the X pass; stand-on-top in the Y pass) |
| **Obstacle 1 — gate** that needs both squares | `level.plate` + `level.gate`; `plate.pressed` opens it, `plate.latched` locks it open once a square is through |
| **Obstacle 2 — stacking wall** (always solid, blocks; top removed after a pass) | `level.walls`; follower stands on the slowed leader to clear it, then `w.modified` drops `hFull`→`hLow` once any square gets past |
| **Sequential teamwork** | gate: slow square holds plate → other passes. wall: follower stacks & climbs → passes → top removed → leader follows |
| **Both must reach the end; spikes/gate are deadly, walls block** | `kill()` on spike/closed-gate contact; walls clamp position; win when `players.every(p => p.finished)` |
| **Role Flip portals** (extension) | `level.roleFlips` + `flipRoles()` + `ROLE` multipliers (speed/jump per role) |
| **Practice Mode + auto checkpoints** (extension) | `computeCheckpoints()` (derived, thinned) + `respawnAtCheckpoint()` (synced respawn, world fast-forward) |

## Tuning

All gameplay numbers are constants at the top of `game.js`
(`BASE_SPEED`, `SLOW_FACTOR`, `SLOW_DURATION`, jump/gravity) and the level layout
lives in `buildLevel()` — edit positions/widths there to add more obstacles.
The on-screen **`desync gap`** readout (bottom-left) helps when tuning.
