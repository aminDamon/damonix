import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useFrame } from '@react-three/fiber';
import { Html } from '@react-three/drei';

/* ──────────────────────────────────────────────────────────────────────────
   CabinetStation — a filing cabinet and a whiteboard on the office's left wall.
   Clicking either one flies the camera over (see CameraRig's `station` mode in
   CompanyFloor) and opens the CabinetPanel overlay. The whiteboard always shows
   a live summary of what is still open in the cabinet.
   ────────────────────────────────────────────────────────────────────────── */

const WALL_X = -10.5;
export const STATION = {
  pos: [-2.6, 2.9, 2.5], // camera (off to the side so flow's pendant lamp is not in the way)
  look: [-10.4, 1.65, -0.05], // what it looks at (between board and cabinet)
};
const BOARD = { z: -1.45, y: 2.5, w: 3.5, h: 1.95 };
const CAB = { z: 1.95, w: 1.3, d: 0.66, h: 1.8 };

const hasRtl = (s) => /[֐-ࣿ]/.test(s);
const MARK = { blue: '#1d4ed8', green: '#15803d', red: '#b91c1c', ink: '#1f2937' };

const PRI_RANK = { low: -1, normal: 0, high: 1 };
/** Open items across all docs, most urgent first. */
function openItems(docs) {
  const now = Date.now();
  const rows = [];
  for (const d of docs) {
    if (d.kind === 'note') continue;
    for (const i of d.items) if (!i.done) rows.push({ text: i.text, pri: PRI_RANK[i.priority] || 0, dueAt: i.dueAt, overdue: !!(i.dueAt && i.dueAt < now), doc: d.title, t: d.updatedAt });
  }
  return rows.sort((a, b) => Number(b.overdue) - Number(a.overdue) || b.pri - a.pri || (a.dueAt || Infinity) - (b.dueAt || Infinity) || b.t - a.t);
}

function drawBoard(ctx, w, h, docs) {
  ctx.clearRect(0, 0, w, h);
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, '#f8fafc');
  g.addColorStop(1, '#e5e9f0');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  // faint ghosting of old marker strokes
  ctx.globalAlpha = 0.05;
  ctx.fillStyle = '#334155';
  for (let i = 0; i < 9; i++) ctx.fillRect(40 + ((i * 197) % 700), 60 + ((i * 131) % 380), 160 + ((i * 53) % 120), 10);
  ctx.globalAlpha = 1;

  const rows = openItems(docs);
  const overdue = rows.filter((r) => r.overdue).length;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = MARK.blue;
  ctx.font = 'bold 66px "Segoe UI", Vazirmatn, sans-serif';
  ctx.textAlign = 'left';
  ctx.direction = 'ltr';
  ctx.fillText('TO-DO', 52, 100);
  // underline swoosh
  ctx.strokeStyle = MARK.blue;
  ctx.lineWidth = 6;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(52, 122);
  ctx.quadraticCurveTo(190, 136, 330, 118);
  ctx.stroke();

  ctx.font = '600 30px "Segoe UI", Vazirmatn, sans-serif';
  ctx.fillStyle = overdue ? MARK.red : MARK.green;
  ctx.textAlign = 'right';
  ctx.fillText(rows.length ? `${rows.length} open${overdue ? ` · ${overdue} overdue` : ''}` : docs.length ? 'all clear ✓' : 'empty', w - 52, 96);

  ctx.textAlign = 'left';
  if (!rows.length) {
    ctx.fillStyle = '#a3a3a0';
    ctx.font = 'italic 38px "Segoe UI", Vazirmatn, sans-serif';
    ctx.fillText(docs.length ? 'Nothing left to do. Nice.' : 'Click to open the cabinet…', 52, 250);
    return;
  }
  const MAX = 6;
  rows.slice(0, MAX).forEach((r, n) => {
    const y = 190 + n * 66;
    ctx.strokeStyle = r.overdue ? MARK.red : MARK.ink;
    ctx.lineWidth = 4;
    ctx.strokeRect(54, y - 30, 32, 32);
    ctx.fillStyle = r.overdue ? MARK.red : MARK.ink;
    ctx.font = '500 38px "Segoe UI", Vazirmatn, sans-serif';
    let text = r.text;
    const rtl = hasRtl(text);
    ctx.direction = rtl ? 'rtl' : 'ltr';
    ctx.textAlign = rtl ? 'right' : 'left';
    const maxW = w - 190;
    while (text.length > 4 && ctx.measureText(text).width > maxW) text = text.slice(0, -2);
    if (text !== r.text) text = `${text.trimEnd()}…`;
    ctx.fillText(text, rtl ? w - 56 : 108, y);
    ctx.direction = 'ltr';
  });
  if (rows.length > MAX) {
    ctx.fillStyle = '#64748b';
    ctx.font = 'italic 30px "Segoe UI", Vazirmatn, sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(`+ ${rows.length - MAX} more…`, 108, 190 + MAX * 66);
  }
}

function Whiteboard({ docs, hovered, onOver, onOut, onClick }) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 1024;
    c.height = Math.round((1024 * BOARD.h) / BOARD.w);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 8;
    return t;
  }, []);
  useEffect(() => {
    drawBoard(tex.image.getContext('2d'), tex.image.width, tex.image.height, docs);
    tex.needsUpdate = true;
  }, [docs, tex]);
  const frame = useMemo(() => new THREE.MeshStandardMaterial({ color: '#b9bec9', metalness: 0.85, roughness: 0.35 }), []);
  return (
    <group position={[WALL_X + 0.1, BOARD.y, BOARD.z]} rotation-y={Math.PI / 2} onClick={onClick} onPointerOver={onOver} onPointerOut={onOut}>
      <mesh material={frame}><boxGeometry args={[BOARD.w + 0.16, BOARD.h + 0.16, 0.07]} /></mesh>
      <mesh position={[0, 0, 0.037]}>
        <planeGeometry args={[BOARD.w, BOARD.h]} />
        <meshStandardMaterial map={tex} emissiveMap={tex} emissive="#ffffff" emissiveIntensity={hovered ? 0.55 : 0.3} roughness={0.28} metalness={0.05} />
      </mesh>
      {/* marker tray + markers */}
      <mesh position={[0, -BOARD.h / 2 - 0.1, 0.09]} material={frame}><boxGeometry args={[1.7, 0.05, 0.16]} /></mesh>
      {[['#2563eb', -0.45], ['#16a34a', -0.05], ['#dc2626', 0.35]].map(([c, x]) => (
        <mesh key={c} position={[x, -BOARD.h / 2 - 0.055, 0.1]} rotation-z={Math.PI / 2}>
          <cylinderGeometry args={[0.022, 0.022, 0.26, 10]} />
          <meshStandardMaterial color={c} roughness={0.5} />
        </mesh>
      ))}
    </group>
  );
}

const DRAWERS = [
  { y: 0.36, color: '#10b981' }, // checklists
  { y: 0.93, color: '#ef4444' }, // QA
  { y: 1.5, color: '#3b82f6' }, // notes
];

function Cabinet({ active, hovered, openCount, onOver, onOut, onClick }) {
  const body = useMemo(() => new THREE.MeshStandardMaterial({ color: '#2b3342', metalness: 0.65, roughness: 0.42 }), []);
  const front = useMemo(() => new THREE.MeshStandardMaterial({ color: '#343d50', metalness: 0.6, roughness: 0.38 }), []);
  const metal = useMemo(() => new THREE.MeshStandardMaterial({ color: '#c3c9d4', metalness: 0.95, roughness: 0.25 }), []);
  const drawer = useRef();
  const papers = useRef();
  useFrame((_, dt) => {
    const target = active ? 0.34 : 0;
    const g = drawer.current;
    if (!g) return;
    g.position.z = THREE.MathUtils.damp(g.position.z, target, 5, Math.min(dt, 0.05));
    if (papers.current) papers.current.visible = g.position.z > 0.04;
  });
  const lift = hovered ? 0.35 : 0.0;
  return (
    <group position={[WALL_X + 0.1 + CAB.d / 2, 0, CAB.z]} rotation-y={Math.PI / 2} onClick={onClick} onPointerOver={onOver} onPointerOut={onOut}>
      <mesh position={[0, CAB.h / 2, 0]} material={body} castShadow><boxGeometry args={[CAB.w, CAB.h, CAB.d]} /></mesh>
      <mesh position={[0, CAB.h + 0.02, 0.01]} material={metal}><boxGeometry args={[CAB.w + 0.04, 0.04, CAB.d + 0.04]} /></mesh>
      {DRAWERS.map((d, i) => {
        const g = (
          <group key={i} ref={i === 1 ? drawer : undefined} position={[0, d.y, 0]}>
            <mesh position={[0, 0, CAB.d / 2 + 0.01]} material={front} castShadow><boxGeometry args={[CAB.w - 0.08, 0.52, 0.045]} /></mesh>
            <mesh position={[0, 0.12, CAB.d / 2 + 0.06]} material={metal}><boxGeometry args={[0.42, 0.04, 0.05]} /></mesh>
            <mesh position={[0, -0.09, CAB.d / 2 + 0.04]}>
              <boxGeometry args={[0.3, 0.1, 0.012]} />
              <meshStandardMaterial color="#e8ecf4" emissive={d.color} emissiveIntensity={0.55 + lift} roughness={0.4} />
            </mesh>
            <mesh position={[0, -0.09, CAB.d / 2 + 0.048]}>
              <boxGeometry args={[0.2, 0.018, 0.004]} />
              <meshBasicMaterial color={d.color} toneMapped={false} />
            </mesh>
            {i === 1 && (
              <group ref={papers} visible={false}>
                {[0, 1, 2, 3].map((n) => (
                  <mesh key={n} position={[(n - 1.5) * 0.17, 0.27 + n * 0.01, -0.02 - n * 0.015]} rotation-z={(n - 1.5) * 0.06}>
                    <boxGeometry args={[0.15, 0.4, 0.45]} />
                    <meshStandardMaterial color="#f4f1e8" emissive="#f4f1e8" emissiveIntensity={0.25} roughness={0.8} />
                  </mesh>
                ))}
              </group>
            )}
          </group>
        );
        return g;
      })}
      {/* small hint label, always facing the camera */}
      <Html position={[0, CAB.h + 0.42, CAB.d / 2]} center distanceFactor={9} style={{ pointerEvents: 'none' }}>
        <div style={{ whiteSpace: 'nowrap', padding: '3px 10px', borderRadius: 999, fontSize: 12, letterSpacing: '0.18em', textTransform: 'uppercase', color: hovered ? '#fff' : '#cbd5e1', background: 'rgba(8,8,8,0.72)', border: `1px solid ${hovered ? '#f59e0b' : 'rgba(255,255,255,0.15)'}`, backdropFilter: 'blur(4px)' }}>
          Cabinet{openCount ? ` · ${openCount} open` : ''}
        </div>
      </Html>
    </group>
  );
}

export default function CabinetStation({ docs, active, onOpen }) {
  const [hovered, setHovered] = useState(false);
  useEffect(() => { document.body.style.cursor = hovered && !active ? 'pointer' : ''; return () => { document.body.style.cursor = ''; }; }, [hovered, active]);
  const openCount = useMemo(() => openItems(docs).length, [docs]);
  const handlers = {
    onOver: (e) => { e.stopPropagation(); setHovered(true); },
    onOut: () => setHovered(false),
    onClick: (e) => { e.stopPropagation(); if (!active) onOpen(); },
  };
  return (
    <group>
      {/* a warm light that only exists to make the station readable */}
      <pointLight position={[WALL_X + 3.2, 3.9, 0.2]} color="#ffe8c8" intensity={12} distance={11} decay={1.6} />
      <Whiteboard docs={docs} hovered={hovered && !active} {...handlers} />
      <Cabinet active={active} hovered={hovered && !active} openCount={openCount} {...handlers} />
    </group>
  );
}
