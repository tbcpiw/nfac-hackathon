/* ============================================================
   DUO DASH — cooperative two-square auto-runner
   ------------------------------------------------------------
   Core mechanics (unchanged):
     • two squares that move forward together, jump independently
     • one-shot "slow portals" that desync the squares
     • squares are solid to each other (horizontally AND vertically)
     • OBSTACLE 1: pressure-plate "button" that opens a gate
     • OBSTACLE 2: tall solid wall — stack to climb, top removed after pass

   Added extensions (do not alter the core mechanics above):
     • ROLE FLIP PORTALS — swap the two squares' physics (one becomes
       slow+high-jump "heavy", the other fast+low-jump "light")
     • PRACTICE MODE — respawn both squares (synced) at the last
       auto-placed checkpoint instead of restarting the whole level
   ============================================================ */

(() => {
  "use strict";

  const canvas = document.getElementById("game");
  const ctx = canvas.getContext("2d");
  const W = canvas.width;   // 960
  const H = canvas.height;  // 540

  // ---------- tunable constants -------------------------------
  const GROUND_Y   = 430;   // y of the ground surface (top of dirt)
  const SIZE       = 34;    // square side length
  const BASE_SPEED = 190;   // px/s forward speed
  const GRAVITY    = 2400;  // px/s^2
  const JUMP_V     = -820;  // px/s initial jump velocity (~140px peak)
  const SLOW_FACTOR   = 0.40; // slowed speed multiplier (slow portals)
  const SLOW_DURATION = 2.0;  // seconds a slow portal keeps you slowed
  const GATE_CLOSE_DELAY = 0.15; // s the gate lingers open after release
  const SPAWN1 = 200, SPAWN2 = 136; // starting x of P1 / P2
  const LEVEL_W = 4950;     // world width

  // Role physics multipliers. "normal" is State A (balanced); a role
  // flip puts the pair into State B (one heavy, one light).
  const ROLE = {
    normal: { speed: 1.00, jump: 1.00 },
    heavy:  { speed: 0.72, jump: 1.30 }, // slower, higher jump
    light:  { speed: 1.30, jump: 0.78 }, // faster, lower jump
  };

  // ---------- input -------------------------------------------
  const keys = Object.create(null);     // held state
  const pressed = Object.create(null);  // edge (consumed) state

  const JUMP1 = new Set(["KeyW", "Space"]);
  const JUMP2 = new Set(["ArrowUp"]);

  let practiceMode = false; // persists across restarts; toggled by user

  addEventListener("keydown", (e) => {
    if (e.repeat) return;
    if (JUMP1.has(e.code) || JUMP2.has(e.code) ||
        e.code === "KeyR" || e.code === "ArrowDown") {
      e.preventDefault();
    }
    if (!keys[e.code]) pressed[e.code] = true;
    keys[e.code] = true;

    if (e.code === "KeyR") resetGame();
    if (e.code === "KeyP") setPractice(!practiceMode);
  });
  addEventListener("keyup", (e) => { keys[e.code] = false; });

  function consume(codes) {
    for (const c of codes) {
      if (pressed[c]) { pressed[c] = false; return true; }
    }
    return false;
  }

  function setPractice(on) {
    practiceMode = on;
    const cb = document.getElementById("practice-toggle");
    if (cb) cb.checked = on;
  }

  // ---------- level / state -----------------------------------
  let players, level, state, deathFlash, deathSquare, respawnFlash;

  function makePlayer(x, color, name, jumpCodes) {
    return {
      x, y: GROUND_Y - SIZE, w: SIZE, h: SIZE,
      vy: 0, onGround: true,
      onSquare: false,   // standing on the other square this frame
      blocked: false,    // pressed against a solid wall this frame
      slow: 0,           // remaining slow time
      role: "normal",    // normal | heavy | light
      finished: false,
      color, name, jumpCodes,
      trail: [],
    };
  }

  // Build a fresh copy of the level so restarts are clean.
  function buildLevel() {
    const L = {
      // hazard triangles sitting on the ground (deadly)
      spikes: [
        { x: 650,  w: 30, h: 38 },  // warm-up: learn dual jumps
        { x: 980,  w: 30, h: 38 },
        { x: 1180, w: 30, h: 38 },
        { x: 2680, w: 30, h: 38 },  // a hop between obstacles 1 and 2
        { x: 3820, w: 28, h: 30 },  // role-flip playground — low & well spaced
        { x: 4080, w: 28, h: 30 },  //   so any role (even fast "light") clears
        { x: 4420, w: 28, h: 30 },
      ],
      // one-shot slow portals — slow the first square to touch one
      portals: [
        { x: 1500, w: 46, h: 40, used: false, owner: null }, // obstacle 1
        { x: 2980, w: 46, h: 40, used: false, owner: null }, // obstacle 2
      ],
      // ---- OBSTACLE 1: pressure plate ("button") + gate ----
      plate: { x: 1980, y: GROUND_Y - 10, w: 280, h: 10,
               pressed: false, lastPressed: -999, latched: false },
      gate: { x: 2400, w: 26, h: 320 }, // deadly while closed
      // ---- OBSTACLE 2: tall SOLID wall (blocks, never kills) ----
      walls: [
        { x: 3300, w: 52, hFull: 150, hLow: 70, modified: false },
      ],
      // ---- ROLE FLIP PORTALS: full-height trigger zones ----
      // touching one swaps the two squares' roles (immediate, one-shot)
      roleFlips: [
        { x: 3600, w: 30, used: false, flash: -9 },
        { x: 4180, w: 30, used: false, flash: -9 },
      ],
      goalX: 4640,        // finish flag — BOTH squares must reach it
      time: 0,
      bestX: 0, stuckT: 0, // soft-lock hint tracking
    };
    L.checkpoints = computeCheckpoints(L);
    return L;
  }

  // Algorithmic checkpoint placement (positions are DERIVED from the
  // level, never hardcoded). Rules:
  //   • before a hard section → just BEFORE that section's slow portal
  //     (so the player keeps the tool needed to solve it on respawn)
  //   • after each completed mechanic (gate, wall) and after each role flip
  //   • thinned by a minimum spacing so they are not too frequent
  function computeCheckpoints(L) {
    const cand = [];
    if (L.portals[0]) cand.push(L.portals[0].x - 80);          // before obstacle 1
    cand.push(L.gate.x + L.gate.w + 70);                       // after the gate
    if (L.portals[1]) cand.push(L.portals[1].x - 80);          // before obstacle 2
    for (const w of L.walls) cand.push(w.x + w.w + 80);        // after each wall
    for (const rf of L.roleFlips) cand.push(rf.x + rf.w + 70); // after each flip

    cand.sort((a, b) => a - b);
    const MIN_SPACING = 260;
    const kept = [];
    for (const x of cand) {
      if (x < 120 || x > L.goalX - 80) continue;
      if (!kept.length || x - kept[kept.length - 1] >= MIN_SPACING) kept.push(x);
    }
    return kept.map((x, i) => ({ x, idx: i, reached: false, flash: -9 }));
  }

  function resetGame(toMenu = false) {
    players = [
      makePlayer(SPAWN1, getCss("--p1"), "P1", JUMP1),
      makePlayer(SPAWN2, getCss("--p2"), "P2", JUMP2),
    ];
    level = buildLevel();
    deathFlash = 0;
    respawnFlash = 0;
    deathSquare = null;
    state = toMenu ? "menu" : "playing";
    setOverlay(state);
  }

  // ---------- helpers -----------------------------------------
  function getCss(varName) {
    return getComputedStyle(document.documentElement)
      .getPropertyValue(varName).trim() || "#fff";
  }

  function aabb(ax, ay, aw, ah, bx, by, bw, bh) {
    return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
  }
  function hBand(a, b) { return a.x < b.x + b.w && b.x < a.x + a.w; }
  function vBand(a, b) { return a.y < b.y + b.h && b.y < a.y + a.h; }

  function wallHeight(w) { return w.modified ? w.hLow : w.hFull; }
  function wallTop(w) { return GROUND_Y - wallHeight(w); }

  function gateIsOpen() {
    const t = level.time;
    return level.plate.latched ||
           level.plate.pressed ||
           (t - level.plate.lastPressed) < GATE_CLOSE_DELAY;
  }

  // Swap the two squares' roles. From the balanced start (both normal)
  // the first flip assigns heavy/light; later flips swap them.
  function flipRoles() {
    const [a, b] = players;
    if (a.role === "normal" && b.role === "normal") {
      a.role = "heavy"; b.role = "light";
    } else {
      const t = a.role; a.role = b.role; b.role = t;
    }
  }

  function kill(sq) {
    if (state !== "playing") return;
    if (practiceMode) { respawnAtCheckpoint(); return; }
    state = "lost";
    deathFlash = 0.5;
    deathSquare = sq;
    setOverlay("lost");
  }

  // Practice respawn: put BOTH squares (synced) at the furthest reached
  // checkpoint and fast-forward the world to that point so the segment
  // is consistent and still solvable.
  function respawnAtCheckpoint() {
    let cp = null;
    for (const c of level.checkpoints) {
      if (c.reached && (!cp || c.x > cp.x)) cp = c;
    }
    const x = cp ? cp.x : SPAWN1;

    players[0].x = x;
    players[1].x = x - (SPAWN1 - SPAWN2);
    for (const p of players) {
      p.y = GROUND_Y - SIZE; p.vy = 0;
      p.onGround = true; p.onSquare = false; p.blocked = false;
      p.slow = 0; p.finished = false; p.role = "normal"; p.trail = [];
    }

    // fast-forward feature states that are behind the respawn point
    for (const portal of level.portals) portal.used = portal.x < x;
    for (const rf of level.roleFlips) rf.used = rf.x < x;
    level.roleFlips
      .filter((r) => r.x < x).sort((a, b) => a.x - b.x)
      .forEach(() => flipRoles()); // reconstruct role state at this point

    if (x > level.gate.x) {
      level.plate.latched = true;
    } else {
      level.plate.latched = false;
      level.plate.pressed = false;
      level.plate.lastPressed = -999;
    }
    for (const w of level.walls) w.modified = (w.x + w.w) < x;

    level.bestX = Math.min(players[0].x, players[1].x);
    level.stuckT = 0;
    respawnFlash = 0.45;
    state = "playing";
  }

  // ---------- update ------------------------------------------
  function update(dt) {
    if (state !== "playing") return;
    level.time += dt;

    // --- per-square jump input (role scales jump power) ---
    for (const p of players) {
      if (p.onGround && consume(p.jumpCodes)) {
        p.vy = JUMP_V * ROLE[p.role].jump;
        p.onGround = false;
      }
      if (p.slow > 0) p.slow = Math.max(0, p.slow - dt);
    }

    // === HORIZONTAL pass: move x, then resolve solid things in x =====
    for (const p of players) {
      const speed = BASE_SPEED * ROLE[p.role].speed * (p.slow > 0 ? SLOW_FACTOR : 1);
      p.x += speed * dt;
      p.blocked = false;
      for (const w of level.walls) {
        if (aabb(p.x, p.y, p.w, p.h, w.x, wallTop(w), w.w, wallHeight(w))) {
          p.x = w.x - p.w;          // clamp to the wall's front face
          p.blocked = true;
        }
      }
    }
    // squares are solid: the rear one can't pass through the front one
    {
      const [a, b] = players;
      const front = a.x >= b.x ? a : b;
      const rear  = a.x >= b.x ? b : a;
      if (vBand(rear, front) && rear.x + rear.w > front.x) {
        rear.x = front.x - rear.w;
      }
    }

    // === VERTICAL pass: gravity, then resolve solid things in y ======
    for (const p of players) {
      p.vy += GRAVITY * dt;
      p.y += p.vy * dt;
      p.onGround = false;
      p.onSquare = false;
      if (p.y + p.h >= GROUND_Y) {
        p.y = GROUND_Y - p.h; p.vy = 0; p.onGround = true;
      }
      for (const w of level.walls) {
        if (aabb(p.x, p.y, p.w, p.h, w.x, wallTop(w), w.w, wallHeight(w))) {
          if (p.vy >= 0) { p.y = wallTop(w) - p.h; p.vy = 0; p.onGround = true; }
          else { p.y = GROUND_Y - p.h; p.vy = 0; }
        }
      }
    }
    // one square can stand on top of the other
    {
      const [a, b] = players;
      if (hBand(a, b)) {
        const upper = a.y <= b.y ? a : b;
        const lower = a.y <= b.y ? b : a;
        if (upper.y + upper.h > lower.y && upper.vy >= 0) {
          upper.y = lower.y - upper.h;
          upper.vy = 0;
          upper.onGround = true;
          upper.onSquare = true;
        }
      }
    }

    // --- slow portals: slow the first square to touch (then vanish) ---
    for (const portal of level.portals) {
      if (portal.used) continue;
      const py = GROUND_Y - portal.h;
      for (const p of players) {
        if (aabb(p.x, p.y, p.w, p.h, portal.x, py, portal.w, portal.h)) {
          p.slow = SLOW_DURATION;
          portal.used = true;
          portal.owner = p.name;
          break;
        }
      }
    }

    // --- ROLE FLIP PORTALS: full-height trigger, swap roles, one-shot ---
    for (const rf of level.roleFlips) {
      if (rf.used) continue;
      for (const p of players) {
        if (aabb(p.x, p.y, p.w, p.h, rf.x, 0, rf.w, GROUND_Y)) {
          flipRoles();
          rf.used = true;
          rf.flash = level.time;
          break;
        }
      }
    }

    // --- OBSTACLE 1: pressure plate + gate ---
    const plate = level.plate;
    plate.pressed = false;
    for (const p of players) {
      if (aabb(p.x, p.y, p.w, p.h, plate.x, plate.y - 6, plate.w, plate.h + 6)) {
        plate.pressed = true;
        plate.lastPressed = level.time;
      }
    }
    const g = level.gate;
    const open = gateIsOpen();
    for (const p of players) {
      if (open) {
        if (p.x > g.x + g.w) plate.latched = true;
      } else if (aabb(p.x, p.y, p.w, p.h, g.x, GROUND_Y - g.h, g.w, g.h)) {
        kill(p);
      }
    }

    // --- OBSTACLE 2: remove the wall's top once a square passes it ---
    for (const w of level.walls) {
      if (w.modified) continue;
      for (const p of players) {
        if (p.x > w.x + w.w) { w.modified = true; break; }
      }
    }

    // --- spikes (deadly; bounding box, slightly forgiving) ---
    for (const s of level.spikes) {
      const sx = s.x + 4, sy = GROUND_Y - s.h + 6, sw = s.w - 8, sh = s.h - 6;
      for (const p of players) {
        if (aabb(p.x, p.y, p.w, p.h, sx, sy, sw, sh)) kill(p);
      }
    }
    if (state !== "playing") return; // a death this frame (respawn handled)

    // --- checkpoints: activate once BOTH squares have passed the line ---
    for (const cp of level.checkpoints) {
      if (cp.reached) continue;
      if (Math.min(players[0].x, players[1].x) >= cp.x) {
        cp.reached = true;
        cp.flash = level.time;
      }
    }

    // --- finish line ---
    for (const p of players) {
      if (p.x + p.w >= level.goalX) p.finished = true;
    }
    if (players.every((p) => p.finished)) {
      state = "won";
      setOverlay("won");
    }

    // --- soft-lock hint: rearmost square made no progress for a while ---
    const rear = Math.min(players[0].x, players[1].x);
    if (rear > level.bestX + 1) { level.bestX = rear; level.stuckT = 0; }
    else level.stuckT += dt;

    // --- trails (for juice) ---
    for (const p of players) {
      p.trail.push({ x: p.x, y: p.y });
      if (p.trail.length > 10) p.trail.shift();
    }
  }

  // ---------- camera ------------------------------------------
  function cameraX() {
    const mid = (players[0].x + players[1].x) / 2 + SIZE / 2;
    return clamp(mid - W / 2, 0, LEVEL_W - W);
  }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  // ---------- render ------------------------------------------
  function render() {
    ctx.clearRect(0, 0, W, H);
    const cam = cameraX();

    drawBackground(cam);

    ctx.save();
    ctx.translate(-cam, 0);

    drawGround();
    if (practiceMode) drawCheckpoints();
    drawPortals();
    drawRoleFlips();
    drawPlate();
    drawGate();
    drawWalls();
    drawSpikes();
    drawGoal();
    for (const p of players) drawPlayer(p);

    ctx.restore();

    if (deathFlash > 0) {
      ctx.fillStyle = `rgba(255,60,90,${Math.min(0.5, deathFlash) * 0.6})`;
      ctx.fillRect(0, 0, W, H);
    }
    if (respawnFlash > 0) {
      ctx.fillStyle = `rgba(120,255,180,${Math.min(0.45, respawnFlash) * 0.5})`;
      ctx.fillRect(0, 0, W, H);
    }
    drawMiniStatus();
    drawStuckHint();
  }

  function drawBackground(cam) {
    ctx.save();
    ctx.globalAlpha = 0.5;
    const step = 60;
    const off = -(cam * 0.4) % step;
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    for (let x = off; x < W; x += step) {
      for (let y = 40; y < GROUND_Y; y += step) ctx.fillRect(x, y, 2, 2);
    }
    ctx.restore();
  }

  function drawGround() {
    ctx.fillStyle = "#0c0f1a";
    ctx.fillRect(0, GROUND_Y, LEVEL_W, H - GROUND_Y);
    ctx.strokeStyle = "rgba(120,140,200,0.6)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, GROUND_Y);
    ctx.lineTo(LEVEL_W, GROUND_Y);
    ctx.stroke();
    ctx.strokeStyle = "rgba(120,140,200,0.15)";
    ctx.lineWidth = 1;
    for (let x = 0; x < LEVEL_W; x += 40) {
      ctx.beginPath();
      ctx.moveTo(x, GROUND_Y);
      ctx.lineTo(x - 14, H);
      ctx.stroke();
    }
  }

  function drawCheckpoints() {
    for (const cp of level.checkpoints) {
      const on = cp.reached;
      const col = on ? "#8affc0" : "rgba(150,170,210,0.6)";
      ctx.globalAlpha = on ? 0.95 : 0.5;
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.setLineDash(on ? [] : [4, 6]);
      ctx.beginPath();
      ctx.moveTo(cp.x, GROUND_Y);
      ctx.lineTo(cp.x, GROUND_Y - 118);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.moveTo(cp.x, GROUND_Y - 118);
      ctx.lineTo(cp.x + 18, GROUND_Y - 109);
      ctx.lineTo(cp.x, GROUND_Y - 100);
      ctx.closePath();
      ctx.fill();
      ctx.globalAlpha = 1;
      if (on && level.time - cp.flash < 1.3) {
        label("✓ CHECKPOINT", cp.x + 6, GROUND_Y - 124, "#8affc0", 12);
      } else {
        label("checkpoint", cp.x + 6, GROUND_Y - 124, "rgba(170,190,225,0.55)", 10);
      }
    }
  }

  function drawSpikes() {
    ctx.fillStyle = "#e0e6f5";
    ctx.strokeStyle = "rgba(255,255,255,0.5)";
    for (const s of level.spikes) {
      ctx.beginPath();
      ctx.moveTo(s.x, GROUND_Y);
      ctx.lineTo(s.x + s.w / 2, GROUND_Y - s.h);
      ctx.lineTo(s.x + s.w, GROUND_Y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }

  function drawPortals() {
    for (const portal of level.portals) {
      if (portal.used) continue;
      const py = GROUND_Y - portal.h;
      const grd = ctx.createLinearGradient(portal.x, py, portal.x, GROUND_Y);
      grd.addColorStop(0, "rgba(176,107,255,0.15)");
      grd.addColorStop(1, "rgba(176,107,255,0.65)");
      ctx.fillStyle = grd;
      ctx.fillRect(portal.x, py, portal.w, portal.h);
      ctx.strokeStyle = getCss("--portal");
      ctx.lineWidth = 2;
      ctx.strokeRect(portal.x, py, portal.w, portal.h);
      label("SLOW PORTAL", portal.x + portal.w / 2, py - 30, getCss("--portal"));
      label("slows the first square that touches it",
            portal.x + portal.w / 2, py - 14, "rgba(210,200,255,0.8)", 11);
    }
  }

  function drawRoleFlips() {
    for (const rf of level.roleFlips) {
      const recent = level.time - rf.flash < 0.5;
      const grd = ctx.createLinearGradient(rf.x, 60, rf.x, GROUND_Y);
      grd.addColorStop(0, rf.used ? "rgba(60,230,200,0.05)" : "rgba(60,230,200,0.10)");
      grd.addColorStop(1, rf.used ? "rgba(60,230,200,0.10)" : "rgba(60,230,200,0.45)");
      ctx.fillStyle = grd;
      ctx.fillRect(rf.x, 60, rf.w, GROUND_Y - 60);
      ctx.strokeStyle = recent ? "#ffffff" : (rf.used ? "rgba(60,230,200,0.4)" : "#3ce6c8");
      ctx.lineWidth = recent ? 3 : 2;
      ctx.strokeRect(rf.x, 60, rf.w, GROUND_Y - 60);
      // swap glyph
      ctx.fillStyle = rf.used ? "rgba(60,230,200,0.5)" : "#9bfff0";
      label("⇅", rf.x + rf.w / 2, 240, rf.used ? "rgba(60,230,200,0.5)" : "#9bfff0", 26);
      label("ROLE FLIP", rf.x + rf.w / 2, 96, rf.used ? "rgba(60,230,200,0.5)" : "#3ce6c8", 12);
      if (!rf.used) {
        label("swaps the squares' speed & jump",
              rf.x + rf.w / 2, GROUND_Y - 10, "rgba(155,255,240,0.8)", 11);
      }
    }
  }

  function drawPlate() {
    const pl = level.plate;
    const on = pl.pressed || pl.latched;
    ctx.fillStyle = on ? getCss("--btn") : "rgba(255,210,63,0.35)";
    ctx.fillRect(pl.x, on ? pl.y + 4 : pl.y, pl.w, on ? pl.h - 4 : pl.h);
    ctx.strokeStyle = getCss("--btn");
    ctx.lineWidth = 2;
    ctx.strokeRect(pl.x, pl.y, pl.w, pl.h);
    label("PRESSURE PLATE", pl.x + pl.w / 2, pl.y - 16, getCss("--btn"));
    label(pl.latched ? "GATE LOCKED OPEN" :
          (on ? "holding gate open…" : "a square here opens the gate →"),
          pl.x + pl.w / 2, pl.y - 2, "rgba(255,240,190,0.85)", 11);
  }

  function drawGate() {
    const g = level.gate;
    const top = GROUND_Y - g.h;
    if (gateIsOpen()) {
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = getCss("--gate");
      ctx.fillRect(g.x, top, g.w, g.h);
      ctx.globalAlpha = 1;
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = "rgba(255,122,60,0.6)";
      ctx.strokeRect(g.x, top, g.w, g.h);
      ctx.setLineDash([]);
      label("OPEN", g.x + g.w / 2, top - 8, "rgba(255,180,140,0.9)");
    } else {
      const grd = ctx.createLinearGradient(g.x, top, g.x, GROUND_Y);
      grd.addColorStop(0, "#ff9a5c");
      grd.addColorStop(1, "#d9501f");
      ctx.fillStyle = grd;
      ctx.fillRect(g.x, top, g.w, g.h);
      ctx.strokeStyle = "#ffd0b0";
      ctx.lineWidth = 2;
      ctx.strokeRect(g.x, top, g.w, g.h);
      for (let y = top + 14; y < GROUND_Y; y += 26) {
        ctx.fillStyle = "rgba(0,0,0,0.25)";
        ctx.fillRect(g.x + 3, y, g.w - 6, 6);
      }
      label("CLOSED GATE", g.x + g.w / 2, top - 8, getCss("--gate"));
    }
  }

  function drawWalls() {
    for (const w of level.walls) {
      const top = wallTop(w);
      if (w.modified) {
        const fullTop = GROUND_Y - w.hFull;
        ctx.setLineDash([5, 5]);
        ctx.strokeStyle = "rgba(120,140,200,0.35)";
        ctx.lineWidth = 1;
        ctx.strokeRect(w.x, fullTop, w.w, w.hFull - w.hLow);
        ctx.setLineDash([]);
      }
      const grd = ctx.createLinearGradient(w.x, top, w.x, GROUND_Y);
      grd.addColorStop(0, "#7f8db0");
      grd.addColorStop(1, "#3b4666");
      ctx.fillStyle = grd;
      ctx.fillRect(w.x, top, w.w, wallHeight(w));
      ctx.strokeStyle = "rgba(210,220,245,0.85)";
      ctx.lineWidth = 2;
      ctx.strokeRect(w.x, top, w.w, wallHeight(w));
      ctx.strokeStyle = "rgba(0,0,0,0.22)";
      ctx.lineWidth = 1;
      for (let y = top + 18; y < GROUND_Y; y += 20) {
        ctx.beginPath(); ctx.moveTo(w.x, y); ctx.lineTo(w.x + w.w, y); ctx.stroke();
      }
      if (w.modified) {
        label("TOP REMOVED — jump over!", w.x + w.w / 2, top - 10, "#9cffb0");
      } else {
        label("SOLID WALL — TOO TALL", w.x + w.w / 2, top - 26, "#cdd6ee");
        label("stack the squares to climb it", w.x + w.w / 2, top - 11,
              "rgba(205,214,238,0.8)", 11);
      }
    }
  }

  function drawGoal() {
    const x = level.goalX;
    ctx.strokeStyle = "rgba(255,255,255,0.4)";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(x, GROUND_Y);
    ctx.lineTo(x, GROUND_Y - 150);
    ctx.stroke();
    const fs = 14;
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 3; c++) {
        ctx.fillStyle = (r + c) % 2 ? "#ffffff" : "#11141f";
        ctx.fillRect(x + c * fs, GROUND_Y - 150 + r * fs, fs, fs);
      }
    }
    label("FINISH — both squares!", x + 50, GROUND_Y - 158, "#ffffff");
  }

  function drawPlayer(p) {
    for (let i = 0; i < p.trail.length; i++) {
      const t = p.trail[i];
      ctx.globalAlpha = (i / p.trail.length) * 0.25;
      ctx.fillStyle = p.color;
      ctx.fillRect(t.x, t.y, p.w, p.h);
    }
    ctx.globalAlpha = 1;

    ctx.shadowColor = p.color;
    ctx.shadowBlur = p.slow > 0 ? 6 : 16;
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x, p.y, p.w, p.h);
    ctx.shadowBlur = 0;

    ctx.fillStyle = "rgba(0,0,0,0.35)";
    ctx.fillRect(p.x + 8, p.y + 8, p.w - 16, p.h - 16);

    label(p.name, p.x + p.w / 2, p.y - 8, p.color, 12);
    let tag = null;
    if (p.role === "heavy") tag = "⬇ heavy (slow • high jump)";
    else if (p.role === "light") tag = "⬆ light (fast • low jump)";
    if (p.slow > 0) tag = "🐌 slowed";
    if (tag) label(tag, p.x + p.w / 2, p.y - 22, getCss("--portal"), 11);
    if (p.finished) label("✓", p.x + p.w / 2, p.y + p.h / 2 + 5, "#9cffb0", 18);
  }

  function label(text, cx, y, color, size = 13) {
    ctx.save();
    ctx.font = `600 ${size}px "Segoe UI", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    ctx.fillStyle = "rgba(0,0,0,0.55)";
    ctx.fillText(text, cx + 1, y + 1);
    ctx.fillStyle = color;
    ctx.fillText(text, cx, y);
    ctx.restore();
  }

  function drawMiniStatus() {
    const gap = Math.abs(players[0].x - players[1].x) | 0;
    const lead = players[0].x > players[1].x ? "P1" : "P2";
    ctx.save();
    ctx.font = '600 13px "Segoe UI", sans-serif';
    ctx.textAlign = "left";
    ctx.fillStyle = "rgba(255,255,255,0.7)";
    ctx.fillText(`desync gap: ${gap}px  (lead: ${gap > 6 ? lead : "—"})`, 14, H - 16);
    ctx.textAlign = "right";
    ctx.fillStyle = practiceMode ? "#8affc0" : "rgba(255,255,255,0.55)";
    ctx.fillText(`Practice: ${practiceMode ? "ON" : "OFF"}  (P)`, W - 14, H - 16);
    ctx.restore();
  }

  function drawStuckHint() {
    if (state !== "playing" || level.stuckT < 5) return;
    ctx.save();
    ctx.font = '600 14px "Segoe UI", sans-serif';
    ctx.textAlign = "center";
    ctx.fillStyle = "rgba(255,255,255,0.82)";
    const msg = practiceMode
      ? "Stuck? Jump the REAR square onto the front one to climb.  (R = full restart)"
      : "Stuck at the wall? Stack the squares to climb.  Turn on Practice (P) to respawn at checkpoints.";
    ctx.fillText(msg, W / 2, 40);
    ctx.restore();
  }

  // ---------- overlay control ---------------------------------
  const overlay = document.getElementById("overlay");

  function setOverlay(s) {
    if (s === "playing") { overlay.classList.remove("show"); return; }
    overlay.classList.add("show");
    if (s === "menu") return; // keep the original start panel

    let title, sub, result, btn;
    if (s === "won") {
      title = "LEVEL CLEAR!";
      sub = "Teamwork achieved.";
      result = "Gate opened, wall scaled, roles flipped — both squares " +
               "reached the flag. 🎉";
      btn = "PLAY AGAIN";
    } else {
      title = "CRASH!";
      sub = (deathSquare ? deathSquare.name : "A square") + " hit a hazard.";
      result = "Tip: turn on Practice Mode (press P) to respawn at the last " +
               "checkpoint instead of restarting the whole level.";
      btn = "RETRY";
    }
    overlay.innerHTML = `
      <div class="panel">
        <h1>${title}</h1>
        <p class="subtitle">${sub}</p>
        <p class="result">${result}</p>
        <button id="again-btn">${btn} <span style="font-size:13px">(R)</span></button>
      </div>`;
    document.getElementById("again-btn")
      .addEventListener("click", () => resetGame());
  }

  // ---------- main loop ---------------------------------------
  let last = performance.now();
  let acc = 0;
  const STEP = 1 / 120; // fixed physics step

  function frame(now) {
    let dt = (now - last) / 1000;
    last = now;
    if (dt > 0.1) dt = 0.1; // clamp after tab switches
    acc += dt;
    while (acc >= STEP) { update(STEP); acc -= STEP; }
    if (deathFlash > 0) deathFlash -= dt;
    if (respawnFlash > 0) respawnFlash -= dt;
    render();
    requestAnimationFrame(frame);
  }

  // ---------- boot --------------------------------------------
  resetGame(true); // start on the menu
  const startBtn = document.getElementById("start-btn");
  if (startBtn) startBtn.addEventListener("click", () => {
    const cb = document.getElementById("practice-toggle");
    if (cb) practiceMode = cb.checked;
    resetGame();
  });
  const cb0 = document.getElementById("practice-toggle");
  if (cb0) cb0.addEventListener("change", (e) => { practiceMode = e.target.checked; });

  // optional read-only hook for automated playtesting (?debug=1)
  if (new URLSearchParams(location.search).get("debug")) {
    window.__duo = () => ({
      state,
      time: level.time,
      practiceMode,
      players: players.map((p) => ({
        name: p.name, x: p.x, y: p.y, onGround: p.onGround,
        onSquare: p.onSquare, blocked: p.blocked, slow: p.slow,
        role: p.role, finished: p.finished,
      })),
      portalsUsed: level.portals.map((p) => p.used),
      plate: { pressed: level.plate.pressed, latched: level.plate.latched },
      gateOpen: gateIsOpen(),
      walls: level.walls.map((w) => ({ x: w.x, w: w.w, modified: w.modified })),
      roleFlips: level.roleFlips.map((r) => ({ x: r.x, used: r.used })),
      checkpoints: level.checkpoints.map((c) => ({ x: c.x, reached: c.reached })),
      setPractice: (v) => setPractice(v),
      start: () => resetGame(),
    });
  }

  requestAnimationFrame(frame);
})();
