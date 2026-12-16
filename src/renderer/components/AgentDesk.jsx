import React, { useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';
import { shishiBus } from '../lib/shishiBus.js';

/* ──────────────────────────────────────────────────────────────────────────
   AgentDesk — one agent's 3D workstation: desk, monitors, lamp, pendant light,
   and a procedural low-poly character. Rendered inside CompanyFloor's <Canvas>.
   aminDamon gets a raised golden platform instead of a plain desk.
   ────────────────────────────────────────────────────────────────────────── */

export const FLOOR = { w: 14, d: 11 };
export const SEAT_Z = -0.62; // character / chair offset behind the desk centre
export const BOSS_Y = 0.24; // platform height

export const agentWorldPosition = (a) => (a.world ? [a.world[0], 0, a.world[1]] : [((a.pos[0] - 50) / 100) * FLOOR.w, 0, ((a.pos[1] - 50) / 100) * FLOOR.d]);
export const agentYaw = (a) => (a.yaw !== undefined ? a.yaw : -agentWorldPosition(a)[0] * 0.03);

const STATUS_LABEL = { idle: 'Idle', thinking: 'Thinking…', working: 'Working…', error: 'Error' };
const MU = THREE.MathUtils;

/* ── shared unit geometries (scaled per mesh → tiny memory, cheap) ──────── */
const taper = new THREE.CylinderGeometry(0.7071, 0.7071 * 0.78, 1, 4, 1);
taper.rotateY(Math.PI / 4);
const flare = new THREE.CylinderGeometry(0.7071 * 0.8, 0.7071 * 1.05, 1, 4, 1);
flare.rotateY(Math.PI / 4);
const G = {
  box: new THREE.BoxGeometry(1, 1, 1),
  sphere: new THREE.SphereGeometry(1, 20, 14),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 16),
  open: new THREE.CylinderGeometry(1, 1, 1, 20, 1, true),
  shade: new THREE.CylinderGeometry(0.32, 1, 1, 24, 1, true),
  hemi: new THREE.SphereGeometry(1, 20, 10, 0, Math.PI * 2, 0, Math.PI / 2),
  torus: new THREE.TorusGeometry(1, 0.07, 10, 40),
  arc: new THREE.TorusGeometry(1, 0.09, 8, 24, Math.PI),
  plane: new THREE.PlaneGeometry(1, 1),
  taper,
  flare,
};

/* ── shared textures ────────────────────────────────────────────────────── */
let _glow;
export function getGlowTexture() {
  if (_glow) return _glow;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.25, 'rgba(255,255,255,0.45)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  _glow = new THREE.CanvasTexture(c);
  _glow.colorSpace = THREE.SRGBColorSpace;
  return _glow;
}

function makeScreenTexture(color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const x = c.getContext('2d');
  x.fillStyle = '#080808';
  x.fillRect(0, 0, 256, 512);
  let seed = [...color].reduce((a, ch) => a + ch.charCodeAt(0), 7);
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let y = 10; y < 508; y += 14) {
    const indent = Math.floor(rnd() * 4) * 18;
    let px = 14 + indent;
    const segs = 1 + Math.floor(rnd() * 3);
    for (let s = 0; s < segs; s++) {
      const w = 20 + rnd() * 70;
      x.globalAlpha = 0.35 + rnd() * 0.65;
      x.fillStyle = rnd() > 0.55 ? color : rnd() > 0.5 ? '#d6d3cc' : '#6b6a66';
      x.fillRect(px, y, Math.min(w, 240 - px), 6);
      px += w + 8;
      if (px > 220) break;
    }
  }
  x.globalAlpha = 0.9;
  x.fillStyle = color;
  x.fillRect(0, 0, 256, 6);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(1, 0.5);
  return t;
}

// GitHub "Invertocat" mark (official 16x16 path) drawn on a transparent canvas; used instead of a face for the github agent.
const GITHUB_MARK = 'M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z';
let _ghMat;
function getGithubLogoMaterial() {
  if (_ghMat) return _ghMat;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  x.scale(8, 8);
  x.fillStyle = '#ffffff';
  x.fill(new Path2D(GITHUB_MARK));
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  _ghMat = new THREE.MeshBasicMaterial({ map: t, transparent: true, toneMapped: false, side: THREE.DoubleSide });
  return _ghMat;
}

function makeNameplate(label, color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 56;
  const x = c.getContext('2d');
  x.fillStyle = '#0c0f16';
  x.fillRect(0, 0, 256, 56);
  x.fillStyle = color;
  x.fillRect(0, 50, 256, 6);
  x.font = '600 30px Segoe UI, Arial, sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillStyle = '#f3f4f6';
  x.fillText(label.toUpperCase(), 128, 26);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/* ── tiny mesh helpers ──────────────────────────────────────────────────── */
function M({ g, m, p, s, r, cs, rs, ...rest }) {
  return <mesh geometry={g} material={m} position={p} scale={s} rotation={r} castShadow={cs} receiveShadow={rs} {...rest} />;
}
const Box = (props) => <M g={G.box} {...props} />;
const Ball = (props) => <M g={G.sphere} {...props} />;
const Cyl = ({ rad = 1, h = 1, s, ...props }) => <M g={G.cyl} s={s || [rad, h, rad]} {...props} />;

/* ── static materials ───────────────────────────────────────────────────── */
const std = (color, roughness = 0.6, metalness = 0, extra = {}) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...extra });
const MAT = {
  wood: std('#5a3c28', 0.48, 0.05),
  metal: std('#1b1a18', 0.4, 0.8),
  dark: std('#232326', 0.65, 0.1),
  keys: std('#1b1e26', 0.5, 0.3),
  mug: std('#f4f4f1', 0.4, 0.1),
  plant: std('#1f6b3a', 0.8),
  paper: std('#d6d3c8', 0.9),
  gold: std('#b08d57', 0.34, 1),
  goldDark: std('#7d6238', 0.4, 1),
  platform: std('#17181c', 0.32, 0.15),
  warm: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe6c4').multiplyScalar(1.35), toneMapped: false }),
};

/* ── role looks ─────────────────────────────────────────────────────────── */
const TYPE = { a: { p: -0.5, e: -0.95 }, b: { p: -0.5, e: -0.95 } };
const LOOKS = {
  flow: { skin: '#e8b894', hair: '#2b2f3a', cloth: '#124c57', pants: '#1a2230', style: 'bob', lean: 0.13, build: [1, 1], arms: { a: { p: -0.45, e: -0.95 }, b: { p: -1.0, e: -1.6 } }, monitors: 1 },
  coding: { skin: '#d9a37e', hair: '#1b1b22', cloth: '#1c2f6b', pants: '#14161d', style: 'messy', lean: 0.05, build: [1, 1], hood: true, headphones: true, arms: TYPE, monitors: 2 },
  docs: { skin: '#f0c7a5', hair: '#5b3a29', cloth: '#7a3d0c', pants: '#2a211c', style: 'bun', lean: -0.02, build: [0.94, 0.95], glasses: true, tie: true, arms: TYPE, monitors: 1 },
  analyze: { skin: '#c98f6b', hair: '#101017', cloth: '#3b1a78', pants: '#17141f', style: 'slick', lean: 0.0, build: [1, 1], crossed: true, arms: { a: { p: -0.4, e: -1.95, y: 1.15 }, b: { p: -0.55, e: -1.95, y: -1.15 } }, monitors: 3 },
  testing: { skin: '#f1c9a8', hair: '#6a2e47', cloth: '#80194a', pants: '#1c1c28', style: 'beanie', lean: 0.2, build: [0.96, 0.96], arms: { a: { p: -0.5, e: -0.95 }, b: { p: -0.7, e: -1.2 } }, monitors: 2 },
  security: { skin: '#b5825f', hair: '#0d0d10', cloth: '#1b1d27', pants: '#101117', style: 'short', lean: -0.04, build: [1.2, 1.12], earpiece: true, stripes: true, arms: { a: { p: -0.42, e: -0.9, r: 0.05 }, b: { p: -0.42, e: -0.9, r: -0.05 } }, monitors: 2 },
  idea: { skin: '#e3b48f', hair: '#7a4a1d', cloth: '#7c4a0a', pants: '#1d1a14', style: 'messy', lean: 0.1, build: [0.98, 1], arms: { a: { p: -0.45, e: -0.95 }, b: { p: -1.0, e: -1.5 } }, monitors: 1 },
  asking: { skin: '#e0b08a', hair: '#2a1a12', cloth: '#0e7490', pants: '#17202a', style: 'bob', lean: 0.04, build: [0.97, 0.98], arms: TYPE, monitors: 1 },
  seo: { skin: '#c68e68', hair: '#14231b', cloth: '#0d4a36', pants: '#14201b', style: 'bob', lean: 0.06, build: [0.97, 0.98], glasses: true, arms: TYPE, monitors: 3 },
  marketing: { skin: '#e2b08c', hair: '#4a1d4f', cloth: '#86198f', pants: '#1f1a26', style: 'bob', lean: 0.08, build: [0.97, 0.98], arms: TYPE, monitors: 2 },
  // logo: the head is replaced by the GitHub mark (no face / hair).
  blog: { skin: '#e8b99a', hair: '#3b1220', cloth: '#be123c', pants: '#1f1a26', style: 'bob', lean: 0.1, build: [0.96, 0.98], arms: TYPE, monitors: 1 },
  video: { skin: '#c68863', hair: '#1e1b4b', cloth: '#6d28d9', pants: '#1f1a26', style: 'short', lean: 0.08, build: [0.98, 0.98], arms: TYPE, monitors: 2 },
  github: { skin: '#d0d7de', hair: '#111111', cloth: '#21262d', pants: '#111111', style: 'short', lean: 0.05, build: [1, 1], logo: 'github', arms: TYPE, monitors: 2 },
  aminDamon: { skin: '#d8a982', hair: '#1a1410', cloth: '#d4a017', pants: '#17120a', style: 'swept', lean: -0.02, build: [1.05, 1.1], standing: true, boss: true, arms: { a: { p: -0.12, e: -0.35, r: 0.12 }, b: { p: -1.15, e: -0.55 } }, monitors: 3 },
};

function makeMats(agent, look) {
  const accent = new THREE.Color(agent.color);
  const boss = !!look.boss;
  return {
    accent,
    cloth: boss ? std('#2b2723', 0.7, 0.05) : new THREE.MeshStandardMaterial({ color: look.cloth, roughness: 0.75, metalness: 0.05, emissive: accent, emissiveIntensity: 0.03 }),
    trim: new THREE.MeshStandardMaterial({ color: accent, roughness: 0.45, metalness: 0.1, emissive: accent, emissiveIntensity: 0.35 }),
    skin: std(look.skin, 0.7),
    hair: std(look.hair, 0.8),
    pants: std(look.pants, 0.8),
    eye: new THREE.MeshBasicMaterial({ color: '#1c1d22' }),
    orb: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe2b0').multiplyScalar(1.5), toneMapped: false }),
    screen: new THREE.MeshBasicMaterial({ map: makeScreenTexture(agent.color), color: new THREE.Color(0.45, 0.45, 0.45), toneMapped: false }),
    shadeIn: new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffe2bd').multiplyScalar(1.4), toneMapped: false }),
    shadeOut: std('#1b1a18', 0.4, 0.8, { side: THREE.DoubleSide }),
    plate: new THREE.MeshBasicMaterial({ map: makeNameplate(agent.label, agent.color), toneMapped: false }),
  };
}

/* ── Monitor: thin slab with a screen on BOTH faces (visible from any side) ─ */
function Monitor({ mats, p, ry = 0, w = 0.52, h = 0.32, y = 0.98 }) {
  return (
    <group position={[p[0], 0, p[1]]} rotation={[0, ry, 0]}>
      <Box m={MAT.metal} p={[0, 0.775, 0]} s={[0.2, 0.012, 0.13]} cs />
      <Cyl m={MAT.metal} p={[0, (y - h / 2 + 0.77) / 2 + 0.005, 0]} rad={0.016} h={y - h / 2 - 0.77} />
      <group position={[0, y, 0]} rotation={[-0.06, 0, 0]}>
        <Box m={MAT.metal} s={[w + 0.03, h + 0.03, 0.028]} cs />
        <M g={G.plane} m={mats.screen} p={[0, 0, 0.0155]} s={[w, h, 1]} />
        <M g={G.plane} m={mats.screen} p={[0, 0, -0.0155]} r={[0, Math.PI, 0]} s={[w, h, 1]} />
      </group>
    </group>
  );
}

/* ── Desk lamp + its light ──────────────────────────────────────────────── */
function Lamp({ mats, lampRef, shadeRef, bulbRef, x = 0.64 }) {
  return (
    <group position={[x, 0, -0.18]}>
      <Cyl m={MAT.metal} p={[0, 0.78, 0]} rad={0.07} h={0.02} />
      <Cyl m={MAT.metal} p={[-0.06, 0.945, 0]} r={[0, 0, 0.37]} rad={0.011} h={0.34} />
      <M g={G.shade} m={mats.shadeOut} p={[-0.12, 1.12, 0]} s={[0.1, 0.1, 0.1]} r={[0, 0, 0.12]} />
      <Ball m={mats.shadeIn} p={[-0.12, 1.07, 0]} s={0.028} ref={bulbRef} />
      <pointLight ref={lampRef} position={[-0.12, 1.0, 0.05]} color="#ffe2bd" intensity={1.1} distance={2.8} decay={2} />
    </group>
  );
}

/* ── Pendant light over the desk ────────────────────────────────────────── */
function Pendant({ mats }) {
  return (
    <group position={[0, 0, -0.25]}>
      <Cyl m={MAT.metal} p={[0, 3.4, 0]} rad={0.006} h={2.2} />
      <M g={G.shade} m={mats.shadeOut} p={[0, 2.3, 0]} s={[0.36, 0.24, 0.36]} />
      <M g={G.plane} m={MAT.warm} p={[0, 2.18, 0]} r={[Math.PI / 2, 0, 0]} s={[0.32, 0.32, 1]} />
    </group>
  );
}

/* ── Desk props per role ────────────────────────────────────────────────── */
function Props({ id, mats }) {
  switch (id) {
    case 'flow':
      return (
        <>
          <Box m={MAT.paper} p={[-0.5, 0.772, 0.05]} s={[0.26, 0.012, 0.34]} r={[0, 0.25, 0]} rs />
          <Box m={mats.trim} p={[-0.78, 0.783, 0.2]} s={[0.06, 0.012, 0.06]} r={[0, 0.2, 0]} />
          <Box m={MAT.paper} p={[-0.74, 0.783, 0.1]} s={[0.06, 0.012, 0.06]} r={[0, -0.3, 0]} />
        </>
      );
    case 'coding':
      return (
        <>
          <Cyl m={MAT.mug} p={[-0.62, 0.8, 0.12]} rad={0.045} h={0.07} cs />
          <Cyl m={mats.trim} p={[0.38, 0.81, 0.22]} rad={0.03} h={0.1} />
        </>
      );
    case 'docs':
      return (
        <>
          <Box m={std('#6b2d0a', 0.8)} p={[-0.62, 0.8, 0.1]} s={[0.2, 0.05, 0.28]} cs />
          <Box m={std('#e8e2d0', 0.8)} p={[-0.62, 0.847, 0.1]} s={[0.19, 0.04, 0.27]} cs />
          <Box m={std('#1f3a5f', 0.8)} p={[-0.62, 0.89, 0.1]} s={[0.2, 0.045, 0.28]} r={[0, 0.15, 0]} cs />
          <Cyl m={MAT.mug} p={[0.42, 0.8, 0.22]} rad={0.04} h={0.06} />
        </>
      );
    case 'testing':
      return (
        <>
          <Cyl m={MAT.mug} p={[-0.62, 0.8, 0.16]} rad={0.05} h={0.08} cs />
          <Box m={MAT.dark} p={[0.45, 0.772, 0.22]} s={[0.07, 0.01, 0.13]} r={[0, 0.4, 0]} />
        </>
      );
    case 'seo':
      return (
        <>
          <Cyl m={MAT.mug} p={[-0.62, 0.8, 0.14]} rad={0.045} h={0.07} cs />
          <Box m={mats.trim} p={[0.4, 0.78, 0.2]} s={[0.04, 0.03, 0.04]} />
          <Box m={mats.trim} p={[0.47, 0.8, 0.2]} s={[0.04, 0.07, 0.04]} />
          <Box m={mats.trim} p={[0.54, 0.83, 0.2]} s={[0.04, 0.13, 0.04]} />
        </>
      );
    case 'asking':
      return (
        <>
          <Cyl m={MAT.mug} p={[-0.62, 0.8, 0.14]} rad={0.045} h={0.07} cs />
          <Ball m={mats.trim} p={[0.45, 0.82, 0.2]} s={0.06} />
        </>
      );
    case 'idea':
      return (
        <>
          <Ball m={mats.trim} p={[-0.6, 0.86, 0.15]} s={0.06} />
          <Cyl m={MAT.metal} p={[-0.6, 0.8, 0.15]} rad={0.025} h={0.05} />
          <Box m={MAT.paper} p={[0.45, 0.772, 0.2]} s={[0.2, 0.012, 0.26]} r={[0, -0.25, 0]} rs />
          <Box m={mats.trim} p={[0.42, 0.783, 0.22]} s={[0.05, 0.012, 0.05]} r={[0, 0.3, 0]} />
        </>
      );
    case 'security':
      return (
        <>
          <Box m={MAT.dark} p={[-0.6, 0.8, 0.15]} s={[0.1, 0.05, 0.16]} cs />
          <Box m={mats.trim} p={[-0.6, 0.83, 0.15]} s={[0.03, 0.01, 0.03]} />
          <Cyl m={MAT.keys} p={[0.42, 0.79, 0.22]} rad={0.04} h={0.04} />
        </>
      );
    default:
      return null;
  }
}

/* ── Desk body ──────────────────────────────────────────────────────────── */
function Desk({ boss, mats, look, id, lampRefs }) {
  const topMat = boss ? MAT.platform : MAT.wood;
  const n = look.monitors;
  const mons =
    n === 1 ? [{ p: [-0.18, 0.02], ry: 0.12 }]
    : n === 2 ? [{ p: [-0.38, 0.0], ry: 0.32 }, { p: [0.38, 0.0], ry: -0.32 }]
    : [{ p: [-0.66, 0.03], ry: 0.45 }, { p: [0, -0.04], ry: 0, w: 0.46, h: 0.26, y: 0.93 }, { p: [0.66, 0.03], ry: -0.45 }];
  return (
    <group>
      {/* top */}
      <Box m={topMat} p={[0, 0.74, 0]} s={[boss ? 1.9 : 1.6, 0.05, 0.9]} cs rs />
      {boss && <Box m={MAT.gold} p={[0, 0.715, 0.455]} s={[1.9, 0.012, 0.012]} />}
      {/* frame legs */}
      {[[-0.76, -0.4], [0.76, -0.4], [-0.76, 0.4], [0.76, 0.4]].map(([x, z], i) => (
        <Box key={i} m={MAT.metal} p={[boss ? x * 1.1 : x, 0.37, z]} s={[0.04, 0.74, 0.04]} cs />
      ))}
      {/* front modesty panel + drawer block */}
      <Box m={MAT.metal} p={[0, 0.5, 0.42]} s={[boss ? 1.9 : 1.5, 0.4, 0.02]} cs />
      <Box m={MAT.dark} p={[boss ? 0.62 : 0.52, 0.3, 0.1]} s={[0.4, 0.5, 0.6]} cs />
      <Box m={mats.trim} p={[boss ? 0.62 : 0.52, 0.42, 0.41]} s={[0.3, 0.012, 0.01]} />

      {/* keyboard + mouse */}
      <Box m={MAT.keys} p={[0, 0.772, -0.16]} s={[0.42, 0.014, 0.14]} rs />
      <Box m={MAT.dark} p={[0, 0.768, -0.16]} s={[0.43, 0.004, 0.15]} />
      <Box m={MAT.keys} p={[0.33, 0.772, -0.14]} s={[0.05, 0.016, 0.08]} />

      {mons.map((m, i) => (
        <Monitor key={i} mats={mats} {...m} />
      ))}
      <Lamp mats={mats} {...lampRefs} x={boss ? 0.8 : 0.64} />
      <Props id={id} mats={mats} />

      {/* nameplate */}
      <group position={[-0.5, 0.79, 0.37]} rotation={[-0.55, 0, 0]}>
        <Box m={MAT.metal} s={[0.34, 0.07, 0.02]} />
        <M g={G.plane} m={mats.plate} p={[0, 0, 0.0115]} s={[0.32, 0.07, 1]} />
      </group>
    </group>
  );
}

/* ── Character ──────────────────────────────────────────────────────────── */
function Arm({ side, look, mats, upper, fore, boss }) {
  const x = side === 'a' ? -1 : 1;
  const w = (0.2 * look.build[0] + 0.045) * x;
  const sleeve = look.boss || look.hood || look.cloth ? mats.cloth : mats.skin;
  const bare = look.crossed; // rolled sleeves
  return (
    <group ref={upper} position={[w, 0.45, 0]}>
      <Ball m={mats.cloth} s={0.062 * look.build[0]} cs />
      <Cyl m={sleeve} p={[0, -0.14, 0]} rad={0.052 * look.build[0]} h={0.29} cs />
      <group ref={fore} position={[0, -0.28, 0]} rotation={[-0.9, 0, 0]}>
        <Cyl m={bare ? mats.skin : sleeve} p={[0, -0.13, 0]} rad={0.045 * look.build[0]} h={0.27} cs />
        <Ball m={mats.skin} p={[0, -0.285, 0]} s={0.05} cs />
        {boss && side === 'b' && <OrbHolo mats={mats} />}
      </group>
    </group>
  );
}

function OrbHolo({ mats }) {
  const ref = useRef();
  useFrame((s) => {
    if (ref.current) ref.current.rotation.y = s.clock.elapsedTime * 1.2;
  });
  return (
    <group position={[0, -0.42, 0.04]} ref={ref}>
      <Ball m={mats.orb} s={0.045} />
      <M g={G.torus} m={MAT.gold} s={0.1} r={[1.2, 0, 0]} />
    </group>
  );
}

function Hair({ style, mats }) {
  const h = mats.hair;
  switch (style) {
    case 'bun':
      return (
        <>
          <M g={G.hemi} m={h} p={[0, 0.02, -0.012]} s={[0.158, 0.15, 0.158]} r={[-0.25, 0, 0]} cs />
          <Ball m={h} p={[0, 0.15, -0.1]} s={0.06} />
        </>
      );
    case 'slick':
      return <M g={G.hemi} m={h} p={[0, 0.025, -0.015]} s={[0.153, 0.125, 0.16]} r={[-0.5, 0, 0]} cs />;
    case 'bob':
      return (
        <>
          <M g={G.hemi} m={h} p={[0, 0.02, -0.01]} s={[0.162, 0.15, 0.162]} r={[-0.3, 0, 0]} cs />
          <Box m={h} p={[0, -0.04, -0.1]} s={[0.29, 0.17, 0.08]} />
        </>
      );
    case 'beanie':
      return (
        <>
          <M g={G.hemi} m={mats.cloth} p={[0, 0.045, -0.012]} s={[0.17, 0.15, 0.17]} r={[-0.15, 0, 0]} cs />
          <Cyl m={mats.trim} p={[0, 0.045, -0.012]} s={[0.172, 0.018, 0.172]} r={[-0.15, 0, 0]} />
          <Ball m={mats.cloth} p={[0, 0.2, -0.03]} s={0.035} />
          <Box m={mats.hair} p={[0, -0.035, -0.13]} s={[0.22, 0.12, 0.05]} />
        </>
      );
    case 'short':
      return <M g={G.hemi} m={h} p={[0, 0.03, -0.01]} s={[0.152, 0.12, 0.152]} r={[-0.4, 0, 0]} cs />;
    case 'swept':
      return (
        <>
          <M g={G.hemi} m={h} p={[0, 0.025, -0.012]} s={[0.158, 0.14, 0.162]} r={[-0.45, 0, 0]} cs />
          <Box m={std('#c9c4bc', 0.5)} p={[0.05, 0.12, 0.04]} s={[0.025, 0.02, 0.1]} r={[0.3, 0, -0.5]} />
        </>
      );
    default: // messy
      return (
        <>
          <M g={G.hemi} m={h} p={[0, 0.025, -0.012]} s={[0.162, 0.14, 0.165]} r={[-0.3, 0, 0]} cs />
          <Box m={h} p={[0.06, 0.15, 0.05]} s={[0.05, 0.04, 0.05]} r={[0.3, 0.4, 0.3]} />
          <Box m={h} p={[-0.05, 0.15, 0.02]} s={[0.05, 0.04, 0.05]} r={[0.2, -0.4, -0.3]} />
        </>
      );
  }
}

function Character({ look, mats, live, phase, id }) {
  const torso = useRef(), head = useRef(), eyes = useRef(), br = useRef(), upA = useRef(), upB = useRef(), foA = useRef(), foB = useRef(), halo = useRef();
  const b = look.build;
  const hipY = look.standing ? 0.95 : 0.64; // seated: high enough that hands reach the keyboard on the desk top (0.78)
  const boss = look.boss;
  const bw = 0.4 * b[0];
  const bd = 0.22 * b[1];

  useFrame((st) => {
    const t = st.clock.elapsedTime + phase;
    const { think, work, err } = live;
    if (!torso.current) return;
    br.current.scale.y = 1 + Math.sin(t * (1.3 + work * 1.2)) * (0.012 + work * 0.008);
    torso.current.rotation.x = look.lean + think * 0.2 + work * 0.07 - err * 0.24 + Math.sin(t * 0.55) * 0.008;
    head.current.rotation.x = think * 0.12 + err * 0.28 + Math.sin(t * (work > 0.5 ? 5 : 0.8)) * (work > 0.5 ? 0.035 : 0.015);
    head.current.rotation.y = Math.sin(t * 0.35) * 0.07 * (1 - work * 0.7);
    if (boss) {
      // decorative ShiShi interactions (frontend only)
      torso.current.rotation.y = shishiBus.aminYaw * 0.6;
      head.current.rotation.y += shishiBus.aminYaw * 0.5;
      head.current.rotation.x += shishiBus.aminNod;
    }
    eyes.current.scale.y = (t % 4.3) < 0.11 ? 0.12 : 1;

    const arm = (up, fo, pose) => {
      const relax = err;
      const type = look.crossed || boss ? 0 : work;
      up.current.rotation.set(
        MU.lerp(pose.p, -0.12, relax) + Math.sin(t * 9 + (pose === look.arms.a ? 0 : 1.7)) * 0.02 * type,
        0,
        (pose.r || 0)
      );
      fo.current.rotation.order = 'YXZ';
      fo.current.rotation.set(
        MU.lerp(pose.e, -0.25, relax) + Math.sin(t * 15 + (pose === look.arms.a ? 0 : 2.1)) * 0.07 * type + (boss ? Math.sin(t * 1.5) * 0.04 : 0),
        pose.y || 0,
        0
      );
    };
    arm(upA, foA, look.arms.a);
    arm(upB, foB, look.arms.b);

    // cloth glow follows state
    if (!boss) mats.cloth.emissiveIntensity = 0.03 + think * 0.06 + work * 0.2;
    if (halo.current) {
      halo.current.position.y = 0.97 + Math.sin(t * 1.1) * 0.015;
    }
  });

  return (
    <group>
      {/* legs */}
      {look.standing ? (
        <>
          {[-1, 1].map((s) => (
            <React.Fragment key={s}>
              <Cyl m={mats.pants} p={[s * 0.1, 0.48, 0]} rad={0.075} h={0.96} cs />
              <Box m={MAT.dark} p={[s * 0.1, 0.045, 0.05]} s={[0.13, 0.09, 0.3]} />
            </React.Fragment>
          ))}
        </>
      ) : (
        <>
          {[-1, 1].map((s) => (
            <React.Fragment key={s}>
              <Box m={mats.pants} p={[s * 0.1 * b[0], hipY + 0.01, 0.2]} s={[0.15 * b[0], 0.14, 0.44]} cs />
              <Cyl m={mats.pants} p={[s * 0.1 * b[0], hipY / 2, 0.42]} rad={0.062 * b[0]} h={hipY} cs />
              <Box m={MAT.dark} p={[s * 0.1 * b[0], 0.05, 0.48]} s={[0.12, 0.08, 0.27]} />
            </React.Fragment>
          ))}
        </>
      )}

      <group position={[0, hipY, 0]} ref={torso}>
        <Box m={mats.pants} p={[0, 0.03, 0]} s={[0.36 * b[0], 0.14, bd]} />
        <group ref={br}>
          {/* torso */}
          <M g={G.taper} m={mats.cloth} p={[0, 0.27, 0]} s={[bw, 0.52, bd]} cs />
          {look.hood && <Ball m={mats.cloth} p={[0, 0.52, -0.075]} s={[0.17, 0.11, 0.11]} />}
          {look.tie && <Box m={mats.trim} p={[0, 0.3, bd / 2 + 0.003]} s={[0.035, 0.22, 0.008]} />}
          {look.stripes && (
            <>
              <Box m={mats.trim} p={[-bw / 2 + 0.01, 0.4, 0.0]} s={[0.014, 0.1, bd + 0.01]} />
              <Box m={mats.trim} p={[bw / 2 - 0.01, 0.4, 0.0]} s={[0.014, 0.1, bd + 0.01]} />
            </>
          )}
          {!look.tie && !look.boss && !look.stripes && <Box m={mats.trim} p={[0.1, 0.3, bd / 2 + 0.004]} s={[0.09, 0.012, 0.006]} />}

          {boss && (
            <>
              {/* long golden coat tails, lapels, collar, belt */}
              <M g={G.flare} m={mats.cloth} p={[0, -0.42, 0]} s={[0.46, 0.92, 0.3]} cs />
              <Box m={std('#0c0b08', 0.5)} p={[0, 0.3, 0.12]} s={[0.1, 0.45, 0.012]} />
              <Box m={MAT.goldDark} p={[-0.06, 0.3, 0.126]} s={[0.025, 0.46, 0.012]} r={[0, 0, -0.12]} />
              <Box m={MAT.goldDark} p={[0.06, 0.3, 0.126]} s={[0.025, 0.46, 0.012]} r={[0, 0, 0.12]} />
              <Cyl m={MAT.goldDark} p={[0, 0.02, 0]} s={[0.255, 0.04, 0.2]} />
              <Box m={MAT.gold} p={[0, 0.02, 0.2]} s={[0.05, 0.05, 0.012]} />
              <M g={G.open} m={mats.cloth} p={[0, 0.56, -0.01]} s={[0.15, 0.1, 0.13]} />
              <Ball m={MAT.gold} p={[-0.25, 0.47, 0]} s={[0.1, 0.05, 0.1]} />
              <Ball m={MAT.gold} p={[0.25, 0.47, 0]} s={[0.1, 0.05, 0.1]} />
              {[0.34, 0.2, 0.06, -0.08].map((y) => (
                <Ball key={y} m={MAT.goldDark} p={[0, y, 0.138 - (y < 0 ? -0.02 : 0)]} s={0.012} />
              ))}
            </>
          )}

          <Arm side="a" look={look} mats={mats} upper={upA} fore={foA} boss={boss} />
          <Arm side="b" look={look} mats={mats} upper={upB} fore={foB} boss={boss} />

          {/* neck + head */}
          <Cyl m={mats.skin} p={[0, 0.56, 0]} rad={0.045} h={0.12} />
          <group ref={head} position={[0, 0.62, 0]}>
            <group position={[0, 0.115, 0]}>
              {look.logo ? (
                <>
                  {/* GitHub mark instead of a head: dark disc with the glowing logo on both faces */}
                  <Cyl m={MAT.platform} r={[Math.PI / 2, 0, 0]} s={[0.19, 0.05, 0.19]} cs />
                  <M g={G.torus} m={mats.trim} s={0.19} />
                  <M g={G.plane} m={getGithubLogoMaterial()} p={[0, 0, 0.03]} s={[0.3, 0.3, 1]} />
                  <M g={G.plane} m={getGithubLogoMaterial()} p={[0, 0, -0.03]} r={[0, Math.PI, 0]} s={[0.3, 0.3, 1]} />
                  <group ref={eyes} />
                </>
              ) : (
                <>
                  <Ball m={mats.skin} s={[0.14, 0.155, 0.145]} cs />
                  <Hair style={look.style} mats={mats} />
                  {/* eyes (glow) */}
                  <group ref={eyes}>
                    <Ball m={mats.eye} p={[-0.055, 0.012, 0.128]} s={[boss ? 0.026 : 0.021, boss ? 0.026 : 0.021, 0.014]} />
                    <Ball m={mats.eye} p={[0.055, 0.012, 0.128]} s={[boss ? 0.026 : 0.021, boss ? 0.026 : 0.021, 0.014]} />
                  </group>
                  <Box m={mats.hair} p={[-0.055, 0.052, 0.127]} s={[0.05, 0.009, 0.012]} r={[0, 0, boss ? -0.15 : 0.05]} />
                  <Box m={mats.hair} p={[0.055, 0.052, 0.127]} s={[0.05, 0.009, 0.012]} r={[0, 0, boss ? 0.15 : -0.05]} />
                </>
              )}
              {boss && <M g={G.hemi} m={mats.hair} p={[0, -0.075, 0.05]} s={[0.1, 0.08, 0.09]} r={[Math.PI, 0, 0]} />}
              {look.glasses && (
                <>
                  <M g={G.torus} m={MAT.metal} p={[-0.055, 0.012, 0.14]} s={0.045} />
                  <M g={G.torus} m={MAT.metal} p={[0.055, 0.012, 0.14]} s={0.045} />
                  <Box m={MAT.metal} p={[0, 0.02, 0.145]} s={[0.025, 0.005, 0.005]} />
                  <Box m={MAT.metal} p={[-0.1, 0.015, 0.075]} s={[0.004, 0.004, 0.14]} />
                  <Box m={MAT.metal} p={[0.1, 0.015, 0.075]} s={[0.004, 0.004, 0.14]} />
                </>
              )}
              {look.headphones && (
                <>
                  <M g={G.arc} m={MAT.metal} p={[0, 0, 0]} s={0.165} />
                  {[-1, 1].map((s) => (
                    <group key={s}>
                      <Cyl m={MAT.metal} p={[s * 0.16, -0.005, 0]} r={[0, 0, Math.PI / 2]} s={[0.062, 0.05, 0.062]} cs />
                      <M g={G.torus} m={mats.trim} p={[s * 0.188, -0.005, 0]} r={[0, Math.PI / 2, 0]} s={0.045} />
                    </group>
                  ))}
                </>
              )}
              {look.earpiece && (
                <>
                  <Ball m={MAT.dark} p={[0.14, -0.005, 0.01]} s={0.02} />
                  <Box m={MAT.dark} p={[0.13, -0.05, 0.04]} s={[0.006, 0.006, 0.09]} r={[0.4, 0.3, 0]} />
                  <Ball m={mats.trim} p={[0.138, 0.005, 0.01]} s={0.008} />
                </>
              )}
              {boss && (
                <group ref={halo} position={[0, 0.97, -0.04]} rotation={[Math.PI / 2 - 0.12, 0, 0]}>
                  <M g={G.torus} m={MAT.gold} s={[0.24, 0.24, 0.1]} />
                </group>
              )}
            </group>
          </group>
        </group>
      </group>
    </group>
  );
}

/* ── floating particles around aminDamon ────────────────────────────────── */
function Aura({ color }) {
  const COUNT = 70;
  const ref = useRef();
  const data = useMemo(() => {
    const d = [];
    for (let i = 0; i < COUNT; i++) d.push({ a: Math.random() * Math.PI * 2, r: 0.5 + Math.random() * 0.55, h: Math.random() * 2.6, s: (Math.random() - 0.5) * 0.7, v: 0.08 + Math.random() * 0.16 });
    return d;
  }, []);
  const positions = useMemo(() => new Float32Array(COUNT * 3), []);
  const mat = useMemo(() => new THREE.PointsMaterial({ map: getGlowTexture(), color, size: 0.045, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, sizeAttenuation: true, toneMapped: false }), [color]);
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    data.forEach((p, i) => {
      const a = p.a + t * p.s;
      const h = (p.h + t * p.v) % 2.6;
      positions[i * 3] = Math.cos(a) * p.r;
      positions[i * 3 + 1] = h;
      positions[i * 3 + 2] = Math.sin(a) * p.r;
    });
    ref.current.geometry.attributes.position.needsUpdate = true;
  });
  return (
    <points ref={ref} material={mat} frustumCulled={false}>
      <bufferGeometry>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
    </points>
  );
}

function ThinkingDots({ live, y }) {
  const refs = [useRef(), useRef(), useRef()];
  const grp = useRef();
  const mat = useMemo(() => new THREE.MeshBasicMaterial({ color: new THREE.Color('#ffffff').multiplyScalar(2), toneMapped: false }), []);
  useFrame((s) => {
    const t = s.clock.elapsedTime;
    grp.current.visible = live.think > 0.05;
    grp.current.scale.setScalar(live.think);
    refs.forEach((r, i) => {
      r.current.position.y = Math.max(0, Math.sin(t * 5 - i * 0.7)) * 0.07;
    });
  });
  return (
    <group ref={grp} position={[0, y, 0.05]}>
      {refs.map((r, i) => (
        <Ball key={i} ref={r} m={mat} p={[(i - 1) * 0.11, 0, 0]} s={0.034} />
      ))}
    </group>
  );
}

/* ── main component ─────────────────────────────────────────────────────── */
const WARM = new THREE.Color('#ffe2bd');
const RED = new THREE.Color('#ff3b30');

export default function AgentDesk({ agent, status = 'idle', message = null, reason = null, model = null, index = 0, disabled = false, onMenu = null, onOpen = null }) {
  // Founder mode: an employee aminDamon built from the 3D templates carries its own look (lib/founderAvatars.js).
  const look = agent.look || LOOKS[agent.id] || LOOKS.coding;
  const boss = !!look.boss;
  const mats = useMemo(() => makeMats(agent, look), [agent, look]);
  const live = useRef({ think: 0, work: 0, err: 0 }).current;
  const root = useRef(), lamp = useRef(), shade = useRef(), bulb = useRef(), bossLight = useRef(), charRef = useRef();
  const phase = useMemo(() => index * 1.7, [index]);
  const [x, , z] = agentWorldPosition(agent);
  const color = disabled ? '#8c8c8a' : status === 'error' ? '#ef4444' : agent.color;
  const active = status !== 'idle' && !disabled;
  const baseY = boss ? BOSS_Y : 0;

  useFrame((s, dt) => {
    const t = s.clock.elapsedTime;
    const d = Math.min(dt, 0.05);
    live.think = MU.damp(live.think, status === 'thinking' ? 1 : 0, 4, d);
    live.work = MU.damp(live.work, status === 'working' ? 1 : 0, 4, d);
    live.err = MU.damp(live.err, status === 'error' ? 1 : 0, 4, d);
    const { think, work, err } = live;

    // spawn-in
    const k = MU.clamp((t - index * 0.12) / 0.7, 0, 1);
    const e = 1 - Math.pow(1 - k, 3);
    root.current.scale.setScalar(0.88 + 0.12 * e);
    root.current.visible = k > 0;

    // monitor brightness + tint + scrolling
    const bright = disabled ? 0.03 : Math.max(0.1, 0.45 + think * 0.5 + work * 1.0 - err * 0.3);
    mats.screen.color.setRGB(bright, bright * (1 - err * 0.7), bright * (1 - err * 0.7));
    mats.screen.map.offset.y -= d * (0.015 + think * 0.1 + work * 0.55);

    // lamp
    if (lamp.current) {
      lamp.current.intensity = disabled ? 0 : 1.1 + think * 0.6 + work * 1.4 - err * 0.3;
      lamp.current.color.lerpColors(WARM, RED, err);
      mats.shadeIn.color.copy(lamp.current.color).multiplyScalar(1.4 + work * 0.6);
    }
    mats.trim.emissiveIntensity = disabled ? 0 : 0.35 + think * 0.25 + work * 0.6;
    if (boss) mats.orb.color.set('#ffe2b0').multiplyScalar(disabled ? 0.1 : 1.5 + shishiBus.aminGlow * 1.2);
    if (disabled) mats.shadeIn.color.multiplyScalar(0.05);
    if (boss) {
      if (bossLight.current) bossLight.current.intensity = disabled ? 0.3 : 1.6 + shishiBus.aminGlow * 2.5;
      if (charRef.current) {
        charRef.current.position.y = shishiBus.bounce;
        charRef.current.scale.y = 1 + shishiBus.bounce * 0.5;
      }
    }
  });

  const lampRefs = { lampRef: lamp, shadeRef: shade, bulbRef: bulb };
  const charZ = boss ? -0.5 : SEAT_Z;

  return (
    <group
      position={[x, 0, z]}
      rotation={[0, agentYaw(agent), 0]}
      ref={root}
      onClick={onOpen ? (e) => { e.stopPropagation(); if (e.delta <= 4) onOpen(); } : undefined /* delta > 4px = the camera was dragged, not a click */}
      onContextMenu={onMenu ? (e) => { e.stopPropagation(); e.nativeEvent.preventDefault(); onMenu(e.nativeEvent.clientX, e.nativeEvent.clientY); } : undefined}
    >
      <Pendant mats={mats} />

      {boss && (
        <>
          <Cyl m={MAT.platform} p={[0, BOSS_Y / 2, -0.15]} rad={1.75} h={BOSS_Y} cs rs />
          <Cyl m={MAT.gold} p={[0, BOSS_Y - 0.03, -0.15]} rad={1.762} h={0.03} />
          <Cyl m={MAT.gold} p={[0, 0.012, -0.15]} rad={1.8} h={0.024} />
          <pointLight ref={bossLight} position={[0, 1.5, 0.7]} color="#ffe2bd" intensity={1.6} distance={5} decay={2} />
          <pointLight position={[0, 2.6, 0.4]} color="#ffe8cc" intensity={1.6} distance={5} decay={2} />
        </>
      )}

      <group position={[0, baseY, 0]}>
        <Desk boss={boss} mats={mats} look={look} id={agent.id} lampRefs={lampRefs} />
        <group position={[0, 0, charZ]} ref={charRef}>
          <Character look={look} mats={mats} live={live} phase={phase} id={agent.id} />
          <ThinkingDots live={live} y={(look.standing ? 2.15 : 1.78) + (boss ? 0.4 : 0)} />
          {boss && (
            <group position={[0, 0, 0]}>
              <Aura color="#ffe6c0" />
            </group>
          )}
          {/* status chip */}
          <Html position={[0, (look.standing ? 2.45 : 1.95) + (boss ? 0.45 : 0), 0]} center zIndexRange={[20, 0]} style={{ pointerEvents: 'none' }}>
            <div
              style={{
                display: 'flex', alignItems: 'center', gap: 6, padding: '3px 9px', borderRadius: 999, whiteSpace: 'nowrap',
                background: 'rgba(8,8,8,0.62)', backdropFilter: 'blur(6px)', border: `1px solid ${active ? color + '88' : 'rgba(255,255,255,0.08)'}`,
                boxShadow: active ? `0 0 14px ${color}55` : 'none', fontSize: 11, fontFamily: 'Segoe UI, system-ui, sans-serif', color: 'var(--text)', transition: 'all .3s',
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 99, background: active ? color : 'var(--text-mute)', boxShadow: active ? `0 0 6px ${color}` : 'none' }} />
              <b style={{ fontWeight: 600 }}>{agent.label}</b>
              <span style={{ color: active ? color : 'var(--text-dim)' }}>{disabled ? 'Disabled' : STATUS_LABEL[status]}</span>
              {model && active && <span style={{ color: 'var(--text-dim)', fontSize: 10 }}>· {model.label}{model.effortLabel ? ` · ${model.effortLabel}` : ''}</span>}
            </div>
          </Html>
          {/* why aminDamon routed here (shown while the agent is active) */}
          <Html position={[0, (look.standing ? 2.45 : 1.95) + (boss ? 0.45 : 0) + 0.58, 0]} center zIndexRange={[19, 0]} style={{ pointerEvents: 'none' }}>
            <div
              dir="auto"
              title={reason || undefined}
              style={{
                maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10, padding: '1px 8px', borderRadius: 999,
                fontFamily: 'Vazirmatn, Tahoma, Segoe UI, system-ui, sans-serif', color, background: 'rgba(8,8,8,0.55)', border: `1px solid ${color}44`,
                opacity: reason && active ? 1 : 0, transition: 'opacity .4s ease',
              }}
            >
              {reason ? `→ ${reason}` : ' '}
            </div>
          </Html>
          {/* live activity message: fades in/out as it changes */}
          <Html position={[0, (look.standing ? 2.45 : 1.95) + (boss ? 0.45 : 0) + 0.32, 0]} center zIndexRange={[19, 0]} style={{ pointerEvents: 'none' }}>
            <div
              key={message || 'none'}
              dir="auto"
              style={{
                maxWidth: 190, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 10.5, fontStyle: 'italic',
                fontFamily: 'Vazirmatn, Tahoma, Segoe UI, system-ui, sans-serif', color: 'rgba(229,231,235,0.72)', textShadow: '0 1px 4px rgba(0,0,0,0.8)',
                opacity: message && active ? 1 : 0, transition: 'opacity .4s ease', animation: message ? 'damonStatusIn .4s ease' : 'none',
              }}
            >
              {message || ' '}
            </div>
          </Html>
        </group>
      </group>
    </group>
  );
}
