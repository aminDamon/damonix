#!/usr/bin/env node
'use strict';
// Local word-timed transcription with whisper.cpp, installed ONLY inside this kit (whisper.cpp/).
//   node scripts/transcribe-whisper.js check   [--model medium]
//   node scripts/transcribe-whisper.js install [--model medium]     downloads whisper.cpp + the model: ASK THE USER FIRST
//   node scripts/transcribe-whisper.js run --input <media> --out <captions.json> [--language fa] [--model medium] [--force]
// Exit codes: 0 ok, 1 not installed / failed, 2 bad usage.
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const lib = require('./captions-lib');

const KIT = path.resolve(__dirname, '..');
const WHISPER = path.join(KIT, 'whisper.cpp');
// Writes stay inside the folder that holds the kit: marketing/videos/ for the installed copy.
const WRITE_ROOT = path.dirname(KIT);

const usage = (message) => {
  console.error(`${message}\nusage: transcribe-whisper.js check|install|run --input <media> --out <captions.json> [--language fa] [--model ${lib.MODELS.join('|')}] [--force]`);
  process.exit(2);
};

function state(model) {
  // whisper.cpp builds before 1.7.4 name the executable "main"
  const binary = path.join(WHISPER, process.platform === 'win32' ? 'main.exe' : 'main');
  const missing = [];
  if (!fs.existsSync(binary)) missing.push(`whisper.cpp ${lib.WHISPER_VERSION}`);
  if (!fs.existsSync(path.join(WHISPER, `ggml-${model}.bin`))) missing.push(`model ${model}`);
  return missing;
}

async function install(model) {
  const { installWhisperCpp, downloadWhisperModel } = require('@remotion/install-whisper-cpp');
  await installWhisperCpp({ to: WHISPER, version: lib.WHISPER_VERSION });
  await downloadWhisperModel({ model, folder: WHISPER, printOutput: false });
  console.log(`whisper ready: version ${lib.WHISPER_VERSION}, model ${model}`);
}

async function run({ input, out, language, model, force }) {
  if (!input || !out) usage('run needs --input and --out');
  const source = input;
  const target = out;
  if (!fs.existsSync(source)) usage(`input not found: ${source}`);
  if (path.extname(target) !== '.json' || !lib.isInside(WRITE_ROOT, target)) usage(`--out must be a .json file inside ${WRITE_ROOT}`);
  if (fs.existsSync(target) && !force) usage(`${target} already exists (it may hold manual fixes); pass --force to replace it`);
  const missing = state(model);
  if (missing.length) {
    console.error(`not installed: ${missing.join(', ')}`);
    process.exit(1);
  }
  const wav = path.join(KIT, `whisper-input-${process.pid}.wav`);
  try {
    const cli = path.join(KIT, 'node_modules', '@remotion', 'cli', 'remotion-cli.js');
    // whisper.cpp reads only 16 kHz 16-bit WAV
    execFileSync(process.execPath, [cli, 'ffmpeg', '-hide_banner', '-loglevel', 'error', '-nostdin', '-y', '-i', source, '-vn', '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', wav], { cwd: KIT, stdio: ['ignore', 'ignore', 'inherit'] });
    const { transcribe } = require('@remotion/install-whisper-cpp');
    const result = await transcribe({
      inputPath: wav, whisperPath: WHISPER, whisperCppVersion: lib.WHISPER_VERSION, model,
      // one word per item; the bare flag is passed here because the splitOnWord option also appends a literal "true"
      language: language || 'auto', tokenLevelTimestamps: false, tokensPerItem: 1, additionalArgs: ['--split-on-word'], printOutput: false,
    });
    const words = lib.toWords(result.transcription);
    if (!words.length) throw new Error('no spoken words were found');
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const doc = { version: 1, engine: `whisper-${model}`, language: (result.result && result.result.language) || language || null, words };
    fs.writeFileSync(target, JSON.stringify(doc, null, 1));
    console.log(`${words.length} words -> ${target}`);
    console.log(words.map((w) => w.text).join(' ').slice(0, 600));
  } finally {
    fs.rmSync(wav, { force: true });
  }
}

(async () => {
  let parsed;
  try { parsed = lib.parseArgs(process.argv.slice(2)); } catch (e) { usage(e.message); }
  const { command, options } = parsed;
  const model = options.model || lib.DEFAULT_MODEL;
  const startCwd = process.cwd();
  process.chdir(KIT); // the helper package writes its temporary files into the working directory
  if (command === 'check') {
    const missing = state(model);
    console.log(missing.length ? `not installed: ${missing.join(', ')}` : `ready: whisper.cpp ${lib.WHISPER_VERSION}, model ${model}`);
    process.exit(missing.length ? 1 : 0);
  }
  if (command === 'install') return install(model);
  if (command === 'run') {
    // relative --input/--out are resolved against the caller's folder, not the kit
    const abs = (p) => p && path.resolve(startCwd, p);
    return run({ ...options, model, input: abs(options.input), out: abs(options.out) });
  }
  return usage('unknown command');
})().catch((e) => {
  console.error(`transcription failed: ${e.message}`);
  process.exit(1);
});
