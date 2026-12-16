# ایجنت ویدیو (video) — بررسی کامل از روی کد

> این سند صرفاً از روی کد واقعی پروژه نوشته شده. هر ادعا با `path:line` مستند شده. هرجا که در کد پیدا نشد،
> صریحاً «نامشخص» نوشته شده و گفته شده کجا گشته شده. هیچ فایلی در طول این بررسی تغییر نکرده است.

## ۱. خلاصه یک‌پاراگرافی

ایجنت `video` («Video Producer» در Damonix) اسکرین‌شات‌ها و کلیپ‌های خام کاربر را به ویدیوی نهایی با موشن‌گرافیک
و صدا تبدیل می‌کند. سه موتور به ترتیب اولویت دارد: سرور MCP شرکت **invideo** (موشن‌گرافیک + صدا در فضای ابری)،
کیت مشترک **Remotion** (موشن‌گرافیک React که به‌صورت محلی رندر می‌شود، در `backend/video-kit` قالب‌بندی شده و
یک‌بار در `marketing/videos/_kit/` نصب می‌شود)، و در نهایت **FFmpeg** محلی (fallback و نیز ابزار اسمبل کردن
صحنه‌ها). خروجی نهایی همیشه یک فایل `final.mp4` زیر `marketing/videos/<نام‌پروژه>/` است — تنها مسیری که این
ایجنت اجازه نوشتن در آن را دارد
(`src/main/agent-profiles.js:84-85`، `src/main/prompts.js:1036-1038`).

## ۲. نقطه‌ی شروع: از کجا تا کجا

1. **UI → IPC**: کاربر در چت یک پرامپت می‌فرستد. محل دقیق IPC handler که `runPrompt` را صدا می‌زند:
   `src/main/index.js:832` (`const result = await runPrompt({...})`). این فراخوانی از داخل یک handler بزرگ‌تر
   در `index.js` اجرا می‌شود که در خطوط اطراف `798-870` تنظیمات session/project/lock را می‌سازد.
2. **روتر aminDamon**: پرامپت کاربر اول به روتر (`aminDamon`) می‌رسد، نه مستقیم به ویدیو. پرامپت سیستمی روتر در
   `src/main/prompts.js:120-351` است. بخش مسیریابی مربوط به ویدیو دو بار ظاهر می‌شود:
   - `src/main/prompts.js:138-142` — یک قانون اولویت‌دار با عنوان `video (CHECK THIS BEFORE coding)`: هر درخواستی
     که خروجی نهایی‌اش یک فایل ویدیویی باشد (ساخت، ادیت، موشن‌گرافیک، ریلز/شورت، تیزر) باید به `video` روت شود،
     حتی اگر کار جانبی مثل نوشتن اسکریپت هم لازم باشد. استثنا: اگر درخواست هم‌زمان تغییر کد پروژه هم بخواهد،
     به `coding` روت می‌شود و در `task` به coding گفته می‌شود که بعد از پایان کار، از `video` بخواهد ویدیو را
     تولید کند.
   - `src/main/prompts.js:182-186` — توضیح کامل‌تر همین مسیر در جدول اصلی روتینگ (شامل کلیدواژه‌های فارسی
     «ویدیو»، «تدوین»، «موشن گرافیک»، «ریلز»، «کلیپ تبلیغاتی»).
3. **خروجی روتر**: روتر فقط یک JSON برمی‌گرداند با `"target": "video"` (فرمت کامل در
   `src/main/prompts.js:205-218`؛ مقدار `target` باید یکی از اعضای همان لیست باشد که شامل `video` است —
   `src/main/prompts.js:208`).
4. **اجرا در orchestrator**: `src/main/orchestrator.js` این تصمیم را می‌گیرد و پیام را به agent process متناظر
   با `video` می‌فرستد (از طریق `manager.sendToAgent`، دیده‌شده در زنجیره‌ی `trackedManager.sendToAgent` در
   `src/main/index.js:805-817`؛ منطق اصلی حلقه‌ی مسیریابی/هندآف در `src/main/orchestrator.js` در توابعی مثل
   آنچه در خطوط `1020-1057` دیده شد).
5. **ثبت در لیست ایجنت‌ها**: شناسه، نام، رنگ و آیکن ایجنت `video` در
   `src/shared/constants.js:17` تعریف شده (`{ id: 'video', name: 'video', label: 'video', role: 'Video Producer', color: '#b45309', icon: 'video' }`)
   و در لیست `TARGET_AGENTS` در `src/shared/constants.js:20` حضور دارد. رنگ تکراری در `src/shared/constants.js:34`.

### مسیر CAMPAIGN BRIEF (marketing → video)

وقتی ایجنت `marketing` یک بریف کمپین معتبر تولید کند، سیستم آن را اعتبارسنجی و ذخیره می‌کند و به aminDamon
پیشنهاد می‌دهد که deliverable مربوطه را به `blog` و `video` بفرستد (یک batch از نوع `route_parallel` کافی است):
`src/main/orchestrator.js:588-617`. بریف یک‌بار برای هر ایجنت به پیام افزوده می‌شود
(`withCampaignBrief`, `src/main/orchestrator.js:594-600`) و شامل `concept, aspect, durationSec, scenes` برای
بخش ویدیو است. در پرامپت خود ایجنت ویدیو هم این فرمت توضیح داده شده:
`src/main/prompts.js:726` («CAMPAIGN BRIEF: a message may start with "[CAMPAIGN BRIEF from marketing ...]"...»).

## ۳. پروفایل ایجنت

تعریف کامل پروفایل در `src/main/agent-profiles.js:88`:

```js
video: { model: 'claude-sonnet-5', effort: 'medium', project: false, tools: ['Read', 'Write', 'Bash', 'Edit', 'Glob'], mcp: 'servers', chrome: false, mediaMcp: true }
```

| ویژگی | مقدار | توضیح |
|---|---|---|
| model | `claude-sonnet-5` | سیاست مدل‌ها: `claude-sonnet-5` برای بیشتر ایجنت‌ها جز flow/coding (`claude-sonnet-5-5`) و asking/docs (`haiku`) — `src/main/agent-profiles.js:11` |
| effort | `medium` | سطح تفکر مدل (کمتر از high) |
| project | `false` | CLAUDE.md پروژه بار نمی‌شود (صرفه‌جویی توکن) — `src/main/agent-profiles.js:26-27` |
| tools | `['Read','Write','Bash','Edit','Glob']` | لیست صریح؛ **بدون** `Agent` (برای پیشگیری از spawn مخفی ساب‌ایجنت) و **بدون** `PowerShell` — `src/main/agent-profiles.js:86` |
| mcp | `'servers'` | فقط سرورهای MCP کاربر که کار می‌کنند (شامل invideo، نوع http) |
| chrome | `false` | بدون Claude-in-Chrome |
| mediaMcp | `true` | سرور اختصاصی `damon_media` (رسانه‌ی استوک + رونویسی) ضمیمه می‌شود، فقط وقتی کاربر کلید API ذخیره کرده باشد |

کامنت بالای این خط (`src/main/agent-profiles.js:82-87`) توضیح می‌دهد: سه موتور به ترتیب (invideo، Remotion کیت،
FFmpeg)، محدوده‌ی نوشتن = فقط زیر `marketing/videos/` (اجرا شده توسط پرامپت، نه توسط tool allowlist)، و نیاز به
Bash برای npm/npx/ffmpeg/ffprobe.

### MCP و ابزارهای خارجی متصل به این ایجنت

- **invideo MCP** (`mcp__invideo__*`): سرور HTTP ثابت در `https://mcp.invideo.io/mcp`
  (`src/main/invideo-mcp.js:9`)، با OAuth به‌دست provider مدیریت می‌شود. ثبت/لغو/وضعیت از طریق IPC channel‌هایی
  مثل `INVIDEO_MCP_STATUS/CHECK/REGISTER/AUTHORIZE` تعریف‌شده در
  `src/shared/constants.js:310-314`. ایجنت ویدیو خودش هرگز نصب/ثبت نمی‌کند — این‌کار فقط از مسیر
  Settings → Integrations در اپ انجام می‌شود (`src/main/prompts.js:768-773`).
- **damon_media MCP** (`mcp__damon_media__*`): سرور محلی تولیدشده در زمان اجرا، پیکربندی آن در
  `src/main/index.js:1797-1808` نوشته می‌شود (یک فایل JSON موقت برحسب هش مسیر پروژه). ابزارهایش:
  `stock_search`, `stock_download`, `transcribe_audio` (`backend/stock/damon-media-mcp.js:17,34,43`). این سرور
  یک HTTP bridge محلی را صدا می‌زند که در `src/main/media-service.js` ساخته شده (توکن تصادفی، فقط
  `127.0.0.1`، کلیدهای واقعی هرگز به پردازه‌ی ایجنت نمی‌رسند — `src/main/media-service.js:89-117`). فعال‌سازی‌اش
  مشروط به ذخیره‌شدن حداقل یک کلید API است (`hasKeys()`، `src/main/media-service.js:49`؛ شرط در
  `src/main/index.js:1799`).
- **ElevenLabs MCP** (`mcp__elevenlabs__*`): طبق پرامپت (`src/main/prompts.js:731-734`) برای روایت صوتی،
  موزیک یا افکت صوتی وقتی درخواست صریح صوتی باشد استفاده می‌شود. ثابت‌های آن
  (`ELEVENLABS_MCP = { name: 'elevenlabs', url: 'https://api.elevenlabs.io/v1/mcp', ... }`) در
  `src/shared/constants.js:451` و کانال‌های IPC مربوط در `src/shared/constants.js:315-319`. **نامشخص**: نحوه‌ی
  دقیق attach شدن این MCP به پروفایل `video` (آیا شرط دارد مثل mediaMcp) — در `agent-profiles.js` فیلدی به نام
  `elevenlabsMcp` دیده نشد؛ جستجو در `claude-runtime.js` هم فقط `mediaMcp`, `emailMcp`, `umamiMcp`, `playwrightMcp`
  را به‌عنوان پروفایل‌فیلدهای مجزا پیدا کرد (`src/main/providers/claude-runtime.js:52-71`). محل این وابستگی را
  باید در فایل‌های دیگر (مثل اتصال سراسری `mcp: 'servers'`) جست؛ در این بررسی محدود، محل دقیق پیدا نشد.
- **FFmpeg**: باینری سیستم یا نسخه‌ی پرتابل در `tools/ffmpeg/bin/ffmpeg.exe` (نصب‌شده با رضایت کاربر — جزئیات
  در بخش ۴).

### پرامپت سیستمی (خلاصه)

متن کامل در `src/main/prompts.js:725` تا `1044` (حدود ۳۲۰ خط) قرار دارد. بخش‌های اصلی با عنوان حروف:

- **PART A — Bootstrap**: تشخیص این‌که کدام موتور (invideo / Remotion / فقط FFmpeg) در دسترس است؛ اگر هیچ‌کدام
  نصب نیست، از کاربر با `WHY_QUESTION` می‌پرسد (`src/main/prompts.js:741-792`).
- **PART B — Remotion Kit**: نصب و رندر با کیت مشترک (`src/main/prompts.js:794-852`).
- **PART C — invideo**: گردش‌کار با MCP tools شرکت invideo (`src/main/prompts.js:854-862`).
- **PART D — Quality rules**: قوانین سخت (صدا الزامی، متن فارسی بدون انیمیشن حرف‌به‌حرف، نسبت تصویر، بیت‌ریت،
  فونت فارسی، لوگوی شفاف) — `src/main/prompts.js:864-877`.
- **PART E — FFmpeg fallback**: وقتی invideo/Remotion رد شده (`src/main/prompts.js:879-882`).
- **PART F — Render rules**: هر صحنه = یک رندر جدا، فریم‌های صحیح، اتصال با concat demuxer بدون ری‌انکود ویدیو
  (`src/main/prompts.js:884-895`).
- **PART G — Storyboard, motion rules, final checklist**: استوری‌بورد الزامی قبل از هر کامپوزیشن، قوانین حرکت
  (ease in/out، حداکثر سه عنصر هم‌زمان)، sync با بیت موزیک، چک‌لیست نهایی هشت‌موردی
  (`src/main/prompts.js:897-915`).
- **PART H — Quality gate**: اجرای مکانیکی `check:quality` قبل/بعد از رندر هر صحنه و روی کاندیدای نهایی؛ فقط
  وقتی `H3` با exit 0 برگردد، `final.candidate.mp4` به `final.mp4` تبدیل می‌شود (`src/main/prompts.js:917-937`).
- **PART I — 3D (غیرفعال رسمی)**: رندر سه‌بعدی ممنوع است؛ سوئیچ در
  `marketing/videos/real-component-spike/fallback-criteria.js:38-44` (`PHASE3_3D_POLICY.ENABLED = false`)
  (`src/main/prompts.js:939-945`).
- **PART J — Stock media**: جست‌وجو/دانلود رسانه‌ی استوک با `mcp__damon_media__*`، اعتبارها در
  `assets/credits.json` (`src/main/prompts.js:947-958`).
- **PART K — Motion presets**: کامپوننت‌های آماده‌ی کیت (`CinematicTransition`, `KineticText`, `CameraMove`,
  `ParallaxLayer`, `MediaLayer`, `EASE.*`) — `src/main/prompts.js:960-967`.
- **PART L — Captions**: رونویسی با ElevenLabs یا Whisper محلی، رندر با `CaptionTrack`
  (`src/main/prompts.js:969-981`).
- **Step 1-2 و «Hard rules»**: یافتن FFmpeg با توالی ثابت، محدودیت نوشتن فقط در `marketing/videos/`، ممنوعیت
  نصب چیزهای دیگر، ممنوعیت دستورات مخرب (`src/main/prompts.js:983-1044`).

## ۴. پایپ‌لاین مرحله‌به‌مرحله

| # | مرحله | فایل/تابع | ورودی → خروجی | ابزار/سرویس خارجی |
|---|---|---|---|---|
| 1 | Bootstrap موتور | پرامپت PART A (`src/main/prompts.js:741-792`)؛ بررسی شده با `Bash: invideo --version`, متغیر محیطی `DAMON_INVIDEO_BIN` | تشخیص این‌که invideo/Remotion/FFmpeg کدام در دسترس است → انتخاب موتور، یا `WHY_QUESTION` از کاربر | هیچ (فقط بررسی) |
| 2 | نصب/ثبت invideo (اگر لازم) | هدایت کاربر به Settings → Integrations؛ کد پشت آن `src/main/invideo-mcp.js` (مثلاً `claudeAddArgs`, `readRegistration`) | تایید کاربر → سرور MCP ثبت‌شده در `~/.claude.json` | `claude mcp add --transport http --scope user invideo <url>` (`src/main/invideo-mcp.js:11`) |
| 3 | همگام‌سازی کیت Remotion (B0) | پرامپت PART B (`src/main/prompts.js:802-810`)؛ منبع در env var `DAMON_VIDEO_KIT` | قالب `backend/video-kit/` (بدون node_modules/out) → کپی به `marketing/videos/_kit/` | `tar` (کپی فایل) |
| 4 | بررسی آماده‌بودن کیت (B1) | `backend/video-kit/scripts/chrome-lib.js` دستور `ready` | نسخه‌ی نصب‌شده + `.kit-ready` → exit 0/1 | Node script محلی |
| 5 | نصب وابستگی‌ها (B2-B5، پس از تایید کاربر) | `npm ci` در `marketing/videos/_kit/`؛ دانلود کروم headless با `scripts/ensure-chrome.js` | `package.json`/`package-lock.json` پین‌شده (نسخه‌ی دقیق Remotion 4.0.546، React 19.3.1 — `backend/video-kit/package.json:12-18`) → `node_modules/` + Chrome محلی | npm, دانلود باینری Chrome |
| 6 | استوری‌بورد | پرامپت PART G (`src/main/prompts.js:897-902`) | بریف کاربر/کمپین → جدول صحنه‌ها (شماره، مدت، متن، رسانه، حرکت، کپشن، صدا) | — (فقط متن تولیدشده توسط مدل) |
| 7 | رسانه‌ی استوک (اختیاری) | پرامپت PART J؛ ابزار `mcp__damon_media__stock_search` / `stock_download` (`backend/stock/damon-media-mcp.js:17,34`) | کلیدواژه‌ی انگلیسی کوتاه → فایل در `marketing/videos/<name>/assets/` + `credits.json` | Pexels/Pixabay/Freesound API از طریق bridge محلی |
| 8 | ساخت هر کامپوزیشن/صحنه | پرامپت PART B/F/K؛ فایل‌ها در `marketing/videos/_kit/src/<name>/` (`index.ts`, `Root.tsx`) | استوری‌بورد → کد React/Remotion با کامپوننت‌های `src/components/*` | — |
| 9 | Quality gate ایستا (H1) | `npm run check:quality -- --src src/<name> --static-only` از داخل `_kit` | سورس کامپوزیشن → pass/violations | `backend/video-kit/scripts/check-quality.js` + `quality-lib.js` |
| 10 | رندر هر صحنه | `npx remotion render ... --codec=h264 --video-bitrate=8M --fps=30 --public-dir=...` | کامپوزیشن → `marketing/videos/<name>/scenes/scene-NN.mp4` | Remotion CLI (با FFmpeg داخلی خودش) |
| 11 | Quality gate بعد از هر صحنه (H2) | همان اسکریپت با `--scenes ../<name>/scenes/scene-NN.mp4` | کلیپ صحنه → pass/violations | `check-quality.js` + ffprobe |
| 12 | رونویسی/کپشن (اختیاری) | پرامپت PART L؛ `mcp__damon_media__transcribe_audio` یا `backend/video-kit/scripts/transcribe-whisper.js` | فایل صوتی روایت → `captions.json` | ElevenLabs STT یا Whisper.cpp محلی |
| 13 | اتصال صحنه‌ها | FFmpeg concat demuxer، `-c:v copy -c:a aac -b:a 192k -movflags +faststart` | `scenes/scene-01.mp4...` + `list.txt` → `final.candidate.mp4` | FFmpeg (`$FFMPEG_BIN`) |
| 14 | افزودن موزیک/روایت نهایی | پرامپت PART F، fade in/out، داکینگ صدا زیر گفتار | کاندیدا + فایل صوتی → کاندیدای نهایی با صدا | FFmpeg |
| 15 | Quality gate نهایی روی کاندیدا (H3) | `npm run check:quality -- --src src/<name> --scenes ../<name>/scenes --final ../<name>/final.candidate.mp4` | کاندیدا → pass (exit 0) الزامی قبل از انتشار | `check-quality.js` |
| 16 | انتشار | `mv -f .../final.candidate.mp4 .../final.mp4` (فقط وقتی H3 موفق شد) | کاندیدا → `marketing/videos/<name>/final.mp4` | shell `mv` |
| 17 | Gate دوباره توسط اپ (خارج از ایجنت) | `src/main/video-quality-gate.js` (`runVideoQualityGate`) | پاسخ ایجنت ویدیو که `final.mp4` را نام می‌برد → اجرای مجدد `check-quality.js --final --json` توسط خود اپ | Node child_process (`execFile`) |
| 18 | گزارش به کاربر | پایان پرامپت ایجنت ویدیو (`src/main/prompts.js:1044`: «End your reply with the final file path(s) and the CHANGES: list») | — → پیام متنی نهایی با مسیر فایل و خلاصه‌ی تغییرات | — |

### مسیر invideo (به‌جای Remotion)

اگر invideo انتخاب شود، گردش‌کار PART C اجرا می‌شود: `get_help` → `list_projects`/ساخت پروژه → آپلود رسانه‌ی
کاربر → `find_models` برای انتخاب مدل صدا → `generate` برای موزیک/روایت → ساخت تایم‌لاین → میکس صدا → Export
و ذخیره در `marketing/videos/` (`src/main/prompts.js:854-862`). در این مسیر PART H (کوییتی‌گیت کیت) اعمال
نمی‌شود چون کیت Remotion دخیل نیست — طبق جمله‌ی صریح در پرامپت: «Without the kit (FFmpeg-only or invideo
output) H does not apply: use the PART G checklist» (`src/main/prompts.js:937`).

## ۵. دیاگرام Mermaid (جریان کلی)

```mermaid
flowchart TD
    U["کاربر: درخواست ویدیو"] --> R["aminDamon (روتر)\nsrc/main/prompts.js:138-142, 182-186"]
    R -->|"target: video"| V0["ایجنت video شروع می‌شود\nsrc/main/orchestrator.js"]

    V0 --> BOOT{"PART A: کدام موتور؟\nsrc/main/prompts.js:741-792"}
    BOOT -->|invideo در دسترس| C["PART C: invideo MCP\nsrc/main/prompts.js:854-862"]
    BOOT -->|"کیت Remotion آماده/انتخاب‌شده"| B0["PART B: sync + build کیت\nsrc/main/prompts.js:794-852"]
    BOOT -->|"هیچ‌کدام / رد شد"| E["PART E: فقط FFmpeg\nsrc/main/prompts.js:879-882"]
    BOOT -->|"هیچ موتوری نصب نیست"| WQ["WHY_QUESTION از کاربر\nsrc/main/prompts.js:748-764"]
    WQ --> BOOT

    C --> STORY["استوری‌بورد (PART G)\nsrc/main/prompts.js:897-902"]
    B0 --> STORY
    E --> STORY

    STORY --> STOCK["رسانه‌ی استوک اختیاری (PART J)\nmcp__damon_media__stock_search/download"]
    STOCK --> COMP["ساخت کامپوزیشن/صحنه (PART B/K)"]

    COMP --> H1["H1: check:quality --static-only\nbackend/video-kit/scripts/check-quality.js"]
    H1 -->|fail| FIX1["اصلاح سورس (حداکثر ۲ دور)"] --> H1
    H1 -->|pass| RENDER["رندر هر صحنه جدا\nnpx remotion render ... scene-NN.mp4"]

    RENDER --> H2["H2: check:quality --scenes"]
    H2 -->|fail| FIX2["اصلاح/رندر مجدد همان صحنه"] --> RENDER
    H2 -->|pass| CAPTIONS["کپشن اختیاری (PART L)\nElevenLabs STT یا Whisper.cpp"]

    CAPTIONS --> JOIN["اتصال صحنه‌ها با FFmpeg concat\n-c:v copy, بدون ری‌انکود ویدیو"]
    JOIN --> AUDIO["افزودن موزیک/روایت نهایی + fade"]
    AUDIO --> H3["H3: check:quality --final\nروی final.candidate.mp4"]

    H3 -->|fail, دور ۱ یا ۲| FIX3["اصلاح نوع خطا\n(linear/easing/format/audio/...)"] --> H3
    H3 -->|"fail پس از ۲ دور"| STOP["توقف: final.candidate.mp4 باقی می‌ماند\nگزارش تخلفات باقی‌مانده"]
    H3 -->|pass, exit 0| PUBLISH["mv final.candidate.mp4 -> final.mp4"]

    PUBLISH --> GATE2["Gate مجدد توسط اپ (خارج از ایجنت)\nsrc/main/video-quality-gate.js:75-84"]
    GATE2 -->|passed| REPLY["پاسخ نهایی به کاربر: مسیر فایل + CHANGES"]
    GATE2 -->|failed| REROUTE["aminDamon دوباره video را صدا می‌زند\nsrc/main/orchestrator.js:1048"]
    GATE2 -->|tooling| TOOLFAIL["گزارش خرابی ابزار؛ بدون تلاش مجدد خودکار"]
    REROUTE --> H3
```

## ۶. مدیریت خطا

- **نصب‌نشدن موتور ویدیو**: اگر نه invideo نه Remotion آماده باشند، ایجنت متوقف می‌شود و با یک بلاک
  `WHY_QUESTION` از کاربر می‌پرسد کدام موتور نصب شود؛ بدون پاسخ صریح «بله»، هیچ نصبی انجام نمی‌شود
  (`src/main/prompts.js:736-792`). قانون سخت: «NEVER install software without the user's explicit yes»
  (`src/main/prompts.js:736`).
- **Timeout در نصب/رندر Remotion** — سه نوع متفاوت تشخیص داده می‌شود (`src/main/prompts.js:835-844`):
  - `download` (npm ci یا دانلود Chrome): یک بار retry با timeout طولانی‌تر، سپس گزارش.
  - `delay-render` (asset کند لود می‌شود): اصلاح مسیر asset یا افزایش `--timeout=120000`؛ Chrome دوباره نصب
    نمی‌شود.
  - `launch` (خود Chrome مشکل دارد): `chrome-lib.js find`، بستن پردازه‌های سرگردان، `ensure-chrome.js --force`
    یک‌بار؛ اگر باز هم شکست خورد، گزارش بدون تلاش بیشتر.
- **Quality gate خودِ ایجنت (PART H)**: بودجه‌ی اصلاح خودکار = حداکثر ۲ دور در هر ویدیو
  (`QUALITY_GATE_MAX = 3` ولی این عدد در سطح orchestrator مربوط به تعداد اجرای gate توسط اپ است؛
  «the video agent's own budget is 2 fix rounds» — کامنت `src/main/orchestrator.js:83`). انواع خطا:
  - `linear/easing/transition/component/persian-text/embedded-motion/embedded-scope` → اصلاح سورس و رندر مجدد
    فقط صحنه‌های آسیب‌دیده.
  - `format` → رندر مجدد با اندازه/fps/کدک درست از `src/config.ts`.
  - `audio` → افزودن موزیک/روایت.
  - `tooling` یا exit code 2 (ffprobe نیست، آرگومان بد، اسکریپت کرش کرده) → **هیچ تلاش خودکاری نمی‌شود**؛ توقف
    و گزارش خطای دقیق (`src/main/prompts.js:932-933`).
  - پس از دومین شکست: توقف، `final.candidate.mp4` نگه داشته می‌شود (نه `final.mp4`)، تخلفات باقی‌مانده گزارش
    می‌شود (`src/main/prompts.js:934`).
  - **ممنوع (قوانین دور زدن)**: کامنت `// vq-ignore`، فلگ `--allow-silent`، `--static-only` روی H2/H3، ویرایش
    `check-quality.js`/`quality-lib.js`/`chrome-lib.js`/کامپوننت‌های کیت (`src/main/prompts.js:935-936`).
- **Gate خارجی اپ (دفاع دوم، خودکار و مکانیکی)**: `src/main/video-quality-gate.js` بعد از هر پاسخ ایجنت
  `video`، اگر پاسخ یک مسیر `marketing/videos/<name>/final.mp4` را نام ببرد (حداکثر ۳ مورد در هر پاسخ —
  `MAX_DELIVERIES = 3`، `src/main/video-quality-gate.js:19,27`)، خودش دوباره
  `node scripts/check-quality.js --final ... --json` را با timeout ۹۰ ثانیه اجرا می‌کند
  (`GATE_TIMEOUT_MS = 90*1000`, `src/main/video-quality-gate.js:18`). نتیجه (`passed`/`failed`/`tooling`/
  `skipped`) به صورت یادداشت متنی (`formatGateNote`) به پیام بعدی روتر (aminDamon) افزوده می‌شود
  (`src/main/orchestrator.js:1048`, `src/main/video-quality-gate.js:87-100`):
  - `tooling` → صریحاً گفته می‌شود «do NOT route back to fix the video; tell the user ... the video is
    unverified» (`src/main/video-quality-gate.js:97`) — یعنی تلاش مجدد خودکار انجام نمی‌شود.
  - `failed` → «Route back to video once to fix these violations ... or report them»
    (`src/main/video-quality-gate.js:98`) — یک بار ارجاع مجدد پیشنهاد می‌شود، نه حلقه‌ی بی‌پایان.
  - تعداد اجرای این gate در هر پرامپت سقف دارد: `QUALITY_GATE_MAX = 3`
    (`src/main/orchestrator.js:83,815,819`)؛ اگر از این عدد گذشت، دیگر اجرا نمی‌شود (`return ''`).
  - اگر فایل `final.mp4` که در متن ذکر شده واقعاً وجود نداشته باشد، گیت خودش این را به‌عنوان خطای `delivery`
    گزارش می‌کند: «final.mp4 does not exist (publish it only after check:quality --final passes)»
    (`src/main/video-quality-gate.js:49`).
  - اگر هیچ کیتی وجود نداشته باشد (`check-quality.js` در `_kit` نیست) یا هیچ `final.mp4`ای در متن ذکر نشده
    باشد، وضعیت `skipped` است و هیچ یادداشتی اضافه نمی‌شود (`src/main/video-quality-gate.js:79`,`88`).
- **FFmpeg پیدا نشد**: دنباله‌ی ثابت بررسی (PATH → نسخه‌ی پرتابل → در صورت نبودن هیچ‌کدام، `WHY_QUESTION` برای
  دانلود پرتابل ~80MB) — `src/main/prompts.js:983-1013`.
- **کلید API رسانه‌ی استوک موجود نیست**: ایجنت کار را متوقف نمی‌کند؛ به کاربر می‌گوید می‌تواند در
  «Video profile → MCP → Stock media & captions» کلید رایگان اضافه کند و با رسانه‌ی خودش/صدای
  invideo/ElevenLabs یا فقط گرافیک ادامه می‌دهد (`src/main/prompts.js:957-958`).
- **CAMPAIGN_BRIEF نامعتبر از marketing**: اگر JSON بریف نامعتبر باشد، اصلاً به `video` فوروارد نمی‌شود و
  یادداشتی به روتر اضافه می‌شود که یا دوباره به marketing برود یا بدون بریف ادامه یابد
  (`src/main/orchestrator.js:606-609`).

## ۷. هم‌زمانی و منابع

- **اسلات تسک**: هر session حداکثر `MAX_CONCURRENT_TASKS = 2` پرامپت را هم‌زمان می‌تواند اجرا کند
  (`src/shared/constants.js:239`؛ تعریف عمومی، اختصاصی ویدیو نیست). هر تسک اسلات ایجنت مستقل خودش را می‌گیرد.
- **قفل فایل برای نوشتن هم‌زمان**: `lockScope: session.projectPath` در هندلر اصلی پرامپت
  (`src/main/index.js:866`) تضمین می‌کند که چت‌های یک پروژه هم‌زمان روی همان فایل ننویسند؛ پیاده‌سازی در
  `src/main/file-lock.js` (ماژول عمومی، بدون منطق اختصاصی ویدیو — جست‌وجوی «video» در آن فایل چیزی برنگرداند).
  در `src/main/orchestrator.js:1063` بعد از پایان هر `runPromptInner`، قفل با
  `fileLock.release(opts.sessionId, undefined, opts.taskId)` آزاد می‌شود.
- **لیست ایجنت‌های نویسنده (Writer)**: `video` در `WRITER_AGENTS` قرار دارد
  (`src/main/orchestrator.js:89`: `['coding', 'testing', 'docs', 'seo', 'marketing', 'blog', 'github', 'video']`)
  — این لیست در تصمیم‌های مربوط به auto-documentation/review استفاده می‌شود (مثلاً چه ایجنتی تغییرات فایلی
  گزارش می‌دهد که باید review/doc شود).
- **ایجنت‌های مرورگر (Chrome) که هم‌زمان اجرا نمی‌شوند**: `CHROME_AGENTS = ['analyze', 'testing', 'seo']`
  (`src/main/orchestrator.js:88`) — `video` در این لیست نیست چون `chrome: false` دارد (پروفایلش اصلاً Chrome
  نمی‌گیرد).
- **مصرف توکن**: مدل پیش‌فرض `claude-sonnet-5` با `effort: medium`
  (`src/main/agent-profiles.js:88`). روتر aminDamon می‌تواند مدل/effort درخواستی را per-task تغییر دهد (بخش
  «MODEL AND EFFORT» در `src/main/prompts.js:238-274`). مصرف توکن توسط `tokenWatcher.recordUsage` بعد از هر
  تبادل پیام ثبت می‌شود (`src/main/index.js:811`، عمومی برای همه‌ی ایجنت‌ها).
- **فایل‌های موقت و پاکسازی**:
  - صحنه‌های میانی در `marketing/videos/<name>/scenes/` نگه داشته می‌شوند تا زمانی که `final.mp4` با موفقیت
    ساخته شود و چک‌لیست PART G را رد کند؛ فقط آن‌وقت حذف می‌شوند، و فقط فایل‌های موقتی که خودِ ایجنت ساخته
    (`src/main/prompts.js:895`, `1037`).
  - کاندیدای نهایی همیشه ابتدا `final.candidate.mp4` نام دارد و تنها بعد از عبور از `H3` با `mv -f` به
    `final.mp4` تبدیل می‌شود (`src/main/prompts.js:922-923`)؛ یعنی یک فایل ناقص/رد‌شده هرگز نام `final.mp4` را
    نمی‌گیرد.
  - دانلود پرتابل FFmpeg: فایل‌های موقت `tools\ffmpeg\ffmpeg.zip` و پوشه‌ی `tools\ffmpeg\raw` بعد از استخراج
    حذف می‌شوند (`src/main/prompts.js:1006`).
  - نصب کیت Remotion (`node_modules`, Chrome headless) **هرگز حذف نمی‌شود** بین اجراها — این یک نصب دائمی و
    مشترک در `marketing/videos/_kit/` است، نه یک فایل موقت (`src/main/prompts.js:795-800`).
  - رسانه‌ی ورودی کاربر همیشه **کپی** می‌شود، نه move، به `marketing/videos/<name>/assets/`
    (`src/main/prompts.js:800`) و فایل‌های اصلی کاربر هرگز ویرایش/حذف نمی‌شوند (قانون سخت:
    «Treat inputs as read-only» — `src/main/prompts.js:1035`).

## ۸. وابستگی‌ها و پیش‌نیازها

| نوع | مورد | جزئیات |
|---|---|---|
| Node.js | نسخه‌ی اصلی بین ۱۸ و ۲۲ | `VIDEO_KIT.node = { min: 18, max: 22 }` (`src/main/prompts.js:116`)؛ بررسی با `node --version` (`src/main/prompts.js:814`) |
| npm پکیج‌های پین‌شده (کیت Remotion) | `@remotion/cli` 4.0.546، `@remotion/google-fonts` 4.0.546، `@remotion/install-whisper-cpp` 4.0.546، `react` 19.3.1، `react-dom` 19.3.1، `remotion` 4.0.546 | ثابت `VIDEO_KIT.deps` در `src/main/prompts.js:117` و `backend/video-kit/package.json:12-18` (باید دقیقاً یکسان باشند؛ تست `test/video-quality.test.js` این تطابق را بررسی می‌کند) |
| باینری | `ffmpeg`/`ffprobe` | از PATH سیستم یا نسخه‌ی پرتابل در `tools\ffmpeg\bin\` (`src/main/prompts.js:986-1013`) |
| باینری | Chrome headless (برای Remotion) | دانلود یک‌باره داخل `marketing/videos/_kit/node_modules/.remotion` با `ensure-chrome.js` (`src/main/prompts.js:826-830`)؛ Remotion خودش FFmpeg داخلی دارد پس سیستم جدا لازم نیست (`src/main/prompts.js:797`) |
| باینری اختیاری | `invideo` CLI | نصب پین‌شده از طریق اپ (Settings → Integrations)؛ مسیرش در env var `DAMON_INVIDEO_BIN` (`src/main/prompts.js:744`) |
| کلید API (اختیاری) | Pexels / Pixabay / Freesound / ElevenLabs | ذخیره‌شده با `safeStorage` رمزنگاری‌شده، هرگز روی دیسک plaintext (`src/main/media-service.js:5,33-43`) |
| احراز هویت | invideo auth | جداگانه با `invideo auth login` در ترمینال کاربر، بررسی با `invideo auth status` (`src/main/prompts.js:775-792`) |
| env var الزامی | `DAMON_VIDEO_KIT` | مسیر قالب کیت که اپ shipping می‌کند؛ اگر خالی/غایب باشد، ایجنت باید متوقف شده و بگوید کیت در دسترس نیست (`src/main/prompts.js:802-804`) |
| تنظیمات | هیچ رندر سه‌بعدی | `PHASE3_3D_POLICY.ENABLED = false` در `marketing/videos/real-component-spike/fallback-criteria.js:38-44` |

## ۹. تست‌ها

### تست‌هایی که این ایجنت/ابزارهایش را پوشش می‌دهند

| فایل | چه چیزی را تست می‌کند |
|---|---|
| `test/video-quality.test.js` | قوانین `check-quality.js`/`quality-lib.js`: linear motion، easing غیرمجاز، چند نوع ترنزیشن هم‌زمان، تایپ حرف‌به‌حرف فارسی، کامپوننت‌های خارج از کیت، فرمت/رزولوشن/fps، `vq-ignore`، false-positive در کامنت‌ها/رشته‌ها، `summarizeProbe` (ffprobe)، سازگاری صحنه‌ها، صدا در خروجی نهایی، exit codeها، و تطابق نسخه‌ی پین‌شده‌ی package.json با پرامپت (دیده‌شده در خطوط ۴۹-۲۷۳ از آن فایل) |
| `test/video-kit-chrome.test.js` | منطق `chrome-lib.js` (تشخیص/آماده‌بودن Chrome headless) |
| `test/video-kit-captions.test.js` | `captions-lib.js` / رندر کپشن |
| `test/video-spike-fallback.test.js` | منطق fallback به اسکرین‌شات دستی (`fallback-criteria.js` / Phase 3) |
| `test/video-spike-visual.test.js` | مقایسه‌ی بصری/SSIM برای spike کامپوننت واقعی |
| `test/invideo-mcp.test.js` | ثبت/وضعیت/احراز هویت MCP invideo (`src/main/invideo-mcp.js`) |
| `test/invideo-installer.test.js` | نصب‌کننده‌ی پین‌شده‌ی CLI invideo |
| `test/invideo-install-modal.test.js` | مودال UI نصب invideo |
| `test/media-service.test.js` | `src/main/media-service.js` (کلید API، bridge محلی، verify) |
| `test/prompts.test.js` | شامل بررسی تطابق نسخه‌ی `VIDEO_KIT.deps` با `backend/video-kit/package.json` (طبق کامنت `src/main/prompts.js:113`) |
| `test/orchestrator.test.js` | مسیر CAMPAIGN_BRIEF به `blog`/`video` (خطوط ۷۱۸-۷۵۶ آن فایل)، override مدل با `requested_model` روی مسیر `video` (خطوط ۱۳۷-۱۸۶)، رفتار وقتی `video` در `disabledAgents` باشد (خط ۷۵۶) |
| `test/agent-profiles.test.js` | **نامشخص چه‌قدر دقیق پروفایل `video` را پوشش می‌دهد** — فقط نامش را دیدم در لیست فایل‌ها (`Grep` روی «video» این فایل را برگرداند)، محتوای دقیق خط‌به‌خط این بررسی باز نشد |

### نواقص تست‌ (جایی که پوشش نیست)

- **`src/main/video-quality-gate.js` بدون هیچ تست مستقیمی است.** جست‌وجوی `qualityGate|runVideoQualityGate|formatGateNote|video-quality-gate`
  در تمام فایل‌های `*.test.js` پروژه (هم در `test/` هم در کل مخزن) هیچ نتیجه‌ای برنگرداند. یعنی منطق حساس
  «اپ خودش دوباره چک‌کوالیتی را اجرا می‌کند و اگر `tooling` بود دیگر رفرنس نمی‌کند» (بخش ۶) در سطح orchestration
  تست خودکار ندارد — فقط از طریق تست‌های کیت (`video-quality.test.js`) غیرمستقیم پوشش جزئی می‌گیرد.
- پیاده‌سازی مسیر **FFmpeg-only fallback** (Step 1-2 و PART E/F در پرامپت) ظاهراً هیچ تست خودکاری ندارد؛ چون این
  مسیر کاملاً درون پرامپت مدل اجرا می‌شود (نه کد قابل unit-test)، طبیعی است که پوشش کد نداشته باشد، اما هیچ
  integration/e2e test هم برایش پیدا نشد.
  **جایی که گشتم**: `test/*video*`, گرپ «ffmpeg» در `test/` (نتیجه‌ای فراتر از فایل‌های بالا نیافتم).
- **invideo PART C workflow (تایم‌لاین، میکس صدا)** از دید کد سمت اپ فقط به شکل MCP registration/auth تست شده
  (`invideo-mcp.test.js`)؛ خودِ گردش‌کار تایم‌لاین/export داخل سرویس invideo اجرا می‌شود، پس طبیعتاً خارج از
  این مخزن است.
- محتوای دقیق `test/agent-profiles.test.js` برای پروفایل `video` باز نشد (طبق قانون صرفه‌جویی توکن این بررسی)؛
  اگر جزئیات بیشتری لازم است باید آن فایل مستقیماً خوانده شود.

## ۱۰. نواقص و ریسک‌ها (اولویت‌دار)

1. **(بالا) نبود تست خودکار برای `video-quality-gate.js`.** این فایل تنها سد دفاعی خارج از کنترل مدل است که
   جلوی تحویل یک ویدیوی رد-نشده را می‌گیرد (`src/main/video-quality-gate.js`). نبود تست یعنی تغییری در
   regex `FINAL_RE` (`src/main/video-quality-gate.js:21`) یا در منطق `checkOne` می‌تواند بدون هشدار خراب شود.
   پیشنهاد: حداقل چند تست واحد برای `findDeliveries`, `checkOne` (با `execFn` فیک) و `formatGateNote`.
2. **(بالا) وابستگی ElevenLabs MCP روشن نیست که چطور به پروفایل `video` متصل می‌شود.** پرامپت صریحاً از
   `mcp__elevenlabs__*` استفاده می‌کند (`src/main/prompts.js:731-734`) ولی در `agent-profiles.js:88` فیلدی مثل
   `elevenlabsMcp: true` وجود ندارد و در `claude-runtime.js:52-71` منطق attach مشخصی برای ElevenLabs دیده نشد.
   اگر این اتصال فقط از طریق `mcp: 'servers'` عمومی (سرورهای کاربر) کار می‌کند، باید در کامنت پروفایل هم ذکر
   شود؛ در غیر این صورت ممکن است پرامپت از ابزاری حرف بزند که هرگز attach نمی‌شود. **نیاز به بررسی بیشتر در
   `src/main/index.js` (کانال‌های `ELEVENLABS_MCP_*`) یا `agent-manager.js` که در این بررسی باز نشد.**
3. **(متوسط) شماره‌ی `QUALITY_GATE_MAX = 3` در دو جا با دو معنای نزدیک اما متفاوت ظاهر می‌شود:**
   یک بار به‌عنوان «quality-gate runs per prompt» در سطح اپ (`src/main/orchestrator.js:83,815`) و یک بار در
   کامنت همان خط به‌عنوان توضیح «بودجه‌ی خود ایجنت ویدیو ۲ دور اصلاح است». این دو عدد (۳ اجرای gate در سطح اپ در
   برابر ۲ دور اصلاح در سطح پرامپت) به هم مرتبط ولی مجزا هستند و می‌توانند برای یک خواننده‌ی غیرمتبحر در کد
   گیج‌کننده باشند. پیشنهاد: یک کامنت صریح‌تر که تفاوت این دو عدد را توضیح دهد.
4. **(متوسط) نبود مکانیزم پاکسازی خودکار اگر `check:quality` مدام fail شود.** طبق پرامپت، بعد از دو دور
   ناموفق، `final.candidate.mp4` باقی می‌ماند (`src/main/prompts.js:934`) اما هیچ منطقی در کد (نه در پرامپت و
   نه در `orchestrator.js`) برای پاکسازی خودکار این فایل‌های نیمه‌کاره در طول زمان دیده نشد — ممکن است فضای
   دیسک پروژه با کاندیداهای رد‌شده‌ی قدیمی پر شود. **جایی که گشتم**: `src/main/video-quality-gate.js` (پاکسازی
   ندارد)، `src/main/prompts.js` (پاکسازی فقط برای صحنه‌های موقت گفته شده، نه برای کاندیداهای رد‌شده).
5. **(کم) مغایرت احتمالی بین `MAX_DELIVERIES = 3` در gate خارجی و واقعیت که یک پاسخ ایجنت ممکن است چند ویدیو
   تحویل دهد.** اگر پاسخ ایجنت بیش از سه `final.mp4` را نام ببرد، بقیه بدون بررسی اپ باقی می‌مانند
   (`src/main/video-quality-gate.js:19,27`). برای کمپین‌هایی با چند نسخه (مثلاً چند زبان) این می‌تواند باعث شود
   یک نسخه بدون gate مجدد تحویل داده شود — هرچند ایجنت خودش طبق PART H باید همه را چک کرده باشد، پس این یک
   دفاع لایه‌ی دوم ضعیف‌تر برای موارد پرحجم است.
6. **(کم) کد مرده/مسیر ناتمام**: هیچ نشانه‌ای از کد مرده در مسیرهای بررسی‌شده (`prompts.js`, `orchestrator.js`,
   `video-quality-gate.js`, `media-service.js`, `invideo-mcp.js`) دیده نشد؛ منطق‌ها همه رفرنس‌شده و استفاده
   می‌شوند. **محدودیت**: کل `backend/video-kit/scripts/*.js` (`chrome-lib.js`, `quality-lib.js`,
   `captions-lib.js`, `transcribe-whisper.js`, `ensure-chrome.js`) به‌صورت کامل خط‌به‌خط خوانده نشد (فقط اسم‌ها
   و ارجاعات پرامپت/تست)، پس وجود کد مرده‌ی احتمالی در جزئیات آن اسکریپت‌ها «نامشخص» است.

## ۱۱. نمونه‌ی واقعی: «یک ویدیوی ۳۰ ثانیه‌ای معرفی محصول بساز»

فرض: کاربر در چت می‌نویسد «یک ویدیوی ۳۰ ثانیه‌ای برای معرفی محصول بساز» و یک اسکرین‌شات از محصول پیوست می‌کند.
این مسیر گام‌به‌گام از روی همان کد دنبال‌شده در بخش‌های بالا بازسازی شده (بدون اجرای واقعی — صرفاً ردیابی منطق):

1. **ورود پرامپت**: IPC handler در `src/main/index.js:832` این پرامپت را (همراه مسیر تصویر پیوست‌شده، طبق
   منطق `chatImagePaths` که در `agent-manager.js:746` برای Codex دیده شد؛ برای Claude runtime هم مسیر مشابه در
   جای دیگری هندل می‌شود) به `runPrompt` می‌سپارد.
2. **روتینگ**: پرامپت سیستمی aminDamon (`src/main/prompts.js:138-142`) مچ می‌خورد با قانون `video`: خروجی
   نهایی یک فایل ویدیویی است، و پاسخ روتر چیزی مثل
   `{"decision":"route","target":"video","task":"","effort":"medium","model":"claude-sonnet-5"}` خواهد بود
   (چون طبق «TASK FIELD» وقتی task با پیام کاربر یکی است، `task: ""` می‌ماند — `src/main/prompts.js:227-229`؛
   و طبق راهنمای مدل، یک کار نرمال/متوسط → `sonnet-5 + medium` — `src/main/prompts.js:259`).
3. **شروع ایجنت video**: orchestrator پیام کامل کاربر (به‌همراه مسیر تصویر پیوست) را به پردازه‌ی `video` ارسال
   می‌کند. پروفایل `claude-sonnet-5`/`medium`/بدون CLAUDE.md پروژه/با mediaMcp اگر کلید ذخیره شده باشد اجرا
   می‌شود (`src/main/agent-profiles.js:88`).
4. **Bootstrap (PART A)**: ایجنت ابتدا بررسی می‌کند آیا `mcp__invideo__*` در دسترس است. فرض می‌کنیم کاربر
   هیچ‌کدام از موتورها را قبلاً نصب نکرده: نه ابزار invideo هست، نه CLI آن. کیت Remotion هم هنوز در
   `marketing/videos/_kit/` وجود ندارد. طبق A3 (`src/main/prompts.js:747-764`)، ایجنت متوقف می‌شود و دقیقاً
   این بلاک را برمی‌گرداند: یک `WHY_QUESTION` فارسی با سه گزینه (Remotion / invideo / فقط FFmpeg بدون صدا).
5. **پاسخ کاربر**: فرض کاربر «Remotion» را انتخاب می‌کند. طبق A4 (`src/main/prompts.js:766-767`) ایجنت به
   PART B می‌رود.
6. **B0 — sync کیت**: چون `marketing/videos/_kit/src` هنوز وجود ندارد، ایجنت با `tar` قالب را از مسیر
   `DAMON_VIDEO_KIT` به `marketing/videos/_kit/` کپی می‌کند (`src/main/prompts.js:806-809`).
7. **B1 — بررسی آماده‌بودن**: `node scripts/chrome-lib.js ready` با exit 1 برمی‌گردد (چون هنوز `npm ci` اجرا
   نشده) → می‌رود به B2.
8. **B2 — بررسی Node**: `node --version` و `npm --version` چک می‌شود؛ فرض نسخه در بازه‌ی مجاز (۱۸-۲۲) است.
   سپس `node scripts/chrome-lib.js find` اجرا می‌شود؛ فرض کروم نصب نیست (exit 1، یعنی دانلود لازم است).
9. **B3 — تایید نصب**: ایجنت دوباره یک `WHY_QUESTION` از نوع toggle می‌پرسد: «npm ci + دانلود یک‌باره‌ی کروم
   headless (~۴۰۰ مگابایت) فقط داخل `marketing/videos/_kit/`؛ نصب شود؟» (`src/main/prompts.js:819-823`).
10. **تایید کاربر → B4/B5**: پس از «بله»، دستورات اجرا می‌شود: `npm ci --no-audit --no-fund`، سپس
    `node scripts/ensure-chrome.js`، سپس `node scripts/chrome-lib.js mark-ready` که فایل `.kit-ready` را
    می‌نویسد (`src/main/prompts.js:826-832`).
11. **استوری‌بورد (PART G)**: ایجنت یک جدول کوتاه می‌سازد — مثلاً ۴ صحنه‌ی ۷-۸ ثانیه‌ای: (۱) لوگو/عنوان، (۲)
    اسکرین‌شات محصول با حرکت `zoom-in` (CameraMove preset)، (۳) متن ویژگی کلیدی با `KineticText
    preset="word-rise"`، (۴) CTA پایانی. چون کل ویدیو حدود ۳۰ ثانیه و کمتر از آستانه‌ی «بیش از ۳۰ ثانیه» است،
    طبق قانون PART G می‌تواند بدون پرسیدن سؤال از کاربر مستقیم ادامه دهد (`src/main/prompts.js:900-902`).
12. **رسانه‌ی استوک (PART J)**: اگر صحنه‌ای نیاز به تصویر/فوتاژ واقعی داشته باشد که کاربر نداده (مثلاً پس‌زمینه‌ی
    انتزاعی)، و کلید API رسانه ذخیره نشده باشد، ایجنت این مرحله را رد می‌کند و فقط می‌گوید کاربر می‌تواند بعداً
    کلید اضافه کند (`src/main/prompts.js:957-958`). محصول خودِ کاربر (اسکرین‌شات) هرگز با استوک جایگزین نمی‌شود
    (قاعده‌ی «the product UI is never faked with stock» — `src/main/prompts.js:949`).
13. **ساخت کامپوزیشن**: برای هر صحنه یک پوشه زیر `marketing/videos/_kit/src/product-intro/` (نام فرضی پروژه)
    ساخته می‌شود؛ اسکرین‌شات کاربر کپی می‌شود به `marketing/videos/product-intro/assets/`.
14. **H1 (کوالیتی ایستا)**: `npm run check:quality -- --src src/product-intro --static-only` اجرا می‌شود. اگر
    مثلاً متن فارسی با انیمیشن حرف‌به‌حرف نوشته شده باشد، این مرحله fail می‌شود با خطای `persian-text` (طبق
    تست `test/video-quality.test.js:105-118`)؛ ایجنت اصلاح می‌کند (fade/slide به‌جای تایپ حرف‌به‌حرف) و H1 را
    دوباره اجرا می‌کند — این یک دور از بودجه‌ی ۲-دوره‌ای مصرف می‌شود.
15. **رندر صحنه‌ها**: هر صحنه با `npx remotion render ... scene-01.mp4` تا `scene-04.mp4` رندر می‌شود؛ بعد از
    هر رندر H2 اجرا می‌شود.
16. **کپشن**: چون این ویدیوی معرفی محصول فرضاً روایت صوتی ندارد (فقط موزیک)، PART L را رد می‌کند («Add captions
    whenever the video has narration... unless the user says no» — اینجا اصلاً روایتی نیست، پس کپشنی لازم
    نیست).
17. **اتصال صحنه‌ها**: `list.txt` نوشته می‌شود و با FFmpeg concat (`-c:v copy -c:a aac -b:a 192k -movflags
    +faststart`) صحنه‌ها به `marketing/videos/product-intro/final.candidate.mp4` متصل می‌شوند.
18. **افزودن موزیک**: یک فایل موزیک پس‌زمینه (اگر کاربر داده یا از رسانه‌ی استوک گرفته شده) با fade in/out روی
    کاندیدا سوار می‌شود.
19. **H3 (کوالیتی نهایی)**: `npm run check:quality -- --src src/product-intro --scenes ../product-intro/scenes
    --final ../product-intro/final.candidate.mp4` اجرا می‌شود. فرض می‌کنیم pass (exit 0) می‌شود.
20. **انتشار**: `mv -f ../product-intro/final.candidate.mp4 ../product-intro/final.mp4`.
21. **پاسخ ایجنت**: طبق دستور آخر پرامپت (`src/main/prompts.js:1044`)، پاسخ شامل مسیر
    `marketing/videos/product-intro/final.mp4` و یک بخش `CHANGES:` است.
22. **Gate مجدد اپ**: چون پاسخ شامل الگوی `marketing/videos/product-intro/final.mp4` است،
    `runVideoQualityGate` در `src/main/orchestrator.js:1048` دوباره `check-quality.js --final --json` را روی
    همان فایل اجرا می‌کند. اگر پاس شود، `formatGateNote` یک خط «PASSED» به پیام بعدی روتر اضافه می‌کند
    (`src/main/video-quality-gate.js:91`).
23. **پاسخ نهایی به کاربر**: aminDamon با دیدن نتیجه‌ی gate (pass) و بدون نیاز به مسیر بیشتر، پاسخ نهایی را به
    زبان کاربر می‌دهد — طبق قوانین auto-documentation (`src/main/prompts.js:331-348`)، چون این یک تغییر فایل
    پروژه (ویدیو) است نه کد منبع برنامه، و چون ایجنت `docs` اجازه ندارد فایل‌های `*.md` ایجنت ویدیو را لمس کند
    (پرامپت ویدیو صریحاً می‌گوید «Do not create or edit documentation files» — `src/main/prompts.js:1042`)،
    قانون auto-doc برای تغییرات کد منبع طراحی شده؛ **نامشخص بدون بررسی دقیق‌تر aminDamon's prompt** که آیا
    ساخت یک ویدیوی بازاریابی هم auto-doc را تریگر می‌کند یا نه — طبق استثناهای ذکرشده («change only fixes a bug
    or tweaks one UI component» و امثال آن در `src/main/prompts.js:341-344`) این حالت صریحاً «ویدیوی بازاریابی»
    در آن لیست استثنا ذکر نشده، ولی چون `video` در `WRITER_AGENTS` هست (`src/main/orchestrator.js:89`) و تغییر
    فایل گزارش می‌دهد، به نظر می‌رسد طبق قاعده‌ی کلی می‌تواند auto-doc را فعال کند — این نکته را به‌عنوان
    **نامشخص/نیازمند بررسی دقیق‌تر پرامپت aminDamon در زمینه‌ی فایل‌های غیر-کد** علامت می‌زنم.

---

*هیچ فایلی در طول تهیه‌ی این گزارش تغییر نکرد؛ همه‌ی ارجاعات صرفاً خواندنی (Read/Grep/Glob) بودند.*
