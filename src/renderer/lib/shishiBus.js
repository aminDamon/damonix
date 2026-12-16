// Purely visual, frontend-only channel between ShiShi and aminDamon's 3D character.
// ShiShiCharacter writes these every frame; AgentDesk (boss only) reads them.
// No IPC, no backend, no agent state.
export const shishiBus = {
  aminYaw: 0, // radians, body/head turn toward ShiShi (negative = toward -x)
  aminNod: 0, // radians, head pitch down
  bounce: 0, // metres, vertical bounce
  aminGlow: 0, // 0..1, extra glow
};
