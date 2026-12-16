import path from 'node:path';
import {Config} from '@remotion/cli/config';

Config.setVideoImageFormat('jpeg');
Config.setOverwriteOutput(true);

// Browser. Remotion 4.0.546 API (checked in node_modules/@remotion/cli + renderer):
//   Config.setChromeMode('headless-shell' | 'chrome-for-testing')   = CLI --chrome-mode
//   Config.setBrowserExecutable(path | null)                         = CLI --browser-executable
//   Config.setDelayRenderTimeoutInMilliseconds(ms)                   = CLI --timeout (setTimeoutInMilliseconds is the deprecated name)
// Preferred: Chrome for Testing (one pinned build). scripts/chrome-lib.js wantedMode() picks it when installed and otherwise an
// installed headless-shell (storage.googleapis.com answers HTTP 403 in some countries). DAMON_CHROME_MODE forces a mode.
// NB: `remotion browser ensure` ignores --chrome-mode in this version; use `node scripts/ensure-chrome.js`.
// The config is bundled into a cache dir, so __dirname is unreliable: the kit is the cwd of every remotion command.
type ChromeLib = {wantedMode: (env?: NodeJS.ProcessEnv, kitDir?: string) => 'headless-shell' | 'chrome-for-testing'};
let mode: 'headless-shell' | 'chrome-for-testing' = 'chrome-for-testing';
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  mode = (require(path.join(process.cwd(), 'scripts', 'chrome-lib.js')) as ChromeLib).wantedMode(process.env, process.cwd());
} catch {
  // not run from the kit folder: keep the preferred default
}
Config.setChromeMode(mode);

// A Chrome the user/app supplies (scripts/chrome-lib.js find prints the installed one): skips discovery and download.
const chromeExe = process.env.DAMON_CHROME_EXECUTABLE;
if (chromeExe) Config.setBrowserExecutable(chromeExe);

// delayRender timeout ONLY. It does not cover the Chrome download or the browser launch;
// scripts/chrome-lib.js classify tells the three timeout kinds apart.
const delayMs = Number(process.env.DAMON_DELAY_RENDER_TIMEOUT_MS);
Config.setDelayRenderTimeoutInMilliseconds(Number.isFinite(delayMs) && delayMs >= 1000 ? delayMs : 60000);
