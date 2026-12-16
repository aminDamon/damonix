import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Environment, Lightformer, OrbitControls } from '@react-three/drei';
import { EffectComposer, Bloom, Vignette, ToneMapping } from '@react-three/postprocessing';
import { ToneMappingMode } from 'postprocessing';
import { FolderOpen, ScrollText } from 'lucide-react';
import AgentDesk, { agentWorldPosition, agentYaw, getGlowTexture, SEAT_Z, BOSS_Y } from './AgentDesk.jsx';
import ShiShiCharacter from './ShiShiCharacter.jsx';
import CabinetStation, { STATION } from './CabinetStation.jsx';
import { AGENTS, AGENT_BY_ID } from '../lib/agents.js';
import LicenseBadge, { isFeatureLocked, FeatureLockBadge } from './LicenseControls.jsx';

/* ──────────────────────────────────────────────────────────────────────────
   CompanyFloor — the R3F <Canvas> wrapper. A formal executive studio at blue hour:
   herringbone parquet, graphite carpet with a brass inlay, fluted walnut walls, a stone
   brand wall, and a quiet skyline behind the glass. Light is warm and neutral; colour is
   reserved for each agent's small accents. All state still arrives as `statuses: { agentId: 'idle'|'thinking'|'working'|'error' }`.
   ────────────────────────────────────────────────────────────────────────── */

const WALL_Z = -6.4;
const ROOM_HALF_W = 10.5;
const WALL_H = 6;
const FLOOR_W = ROOM_HALF_W * 2;
const FLOOR_D = 18.4;
const FLOOR_Z = 1.8;
const rng = (seed) => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

/* ── procedural textures ────────────────────────────────────────────────── */
function useCanvasTexture(draw, w, h, opts = {}) {
  return useMemo(() => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    if (opts.repeat) {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.repeat.set(...opts.repeat);
      t.anisotropy = 8;
    }
    if (opts.rotation) t.rotation = opts.rotation;
    return t;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
}

// Herringbone parquet. With planks of 1 x N cells the pattern repeats every 2N cells on both axes, so a canvas of
// 2N x 2N cells tiles seamlessly (planks that cross the edge are painted again on the opposite side).
const PLANK_N = 4;
const PLANK_W = 0.15; // metres
const PARQUET_PERIOD = PLANK_N * 2 * PLANK_W;
function drawHerringbone(x, w, h) {
  const r = rng(42);
  const cells = PLANK_N * 2;
  const cs = w / cells;
  const tones = ['#7a5a42', '#84624a', '#6f513b', '#8a684e', '#74553f', '#7f5e45'];
  x.fillStyle = '#3a2a1e';
  x.fillRect(0, 0, w, h);
  const plank = (cx, cy, horiz) => {
    const pw = (horiz ? PLANK_N : 1) * cs;
    const ph = (horiz ? 1 : PLANK_N) * cs;
    const tone = tones[Math.floor(r() * tones.length)];
    const grain = Array.from({ length: 9 }, () => ({ t: r(), s: 1 + r() * 2, dark: r() > 0.45, a: 0.05 + r() * 0.08 }));
    const paint = (ox, oy) => {
      x.globalAlpha = 1;
      x.fillStyle = tone;
      x.fillRect(ox, oy, pw, ph);
      for (const g of grain) {
        x.globalAlpha = g.a;
        x.fillStyle = g.dark ? '#2a1a10' : '#c9a37c';
        if (horiz) x.fillRect(ox, oy + g.t * (ph - g.s), pw, g.s);
        else x.fillRect(ox + g.t * (pw - g.s), oy, g.s, ph);
      }
      x.globalAlpha = 0.5;
      x.strokeStyle = '#22150c';
      x.lineWidth = 1.5;
      x.strokeRect(ox + 0.75, oy + 0.75, pw - 1.5, ph - 1.5);
      x.globalAlpha = 1;
    };
    const ox = cx * cs;
    const oy = cy * cs;
    paint(ox, oy);
    if (ox + pw > w) paint(ox - w, oy);
    if (oy + ph > h) paint(ox, oy - h);
  };
  for (let cy = 0; cy < cells; cy++) {
    for (let cx = 0; cx < cells; cx++) {
      const k = (((cx - cy) % cells) + cells) % cells;
      if (k === 0) plank(cx, cy, true);
      else if (k === cells - 1) plank(cx, cy, false);
    }
  }
}

// Fine woven carpet: a flat tone with a little fibre noise so it does not read as a plain coloured rectangle.
function drawCarpet(x, w, h) {
  const r = rng(17);
  x.fillStyle = '#34363c';
  x.fillRect(0, 0, w, h);
  for (let i = 0; i < 5200; i++) {
    x.globalAlpha = 0.05 + r() * 0.07;
    x.fillStyle = r() > 0.5 ? '#15161a' : '#54575f';
    x.fillRect(r() * w, r() * h, 1 + r() * 2, 1);
  }
  x.globalAlpha = 1;
}

function drawWindows(x, w, h) {
  const r = rng(7);
  x.fillStyle = '#0b0b0b';
  x.fillRect(0, 0, w, h);
  for (let yy = 3; yy < h - 3; yy += 4) {
    for (let xx = 2; xx < w - 2; xx += 4) {
      if (r() > 0.2) continue;
      x.fillStyle = `rgba(255,${214 + r() * 26},${168 + r() * 40},${0.25 + r() * 0.5})`;
      x.fillRect(xx, yy, 2, 2);
    }
  }
}

// Blue-hour sky: a muted warm band sits just behind the roof line, everything else stays deep and quiet.
function drawSky(x, w, h) {
  const g = x.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, '#080808');
  g.addColorStop(0.2, '#141210');
  g.addColorStop(0.3, '#3a2f1c');
  g.addColorStop(0.37, '#5f545a');
  g.addColorStop(0.46, '#1a1814');
  g.addColorStop(0.7, '#0c0c0b');
  g.addColorStop(1, '#070707');
  x.fillStyle = g;
  x.fillRect(0, 0, w, h);
}

function drawWordmark(x, w, h) {
  x.clearRect(0, 0, w, h);
  x.fillStyle = '#ffffff';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  try { x.letterSpacing = '40px'; } catch { /* older canvas: no letter spacing */ }
  // Fit the wordmark: shrink the font until it fits 80% of the canvas width, then size the rule to the visible text.
  let size = 124;
  x.font = `600 ${size}px "Segoe UI", Arial, sans-serif`;
  while (size > 56 && x.measureText('DAMONIX').width > w * 0.8) {
    size -= 4;
    x.font = `600 ${size}px "Segoe UI", Arial, sans-serif`;
  }
  const textW = x.measureText('DAMONIX').width;
  x.fillText('DAMONIX', w / 2 + 20, 100);
  x.globalAlpha = 0.9;
  const ruleW = Math.max(0, textW - 40); // drop the trailing letterSpacing
  x.fillRect(w / 2 - ruleW / 2, 168, ruleW, 2);
  try { x.letterSpacing = '15px'; } catch { /* ignore */ }
  x.globalAlpha = 0.75;
  x.font = '400 30px "Segoe UI", Arial, sans-serif';
  x.fillText('AGENT STUDIO', w / 2 + 7, 210);
  x.globalAlpha = 1;
}

/* ── shared room materials (formal palette: graphite, walnut, brushed brass, stone) ── */
const std = (color, roughness, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
const RM = {
  wall: std('#1d1e22', 0.92),
  frame: std('#1a1917', 0.42, 0.8),
  brass: std('#b08d57', 0.34, 1),
  walnut: std('#5a3c28', 0.55, 0.05),
  walnutDark: std('#3d2819', 0.5, 0.05),
  stone: std('#16171b', 0.32, 0.1),
  marble: std('#dcd8cf', 0.25, 0.05),
  leather: std('#6e4226', 0.6),
  planter: std('#d2cec5', 0.75),
  soil: std('#221a14', 1),
  leafA: std('#27543a', 0.85, 0, { flatShading: true }),
  leafB: std('#33694a', 0.85, 0, { flatShading: true }),
  shadeFabric: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe6c4').multiplyScalar(1.25), toneMapped: false, side: THREE.DoubleSide }),
  cove: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe2bd').multiplyScalar(1.1), toneMapped: false }),
};

/* ── room shell ─────────────────────────────────────────────────────────── */
const SLAT_STEP = 0.21;
const SLAT_ZONES = {
  [-1]: [[-6.05, -3.75], [3.25, 11.7]], // left wall: the gap holds the whiteboard and the cabinet
  1: [[-6.05, -3.45], [3.45, 11.7]], // right wall: the gap holds the brand panel
};
const SLATS = [];
for (const side of [-1, 1]) {
  for (const [a, b] of SLAT_ZONES[side]) {
    for (let z = a; z <= b; z += SLAT_STEP) SLATS.push([side, z]);
  }
}

function Room() {
  const parquet = useCanvasTexture(drawHerringbone, 1024, 1024, { repeat: [FLOOR_W / PARQUET_PERIOD, FLOOR_D / PARQUET_PERIOD], rotation: Math.PI / 4 });
  const wordmark = useCanvasTexture(drawWordmark, 1024, 256);
  const glass = useMemo(() => new THREE.MeshBasicMaterial({ color: '#f4f4f1', transparent: true, opacity: 0.03, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }), []);
  const markMat = useMemo(() => new THREE.MeshBasicMaterial({ map: wordmark, color: '#dcbd84', transparent: true, depthWrite: false, toneMapped: false }), [wordmark]);
  const posts = [-10.5, -7, -3.5, 0, 3.5, 7, 10.5];
  const slats = useRef();

  useLayoutEffect(() => {
    const o = new THREE.Object3D();
    SLATS.forEach(([side, z], i) => {
      o.position.set(side * (ROOM_HALF_W - 0.085), 2.45, z);
      o.scale.set(0.07, 4.6, 0.1);
      o.updateMatrix();
      slats.current.setMatrixAt(i, o.matrix);
    });
    slats.current.instanceMatrix.needsUpdate = true;
  }, []);

  return (
    <group>
      {/* floor: satin herringbone parquet, no reflective tint */}
      <mesh rotation-x={-Math.PI / 2} position={[0, 0, FLOOR_Z]} receiveShadow>
        <planeGeometry args={[FLOOR_W, FLOOR_D]} />
        <meshStandardMaterial map={parquet} roughness={0.58} metalness={0} envMapIntensity={0.55} />
      </mesh>

      {/* glass curtain wall */}
      {posts.map((x) => (
        <mesh key={x} position={[x, WALL_H / 2, WALL_Z]} material={RM.frame} castShadow>
          <boxGeometry args={[0.14, WALL_H, 0.16]} />
        </mesh>
      ))}
      <mesh position={[0, WALL_H, WALL_Z]} material={RM.frame}><boxGeometry args={[ROOM_HALF_W * 2 + 0.2, 0.16, 0.2]} /></mesh>
      <mesh position={[0, 0.16, WALL_Z]} material={RM.frame}><boxGeometry args={[ROOM_HALF_W * 2, 0.32, 0.2]} /></mesh>
      <mesh position={[0, 0.335, WALL_Z + 0.02]} material={RM.brass}><boxGeometry args={[ROOM_HALF_W * 2, 0.03, 0.22]} /></mesh>
      {posts.slice(0, -1).map((x, i) => (
        <mesh key={`g${i}`} position={[x + 1.75, WALL_H / 2 + 0.1, WALL_Z + 0.02]} material={glass}>
          <planeGeometry args={[3.3, WALL_H - 0.3]} />
        </mesh>
      ))}

      {/* side walls: graphite plaster, fluted walnut panelling, brass rail and a warm cove line above it */}
      {[-1, 1].map((s) => (
        <group key={s}>
          <mesh position={[s * ROOM_HALF_W, WALL_H / 2, 2.8]} material={RM.wall} receiveShadow>
            <boxGeometry args={[0.1, WALL_H, 18.4]} />
          </mesh>
          <mesh position={[s * (ROOM_HALF_W - 0.07), 0.09, 2.8]} material={RM.frame}><boxGeometry args={[0.05, 0.18, 18.4]} /></mesh>
          <mesh position={[s * (ROOM_HALF_W - 0.08), 4.8, 2.8]} material={RM.brass}><boxGeometry args={[0.07, 0.035, 18.4]} /></mesh>
          <mesh position={[s * (ROOM_HALF_W - 0.065), 4.87, 2.8]} material={RM.cove}><boxGeometry args={[0.02, 0.025, 18.4]} /></mesh>
        </group>
      ))}
      <instancedMesh ref={slats} args={[null, null, SLATS.length]} material={RM.walnut}>
        <boxGeometry args={[1, 1, 1]} />
      </instancedMesh>

      {/* brand wall (right): honed stone slab with the wordmark in brass */}
      <group position={[ROOM_HALF_W - 0.09, 2.55, 0]}>
        <mesh material={RM.stone} receiveShadow><boxGeometry args={[0.08, 4.4, 6.7]} /></mesh>
        <mesh position={[-0.045, -2.16, 0]} material={RM.brass}><boxGeometry args={[0.02, 0.03, 6.7]} /></mesh>
        <mesh position={[-0.045, 2.16, 0]} material={RM.brass}><boxGeometry args={[0.02, 0.03, 6.7]} /></mesh>
        <mesh position={[-0.05, 0.25, 0]} rotation-y={-Math.PI / 2} material={markMat}>
          <planeGeometry args={[4.8, 1.2]} />
        </mesh>
      </group>
      <pointLight position={[ROOM_HALF_W - 2.6, 4.1, 0]} color="#ffe8c8" intensity={7} distance={9} decay={1.7} />
    </group>
  );
}

/* ── interior decor: carpet, planters, lounge, credenza, floor lamps ──── */
function Plant({ x, z, s = 1 }) {
  return (
    <group position={[x, 0, z]} scale={s}>
      <mesh position={[0, 0.34, 0]} material={RM.planter} castShadow><cylinderGeometry args={[0.3, 0.22, 0.68, 20]} /></mesh>
      <mesh position={[0, 0.69, 0]} material={RM.brass}><cylinderGeometry args={[0.305, 0.305, 0.025, 20]} /></mesh>
      <mesh position={[0, 0.685, 0]} material={RM.soil}><cylinderGeometry args={[0.27, 0.27, 0.03, 16]} /></mesh>
      <mesh position={[0, 0.95, 0]} material={RM.walnutDark}><cylinderGeometry args={[0.025, 0.035, 0.55, 6]} /></mesh>
      <mesh position={[0, 1.35, 0]} material={RM.leafA} castShadow><icosahedronGeometry args={[0.46, 1]} /></mesh>
      <mesh position={[0.2, 1.68, 0.06]} material={RM.leafB} castShadow><icosahedronGeometry args={[0.3, 1]} /></mesh>
      <mesh position={[-0.22, 1.58, -0.1]} material={RM.leafB}><icosahedronGeometry args={[0.24, 1]} /></mesh>
    </group>
  );
}

function FloorLamp({ x, z }) {
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.02, 0]} material={RM.brass}><cylinderGeometry args={[0.2, 0.22, 0.04, 20]} /></mesh>
      <mesh position={[0, 0.85, 0]} material={RM.brass}><cylinderGeometry args={[0.014, 0.014, 1.66, 8]} /></mesh>
      <mesh position={[0, 1.78, 0]} material={RM.shadeFabric}><cylinderGeometry args={[0.17, 0.23, 0.34, 20, 1, true]} /></mesh>
      <pointLight position={[0, 1.7, 0]} color="#ffe2bd" intensity={2.2} distance={4.5} decay={2} />
    </group>
  );
}

function Armchair({ x, z, ry = 0 }) {
  return (
    <group position={[x, 0, z]} rotation-y={ry}>
      <mesh position={[0, 0.33, 0.02]} material={RM.leather} castShadow><boxGeometry args={[0.72, 0.2, 0.72]} /></mesh>
      <mesh position={[0, 0.62, -0.32]} rotation-x={-0.14} material={RM.leather} castShadow><boxGeometry args={[0.72, 0.6, 0.14]} /></mesh>
      {[-1, 1].map((s) => (
        <mesh key={s} position={[s * 0.42, 0.42, 0]} material={RM.leather} castShadow><boxGeometry args={[0.12, 0.38, 0.78]} /></mesh>
      ))}
      {[[-0.36, -0.3], [0.36, -0.3], [-0.36, 0.32], [0.36, 0.32]].map(([lx, lz], i) => (
        <mesh key={i} position={[lx, 0.12, lz]} material={RM.brass}><cylinderGeometry args={[0.018, 0.012, 0.24, 8]} /></mesh>
      ))}
    </group>
  );
}

function Lounge({ x, z }) {
  const rug = useMemo(() => std('#2c2e33', 1), []);
  return (
    <group position={[x, 0, z]}>
      <mesh position={[0, 0.007, 0]} material={rug} receiveShadow><cylinderGeometry args={[1.9, 1.9, 0.014, 48]} /></mesh>
      <mesh position={[0, 0.021, 0]} rotation-x={-Math.PI / 2} material={RM.brass}><ringGeometry args={[1.76, 1.785, 64]} /></mesh>
      <Armchair x={-0.85} z={-0.25} ry={0.62} />
      <Armchair x={0.85} z={-0.25} ry={-0.62} />
      {/* marble side table */}
      <mesh position={[0, 0.02, 0.5]} material={RM.brass}><cylinderGeometry args={[0.24, 0.26, 0.025, 24]} /></mesh>
      <mesh position={[0, 0.23, 0.5]} material={RM.brass}><cylinderGeometry args={[0.022, 0.022, 0.42, 10]} /></mesh>
      <mesh position={[0, 0.46, 0.5]} material={RM.marble} castShadow><cylinderGeometry args={[0.42, 0.42, 0.04, 32]} /></mesh>
      <mesh position={[0.1, 0.5, 0.45]} material={RM.walnutDark}><boxGeometry args={[0.26, 0.03, 0.19]} /></mesh>
      <mesh position={[-0.16, 0.53, 0.58]} material={RM.planter}><cylinderGeometry args={[0.045, 0.035, 0.09, 14]} /></mesh>
    </group>
  );
}

// Low walnut credenza against the left wall, with a few books and a brass piece on top.
function Credenza({ z }) {
  const books = [['#3a3a38', 0.2], ['#d9d4c7', 0.17], ['#5b2f2a', 0.22], ['#2f4a3c', 0.18]];
  return (
    <group position={[-ROOM_HALF_W + 0.36, 0, z]}>
      <mesh position={[0, 0.47, 0]} material={RM.walnut} castShadow receiveShadow><boxGeometry args={[0.52, 0.7, 2.8]} /></mesh>
      <mesh position={[0, 0.835, 0]} material={RM.stone}><boxGeometry args={[0.56, 0.03, 2.86]} /></mesh>
      <mesh position={[0, 0.06, 0]} material={RM.frame}><boxGeometry args={[0.44, 0.12, 2.6]} /></mesh>
      {[-0.93, 0, 0.93].map((dz) => (
        <mesh key={dz} position={[0.265, 0.6, dz]} material={RM.brass}><boxGeometry args={[0.012, 0.02, 0.3]} /></mesh>
      ))}
      {books.map(([c, hgt], i) => (
        <mesh key={c} position={[-0.05, 0.85 + hgt / 2, -1.05 + i * 0.062]} castShadow>
          <boxGeometry args={[0.26, hgt * 1.5, 0.05]} />
          <meshStandardMaterial color={c} roughness={0.8} />
        </mesh>
      ))}
      <mesh position={[0, 0.98, 0.25]} material={RM.brass} castShadow><sphereGeometry args={[0.13, 24, 16]} /></mesh>
      <mesh position={[0, 0.865, 0.25]} material={RM.marble}><cylinderGeometry args={[0.09, 0.11, 0.03, 20]} /></mesh>
      <mesh position={[0, 0.98, 0.95]} material={RM.planter} castShadow><cylinderGeometry args={[0.07, 0.1, 0.26, 16]} /></mesh>
    </group>
  );
}

const CARPET = { z: -1.15, w: 17.8, d: 9.6, h: 0.016 };
function Decor() {
  const weave = useCanvasTexture(drawCarpet, 256, 256, { repeat: [CARPET.w / 1.2, CARPET.d / 1.2] });
  const carpet = useMemo(() => new THREE.MeshStandardMaterial({ map: weave, roughness: 1, metalness: 0, envMapIntensity: 0.25 }), [weave]);
  const inset = 0.3;
  const y = CARPET.h + 0.002;
  return (
    <group>
      {/* one wall-to-wall style carpet under the team: a real slab (not a decal) so nothing is coplanar with the floor */}
      <group position={[0, 0, CARPET.z]}>
        <mesh position={[0, CARPET.h / 2, 0]} material={carpet} receiveShadow><boxGeometry args={[CARPET.w, CARPET.h, CARPET.d]} /></mesh>
        {/* brass inlay border */}
        {[-1, 1].map((s) => (
          <React.Fragment key={s}>
            <mesh position={[0, y, s * (CARPET.d / 2 - inset)]} material={RM.brass}><boxGeometry args={[CARPET.w - inset * 2, 0.004, 0.025]} /></mesh>
            <mesh position={[s * (CARPET.w / 2 - inset), y, 0]} material={RM.brass}><boxGeometry args={[0.025, 0.004, CARPET.d - inset * 2]} /></mesh>
          </React.Fragment>
        ))}
      </group>

      <Plant x={-9.5} z={-5.3} s={1.15} /><Plant x={9.5} z={-5.3} s={1.15} />
      <Plant x={9.6} z={-3.85} s={0.85} /><Plant x={9.6} z={3.85} s={0.85} />
      <Plant x={-9.5} z={9.2} /><Plant x={9.5} z={9.4} />
      <Lounge x={7.4} z={6.7} />
      <Credenza z={6.3} />
      <FloorLamp x={9.45} z={5.2} /><FloorLamp x={-9.45} z={4.1} />
    </group>
  );
}

/* ── skyline seen through the glass: a quiet blue-hour backdrop ─────────── */
function Skyline() {
  const ref = useRef();
  const winTex = useCanvasTexture(drawWindows, 64, 128, { repeat: [3, 5] });
  const skyTex = useCanvasTexture(drawSky, 4, 256);
  const COUNT = 90;
  const bokeh = useMemo(() => {
    const r = rng(11);
    const N = 180;
    const pos = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const c = new THREE.Color();
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (r() - 0.5) * 110;
      pos[i * 3 + 1] = -22 + r() * 22;
      pos[i * 3 + 2] = -18 - r() * 44;
      c.set(r() > 0.5 ? '#ffd9a8' : '#fff0dc').multiplyScalar(0.5 + r() * 0.5);
      col.set([c.r, c.g, c.b], i * 3);
    }
    return { pos, col };
  }, []);

  useLayoutEffect(() => {
    const r = rng(5);
    const o = new THREE.Object3D();
    const c = new THREE.Color();
    for (let i = 0; i < COUNT; i++) {
      const w = 2.5 + r() * 4;
      const d = 2.5 + r() * 4;
      const top = -9 + r() * 14;
      const h = top + 26;
      o.position.set((r() - 0.5) * 100, top - h / 2, -14 - r() * 40);
      o.scale.set(w, h, d);
      o.updateMatrix();
      ref.current.setMatrixAt(i, o.matrix);
      c.setScalar(0.35 + r() * 0.45);
      ref.current.setColorAt(i, c);
    }
    ref.current.instanceMatrix.needsUpdate = true;
    ref.current.instanceColor.needsUpdate = true;
  }, []);

  return (
    <group>
      <mesh position={[0, -20, -90]}>
        <planeGeometry args={[320, 140]} />
        <meshBasicMaterial map={skyTex} toneMapped={false} fog={false} />
      </mesh>
      <instancedMesh ref={ref} args={[null, null, COUNT]} frustumCulled={false}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial map={winTex} toneMapped={false} fog={false} />
      </instancedMesh>
      <points frustumCulled={false}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" args={[bokeh.pos, 3]} />
          <bufferAttribute attach="attributes-color" args={[bokeh.col, 3]} />
        </bufferGeometry>
        <pointsMaterial map={getGlowTexture()} vertexColors size={1.1} transparent opacity={0.5} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} fog={false} />
      </points>
    </group>
  );
}

/* ── instanced office chairs ────────────────────────────────────────────── */
function Chairs({ agents }) {
  const seat = useRef(), back = useRef(), stem = useRef(), base = useRef();
  const mat = useMemo(() => new THREE.MeshStandardMaterial({ color: '#24201d', roughness: 0.62, metalness: 0.05 }), []);
  useLayoutEffect(() => {
    const parts = [
      [seat, [0, 0.46, SEAT_Z], [0.25, 0.07, 0.25]],
      [back, [0, 0.8, SEAT_Z - 0.24], [0.44, 0.52, 0.07]],
      [stem, [0, 0.25, SEAT_Z], [0.035, 0.4, 0.035]],
      [base, [0, 0.05, SEAT_Z], [0.28, 0.04, 0.28]],
    ];
    const m = new THREE.Matrix4();
    parts.forEach(([ref, off, sc]) => {
      agents.forEach((a, i) => {
        const [x, , z] = agentWorldPosition(a);
        const local = new THREE.Matrix4().compose(new THREE.Vector3(...off), new THREE.Quaternion(), new THREE.Vector3(...sc));
        m.compose(new THREE.Vector3(x, 0, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, agentYaw(a), 0)), new THREE.Vector3(1, 1, 1)).multiply(local);
        ref.current.setMatrixAt(i, m);
      });
      ref.current.instanceMatrix.needsUpdate = true;
    });
  }, [agents]);
  const n = agents.length;
  return (
    <group>
      <instancedMesh ref={seat} args={[null, null, n]} material={mat} castShadow><cylinderGeometry args={[1, 1, 1, 18]} /></instancedMesh>
      <instancedMesh ref={back} args={[null, null, n]} material={mat} castShadow><boxGeometry args={[1, 1, 1]} /></instancedMesh>
      <instancedMesh ref={stem} args={[null, null, n]} material={RM.brass}><cylinderGeometry args={[1, 1, 1, 8]} /></instancedMesh>
      <instancedMesh ref={base} args={[null, null, n]} material={RM.frame}><cylinderGeometry args={[1, 1, 1, 10]} /></instancedMesh>
    </group>
  );
}

/* ── a little slow dust in the air (kept very quiet) ────────────────────── */
function Dust() {
  const N = 70;
  const ref = useRef();
  const seeds = useMemo(() => {
    const r = rng(99);
    return Array.from({ length: N }, () => ({ x: (r() - 0.5) * 18, y: 0.6 + r() * 4.2, z: -6 + r() * 11, p: r() * 6.28, s: 0.08 + r() * 0.18 }));
  }, []);
  const pos = useMemo(() => new Float32Array(N * 3), []);
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    seeds.forEach((d, i) => {
      pos[i * 3] = d.x + Math.sin(t * d.s + d.p) * 0.6;
      pos[i * 3 + 1] = d.y + Math.sin(t * d.s * 0.7 + d.p * 2) * 0.35;
      pos[i * 3 + 2] = d.z + Math.cos(t * d.s + d.p) * 0.6;
    });
    ref.current.geometry.attributes.position.needsUpdate = true;
  });
  return (
    <points ref={ref} frustumCulled={false}>
      <bufferGeometry><bufferAttribute attach="attributes-position" args={[pos, 3]} /></bufferGeometry>
      <pointsMaterial map={getGlowTexture()} color="#fff1dc" size={0.05} transparent opacity={0.22} blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
    </points>
  );
}

/* ── data flow: aminDamon → target desk ─────────────────────────────────── */
const TUBULAR = 64;
const RADIAL = 6;
function Flow({ from, to, color, active, onDone }) {
  const curve = useMemo(() => {
    const a = new THREE.Vector3(...from);
    const b = new THREE.Vector3(...to);
    const mid = a.clone().add(b).multiplyScalar(0.5);
    mid.y += 1.6 + a.distanceTo(b) * 0.18;
    return new THREE.QuadraticBezierCurve3(a, mid, b);
  }, [from, to]);
  const geo = useMemo(() => new THREE.TubeGeometry(curve, TUBULAR, 0.014, RADIAL, false), [curve]);
  const col = useMemo(() => new THREE.Color(color), [color]);
  const tubeMat = useMemo(() => new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.25), transparent: true, opacity: 0.9, toneMapped: false, depthWrite: false }), [col]);
  const partMat = useMemo(() => new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.7), transparent: true, toneMapped: false, depthWrite: false }), [col]);
  const ringMat = useMemo(() => new THREE.MeshBasicMaterial({ color: col.clone().multiplyScalar(1.4), transparent: true, toneMapped: false, depthWrite: false, side: THREE.DoubleSide }), [col]);
  const NP = 18;
  const parts = useRef(), head = useRef(), ring = useRef();
  const st = useRef({ p: 0, fade: 1, arrived: 0 });
  const dummy = useMemo(() => new THREE.Object3D(), []);

  useFrame((s, dt) => {
    const d = Math.min(dt, 0.05);
    const S = st.current;
    const t = s.clock.elapsedTime;
    S.p = Math.min(1, S.p + d / 0.9);
    if (active) S.fade = Math.min(1, S.fade + d * 3);
    else S.fade = Math.max(0, S.fade - d / 0.8);
    if (!active && S.fade <= 0) {
      onDone();
      return;
    }
    const ep = 1 - Math.pow(1 - S.p, 3);
    geo.setDrawRange(0, Math.floor(ep * TUBULAR) * RADIAL * 6);
    tubeMat.opacity = (S.p < 1 ? 0.95 : 0.5 + Math.sin(t * 4) * 0.12) * S.fade;
    partMat.opacity = S.fade;

    for (let i = 0; i < NP; i++) {
      const u = ((t * 0.55 + i / NP) % 1) * ep;
      curve.getPoint(u, dummy.position);
      dummy.scale.setScalar((0.024 + 0.012 * Math.sin(t * 6 + i)) * (S.fade > 0.02 ? 1 : 0));
      dummy.updateMatrix();
      parts.current.setMatrixAt(i, dummy.matrix);
    }
    parts.current.instanceMatrix.needsUpdate = true;

    // leading glow
    curve.getPoint(ep, head.current.position);
    head.current.scale.setScalar(S.p < 1 ? 0.06 : 0.0001);

    // arrival pulse
    if (S.p >= 1) S.arrived += d;
    const k = Math.min(1, S.arrived / 0.8);
    ring.current.visible = S.arrived > 0 && k < 1;
    ring.current.scale.setScalar(0.2 + k * 1.3);
    ringMat.opacity = (1 - k) * 0.9 * S.fade;
  });

  return (
    <group>
      <mesh geometry={geo} material={tubeMat} frustumCulled={false} />
      <instancedMesh ref={parts} args={[null, null, NP]} material={partMat} frustumCulled={false}>
        <sphereGeometry args={[1, 8, 6]} />
      </instancedMesh>
      <mesh ref={head} material={partMat}><sphereGeometry args={[1, 10, 8]} /></mesh>
      <mesh ref={ring} position={[to[0], 0.05, to[2] + 0.2]} rotation={[-Math.PI / 2, 0, 0]} material={ringMat} visible={false}>
        <torusGeometry args={[1, 0.03, 8, 40]} />
      </mesh>
    </group>
  );
}

function Flows({ targets, byId }) {
  const [flows, setFlows] = useState({}); // id -> active
  const key = targets.join(',');
  useEffect(() => {
    setFlows((prev) => {
      const next = {};
      for (const id of Object.keys(prev)) next[id] = false;
      for (const id of targets) next[id] = true;
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const amin = byId.aminDamon || AGENT_BY_ID.aminDamon;
  const [ax, , az] = agentWorldPosition(amin);
  const from = useMemo(() => [ax, BOSS_Y + 1.6, az - 0.4], [ax, az]);
  return (
    <>
      {Object.entries(flows).map(([id, active]) => {
        const a = byId[id];
        if (!a) return null; // the employee left while its flow was fading out
        const [x, , z] = agentWorldPosition(a);
        return (
          <FlowItem key={id} id={id} from={from} to={[x, 1.2, z + SEAT_Z + 0.2]} color={a.color} active={active}
            onDone={() => setFlows((p) => { if (p[id]) return p; const n = { ...p }; delete n[id]; return n; })} />
        );
      })}
    </>
  );
}
// stable props per flow so the curve/geometry isn't rebuilt every render
function FlowItem({ id, from, to, color, active, onDone }) {
  const toRef = useMemo(() => to, [to[0], to[1], to[2]]); // eslint-disable-line react-hooks/exhaustive-deps
  return <Flow from={from} to={toRef} color={color} active={active} onDone={onDone} />;
}

/* ── camera: idle drift + focus on the active agent ─────────────────────── */
function CameraRig({ focus, auto, controls, station, byId }) {
  const { camera, size } = useThree();
  const look = useRef(new THREE.Vector3(0, 0.6, 0.3));
  const pos = useRef(new THREE.Vector3(0, 10, 17));
  const tmp = useMemo(() => new THREE.Vector3(), []);
  useFrame((s, dt) => {
    const d = Math.min(dt, 0.05);
    const t = s.clock.elapsedTime;
    if (!auto.current) {
      // user is driving: just keep our state in sync so "auto view" eases back from here
      pos.current.copy(camera.position);
      if (controls.current) look.current.copy(controls.current.target);
      return;
    }
    const aspect = size.width / Math.max(1, size.height);
    if (station) {
      // Parked at the cabinet + whiteboard on the left wall; back off a little on narrow windows.
      const widen = THREE.MathUtils.clamp(1.7 / aspect, 1, 1.9);
      const lookAt = tmp.set(...STATION.look);
      const goal = new THREE.Vector3(STATION.look[0] + (STATION.pos[0] - STATION.look[0]) * widen, STATION.pos[1], STATION.pos[2]);
      const ks = 1 - Math.exp(-2.8 * d);
      pos.current.lerp(goal, ks);
      look.current.lerp(lookAt, ks);
      camera.position.copy(pos.current);
      camera.lookAt(look.current);
      if (controls.current) controls.current.target.copy(look.current);
      return;
    }
    const fit = THREE.MathUtils.clamp(1.75 / aspect, 1, 2.2);
    const center = new THREE.Vector3(0, 0.7, 1.6);
    let dist = 15.5 * fit;
    let az = Math.sin(t * 0.13) * 0.15;
    let el = THREE.MathUtils.degToRad(29 + Math.sin(t * 0.09) * 2.5);
    if (focus && byId[focus]) {
      const [fx, , fz] = agentWorldPosition(byId[focus]);
      center.lerp(tmp.set(fx, 0.9 + (focus === 'aminDamon' ? 0.3 : 0), fz), 0.62);
      dist *= 0.7;
      az += fx * 0.012;
      el = THREE.MathUtils.degToRad(33);
    }
    const target = new THREE.Vector3(
      center.x + dist * Math.cos(el) * Math.sin(az),
      center.y + dist * Math.sin(el),
      center.z + dist * Math.cos(el) * Math.cos(az)
    );
    const k = 1 - Math.exp(-2.2 * d);
    pos.current.lerp(target, k);
    look.current.lerp(center, k);
    camera.position.copy(pos.current);
    camera.lookAt(look.current);
    if (controls.current) controls.current.target.copy(look.current);
  });
  return null;
}

/* ── main ───────────────────────────────────────────────────────────────── */
/* ── Founder mode: a coloured floor sign in front of each department's first desk ── */
function DepartmentSign({ name, color, world }) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 640; c.height = 120;
    const g = c.getContext('2d');
    g.fillStyle = 'rgba(8,8,8,0.72)';
    g.fillRect(0, 0, 640, 120);
    g.fillStyle = color;
    g.fillRect(0, 0, 16, 120);
    g.font = '700 58px Inter, Segoe UI, sans-serif';
    g.fillStyle = '#f4f4f1';
    g.textBaseline = 'middle';
    g.fillText(String(name).toUpperCase().slice(0, 14), 36, 62);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [name, color]);
  return (
    <mesh position={[world[0], 0.02, world[1] + 1.2]} rotation={[-Math.PI / 2, 0, 0]}>
      <planeGeometry args={[1.68, 0.32]} />
      <meshBasicMaterial map={tex} transparent toneMapped={false} />
    </mesh>
  );
}

export default function CompanyFloor({ agents: agentsProp = null, departments = [], founder = false, showShiShi = true, statuses: statusProp, statusMessages = {}, routeReasons = {}, disabledAgents = [], onToggleAgent = () => {}, onAgentOpen = () => {}, onAgentJson = () => {}, onAgentEmail = () => {}, onAgentAnalytics = () => {}, cabinetDocs = [], cabinetOpen = false, onCabinetOpen = () => {}, onRulesOpen = () => {}, rulesCount = 0, agentModels = null, license = null, onLicenseUpgrade = () => {} }) {
  // Dev-only hook so the 3D states can be exercised without the Electron backend:
  //   window.__setFloorStatuses({ coding: 'working', aminDamon: 'thinking' })
  const [dev, setDev] = useState(null);
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    window.__setFloorStatuses = (v) => setDev(v);
    return () => { delete window.__setFloorStatuses; };
  }, []);
  const statuses = dev || statusProp || {};
  // Right-click menu on an employee: enable / disable (screen coordinates, rendered as plain HTML over the canvas).
  const [menu, setMenu] = useState(null); // { id, x, y }
  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', onKey); window.removeEventListener('blur', close); };
  }, [menu]);
  const auto = useRef(true); // false once the user orbits/zooms/pans manually
  const controls = useRef();
  const [manual, setManual] = useState(false);
  // Opening the cabinet hands the camera to the rig, even if the user had orbited manually.
  useEffect(() => { if (cabinetOpen) { auto.current = true; setManual(false); } }, [cabinetOpen]);

  // Founder mode passes aminDamon's own company (lib/founderAvatars.js founder3dAgents); otherwise the built-in team.
  const list = agentsProp || AGENTS;
  const byId = useMemo(() => Object.fromEntries(list.map((a) => [a.id, a])), [list]);
  const chairAgents = useMemo(() => list.filter((a) => a.id !== 'aminDamon'), [list]);
  const targets = list.filter((a) => a.id !== 'aminDamon' && (statuses[a.id] === 'working' || statuses[a.id] === 'thinking')).map((a) => a.id);
  const taskRunning = list.some((a) => statuses[a.id] === 'working' || statuses[a.id] === 'thinking');
  const focus =
    list.find((a) => a.id !== 'aminDamon' && statuses[a.id] === 'working')?.id ||
    list.find((a) => a.id !== 'aminDamon' && statuses[a.id] === 'thinking')?.id ||
    list.find((a) => statuses[a.id] === 'error')?.id ||
    (statuses.aminDamon && statuses.aminDamon !== 'idle' ? 'aminDamon' : null);

  return (
    <div className="floor-root relative flex-1 overflow-hidden min-h-0">
      <div className="absolute inset-0">
        <Canvas
          shadows
          dpr={[1, 1.75]}
          camera={{ fov: 36, near: 0.5, far: 400, position: [0, 10, 17] }}
          gl={{ antialias: false, powerPreference: 'high-performance' }}
        >
          <color attach="background" args={['#080808']} />
          <fog attach="fog" args={['#080808', 34, 80]} />

          {/* neutral, slightly warm light: no coloured fills, so the floor keeps its own colour */}
          <ambientLight color="#f1ede6" intensity={0.85} />
          <hemisphereLight args={['#f4f4f1', '#3a2f26', 0.7]} />
          <directionalLight
            color="#fff0dc"
            intensity={2.6}
            position={[7, 15, 10]}
            castShadow
            shadow-mapSize={[2048, 2048]}
            shadow-camera-left={-16}
            shadow-camera-right={16}
            shadow-camera-top={15}
            shadow-camera-bottom={-15}
            shadow-camera-near={1}
            shadow-camera-far={48}
            shadow-bias={-0.0004}
            shadow-normalBias={0.03}
            shadow-radius={5}
          />
          <directionalLight color="#f4f1e8" intensity={0.55} position={[-4, 8, -12]} />
          <Environment resolution={128} frames={1} environmentIntensity={0.6}>
            <Lightformer form="rect" intensity={2.2} color="#fff3e2" position={[0, 9, 2]} rotation-x={Math.PI / 2} scale={[16, 10, 1]} />
            <Lightformer form="rect" intensity={1.1} color="#f4f4f1" position={[0, 4, -10]} scale={[22, 7, 1]} />
            <Lightformer form="rect" intensity={0.9} color="#f4e6d4" position={[0, 4, 14]} rotation-y={Math.PI} scale={[22, 7, 1]} />
          </Environment>

          <Room />
          <Decor />
          <Skyline />
          <Dust />
          <CabinetStation docs={cabinetDocs} active={cabinetOpen} onOpen={onCabinetOpen} />
          {chairAgents.length > 0 && <Chairs key={chairAgents.map((a) => a.id).join('|')} agents={chairAgents} />}
          {departments.map((d) => <DepartmentSign key={d.name} {...d} />)}
          {list.map((a, i) => (
            <AgentDesk key={a.id} agent={a} status={statuses[a.id] || 'idle'} message={statusMessages[a.id] || null} reason={routeReasons[a.id] || null} model={agentModels?.[a.id] || null} index={i} disabled={disabledAgents.includes(a.id)} onMenu={(x, y) => setMenu({ id: a.id, x, y })} onOpen={() => onAgentOpen(a.id)} />
          ))}
          {showShiShi && <ShiShiCharacter taskRunning={taskRunning} activeAgent={taskRunning ? focus : null} />}
          <Flows targets={targets} byId={byId} />
          <OrbitControls
            ref={controls}
            makeDefault
            enabled={!cabinetOpen}
            enableDamping
            dampingFactor={0.08}
            minDistance={3}
            maxDistance={45}
            maxPolarAngle={Math.PI / 2 - 0.04}
            screenSpacePanning
            onStart={() => { auto.current = false; setManual(true); }}
          />
          <CameraRig focus={focus} auto={auto} controls={controls} station={cabinetOpen} byId={byId} />

          <EffectComposer multisampling={4}>
            <Bloom mipmapBlur intensity={0.3} luminanceThreshold={1.05} luminanceSmoothing={0.2} radius={0.6} />
            <Vignette eskil={false} offset={0.25} darkness={0.5} />
            <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          </EffectComposer>
        </Canvas>
      </div>
      {menu && (() => {
        const ag = byId[menu.id];
        const off = disabledAgents.includes(menu.id);
        return (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            onContextMenu={(e) => e.preventDefault()}
            style={{ position: 'fixed', left: menu.x, top: menu.y, zIndex: 50 }}
            className="min-w-[190px] rounded-lg border border-border bg-surface/95 p-1 text-[12px] text-text shadow-xl backdrop-blur"
          >
            <div className="px-3 py-1 text-[10px] uppercase tracking-wider text-text-dim">{ag?.label || menu.id}</div>
            <button
              className="w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10"
              onClick={() => { onAgentOpen(menu.id); setMenu(null); }}
            >
              Profile &amp; skills
            </button>
            {!founder && (
              <button
                className={`w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10 ${off ? 'text-success' : 'text-error'}`}
                onClick={() => { onToggleAgent(menu.id, !off); setMenu(null); }}
              >
                {off ? 'Enable' : 'Disable'}
              </button>
            )}
            {menu.id === 'marketing' && (
              <button
                className="w-full flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-left hover:bg-white/10"
                onClick={() => { onAgentEmail(menu.id); setMenu(null); }}
              >
                Email
                {isFeatureLocked(license, 'gmail') && <FeatureLockBadge title="Gmail is locked by your plan" />}
              </button>
            )}
            {menu.id === 'seo' && (
              <button
                className="w-full rounded-md px-3 py-1.5 text-left hover:bg-white/10"
                onClick={() => { onAgentAnalytics(menu.id); setMenu(null); }}
              >
                Analytics
              </button>
            )}
            {menu.id === 'blog' && (
              <button
                className="w-full flex items-center justify-between gap-2 rounded-md px-3 py-1.5 text-left hover:bg-white/10"
                onClick={() => { onAgentJson(menu.id); setMenu(null); }}
              >
                json
                {isFeatureLocked(license, 'blog') && <FeatureLockBadge title="Blog is locked by your plan" />}
              </button>
            )}
          </div>
        );
      })()}
      {manual && !cabinetOpen && (
        <button
          onClick={() => { auto.current = true; setManual(false); }}
          className="absolute right-5 top-5 max-md:right-3 max-md:top-28 z-10 rounded-full border border-border bg-black/40 px-3 py-1 max-md:min-h-11 text-[11px] tracking-wider text-text-dim backdrop-blur hover:text-text"
        >
          Auto view
        </button>
      )}
      {!cabinetOpen && (
        <button
          onClick={onRulesOpen}
          title="Company rules and project rules (markdown files the team follows)"
          className={`absolute right-5 max-md:right-3 z-10 flex items-center gap-2 rounded-full border border-border bg-black/40 px-3 py-1.5 max-md:min-h-11 text-[11px] tracking-wider text-text-dim backdrop-blur hover:border-accent/60 hover:text-text ${manual ? 'top-14 max-md:top-44' : 'top-11 max-md:top-28'}`}
        >
          <ScrollText size={13} className="text-accent" /> Rules
          {rulesCount > 0 && <span className="rounded-full bg-accent/90 px-1.5 text-[10px] font-semibold text-black">{rulesCount}</span>}
        </button>
      )}
      {!cabinetOpen && (
        <LicenseBadge status={license} onUpgrade={onLicenseUpgrade} className={`absolute right-5 max-md:right-3 z-10 backdrop-blur ${manual ? 'top-24 max-md:top-60' : 'top-20 max-md:top-44'}`} />
      )}
      {!cabinetOpen && (
        <button
          onClick={onCabinetOpen}
          title="Open the document cabinet (also: click the cabinet or whiteboard on the left wall)"
          className="absolute left-6 top-11 max-md:left-3 max-md:top-28 z-10 flex items-center gap-2 rounded-full border border-border bg-black/40 px-3 py-1.5 max-md:min-h-11 text-[11px] tracking-wider text-text-dim backdrop-blur hover:border-warning/60 hover:text-text"
        >
          <FolderOpen size={13} className="text-warning" /> Cabinet
          {cabinetDocs.some((d) => d.items?.some((i) => !i.done)) && (
            <span className="rounded-full bg-warning/90 px-1.5 text-[10px] font-semibold text-black">
              {cabinetDocs.reduce((n, d) => n + (d.items || []).filter((i) => !i.done).length, 0)}
            </span>
          )}
        </button>
      )}
      <div className="absolute left-6 top-5 max-md:hidden text-[11px] tracking-[0.3em] uppercase text-text-dim z-10 pointer-events-none">{founder ? 'Damonix · Founder Floor' : 'Damonix · Studio Floor'}</div>
      {founder && chairAgents.length === 0 && (
        <div className="pointer-events-none absolute inset-x-0 top-1/3 z-10 mx-auto w-fit rounded-xl border border-border bg-black/55 px-4 py-2 text-[12px] text-text-dim backdrop-blur" data-testid="founder-3d-empty">
          aminDamon is working alone. Every employee he hires gets a desk and a 3D look he builds from the templates.
        </div>
      )}
    </div>
  );
}
