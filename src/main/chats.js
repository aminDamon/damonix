/**
 * Chats: several independent sessions ("chats") on the same project folder.
 *
 * A chat IS a session (own id, own agent processes, own context/history/token budget); chats of one project share
 * only `projectPath`, so they also share the project's cabinet (stored per projectPath) and its files. Pure helpers
 * live here so they can be unit-tested without Electron.
 */
const samePath = (a, b) => (process.platform === 'win32' ? String(a).toLowerCase() === String(b).toLowerCase() : a === b);
const MAX_TITLE = 60;

const pathOf = (s) => (s && (s.projectPath || s.folder)) || '';

/** Sessions (chats) of one project, oldest first. */
function chatsOf(sessions, projectPath) {
  return (sessions || []).filter((s) => samePath(pathOf(s), projectPath)).sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
}

/** "Chat 1", "Chat 2", ... : the first number not used by an existing chat title of the project. */
function nextChatTitle(sessions, projectPath) {
  const used = new Set(chatsOf(sessions, projectPath).map((s) => String(s.title || '').trim().toLowerCase()));
  for (let i = 1; ; i++) if (!used.has(`chat ${i}`)) return `Chat ${i}`;
}

function cleanTitle(t) {
  return String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE);
}

/** Auto-suggested title: cleaned, at most `n` words, no surrounding quotes/punctuation. '' when nothing usable. */
function limitWords(t, n = 6) {
  const s = cleanTitle(t).replace(/^["'«“`*#\s]+|["'»”`*\s.:;,-]+$/g, '');
  return s.split(' ').filter(Boolean).slice(0, n).join(' ').slice(0, MAX_TITLE).trim();
}

/** True while a chat still carries its generated name ("Chat 3") and the user has not renamed it. */
function needsAutoTitle(session) {
  return !!session && !session.titleLocked && !session.autoTitled && /^chat \d+$/i.test(String(session.title || '').trim());
}

/**
 * Note for a chat's aminDamon about OTHER chats of the same project that are running tasks right now, so it can keep
 * away from the files they are changing. `running` = [{ sessionId, prompt }] (all running tasks of the app).
 */
function siblingNote(sessions, sessionId, running) {
  const me = (sessions || []).find((s) => s.id === sessionId);
  if (!me) return '';
  const sibs = chatsOf(sessions, pathOf(me)).filter((s) => s.id !== sessionId);
  const lines = [];
  for (const s of sibs) {
    for (const t of (running || []).filter((r) => r.sessionId === s.id)) {
      lines.push(`- chat "${s.title || 'untitled'}": ${String(t.prompt || '').replace(/\s+/g, ' ').slice(0, 120)}`);
    }
  }
  if (!lines.length) return '';
  return `Other chats of this same project are working right now (they may edit files at the same time; avoid conflicting changes and do not touch files they are clearly handling):\n${lines.slice(0, 6).join('\n')}`;
}

function titleFromPrompt(prompt) {
  const prose = String(prompt || '').split(/(?:^|\n)\[(?:Attached |Temporary )/)[0]
    .replace(/https?:\/\/\S+/g, '').split(/[\n؟?!.]+/).map((line) => line.trim()).filter(Boolean);
  return limitWords(prose.find((line) => line.split(/\s+/).length >= 5) || prose[0]);
}

module.exports = { chatsOf, nextChatTitle, cleanTitle, limitWords, titleFromPrompt, needsAutoTitle, siblingNote, samePath, MAX_TITLE };
