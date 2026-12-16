// Browser-only demo stub for window.damon.resource (no Electron preload): fake samples every 2 s while subscribed.
export function createResourceStub() {
  const listeners = new Set();
  const history = [];
  let timer = null;
  const MB = 1024 * 1024;
  const wave = (base, amp, t, k) => Math.max(0, base + amp * Math.sin(t / k));

  const make = () => {
    const t = Date.now();
    const appCpu = Math.round(wave(8, 6, t, 4000) * 10) / 10;
    const appMem = Math.round(wave(420, 40, t, 9000)) * MB;
    const agents = [
      { sessionId: 'demo', agent: 'aminDamon', taskId: null, pid: 1001, runtime: 'claude', procs: 3, cpu: Math.round(wave(12, 10, t, 3000) * 10) / 10, mem: 310 * MB },
      { sessionId: 'demo', agent: 'coding', taskId: null, pid: 1002, runtime: 'claude', procs: 2, cpu: Math.round(wave(20, 15, t, 5000) * 10) / 10, mem: 280 * MB },
    ];
    const agentsCpu = Math.round(agents.reduce((s, a) => s + a.cpu, 0) * 10) / 10;
    const agentsMem = agents.reduce((s, a) => s + a.mem, 0);
    history.push({ t, appCpu, appMem, agentsCpu, agentsMem });
    while (history.length > 90) history.shift();
    return {
      t, app: { cpu: appCpu, mem: appMem, processes: [] }, agents, agentsCpu, agentsMem, queryFailed: false,
      tokens: { demo: { totalTokens: 48200, totalCostUsd: 0.62, hasRealUsage: true, percentOfBudget: 24.1, budgetLimit: 200000, warningLevel: 'none', perAgentTokens: { aminDamon: { input: 12000, output: 3000 }, coding: { input: 28000, output: 5200 } }, perAgent: { aminDamon: 15000, coding: 33200 } } },
    };
  };

  return {
    subscribe: async () => {
      if (!timer) timer = setInterval(() => { const s = make(); listeners.forEach((cb) => cb(s)); }, 2000);
      return { ok: true, history: history.slice(), last: null };
    },
    unsubscribe: async () => { if (timer) clearInterval(timer); timer = null; return { ok: true }; },
    history: async () => ({ ok: true, history: history.slice() }),
    onSample: (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
  };
}
