import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { Html, Sparkles } from '@react-three/drei';
import { agentWorldPosition, getGlowTexture, SEAT_Z } from './AgentDesk.jsx';
import { AGENT_BY_ID } from '../lib/agents.js';
import { shishiBus } from '../lib/shishiBus.js';

/* ──────────────────────────────────────────────────────────────────────────
   ShiShi — purely decorative. No agent process, no IPC, no backend.
   Props: taskRunning (bool), activeAgent (agent id | null).
   Idle: little interactions with aminDamon. Task: stands up, supervises the
   active agent, patrols the aisles, then returns and waves at aminDamon.
   ────────────────────────────────────────────────────────────────────────── */

const MU = THREE.MathUtils;
const PINK = '#ec4899';
const [AMIN_X, , AMIN_Z] = agentWorldPosition(AGENT_BY_ID.aminDamon);
const DESK_X = AMIN_X - 3.1; // beside aminDamon's platform, up front
const DESK_Z = AMIN_Z;
const FACE = Math.PI; // she faces the team (-z), like aminDamon
const HOME = { x: DESK_X, z: DESK_Z - SEAT_Z }; // seat is behind the desk, camera side
const SIDE_X = DESK_X - 1.3; // free lane beside her desk
const angDiff = (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b));
const SCALE = 0.92;

/* ── geometry / material helpers ────────────────────────────────────────── */
const G = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(1, 20, 14),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 16),
  hemi: new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2),
  torus: new THREE.TorusGeometry(1, 0.07, 10, 40),
  plane: new THREE.PlaneGeometry(1, 1),
  shade: new THREE.CylinderGeometry(0.4, 1, 1, 24, 1, true),
  cone: new THREE.ConeGeometry(1, 1, 10).rotateX(Math.PI / 2), // points along +z
};
const taper = new THREE.CylinderGeometry(0.7071, 0.7071 * 0.78, 1, 4, 1);
taper.rotateY(Math.PI / 4);
const flare = new THREE.CylinderGeometry(0.7071 * 0.8, 0.7071 * 1.25, 1, 12, 1);
G.taper = taper;
G.flare = flare;

function makeHeartGeo(size) {
  const s = new THREE.Shape();
  s.moveTo(0.25, 0.25);
  s.bezierCurveTo(0.25, 0.25, 0.2, 0, 0, 0);
  s.bezierCurveTo(-0.3, 0, -0.3, 0.35, -0.3, 0.35);
  s.bezierCurveTo(-0.3, 0.55, -0.1, 0.77, 0.25, 0.95);
  s.bezierCurveTo(0.6, 0.77, 0.8, 0.55, 0.8, 0.35);
  s.bezierCurveTo(0.8, 0.35, 0.8, 0, 0.5, 0);
  s.bezierCurveTo(0.35, 0, 0.25, 0.25, 0.25, 0.25);
  const g = new THREE.ExtrudeGeometry(s, { depth: 0.22, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 3 });
  g.translate(-0.25, -0.475, -0.11);
  g.rotateZ(Math.PI); // shape is authored upside-down
  g.scale(size, size, size);
  return g;
}
const HEART_BIG = makeHeartGeo(0.12);
const HEART_SMALL = makeHeartGeo(0.045);

const std = (color, roughness = 0.6, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
const glowBasic = (color, k) => new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(k), toneMapped: false });

function M({ g, m, p, s, r, cs, ...rest }) {
  return <mesh geometry={g} material={m} position={p} scale={s} rotation={r} castShadow={cs} {...rest} />;
}
const Box = (props) => <M g={G.box} {...props} />;
const Ball = (props) => <M g={G.sphere} {...props} />;
const Cyl = ({ rad = 1, h = 1, s, ...props }) => <M g={G.cyl} s={s || [rad, h, rad]} {...props} />;

function gradientTexture() {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 256;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#f9a8d4');
  g.addColorStop(1, '#ec4899');
  x.fillStyle = g;
  x.fillRect(0, 0, 64, 256);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function laptopTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 150;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 256, 150);
  g.addColorStop(0, '#2a0f24');
  g.addColorStop(1, '#5b1745');
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 150);
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  [[50, 40, 30], [200, 50, 24], [128, 82, 56], [60, 112, 20], [210, 112, 28]].forEach(([px, py, sz], i) => {
    x.font = `${sz}px "Segoe UI Symbol", Arial, sans-serif`;
    x.fillStyle = i % 2 ? '#ff9ccb' : '#ff5fa8';
    x.fillText('♥', px, py);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function nameplateTexture() {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const x = c.getContext('2d');
  const g = x.createLinearGradient(0, 0, 256, 0);
  g.addColorStop(0, '#fdf2f8');
  g.addColorStop(1, '#fbcfe8');
  x.fillStyle = g;
  x.fillRect(0, 0, 256, 64);
  x.fillStyle = '#ec4899';
  x.fillRect(0, 58, 256, 6);
  x.font = 'italic 600 38px "Palatino Linotype", Georgia, "Times New Roman", serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillStyle = '#9d174d';
  x.fillText('ShiShi', 128, 31);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/* ── path planning on the aisle grid (avoids walking through desks) ─────── */
const AISLES = [-5.4, -1.9, 1.5, 4.6];
const COLS = [-7.5, -3.0, 7.6];
const PERIM = [[7.6, 1.5], [7.6, -5.4], [-7.5, -5.4], [-7.5, 1.5]];
const nearest = (arr, v) => arr.reduce((b, c) => (Math.abs(c - v) < Math.abs(b - v) ? c : b));

function plan(from, to) {
  const pts = [[from.x, from.z]];
  let sx = from.x, sz = from.z, ex = to.x, ez = to.z;
  const nearAmin = (p) => p.x > DESK_X + 1.1; // lane between her desk and his platform
  if (from.z > 5.2) { // step out beside her desk (or up the lane next to aminDamon)
    if (nearAmin(from)) pts.push([from.x, 4.6]);
    else { pts.push([SIDE_X, from.z], [SIDE_X, 4.6]); sx = SIDE_X; }
    sz = 4.6;
  }
  if (to.z > 5.2) { ex = nearAmin(to) ? to.x : SIDE_X; ez = 4.6; }
  const a1 = nearest(AISLES, sz);
  const a2 = nearest(AISLES, ez);
  pts.push([sx, a1]);
  if (a1 !== a2) {
    const c = COLS.reduce((b, k) => (Math.abs(sx - k) + Math.abs(ex - k) < Math.abs(sx - b) + Math.abs(ex - b) ? k : b));
    pts.push([c, a1], [c, a2]);
  }
  pts.push([ex, a2]);
  if (to.z > 5.2 && !nearAmin(to)) pts.push([SIDE_X, to.z]);
  pts.push([to.x, to.z]);
  const out = [];
  for (const p of pts) {
    const l = out[out.length - 1];
    if (!l || Math.hypot(p[0] - l[0], p[1] - l[1]) > 0.05) out.push(p);
  }
  out.shift();
  return out;
}

function watchPoint(id) {
  const a = AGENT_BY_ID[id];
  if (!a) return null;
  const [ax, , az] = agentWorldPosition(a);
  if (id === 'aminDamon') return { x: ax - 1.95, z: az + 0.3, yaw: Math.PI / 2 }; // beside him, facing him
  const s = ax > 5 ? -1 : 1;
  return { x: ax + s * 0.55, z: az - 1.25, yaw: 0 }; // behind the agent's chair, looking over their shoulder
}

/* ── state machine ──────────────────────────────────────────────────────── */
const smooth = (x) => x * x * (3 - 2 * MU.clamp(x, 0, 1));
const ramp = (e, a, h, b) => (e < 0 ? 0 : e < a ? smooth(e / a) : e < a + h ? 1 : e < a + h + b ? 1 - smooth((e - a - h) / b) : 0);
const ANIM_DUR = { A: 3.6, B: 3.2, C: 2.6, D: 5 };
const ANIMS = ['A', 'B', 'C', 'D', 'E']; // E = walk over and stand beside aminDamon, then come back
const VISIT = { x: AMIN_X - 1.9, z: HOME.z, yaw: Math.PI / 2 };
const rand = (a, b) => a + Math.random() * (b - a);

function newState() {
  return {
    mode: 'seated', pos: new THREE.Vector3(HOME.x, 0, HOME.z), yaw: FACE, endYaw: FACE, stand: 0, path: [], idx: 0, goal: '', vmax: 1.6, v: 0, walkPh: 0,
    riseT: 0, watchT: 0, patrolLeft: 0, patrolIdx: -1, nextIn: rand(5, 9), anim: null, lastAnim: '', offX: 0, lookYaw: 0, lampK: 1,
    magT: 0, magK: 0, wave: 0,
  };
}

function startPath(S, to, goal, vmax, direct) {
  S.path = direct ? [[to.x, to.z]] : plan(S.pos, to);
  S.idx = 0;
  S.goal = goal;
  S.endYaw = to.yaw !== undefined ? to.yaw : goal === 'home' ? FACE : 0;
  let len = 0;
  let px = S.pos.x, pz = S.pos.z;
  for (const [x, z] of S.path) { len += Math.hypot(x - px, z - pz); px = x; pz = z; }
  S.vmax = vmax || MU.clamp(len / 2.2, 1.3, 4);
  S.mode = S.path.length ? 'walk' : 'arrive';
}

function patrolStep(S, run) {
  if (run.active && S.patrolLeft <= 0) {
    const w = watchPoint(run.active);
    if (w) return startPath(S, w, 'watch');
  }
  if (S.patrolIdx < 0) {
    let best = 0, bd = 1e9;
    PERIM.forEach(([x, z], i) => { const d = Math.hypot(x - S.pos.x, z - S.pos.z); if (d < bd) { bd = d; best = i; } });
    S.patrolIdx = best - 1;
  }
  S.patrolIdx = (S.patrolIdx + 1) % PERIM.length;
  const [x, z] = PERIM[S.patrolIdx];
  startPath(S, { x, z }, 'patrol', 0.9);
}

function goDuty(S, run) {
  S.anim = null;
  if (run.active) {
    const w = watchPoint(run.active);
    if (w) return startPath(S, w, 'watch');
  }
  S.patrolLeft = 99;
  patrolStep(S, run);
}

function retarget(S, run) {
  if (run.running) {
    S.patrolLeft = 0;
    S.visit = false;
    if (S.mode === 'seated' || S.mode === 'sit') {
      S.anim = null;
      S.mode = 'rise';
      S.riseT = 0;
    } else if (S.mode !== 'rise') {
      goDuty(S, run);
    }
  } else if (S.mode !== 'seated' && S.mode !== 'sit' && !S.visit) {
    startPath(S, HOME, 'home', 1.5);
  }
}

function arrive(S, run) {
  S.v = 0;
  if (S.goal === 'visit') { S.mode = 'visitHold'; S.holdT = 0; }
  else if (S.goal === 'watch') { S.mode = 'watch'; S.watchT = 0; S.magT = 0; }
  else if (S.goal === 'home') { S.mode = 'sit'; }
  else if (S.goal === 'patrol') {
    S.patrolLeft -= 1;
    patrolStep(S, run);
  }
}

/* ── component ──────────────────────────────────────────────────────────── */
export default function ShiShiCharacter({ taskRunning = false, activeAgent = null }) {
  // A short gap between two agents must not make her run back to her desk.
  const [running, setRunning] = useState(taskRunning);
  useEffect(() => {
    if (taskRunning) { setRunning(true); return undefined; }
    const id = setTimeout(() => setRunning(false), 2500);
    return () => clearTimeout(id);
  }, [taskRunning]);

  const S = useRef(null);
  if (!S.current) S.current = newState();
  const runRef = useRef({ running: false, active: null });
  runRef.current = { running, active: running ? activeAgent || null : null };

  useEffect(() => {
    retarget(S.current, runRef.current);
  }, [running, activeAgent]);
  useEffect(() => () => { Object.assign(shishiBus, { aminYaw: 0, aminNod: 0, bounce: 0, aminGlow: 0 }); }, []);

  const mats = useMemo(() => {
    const topTex = gradientTexture();
    return {
      deskTop: std('#ffffff', 0.35, 0.05, { map: topTex, emissive: new THREE.Color(PINK), emissiveIntensity: 0.12 }),
      deskBody: std('#be5a8c', 0.45, 0.15, { emissive: new THREE.Color(PINK), emissiveIntensity: 0.1 }),
      metal: std('#2a1722', 0.35, 0.8),
      chair: std('#3b1a2e', 0.55, 0.3),
      plate: new THREE.MeshBasicMaterial({ map: nameplateTexture(), toneMapped: false }),
      lampShade: std('#f472b6', 0.4, 0.2, { side: THREE.DoubleSide, emissive: new THREE.Color('#f472b6'), emissiveIntensity: 0.25 }),
      bulb: glowBasic('#ffd0e6', 2),
      petal: std('#fda4cf', 0.6, 0, { emissive: new THREE.Color('#ec4899'), emissiveIntensity: 0.25 }),
      stem: std('#2f8a52', 0.7),
      pot: std('#fdf2f8', 0.4),
      heartDesk: glowBasic('#ff7ab8', 2.2),
      heart: glowBasic('#ff7ab8', 2.6),
      floorGlow: new THREE.MeshBasicMaterial({ map: getGlowTexture(), color: '#ff6fb0', transparent: true, opacity: 0.4, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      rug: new THREE.MeshBasicMaterial({ map: getGlowTexture(), color: '#f9a8d4', transparent: true, opacity: 0.16, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false }),
      skin: std('#f5d0b8', 0.62),
      skinShade: std('#e3a98f', 0.7),
      hair: std('#120a12', 0.28, 0.2),
      hairShine: std('#5a3348', 0.2, 0.3),
      cloth: std('#7b1234', 0.55, 0.12, { emissive: new THREE.Color('#a3173f'), emissiveIntensity: 0.14 }), // burgundy (zereshki)
      clothBlack: std('#16101a', 0.55, 0.12),
      trim: glowBasic('#ff9ccb', 2.2),
      gold: std('#d9b24c', 0.28, 0.9),
      ribbonC: std('#a3153f', 0.4, 0, { emissive: new THREE.Color('#d11a52'), emissiveIntensity: 0.3 }),
      pants: std('#16101a', 0.8),
      sock: std('#140d14', 0.7),
      shoe: std('#120a10', 0.22, 0.35),
      eye: glowBasic('#ffd6ec', 3.2),
      eyeWhite: std('#fff7f5', 0.3, 0, { emissive: new THREE.Color('#ffe9e6'), emissiveIntensity: 0.35 }),
      iris: std('#5a1020', 0.2, 0.1, { emissive: new THREE.Color('#8c1a35'), emissiveIntensity: 0.55 }),
      eyeShine: glowBasic('#ffffff', 3),
      lip: std('#a3153f', 0.18, 0.05, { emissive: new THREE.Color('#7b0f2e'), emissiveIntensity: 0.3 }),
      shadow: std('#6d1230', 0.8),
      polish: ['#7b1234', '#17111a', '#e8b4a0', '#c1121f', '#f4a6c0', '#d9b24c'].map((c) => std(c, 0.15, 0.1, { emissive: new THREE.Color(c), emissiveIntensity: 0.18 })),
      uvBody: std('#f3e8ec', 0.35, 0.2),
      uvGlow: glowBasic('#b86bff', 2.4),
      cushion: std('#7b1234', 0.85),
      towel: std('#17111a', 0.95),
      fileMat: std('#ece6e4', 0.9),
      fileGrit: std('#2c2430', 0.95),
      steel: std('#c9ccd4', 0.25, 0.9),
      pressOn: ['#7b1234', '#17111a', '#e9b8a8', '#d9b24c'].map((c) => std(c, 0.15, 0.2)),
      acetone: std('#fbcfe8', 0.2, 0, { transparent: true, opacity: 0.85 }),
      cotton: std('#ffffff', 0.95),
      laptop: std('#e9b8a8', 0.3, 0.7),
      laptopScreen: new THREE.MeshBasicMaterial({ map: laptopTexture(), color: new THREE.Color(1.3, 1.3, 1.3), toneMapped: false }),
      chickBody: std('#ffe066', 0.95, 0, { emissive: new THREE.Color('#ffcf33'), emissiveIntensity: 0.12 }),
      beak: std('#ff9a3c', 0.6),
      black: std('#1a1016', 0.3),
      blush: std('#ff9ab8', 0.8, 0, { emissive: new THREE.Color('#ff7ab8'), emissiveIntensity: 0.3 }),
      ribbon: std('#ff4f9a', 0.4, 0, { emissive: new THREE.Color('#ff2f85'), emissiveIntensity: 0.3 }),
      tea: std('#a15a3a', 0.4),
      steam: new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.35, depthWrite: false }),
      nbA: std('#f9a8d4', 0.7),
      nbB: std('#c4b5fd', 0.7),
      nbC: std('#fde68a', 0.7),
      trimSolid: std('#f472b6', 0.35, 0.4),
      tw1: glowBasic('#ffb3d9', 2),
      tw2: glowBasic('#fff1c9', 2),
      magnifier: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe3f1').multiplyScalar(2.2), toneMapped: false }),
    };
  }, []);

  const root = useRef(), body = useRef(), torso = useRef(), br = useRef(), head = useRef(), eyes = useRef(), hairBack = useRef();
  const upA = useRef(), upB = useRef(), foA = useRef(), foB = useRef();
  const legL = useRef(), legR = useRef(), seated = useRef(), standing = useRef();
  const chick = useRef(), steam = useRef([]);
  const heart = useRef(), mag = useRef(), bulb = useRef(), pinkLight = useRef(), glowPlane = useRef(), lampLight = useRef();

  useFrame((st, dtRaw) => {
    const dt = Math.min(dtRaw, 0.05);
    const t = st.clock.elapsedTime;
    const s = S.current;
    const run = runRef.current;
    if (!root.current) return;

    /* ---- mode logic ---- */
    let moving = false;
    switch (s.mode) {
      case 'rise':
        s.riseT += dt;
        if (s.riseT > 1.0) {
          if (s.visit) startPath(s, VISIT, 'visit', 1.3, true);
          else goDuty(s, run);
        }
        break;
      case 'visitHold':
        s.holdT += dt;
        s.v = 0;
        s.yaw += angDiff(VISIT.yaw, s.yaw) * (1 - Math.exp(-4 * dt));
        if (s.holdT > 5) startPath(s, HOME, 'home', 1.3, true);
        break;
      case 'walk': {
        const tgt = s.path[s.idx];
        const dx = tgt[0] - s.pos.x, dz = tgt[1] - s.pos.z;
        const dist = Math.hypot(dx, dz);
        const last = s.idx === s.path.length - 1;
        const desired = s.vmax * (last ? MU.clamp(0.3 + dist / 1.2, 0.3, 1) : 1);
        s.v = MU.damp(s.v, desired, 4, dt);
        const step = s.v * dt;
        moving = true;
        if (dist <= step) {
          s.pos.x = tgt[0]; s.pos.z = tgt[1];
          s.idx += 1;
          if (s.idx >= s.path.length) { s.mode = 'arrive'; }
        } else {
          s.pos.x += (dx / dist) * step;
          s.pos.z += (dz / dist) * step;
          const ty = Math.atan2(dx, dz);
          const d = Math.atan2(Math.sin(ty - s.yaw), Math.cos(ty - s.yaw));
          s.yaw += d * (1 - Math.exp(-8 * dt));
          s.walkPh += dt * (3 + s.v * 2.6);
        }
        break;
      }
      case 'arrive':
        arrive(s, run);
        break;
      case 'watch': {
        s.watchT += dt;
        s.v = 0;
        s.yaw += angDiff(s.endYaw, s.yaw) * (1 - Math.exp(-4 * dt));
        s.magT += dt;
        if (run.active && s.watchT > 28) { s.patrolLeft = 2; s.watchT = 0; patrolStep(s, run); }
        break;
      }
      case 'sit':
        s.v = 0;
        s.pos.x = HOME.x; s.pos.z = HOME.z;
        s.yaw += angDiff(FACE, s.yaw) * (1 - Math.exp(-5 * dt));
        if (s.stand < 0.03) {
          s.visit = false;
          s.mode = 'seated';
          s.anim = { type: 'B', t: 0 };
          s.nextIn = rand(16, 24);
        }
        break;
      default: {
        // seated + idle interactions
        s.v = 0;
        if (s.anim) {
          s.anim.t += dt;
          if (s.anim.t > ANIM_DUR[s.anim.type]) { s.lastAnim = s.anim.type; s.anim = null; s.nextIn = rand(15, 25); }
        } else {
          s.nextIn -= dt;
          if (s.nextIn <= 0) {
            const pool = ANIMS.filter((a) => a !== s.lastAnim);
            const type = pool[Math.floor(Math.random() * pool.length)];
            if (type === 'E') {
              s.lastAnim = 'E';
              s.visit = true;
              s.mode = 'rise';
              s.riseT = 0;
              s.nextIn = rand(15, 25);
            } else {
              s.anim = { type, t: 0 };
            }
          }
        }
      }
    }

    /* ---- idle animation targets ---- */
    let sYaw = 0, aYaw = 0, aNod = 0, bounce = 0, glow = 0, offX = 0, wave = 0;
    if (s.mode === 'seated' && s.anim) {
      const e = s.anim.t;
      switch (s.anim.type) {
        case 'A': { const k = ramp(e, 0.8, 2, 0.8); sYaw = -0.6 * k; aYaw = 0.55 * k; break; }
        case 'B': { wave = ramp(e, 0.5, 2.2, 0.5); const ne = e - 0.9; aNod = ne > 0 && ne < 1.2 ? Math.sin((ne / 1.2) * Math.PI) * 0.3 : 0; break; }
        case 'C': { const env = ramp(e, 0.15, 2.3, 0.15); bounce = Math.abs(Math.sin((Math.PI * 3 * e) / 2.6)) * 0.05 * env; break; }
        case 'D': { const k = ramp(e, 2, 1, 2); offX = 0.5 * k; sYaw = -0.3 * k; glow = k; break; }
        default:
      }
    }
    if (s.mode === 'visitHold') {
      const k = ramp(s.holdT, 0.8, 3.4, 0.8);
      aYaw = 0.5 * k; // aminDamon turns to her, glows, and gives a small nod
      glow = k;
      const ne = s.holdT - 1.6;
      aNod = ne > 0 && ne < 1.2 ? Math.sin((ne / 1.2) * Math.PI) * 0.25 : 0;
    }
    if (s.mode === 'seated') {
      s.offX = MU.damp(s.offX, offX, 8, dt);
      s.pos.x = HOME.x + s.offX;
      s.pos.z = HOME.z;
    }
    s.lookYaw = MU.damp(s.lookYaw, sYaw, 8, dt);
    s.wave = MU.damp(s.wave, wave, 10, dt);
    shishiBus.aminYaw = MU.damp(shishiBus.aminYaw, aYaw, 8, dt);
    shishiBus.aminNod = MU.damp(shishiBus.aminNod, aNod, 12, dt);
    shishiBus.bounce = MU.damp(shishiBus.bounce, bounce, 14, dt);
    shishiBus.aminGlow = MU.damp(shishiBus.aminGlow, glow, 5, dt);

    /* ---- body pose ---- */
    const standTarget = s.mode === 'seated' || s.mode === 'sit' ? 0 : 1;
    s.stand = MU.damp(s.stand, standTarget, 3.4, dt);
    const stand = smooth(s.stand);
    const hipY = MU.lerp(0.52, 0.95, stand);
    const walkAmt = MU.clamp(s.v / 1.4, 0, 1);
    const watching = s.mode === 'watch';
    const sw = Math.sin(s.walkPh);

    root.current.position.set(s.pos.x, 0, s.pos.z);
    root.current.rotation.y = s.yaw + s.lookYaw;
    body.current.position.y = Math.abs(sw) * 0.03 * walkAmt + bounce * 0.8;
    body.current.scale.y = 1 + bounce * 0.6;
    body.current.rotation.z = sw * 0.05 * walkAmt;
    torso.current.position.y = hipY;
    torso.current.rotation.x = (watching ? 0.2 + Math.sin(t * 0.7) * 0.02 : 0.03 + (1 - stand) * 0.04) + Math.sin(t * 0.6) * 0.008;
    br.current.scale.y = 1 + Math.sin(t * 1.3) * 0.012;

    head.current.rotation.x = (watching ? 0.12 : 0) + Math.sin(t * 0.8) * 0.015;
    head.current.rotation.y = watching ? Math.sin(t * 0.55) * 0.22 + Math.sin(t * 1.7) * 0.05 : Math.sin(t * 0.35) * 0.06 + s.lookYaw * 0.35;
    eyes.current.scale.y = t % 4.7 < 0.11 ? 0.12 : 1;
    hairBack.current.rotation.x = 0.04 + Math.sin(t * 1.1) * 0.02 + walkAmt * 0.15 * Math.abs(sw);
    hairBack.current.rotation.z = Math.sin(t * 0.9) * 0.02 + sw * 0.05 * walkAmt;

    // legs
    seated.current.visible = stand < 0.12;
    standing.current.visible = stand >= 0.12;
    standing.current.position.y = hipY;
    standing.current.scale.y = hipY / 0.95;
    legL.current.rotation.x = sw * 0.55 * walkAmt;
    legR.current.rotation.x = -sw * 0.55 * walkAmt;

    // arms: typing/clasped when seated, relaxed when standing, swinging when walking, waving
    const poseA = MU.lerp(-0.5, watching ? -0.55 : 0.04, stand);
    const poseE = MU.lerp(-0.95, watching ? -1.3 : -0.18, stand);
    // arm "a" (local -x) is the one nearest aminDamon, since she faces the team
    upB.current.rotation.set(poseA + sw * 0.45 * walkAmt, 0, -0.04);
    foB.current.rotation.set(poseE - Math.max(0, -sw) * 0.2 * walkAmt, 0, 0);
    upA.current.rotation.set(MU.lerp(poseA - sw * 0.45 * walkAmt, -2.45, s.wave), 0, 0.04);
    foA.current.rotation.set(MU.lerp(poseE, -0.5, s.wave), 0, Math.sin(t * 10) * 0.4 * s.wave);

    // floating heart + magnifier
    heart.current.rotation.y = t * 0.8;
    heart.current.position.y = 1.17 + Math.sin(t * 1.4) * 0.025;
    heart.current.scale.setScalar(1 + Math.sin(t * 2.2) * 0.05);
    const magWant = watching && s.magT % 9 < 3.2 && s.magT > 1 ? 1 : 0;
    s.magK = MU.damp(s.magK, magWant, 6, dt);
    mag.current.scale.setScalar(Math.max(0.0001, s.magK));
    mag.current.position.y = 1.0 + Math.sin(t * 2.4) * 0.02;
    mag.current.position.x = 0.18;

    // lamp dims while she is up, pink ambient light breathes slowly
    s.lampK = MU.damp(s.lampK, stand > 0.5 ? 0.25 : 1, 3, dt);
    const breathe = 0.82 + Math.sin(t * 0.55) * 0.18;
    if (pinkLight.current) pinkLight.current.intensity = (0.45 + s.lampK * 1.1 + glow * 0.5) * breathe;
    if (lampLight.current) lampLight.current.intensity = 0.2 + s.lampK * 0.9;
    mats.bulb.color.set('#ffd0e6').multiplyScalar(0.5 + s.lampK * 1.7);
    mats.lampShade.emissiveIntensity = 0.05 + s.lampK * 0.25;
    mats.floorGlow.opacity = (0.07 + s.lampK * 0.05) * breathe;
    mats.rug.opacity = 0.04 + breathe * 0.02;

    // desk life: twinkling fairy lights, steam, fidgety chick (hops when she laughs)
    mats.tw1.color.set('#ffb3d9').multiplyScalar(1.1 + Math.sin(t * 2.1) * 0.9);
    mats.tw2.color.set('#fff1c9').multiplyScalar(1.1 + Math.sin(t * 2.1 + Math.PI) * 0.9);
    steam.current.forEach((m, i) => {
      if (!m) return;
      const u = (t * 0.28 + i / 3) % 1;
      m.position.y = 0.11 + u * 0.2;
      m.position.x = Math.sin(t * 2 + i * 2) * 0.012 * u;
      m.scale.setScalar(Math.max(0.0005, Math.sin(u * Math.PI) * 0.02));
    });
    if (chick.current) {
      const hop = Math.pow(Math.max(0, Math.sin(t * 0.9)), 24) * 0.025;
      chick.current.position.y = 0.765 + hop + shishiBus.bounce * 0.7;
      chick.current.rotation.z = Math.sin(t * 1.7) * 0.05;
      chick.current.rotation.y = 0.25 + Math.sin(t * 0.5) * 0.25 + (s.mode === 'visitHold' ? 0 : 0);
    }
  });

  const b = [0.88, 0.85]; // slimmer build

  return (
    <group>
      {/* ───────── desk (static, at aminDamon's left) ───────── */}
      <group position={[DESK_X, 0, DESK_Z]} rotation={[0, FACE, 0]}>
        <M g={G.plane} m={mats.rug} p={[0, 0.03, 0.05]} r={[-Math.PI / 2, 0, 0]} s={[3.8, 3.4, 1]} />
        <M g={G.plane} m={mats.floorGlow} p={[0, 0.045, 0.1]} r={[-Math.PI / 2, 0, 0]} s={[5.2, 4.6, 1]} />
        <pointLight ref={pinkLight} position={[0, 1.6, 0.5]} color="#ff7ab8" intensity={3.5} distance={6.5} decay={2} />

        <Sparkles count={26} scale={[2.4, 1.6, 1.6]} position={[0, 1.1, 0]} size={3} speed={0.25} opacity={0.8} color="#ff9ccb" />

        <Box m={mats.deskTop} p={[0, 0.74, 0]} s={[1.6, 0.05, 0.92]} cs />
        {[[-0.76, -0.41], [0.76, -0.41], [-0.76, 0.41], [0.76, 0.41]].map(([x, z], i) => (
          <Box key={i} m={mats.metal} p={[x, 0.37, z]} s={[0.04, 0.74, 0.04]} cs />
        ))}
        <Box m={mats.deskBody} p={[0, 0.5, 0.43]} s={[1.5, 0.4, 0.02]} cs />
        <Box m={mats.deskBody} p={[0.52, 0.3, 0.1]} s={[0.4, 0.5, 0.6]} cs />
        <Box m={mats.trim} p={[0, 0.715, 0.465]} s={[1.6, 0.012, 0.012]} />

        {/* nameplate */}
        <group position={[-0.5, 0.79, 0.38]} rotation={[-0.55, 0, 0]}>
          <Box m={mats.metal} s={[0.36, 0.09, 0.02]} />
          <M g={G.plane} m={mats.plate} p={[0, 0, 0.0115]} s={[0.34, 0.085, 1]} />
        </group>

        {/* pink lamp */}
        <group position={[0.62, 0, -0.2]}>
          <Cyl m={mats.metal} p={[0, 0.78, 0]} rad={0.07} h={0.02} />
          <Cyl m={mats.metal} p={[-0.06, 0.945, 0]} r={[0, 0, 0.37]} rad={0.011} h={0.34} />
          <M g={G.shade} m={mats.lampShade} p={[-0.12, 1.12, 0]} s={[0.1, 0.1, 0.1]} r={[0, 0, 0.12]} />
          <Ball m={mats.bulb} p={[-0.12, 1.07, 0]} s={0.028} ref={bulb} />
          <pointLight ref={lampLight} position={[-0.12, 1.0, 0.05]} color="#ffb0d6" intensity={1.1} distance={3} decay={2} />
        </group>

        {/* flower in a little pot + heart ornament */}
        <group position={[-0.55, 0.765, -0.05]}>
          <Cyl m={mats.pot} p={[0, 0.04, 0]} rad={0.05} h={0.08} cs />
          <Cyl m={mats.stem} p={[0, 0.16, 0]} rad={0.006} h={0.2} />
          {[0, 1, 2, 3, 4].map((i) => {
            const a = (i / 5) * Math.PI * 2;
            return <Ball key={i} m={mats.petal} p={[Math.cos(a) * 0.035, 0.27, Math.sin(a) * 0.035]} s={0.026} />;
          })}
          <Ball m={mats.heartDesk} p={[0, 0.27, 0]} s={0.016} />
        </group>

        {/* rose-gold laptop with a glowing heart screen (screen faces her) */}
        <Box m={mats.laptop} p={[0, 0.774, -0.05]} s={[0.42, 0.014, 0.28]} cs />
        <Box m={mats.trim} p={[0, 0.768, -0.05]} s={[0.43, 0.004, 0.29]} />
        <group position={[0, 0.782, 0.09]} rotation={[0.28, 0, 0]}>
          <Box m={mats.laptop} p={[0, 0.13, 0]} s={[0.42, 0.26, 0.012]} cs />
          <M g={G.plane} m={mats.laptopScreen} p={[0, 0.13, -0.0068]} r={[0, Math.PI, 0]} s={[0.39, 0.23, 1]} />
        </group>

        {/* fluffy chick plush */}
        <group ref={chick} position={[0.37, 0.765, 0.2]} rotation={[0, 0.25, 0]}>
          <Ball m={mats.chickBody} p={[0, 0.07, 0]} s={[0.078, 0.072, 0.072]} cs />
          <Ball m={mats.chickBody} p={[0, 0.165, 0.01]} s={0.056} cs />
          <Ball m={mats.chickBody} p={[0, 0.222, 0.005]} s={[0.012, 0.022, 0.012]} r={[0.3, 0, 0.3]} />
          <Ball m={mats.chickBody} p={[0.012, 0.225, 0.008]} s={[0.01, 0.02, 0.01]} r={[0.3, 0, -0.4]} />
          <M g={G.cone} m={mats.beak} p={[0, 0.155, 0.063]} s={[0.014, 0.014, 0.028]} />
          <Ball m={mats.black} p={[-0.022, 0.182, 0.05]} s={0.0085} />
          <Ball m={mats.black} p={[0.022, 0.182, 0.05]} s={0.0085} />
          <Ball m={mats.blush} p={[-0.036, 0.158, 0.046]} s={[0.011, 0.007, 0.005]} />
          <Ball m={mats.blush} p={[0.036, 0.158, 0.046]} s={[0.011, 0.007, 0.005]} />
          <Ball m={mats.chickBody} p={[-0.074, 0.08, 0]} s={[0.014, 0.036, 0.045]} r={[0, 0, 0.35]} />
          <Ball m={mats.chickBody} p={[0.074, 0.08, 0]} s={[0.014, 0.036, 0.045]} r={[0, 0, -0.35]} />
          <Box m={mats.beak} p={[-0.025, 0.004, 0.02]} s={[0.02, 0.008, 0.03]} />
          <Box m={mats.beak} p={[0.025, 0.004, 0.02]} s={[0.02, 0.008, 0.03]} />
          {/* tiny bow */}
          <Ball m={mats.ribbon} p={[0.04, 0.2, 0.01]} s={[0.018, 0.012, 0.01]} r={[0, 0, 0.5]} />
          <Ball m={mats.ribbon} p={[0.066, 0.2, 0.01]} s={[0.018, 0.012, 0.01]} r={[0, 0, -0.5]} />
          <Ball m={mats.ribbon} p={[0.053, 0.2, 0.012]} s={0.008} />
        </group>

        {/* mug with a heart + rising steam */}
        <group position={[-0.34, 0.765, -0.22]}>
          <Cyl m={mats.pot} p={[0, 0.045, 0]} rad={0.045} h={0.09} cs />
          <Cyl m={mats.tea} p={[0, 0.088, 0]} rad={0.039} h={0.004} />
          <M g={G.torus} m={mats.pot} p={[0.05, 0.05, 0]} s={0.028} />
          <M g={HEART_SMALL} m={mats.heartDesk} p={[0, 0.05, 0.047]} s={[0.55, 0.55, 0.3]} />
          {[0, 1, 2].map((i) => (
            <Ball key={i} ref={(el) => { steam.current[i] = el; }} m={mats.steam} p={[0, 0.12, 0]} s={0.001} />
          ))}
        </group>

        {/* stack of pastel notebooks + pen cup */}
        <group position={[0.56, 0.765, 0.22]} rotation={[0, -0.3, 0]}>
          <Box m={mats.nbA} p={[0, 0.012, 0]} s={[0.22, 0.024, 0.16]} cs />
          <Box m={mats.nbB} p={[0.005, 0.036, 0]} s={[0.2, 0.022, 0.15]} r={[0, 0.12, 0]} />
          <Box m={mats.nbC} p={[-0.004, 0.058, 0]} s={[0.19, 0.02, 0.14]} r={[0, -0.1, 0]} />
          <Ball m={mats.heartDesk} p={[0, 0.07, 0.04]} s={0.012} />
        </group>
        <group position={[-0.7, 0.765, 0.18]}>
          <Cyl m={mats.pot} p={[0, 0.04, 0]} rad={0.028} h={0.08} />
          <Box m={mats.ribbon} p={[-0.008, 0.1, 0]} s={[0.006, 0.07, 0.006]} r={[0, 0, 0.15]} />
          <Box m={mats.petal} p={[0.008, 0.1, 0]} s={[0.006, 0.065, 0.006]} r={[0, 0, -0.2]} />
          <Ball m={mats.heartDesk} p={[0.01, 0.14, 0]} s={0.01} />
          {/* nail-art brush + file */}
          <Box m={mats.clothBlack} p={[0, 0.112, 0.01]} s={[0.006, 0.08, 0.006]} r={[0.15, 0, 0]} />
          <Box m={mats.gold} p={[0, 0.156, 0.016]} s={[0.007, 0.012, 0.007]} r={[0.15, 0, 0]} />
          <Ball m={mats.clothBlack} p={[0, 0.172, 0.018]} s={[0.004, 0.011, 0.004]} r={[0.15, 0, 0]} />
          <Box m={mats.fileMat} p={[-0.016, 0.1, -0.008]} s={[0.012, 0.07, 0.003]} r={[0, 0, 0.25]} />
        </group>

        {/* ── nail-technician corner ── */}
        {/* polish tray */}
        <group position={[-0.03, 0.765, -0.37]}>
          <Box m={mats.clothBlack} p={[0, 0.005, 0]} s={[0.36, 0.01, 0.075]} cs />
          {mats.polish.map((pm, i) => (
            <group key={i} position={[-0.15 + i * 0.06, 0.01, i % 2 ? 0.008 : -0.006]}>
              <Cyl m={pm} p={[0, 0.0225, 0]} rad={0.016} h={0.045} cs />
              <Cyl m={mats.gold} p={[0, 0.048, 0]} rad={0.0105} h={0.006} />
              <Cyl m={mats.black} p={[0, 0.064, 0]} rad={0.009} h={0.03} />
            </group>
          ))}
        </group>
        {/* mini UV/LED gel lamp */}
        <group position={[0.3, 0.765, -0.32]} rotation={[0, 0.15, 0]}>
          <Box m={mats.uvBody} p={[0, 0.014, 0]} s={[0.2, 0.028, 0.14]} cs />
          <M g={G.hemi} m={mats.uvBody} p={[0, 0.028, 0]} s={[0.1, 0.07, 0.07]} cs />
          <Box m={mats.uvGlow} p={[0, 0.04, 0.066]} s={[0.1, 0.028, 0.004]} />
          <Ball m={mats.uvGlow} p={[0.07, 0.014, 0.071]} s={0.007} />
        </group>
        {/* acetone bottle + cotton pads */}
        <group position={[0.47, 0.765, -0.36]}>
          <Cyl m={mats.acetone} p={[0, 0.035, 0]} rad={0.022} h={0.07} cs />
          <Cyl m={mats.gold} p={[0, 0.08, 0]} rad={0.012} h={0.02} />
          <Box m={mats.cloth} p={[0, 0.035, 0.0225]} s={[0.03, 0.025, 0.002]} />
        </group>
        <group position={[0.47, 0.765, -0.27]}>
          {[0, 1, 2].map((i) => (
            <Cyl key={i} m={mats.cotton} p={[0.002 * i, 0.002 + i * 0.004, 0]} rad={0.025} h={0.004} />
          ))}
        </group>
        {/* manicure cushion, files, pusher, press-on nails */}
        <group position={[-0.4, 0.765, 0.14]} rotation={[0, 0.18, 0]}>
          <Box m={mats.towel} p={[0, 0.003, 0]} s={[0.22, 0.006, 0.15]} />
          <Box m={mats.cushion} p={[-0.045, 0.02, 0]} s={[0.1, 0.028, 0.07]} cs />
          <Box m={mats.fileMat} p={[0.055, 0.01, 0.03]} s={[0.1, 0.006, 0.016]} r={[0, 0.5, 0]} />
          <Box m={mats.fileGrit} p={[0.055, 0.0135, 0.03]} s={[0.1, 0.0015, 0.012]} r={[0, 0.5, 0]} />
          <Cyl m={mats.steel} p={[0.07, 0.009, -0.005]} r={[0, 0.3, Math.PI / 2]} rad={0.003} h={0.1} />
          {[0, 1, 2, 3, 4].map((i) => (
            <Ball key={i} m={mats.pressOn[i % 4]} p={[-0.09 + i * 0.045, 0.01, -0.055]} s={[0.009, 0.003, 0.014]} />
          ))}
        </group>
        {/* nail e-file (drill) */}
        <group position={[0.1, 0.765, 0.24]} rotation={[0, -0.2, 0]}>
          <Box m={mats.uvBody} p={[0, 0.016, 0]} s={[0.1, 0.032, 0.07]} cs />
          <Ball m={mats.gold} p={[0.03, 0.034, 0.015]} s={0.008} />
          <Box m={mats.cloth} p={[-0.02, 0.0335, 0]} s={[0.04, 0.003, 0.03]} />
          <Cyl m={mats.clothBlack} p={[0, 0.012, 0.075]} r={[Math.PI / 2, 0, 0]} rad={0.011} h={0.1} cs />
          <Cyl m={mats.steel} p={[0, 0.012, 0.13]} r={[Math.PI / 2, 0, 0]} rad={0.003} h={0.02} />
        </group>

        {/* photo frame with a heart */}
        <group position={[-0.16, 0.775, 0.3]} rotation={[-0.2, 0.2, 0]}>
          <Box m={mats.trimSolid} p={[0, 0.06, 0]} s={[0.12, 0.12, 0.012]} cs />
          <Box m={mats.pot} p={[0, 0.06, 0.0075]} s={[0.095, 0.095, 0.004]} />
          <M g={HEART_SMALL} m={mats.heartDesk} p={[0, 0.06, 0.016]} s={[0.8, 0.8, 0.3]} />
        </group>

        {/* fairy lights draped along the desk front */}
        {Array.from({ length: 13 }, (_, i) => {
          const u = i / 12;
          return (
            <Ball key={i} m={i % 2 ? mats.tw1 : mats.tw2} p={[-0.78 + u * 1.56, 0.7 - Math.sin(u * Math.PI) * 0.07, 0.475]} s={0.014} />
          );
        })}

        {/* chair */}
        <group position={[0, 0, SEAT_Z - 0.1]}>
          <Cyl m={mats.chair} p={[0, 0.46, 0]} rad={0.25} h={0.07} cs />
          <Box m={mats.chair} p={[0, 0.8, -0.24]} s={[0.44, 0.52, 0.07]} cs />
          <Cyl m={mats.chair} p={[0, 0.25, 0]} rad={0.035} h={0.4} />
          <Cyl m={mats.chair} p={[0, 0.05, 0]} rad={0.28} h={0.04} />
        </group>
      </group>

      {/* ───────── character (world space so she can walk) ───────── */}
      <group ref={root} position={[HOME.x, 0, HOME.z]}>
        <group ref={body} scale={[SCALE, SCALE, SCALE]}>
          {/* seated legs */}
          <group ref={seated}>
            {[-1, 1].map((sd) => (
              <React.Fragment key={sd}>
                <Box m={mats.pants} p={[sd * 0.09 * b[0] * 1.1, 0.53, 0.2]} s={[0.13, 0.12, 0.44]} cs />
                <Cyl m={mats.skin} p={[sd * 0.09 * b[0] * 1.1, 0.26, 0.42]} rad={0.05} h={0.5} cs />
                <Cyl m={mats.sock} p={[sd * 0.09 * b[0] * 1.1, 0.17, 0.42]} rad={0.053} h={0.3} />
                <Box m={mats.shoe} p={[sd * 0.09 * b[0] * 1.1, 0.05, 0.48]} s={[0.1, 0.08, 0.25]} />
              </React.Fragment>
            ))}
          </group>
          {/* standing legs, pivoting at the hip */}
          <group ref={standing} position={[0, 0.95, 0]} visible={false}>
            <group ref={legL} position={[-0.09, 0, 0]}>
              <Cyl m={mats.skin} p={[0, -0.475, 0]} rad={0.05} h={0.95} cs />
              <Cyl m={mats.sock} p={[0, -0.76, 0]} rad={0.053} h={0.3} />
              <Cyl m={mats.ribbonC} p={[0, -0.62, 0]} rad={0.055} h={0.02} />
              <Box m={mats.shoe} p={[0, -0.935, 0.04]} s={[0.1, 0.08, 0.25]} />
            </group>
            <group ref={legR} position={[0.09, 0, 0]}>
              <Cyl m={mats.skin} p={[0, -0.475, 0]} rad={0.05} h={0.95} cs />
              <Cyl m={mats.sock} p={[0, -0.76, 0]} rad={0.053} h={0.3} />
              <Cyl m={mats.ribbonC} p={[0, -0.62, 0]} rad={0.055} h={0.02} />
              <Box m={mats.shoe} p={[0, -0.935, 0.04]} s={[0.1, 0.08, 0.25]} />
            </group>
          </group>

          <group ref={torso} position={[0, 0.52, 0]}>
            <Box m={mats.pants} p={[0, 0.03, 0]} s={[0.3, 0.12, 0.18]} />
            {/* skirt */}
            <M g={G.flare} m={mats.clothBlack} p={[0, -0.14, 0]} s={[0.34, 0.5, 0.27]} cs />
            <Cyl m={mats.gold} p={[0, 0.07, 0]} s={[0.17, 0.025, 0.125]} />
            <M g={G.torus} m={mats.ribbonC} p={[0, -0.385, 0]} r={[Math.PI / 2, 0, 0]} s={[0.3, 0.24, 0.3]} />
            <group ref={br}>
              <M g={G.taper} m={mats.cloth} p={[0, 0.27, 0]} s={[0.3, 0.52, 0.17]} cs />
              {/* black pinafore straps over the burgundy blouse */}
              <Box m={mats.clothBlack} p={[-0.065, 0.27, 0.079]} s={[0.03, 0.5, 0.012]} />
              <Box m={mats.clothBlack} p={[0.065, 0.27, 0.079]} s={[0.03, 0.5, 0.012]} />
              {/* chest bow + black collar */}
              <Ball m={mats.ribbonC} p={[-0.04, 0.37, 0.094]} s={[0.04, 0.026, 0.014]} r={[0, 0, 0.45]} />
              <Ball m={mats.ribbonC} p={[0.04, 0.37, 0.094]} s={[0.04, 0.026, 0.014]} r={[0, 0, -0.45]} />
              <Ball m={mats.gold} p={[0, 0.37, 0.1]} s={0.016} />
              <M g={G.torus} m={mats.clothBlack} p={[0, 0.535, 0]} r={[Math.PI / 2, 0, 0]} s={[0.1, 0.085, 0.1]} />
              <Ball m={mats.cloth} p={[-0.17, 0.46, 0]} s={[0.07, 0.05, 0.07]} />
              <Ball m={mats.cloth} p={[0.17, 0.46, 0]} s={[0.07, 0.05, 0.07]} />

              {/* arms (a = -x side, b = +x side, toward aminDamon) */}
              {[['a', -1, upA, foA], ['b', 1, upB, foB]].map(([k, sd, up, fo]) => (
                <group key={k} ref={up} position={[0.17 * sd, 0.45, 0]}>
                  <Ball m={mats.cloth} s={0.052} cs />
                  <Cyl m={mats.cloth} p={[0, -0.07, 0]} rad={0.046} h={0.15} cs />
                  <Cyl m={mats.skin} p={[0, -0.21, 0]} rad={0.04} h={0.15} cs />
                  <group ref={fo} position={[0, -0.28, 0]} rotation={[-0.9, 0, 0]}>
                    <Cyl m={mats.skin} p={[0, -0.13, 0]} rad={0.037} h={0.27} cs />
                    <Ball m={mats.skin} p={[0, -0.285, 0]} s={0.042} cs />
                  </group>
                </group>
              ))}

              {/* long hair, back panel + side locks */}
              <group ref={hairBack} position={[0, 0.72, -0.01]}>
                <Box m={mats.hair} p={[0, -0.27, -0.12]} s={[0.27, 0.74, 0.07]} cs />
                <Box m={mats.hair} p={[0, -0.65, -0.11]} s={[0.25, 0.08, 0.05]} />
                <Box m={mats.hairShine} p={[-0.05, -0.27, -0.158]} s={[0.012, 0.66, 0.004]} />
                <Box m={mats.hairShine} p={[0.06, -0.25, -0.158]} s={[0.008, 0.56, 0.004]} />
              </group>

              <Cyl m={mats.skin} p={[0, 0.56, 0]} rad={0.04} h={0.12} />
              <group ref={head} position={[0, 0.62, 0]}>
                <group position={[0, 0.115, 0]}>
                  <Ball m={mats.skin} s={[0.125, 0.15, 0.13]} cs />
                  {/* tall hair cap with extended back volume */}
                  <M g={G.hemi} m={mats.hair} p={[0, 0.02, -0.012]} s={[0.145, 0.158, 0.148]} r={[-0.3, 0, 0]} cs />
                  <Ball m={mats.hair} p={[0, -0.01, -0.06]} s={[0.145, 0.17, 0.12]} />
                  {/* long straight side curtains falling over the shoulders */}
                  {[-1, 1].map((sd) => (
                    <group key={sd}>
                      <Box m={mats.hair} p={[sd * 0.122, -0.05, 0.0]} s={[0.034, 0.2, 0.11]} />
                      <Box m={mats.hair} p={[sd * 0.118, -0.1, 0.04]} s={[0.034, 0.1, 0.07]} />
                      <Box m={mats.hair} p={[sd * 0.112, -0.3, 0.075]} s={[0.032, 0.4, 0.03]} cs />
                      <Box m={mats.hairShine} p={[sd * 0.112, -0.3, 0.092]} s={[0.006, 0.34, 0.004]} />
                    </group>
                  ))}
                  {/* full fringe / bangs hugging the forehead */}
                  {[-4, -3, -2, -1, 0, 1, 2, 3, 4].map((k) => {
                    const x = k * 0.021;
                    const y = 0.092 - Math.abs(k) * 0.001;
                    const z = 0.13 * Math.sqrt(Math.max(0.05, 1 - (x / 0.125) ** 2 - (y / 0.15) ** 2)) + 0.01;
                    return <Ball key={k} m={mats.hair} p={[x, y, z]} s={[0.0125, 0.028 + Math.abs(k) * 0.002, 0.009]} r={[-0.5, k * 0.14, 0]} />;
                  })}
                  <Box m={mats.hairShine} p={[0.012, 0.09, 0.119]} s={[0.012, 0.004, 0.003]} r={[-0.5, 0, 0]} />
                  {/* eyes: eyeliner + wing, sclera, burgundy iris, pupil, double sparkle */}
                  <group ref={eyes}>
                    {[-1, 1].map((sd) => (
                      <group key={sd} position={[sd * 0.05, 0.005, 0]}>
                        <Ball m={mats.eyeWhite} p={[0, 0, 0.113]} s={[0.025, 0.027, 0.012]} />
                        <Ball m={mats.iris} p={[0, -0.002, 0.12]} s={[0.0165, 0.0215, 0.008]} />
                        <Ball m={mats.black} p={[0, -0.002, 0.1235]} s={[0.0085, 0.011, 0.004]} />
                        <Ball m={mats.eyeShine} p={[0.006, 0.007, 0.1265]} s={0.0036} />
                        <Ball m={mats.eyeShine} p={[-0.005, -0.008, 0.126]} s={0.0018} />
                        <Box m={mats.hair} p={[0, 0.025, 0.11]} s={[0.052, 0.007, 0.012]} />
                        <Box m={mats.hair} p={[sd * 0.028, 0.03, 0.103]} s={[0.018, 0.005, 0.01]} r={[0, 0, sd * 0.45]} />
                      </group>
                    ))}
                  </group>
                  {/* burgundy eyeshadow, soft brows */}
                  <Ball m={mats.shadow} p={[-0.052, 0.042, 0.112]} s={[0.03, 0.011, 0.008]} />
                  <Ball m={mats.shadow} p={[0.052, 0.042, 0.112]} s={[0.03, 0.011, 0.008]} />
                  <Box m={mats.hair} p={[-0.052, 0.052, 0.11]} s={[0.034, 0.0055, 0.008]} r={[0, 0, -0.12]} />
                  <Box m={mats.hair} p={[0.052, 0.052, 0.11]} s={[0.034, 0.0055, 0.008]} r={[0, 0, 0.12]} />
                  {/* nose, glossy burgundy lips, beauty mark */}
                  <Ball m={mats.skinShade} p={[0, -0.026, 0.1285]} s={[0.009, 0.007, 0.007]} />
                  <Ball m={mats.lip} p={[0, -0.0545, 0.1195]} s={[0.0165, 0.0045, 0.007]} />
                  <Ball m={mats.lip} p={[0, -0.0615, 0.1195]} s={[0.0145, 0.0055, 0.007]} />
                  <Ball m={mats.eyeShine} p={[0.002, -0.0625, 0.1255]} s={[0.004, 0.0015, 0.002]} />
                  <Ball m={mats.black} p={[0.03, -0.045, 0.1205]} s={0.0025} />
                  {/* cheeks, gold earrings with burgundy drops, hair ribbon */}
                  <Ball m={mats.blush} p={[-0.07, -0.03, 0.107]} s={[0.025, 0.014, 0.01]} />
                  <Ball m={mats.blush} p={[0.07, -0.03, 0.107]} s={[0.025, 0.014, 0.01]} />
                  {[-1, 1].map((sd) => (
                    <group key={sd}>
                      <Ball m={mats.gold} p={[sd * 0.14, -0.075, 0.02]} s={0.011} />
                      <Ball m={mats.ribbonC} p={[sd * 0.14, -0.1, 0.02]} s={[0.007, 0.011, 0.007]} />
                    </group>
                  ))}
                  <group position={[0.1, 0.1, 0.04]} rotation={[0, 0.3, 0]}>
                    <Ball m={mats.ribbonC} p={[-0.03, 0, 0]} s={[0.034, 0.022, 0.014]} r={[0, 0, 0.5]} />
                    <Ball m={mats.ribbonC} p={[0.03, 0, 0]} s={[0.034, 0.022, 0.014]} r={[0, 0, -0.5]} />
                    <Ball m={mats.gold} s={0.013} />
                  </group>
                </group>
              </group>
            </group>

            {/* floating heart above her head */}
            <group ref={heart} position={[0, 1.17, 0]}>
              <M g={HEART_BIG} m={mats.heart} />
            </group>
            {/* name above her head */}
            <Html position={[0, 1.55, 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
              <div
                style={{
                  padding: '2px 12px', borderRadius: 999, whiteSpace: 'nowrap', background: 'rgba(24,6,14,0.6)', backdropFilter: 'blur(6px)',
                  border: '1px solid rgba(190,18,60,0.65)', boxShadow: '0 0 14px rgba(163,23,63,0.5)', color: '#fecdd3',
                  fontFamily: '"Palatino Linotype", Georgia, serif', fontStyle: 'italic', fontSize: 14, letterSpacing: '0.05em',
                }}
              >
                ShiShi
              </div>
            </Html>
            {/* tiny magnifier (fades in/out while supervising) */}
            <group ref={mag} position={[0.18, 1.0, 0]} scale={0.0001}>
              <M g={G.torus} m={mats.magnifier} s={0.07} r={[0, 0.5, 0]} />
              <Box m={mats.magnifier} p={[0.05, -0.065, 0]} s={[0.012, 0.07, 0.012]} r={[0, 0, -0.7]} />
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}
