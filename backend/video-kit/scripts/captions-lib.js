'use strict';
// Pure helpers of transcribe-whisper.js: whisper.cpp JSON -> the kit's captions.json words, and argument checks.
const path = require('node:path');

const MODELS = ['small', 'medium', 'large-v3'];
const WHISPER_VERSION = '1.5.5'; // the Windows build Remotion hosts itself; pinned like every kit dependency
const DEFAULT_MODEL = 'medium';

/**
 * whisper.cpp "transcription" items -> [{text, startMs, endMs}]. With --split-on-word a new word starts with a space;
 * an item without one (punctuation, a continuation) belongs to the previous word. Sound tags like [MUSIC] are dropped.
 */
function toWords(transcription) {
  const words = [];
  let joinable = false;
  for (const item of Array.isArray(transcription) ? transcription : []) {
    const raw = String((item && item.text) || '');
    const text = raw.trim();
    if (!text) { joinable = false; continue; }
    if (/^[[(*].*[\])*]$/.test(text)) { joinable = false; continue; }
    const startMs = Number(item.offsets && item.offsets.from);
    const endMs = Number(item.offsets && item.offsets.to);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) continue;
    const last = words[words.length - 1];
    if (joinable && last && !/^\s/.test(raw)) {
      last.text += text;
      last.endMs = Math.max(last.endMs, endMs);
    } else {
      words.push({ text, startMs, endMs: Math.max(endMs, startMs) });
    }
    joinable = true;
  }
  return words;
}

/** True when `file` lies inside `dir` (not the folder itself). */
function isInside(dir, file) {
  const rel = path.relative(dir, file);
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** "--name value" and "--flag" pairs after the command. */
function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i++) {
    if (!rest[i].startsWith('--')) throw new Error(`unexpected argument "${rest[i]}"`);
    const key = rest[i].slice(2);
    if (key === 'force') options.force = true;
    else if (['input', 'out', 'language', 'model'].includes(key) && rest[i + 1] !== undefined) options[key] = rest[++i];
    else throw new Error(`unknown or incomplete option "${rest[i]}"`);
  }
  if (options.model && !MODELS.includes(options.model)) throw new Error(`--model must be one of ${MODELS.join(', ')}`);
  if (options.language && !/^[a-z]{2,3}$/.test(options.language)) throw new Error('--language must be a code like fa or en');
  return { command, options };
}

module.exports = { toWords, isInside, parseArgs, MODELS, WHISPER_VERSION, DEFAULT_MODEL };
