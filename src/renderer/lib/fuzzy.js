// CLI-style fuzzy matching for the chat "@" file picker.
// Query chars must appear in order in the path; consecutive runs, word starts and basename hits score higher.
export function fuzzyScore(query, path) {
  const q = query.toLowerCase();
  const p = path.toLowerCase();
  if (!q) return 0;
  const base = p.lastIndexOf('/') + 1;
  let score = 0, pi = 0, prev = -2;
  for (let qi = 0; qi < q.length; qi++) {
    const idx = p.indexOf(q[qi], pi);
    if (idx < 0) return -1;
    score += 1;
    if (idx === prev + 1) score += 5;
    if (idx === 0 || '/._-'.includes(p[idx - 1])) score += 3;
    if (idx >= base) score += 2;
    prev = idx; pi = idx + 1;
  }
  if (p.includes(q)) score += 10;
  if (p.slice(base).startsWith(q)) score += 10;
  return score - path.length * 0.01;
}

export function fuzzyFilter(query, paths, limit = 8) {
  if (!query) return paths.slice(0, limit);
  const out = [];
  for (const p of paths) { const s = fuzzyScore(query, p); if (s >= 0) out.push({ p, s }); }
  out.sort((a, b) => b.s - a.s);
  return out.slice(0, limit).map((x) => x.p);
}
