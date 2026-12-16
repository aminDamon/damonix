# ایجنت ویدیو (video) — نسخه‌ی ۲، بازبینی کامل از روی کد (۲۰۲۶-۱۱-۲۸)

> روش کار: همه‌چیز از روی کد فعلی working tree (شامل فایل‌های commit‌نشده) خوانده شده و هر ادعا `path:line` دارد.
> گزارش قبلی (`docs/video-agent-explained.md`) فقط برای مقایسه در بخش ۱۴ خوانده شد. هیچ فایلی جز همین گزارش تغییر نکرد.
> تست‌ها با `node --test test/` اجرا شدند (بخش ۱۲).
>
> **نتیجه‌ی مهم از همین اول:** چند قابلیتی که در درخواست اسم برده شده در کد **وجود ندارند**: کتابخونه‌ی صحنه
> (`backend/video-kit/src/library/` و `CATALOG.md`)، یادگیری سبک (`STYLE.md`)، `beats.json` و snap به ضرب، حالت تدوین
> فوتیج (pack/cut/silence/reframe/EDL)، و چک تلفظ صدای راوی فارسی. محل‌هایی که گشتم: کل `src/`، `backend/stock/`،
> `backend/skills/`، `backend/video-kit/src` و `scripts`، `test/` و `docs/logic/` با الگوی
> `beats\.json|STYLE\.md|generate_music|text_to_sound|reframe|silencedetect|EDL|edit mode|CATALOG\.md` (تنها تطبیق،
> `coding-style.md` در `src/main/prompts.js:315` بود که ربطی ندارد) و جست‌وجوی نام فایل برای `CATALOG.md`، `STYLE.md`،
> `beats*.json` و پوشه‌ی `library` (فقط `backend/skills/remotion-motion-library/` پیدا شد که یک skill است، نه کتابخونه‌ی صحنه).
> بخش‌هایی که به این قابلیت‌ها مربوط‌اند با «وجود ندارد / نامشخص» پر شده‌اند.

---

## ۱. خلاصه

`video` («Video Producer») اسکرین‌شات و کلیپ خام را به ویدیوی موشن‌گرافیک با صدا تبدیل می‌کند
(`src/main/prompts.js:730-734`). سه موتور دارد، به ترتیب اولویت: سرور MCP **invideo**، کیت **Remotion** محلی (یک نصب
مشترک در `marketing/videos/_kit/`)، و **FFmpeg** (هم fallback و هم ابزار اسمبل صحنه‌ها) (`src/main/prompts.js:732-734`).
حالا روی `claude-opus-5-5` با effort `high` اجرا می‌شود (`src/main/agent-profiles.js:90`).

**حالت‌ها:**

| حالت | وضعیت در کد |
|---|---|
| موشن‌گرافیک | **کامل.** PART A تا L در پرامپت (`src/main/prompts.js:746-1014`). |
| تدوین فوتیج | **حالت جداگانه‌ای ندارد.** فقط یک بند عمومی «Editing with FFmpeg: trim/cut, concat, speed, crop/scale/pad, overlays, subtitles, xfade, audio mix» در `src/main/prompts.js:1061-1062` هست، و در PART E از FFmpeg «for editing/concat/audio» نام برده شده (`src/main/prompts.js:884`). pack، silence، reframe و EDL هیچ‌جا نیستند. |
| ترکیبی (فوتیج + موشن) | فقط به شکل «فوتیج/عکس استوک یا فایل کاربر داخل صحنه‌ی Remotion» با `MediaLayer` (`src/main/prompts.js:975-976, 992-993`). |

**خروجی:** همیشه `marketing/videos/<name>/final.mp4` با H.264 + AAC، yuv420p، `+faststart`، پیش‌فرض 1920x1080 یا
1080x1920 برای ریلز، ۳۰fps (`src/main/prompts.js:1063-1064`). در مسیر Remotion این فایل فقط با `mv` از
`final.candidate.mp4` و فقط بعد از پاس شدن H3 ساخته می‌شود (`src/main/prompts.js:949-951`). در صورت نیاز
`captions.json` و `assets/credits.json` هم ساخته می‌شوند (`src/main/prompts.js:982, 1004`).

## ۲. مسیریابی

1. **UI → IPC:** رندرر کانال `agent:sendPrompt` را صدا می‌زند (`src/shared/constants.js:275`). هندلرش
   `ipcMain.handle(IPC.SEND_PROMPT, sendPromptImpl)` است (`src/main/index.js:962`)، که `runPrompt({...})` را صدا می‌زند
   (`src/main/index.js:861`). توابع `setModelChoice`، `setEffortChoice` و `getEnabledModels` همین‌جا به orchestrator داده
   می‌شوند (`src/main/index.js:848-851`).
2. **aminDamon:** دو قانون video دارد. یکی `video (CHECK THIS BEFORE coding)` است: اگر خروجی نهایی فایل ویدیویی باشد،
   درخواست به video می‌رود، و اگر کد هم باید عوض شود اول به coding (`src/main/prompts.js:138-142`). دومی سطر جدول
   است، با کلیدواژه‌های فارسی (`src/main/prompts.js:182-186`). **ناسازگاری:** این سطر هنوز می‌گوید ایجنت
   «renders HTML motion graphics and edits with the user's local FFmpeg»، که با موتورهای فعلی (invideo/Remotion) نمی‌خواند.
3. **انتخاب مدل و effort توسط روتر:** بند VIDEO (`src/main/prompts.js:270-274`) به‌طور پیش‌فرض
   `"model":"claude-opus-5-5","effort":"high","heavy":true` را تعیین می‌کند. برای «heavy creative» (کمپین، تیزر/تریلر،
   اسکریپت یا کانسپت پیچیده چندصحنه‌ای) `claude-fable-5-2` + high را می‌گذارد. ممنوع است video به sonnet/haiku برود یا
   effort زیر high بیاید، مگر کاربر صریحاً بخواهد (`requested_model`).
   **ناسازگاری:** چند خط بالاتر، بند HEAVY می‌گوید «use claude-fable-5-2 only when the user names it»
   (`src/main/prompts.js:268`)، ولی بند VIDEO خودش Fable را برای کمپین انتخاب می‌کند.
4. **محافظ `applyPick`** (`src/main/orchestrator.js:651-677`):
   - لیست مجاز عادی `AUTO_PICK.claude.models` است (haiku/sonnet-5/sonnet-5-5). Opus/Fable فقط با `heavy:true` اضافه می‌شوند
     (`src/main/orchestrator.js:659-660`، `src/shared/constants.js:453-460`).
   - **floor:** برای video، `allowedModels` با `AUTO_PICK.claude.floor.video = ['claude-opus-5-5','claude-fable-5-2']`
     **جایگزین** می‌شود (`src/main/orchestrator.js:665-666`، `src/shared/constants.js:457`). بنابراین اگر روتر
     `claude-sonnet-5` بفرستد، شرط `allowed.models.includes(m)` برقرار نیست و `setModelChoice` صدا زده نمی‌شود
     (`src/main/orchestrator.js:670-673`). ایجنت روی مدل قبلی/پروفایل (Opus 5.5) می‌ماند. برای Opus/Fable هم دیگر
     `heavy` لازم نیست.
   - اگر کاربر لیست مدل‌های فعال (enabled) را محدود کرده باشد، floor با آن اشتراک گرفته می‌شود. اگر هیچ‌کدام از
     Opus/Fable فعال نباشد، هیچ pickی قبول نمی‌شود (`src/main/orchestrator.js:666`).
   - floor روی Codex اعمال نمی‌شود (`providerId !== 'codex'`، `src/main/orchestrator.js:665`).
   - `requested_model` کاربر از floor عبور می‌کند، ولی فقط وقتی نام مدل واقعاً در متن پرامپت کاربر آمده باشد
     (`src/main/orchestrator.js:680-686`).
   - **حفره:** floor فقط روی **مدل** است. effort با لیست عمومی `['low','medium','high']` بررسی می‌شود
     (`src/main/orchestrator.js:668, 674`). یعنی اگر روتر `effort:"low"` بفرستد، effort ویدیو واقعاً low می‌شود، با اینکه
     پرامپت می‌گوید «never lower its effort below high». جملهٔ «The runtime ignores any cheaper model pick» فقط برای مدل
     درست است. جست‌وجوی `effortFloor|floor` در `src/main` فقط همین floor مدل را پیدا کرد.

## ۳. پروفایل

`video: { model: 'claude-opus-5-5', effort: 'high', project: false, tools: ['Read','Write','Bash','Edit','Glob'], mcp: 'servers', chrome: false, mediaMcp: true }`
(`src/main/agent-profiles.js:90`). کامنت‌ها در `src/main/agent-profiles.js:82-89` هستند.

- `project:false` باعث می‌شود پرچم `--setting-sources user` فرستاده شود، یعنی CLAUDE.md پروژه بار نمی‌شود. `skills` تعریف
  نشده، پس `--disable-slash-commands` هم فرستاده می‌شود (`src/main/providers/claude-runtime.js:33-34`).
- **ناسازگاری با کامنت سیاست:** `src/main/agent-profiles.js:11` می‌گوید «opus/fable are not profile defaults»، ولی video
  پیش‌فرضش Opus است.
- override با متغیرهای محیطی: `DAMON_MODEL_VIDEO`، `DAMON_EFFORT_VIDEO` و `DAMON_MCP_VIDEO` (`src/main/agent-profiles.js:110-121`).
- env اختصاصی: `invideoInstaller.agentEnv()` (`DAMON_INVIDEO_BIN` و PATH) به‌اضافه‌ی `mediaService.agentEnv()`
  (`src/main/index.js:1976-1977`). `DAMON_VIDEO_KIT` سراسری تنظیم می‌شود (`src/main/index.js:1864`).

**MCPها:**

| MCP | از کجا attach می‌شود | شرط | ابزارها |
|---|---|---|---|
| **invideo** (`mcp__invideo__*`) | ثبت در `~/.claude.json` با `claude mcp add --transport http --scope user invideo https://mcp.invideo.io/mcp` (`src/main/invideo-mcp.js:8-12`). از طریق `mcp:'servers'` در فایل `damonix-mcp-servers.json` می‌رسد (`src/main/agent-manager.js:578-598`) و با `--strict-mcp-config --mcp-config` اضافه می‌شود (`src/main/providers/claude-runtime.js:40-46`). | سرور در `~/.claude.json` باشد، در `DAMON_MCP_EXCLUDE` نباشد، و در `knownGood` باشد، مگر اینکه `knownGood` خالی باشد (`src/main/agent-manager.js:585-587`). ثبت یا چک موفق از UI، تابع `trustMcpServer` را صدا می‌زند و کش را پاک می‌کند (`src/main/index.js:1280`، `src/main/agent-manager.js:930-933`). | لیست در repo نیست (سرور راه دور است). پرامپت از `get_help`، `list_projects`، `find_models`، `generate` و export نام می‌برد (`src/main/prompts.js:859-867`). |
| **ElevenLabs** (`mcp__elevenlabs__*`) | دقیقاً مثل invideo، با همان `createVideoMcp` و `ELEVENLABS_MCP = {name:'elevenlabs', url:'https://api.elevenlabs.io/v1/mcp'}` (`src/main/invideo-mcp.js:169-170`، `src/shared/constants.js:469`). دکمه‌ی اتصال در Video profile است (`src/renderer/components/AgentProfileModal.jsx:286`) و IPCها در `src/main/index.js:1282-1290` و `src/shared/constants.js:325-329`. | مثل invideo. **نکته:** چون از `mcp:'servers'` می‌آید، به همه‌ی ایجنت‌های `servers` هم می‌رسد (coding، analyze، marketing، seo: `src/main/agent-profiles.js:55,58,76,91`)، نه فقط video. | لیست در repo نیست. پرامپت هیچ ابزار مشخصی را نام نمی‌برد، فقط «creative audio tools» برای narration/music/sfx (`src/main/prompts.js:736-739`). اسم‌هایی مثل `generate_music` در کد وجود ندارند. |
| **damon_media** (`mcp__damon_media__*`) | سرور stdio محلی `backend/stock/damon-media-mcp.js` با `--root <project>`. فایل config به ازای هر پروژه ساخته می‌شود (`damonix-media-mcp-<hash>.json`، `src/main/index.js:1907-1918`) و با `profile.mediaMcp` اضافه می‌شود (`src/main/providers/claude-runtime.js:68-71`، `src/main/agent-manager.js:850`). | `mediaService.hasKeys()`، یعنی حداقل یک کلید Pexels/Pixabay/Freesound/ElevenLabs ذخیره شده باشد (`src/main/index.js:1909`). env ابزار هم فقط وقتی bridge بالا باشد و کلید وجود داشته باشد (`src/main/media-service.js:115-117`). | `stock_search` (`backend/stock/damon-media-mcp.js:17`)، `stock_download` (`:34`)، `transcribe_audio` (`:43`). ابزار تولید موزیک، افکت یا TTS **ندارد**. |

نکته‌ی امنیتی: کلیدها با `safeStorage` رمز می‌شوند (`src/main/media-service.js:36-43`). ایجنت فقط URL و توکن bridge
لوکال `127.0.0.1` را می‌گیرد، که با bearer و `timingSafeEqual` چک می‌شود (`src/main/media-service.js:89-111`).
**دو credential جدا برای ElevenLabs:** MCP با OAuth کار می‌کند و از credit همان workspace برداشت می‌کند
(`src/main/prompts.js:739`). `transcribe_audio` اما با **کلید API** ذخیره‌شده در Media keys کار می‌کند
(`src/main/media-tools.js:301, 329`، `src/renderer/components/MediaKeysCard.jsx:10`).

## ۴. پرامپت سیستمی (به ترتیب اجرا)

متن پرامپت در `src/main/prompts.js:730-1077` است. در انتها `WHY_INSTRUCTIONS`، `NO_DOCS_RULES`، `TOKEN_HYGIENE` و
`IMAGE_RULE` به آن اضافه می‌شوند (`src/main/prompts.js:1109-1120`). ترتیب اجرا طبق بند «What you do» است
(`src/main/prompts.js:1052-1058`):

1. **CAMPAIGN BRIEF** (`:731`): اگر بریف marketing آمده باشد، به‌عنوان داده استفاده می‌شود.
2. **ELEVENLABS** (`:736-739`): برای روایت، موزیک و افکت. اگر کاربر صریحاً ElevenLabs خواسته باشد، قبل از PART A بررسی
   می‌شود که ابزارهایش هست یا نه. اگر نبود، کاربر به Video profile → MCP فرستاده می‌شود. درخواست فقط‌صوتی، صوت تحویل
   می‌دهد و موتور ویدیو اجرا نمی‌شود.
3. **INSTALLING ANYTHING** (`:741-744`): هیچ نصبی بدون «بله» در `WHY_QUESTION` انجام نمی‌شود.
4. **PART A — Bootstrap** (`:746-797`): ترتیب بررسی invideo MCP → CLI → کیت آماده. اگر هیچ‌کدام نبود، `WHY_QUESTION` با سه
   گزینه پرسیده می‌شود. احراز هویت invideo دستی است.
5. **PART B — کیت Remotion** (`:799-857`): B0 همگام‌سازی با `.kit-version`، B1 بررسی `ready`، B2 بررسی Node 18-22، B3
   اجازه، B5 `npm ci` + `ensure-chrome` + `mark-ready`، بخش TIMEOUTS با سه نوع خطا (`:840-849`)، و B6 رندر.
6. **PART C — invideo** (`:859-867`)، **PART D — قوانین کیفیت** (`:869-882`: صدا اجباری، متن فارسی حرف‌به‌حرف ممنوع،
   حداکثر ۸۰٪ عرض، crop کور ممنوع، ≥6Mbps، rtl و فونت فارسی)، **PART E — FFmpeg** (`:884-887`)، **PART F — رندر هر صحنه
   جدا + concat بدون re-encode** (`:889-900`).
7. **PART G0 — Creative Director (جدید)** (`:902-918`): ۲ تا ۳ کانسپت واقعاً متفاوت و انتخاب یکی، هوک ۲ ثانیه‌ای، look &
   feel (پالت hex، تایپوگرافی، ریتم وابسته به موزیک)، قوس روایی hook→problem→solution→CTA، توضیح «چرا جذاب است» برای هر
   صحنه، و پرهیز از کلیشه. برای ویدیوی بیش از حدود ۳۰ ثانیه یا کمپین، کاربر از بین کانسپت‌ها با `WHY_QUESTION` انتخاب
   می‌کند. در غیر این صورت ایجنت خودش انتخاب می‌کند (`:915-918`).
8. **PART G — استوری‌بورد، حرکت، چک‌لیست** (`:920-942`): استوری‌بورد از روی G0 نوشته می‌شود. قواعد سلیقه‌ای حرکت حالا
   «recommendations, not limits» هستند (`:927`). **Beat-sync** (`:934-936`): BPM از نام فایل یا metadata خوانده می‌شود،
   یا از کاربر پرسیده می‌شود. طول هر ضرب برابر `30*60/BPM` فریم است و صحنه‌ها مضرب یک میزان (۴ ضرب) می‌شوند. این فقط
   دستور پرامپت است: **هیچ کد تشخیص BPM، فایل `beats.json` یا تابع snap وجود ندارد.** در آخر چک‌لیست ۸ موردی
   (`:937-942`).
9. **PART H — Quality gate** (`:944-964`)، **PART I — 3D غیرفعال** (`:966-972`).
10. **PART J — استوک** (`:974-985`): ترتیب storyboard → جمع‌آوری مدیا → رندر. موزیک از نوع `music` گرفته می‌شود، fade می‌خورد
    و زیر گفتار duck می‌شود (`:981`). `credits.json` نوشته می‌شود و attribution رعایت می‌شود.
11. **PART K — presetهای حرکت** (`:987-1000`): presetها پیشنهاد هستند، نه محدودیت، و نوشتن کامپوننت حرکت اختصاصی آزاد است.
12. **PART L — کپشن** (`:1002-1014`): اول `transcribe_audio`، در غیر این صورت Whisper محلی بعد از گرفتن اجازه.
13. **Step 1/2** (`:1016-1050`): پیدا کردن FFmpeg و خواندن ورودی‌ها. **Hard rules** (`:1067-1075`). خاتمه با مسیر فایل و
    `CHANGES:` (`:1077`).

**بخش‌هایی که درخواست کرده بودی و در پرامپت نیستند:** کتابخونه‌ی صحنه، سبک یا `STYLE.md`، «حالت edit» به‌عنوان یک PART
جدا. بخش «موزیک» هم PART جداگانه ندارد و بین ELEVENLABS، PART J و PART F/G پخش است.
**ناسازگاری درون پرامپت:** B6 کل کامپوزیشن را یک‌جا به `final.candidate.mp4` رندر می‌کند (`:852`)، ولی PART F می‌گوید
«هرگز کل ویدیو را یک‌جا رندر نکن؛ هر صحنه جدا» (`:890-892`) و H2 هم رندر جداگانه‌ی هر صحنه را فرض می‌کند (`:947`).

## ۵. پایپ‌لاین حالت موشن‌گرافیک

| # | مرحله | فایل/تابع | ورودی → خروجی | سرویس/ابزار |
|---|---|---|---|---|
| 1 | Creative Director | پرامپت PART G0 (`src/main/prompts.js:902-918`) | بریف/درخواست → متن creative brief در پاسخ (فایل نمی‌سازد). برای ویدیوی بلند یا کمپین، `WHY_QUESTION` | مدل |
| 2 | خواندن STYLE.md | **وجود ندارد** | — | — |
| 3 | انتخاب از کتابخونه | **وجود ندارد.** نزدیک‌ترین چیز: presetهای کامپوننت کیت (PART K) و skill اختیاری `remotion-motion-library` (`backend/skills/remotion-motion-library/SKILL.md`) | — | — |
| 4 | استوری‌بورد | PART G (`:921-926`) | creative brief → جدول در پاسخ | مدل |
| 5 | موزیک | ElevenLabs MCP (`:736-739`)، یا `stock_search type=music` (Freesound) + `stock_download` (`:977-981`، `src/main/media-tools.js:22`)، یا فایل کاربر | → `marketing/videos/<name>/assets/*` + `assets/credits.json` | ElevenLabs (OAuth/credit)، Freesound API |
| 6 | beats.json و snap | **وجود ندارد.** فقط قاعده‌ی متنی BPM در `:934-936` | BPM (از نام فایل یا پرسش) → طول صحنه به فریم، که خود مدل حساب می‌کند | — |
| 7 | صدای راوی فارسی + چک تلفظ | TTS فقط از طریق ابزارهای ElevenLabs MCP (`:736`). **چک تلفظ وجود ندارد.** نزدیک‌ترین چیز: اصلاح املای فارسی در `captions.json` (`:1011`) | متن → فایل صوتی در assets (مسیر را خود مدل تعیین می‌کند) | ElevenLabs |
| 8 | کپشن | `transcribe_audio` → `media-tools.transcribe` (مدل `scribe_v2`، `src/main/media-tools.js:32, 329-342`) یا `scripts/transcribe-whisper.js` | صدای نهایی → `_kit/src/<name>/captions.json` | ElevenLabs STT / whisper.cpp |
| 9 | ساخت کامپوزیشن | PART B/K؛ `_kit/src/<name>/index.ts, Root.tsx` (`:803-805`) | → TSX | — |
| 10 | H1 | `npm run check:quality -- --src src/<name> --static-only` (`:946`)، `backend/video-kit/scripts/check-quality.js` + `quality-lib.js` | سورس → exit 0/1/2 | node |
| 11 | رندر صحنه‌ها | `npx remotion render ... scenes/scene-NN.mp4` (`:890-892`) | → mp4 هر صحنه | Remotion + Chrome headless |
| 12 | H2 | `--scenes ../<name>/scenes/scene-NN.mp4` (`:947`) | → exit | ffprobe |
| 13 | اسمبل | concat demuxer با `-c:v copy -c:a aac -b:a 192k` (`:895-896`) | `scenes/list.txt` → `final.candidate.mp4` | FFmpeg |
| 14 | میکس صدا | «one final audio step»: fade و duck (`:899`)، یا کامپوننت `Audio` در Remotion (`:853`) | → candidate با صدا | FFmpeg / Remotion |
| 15 | H3 | `--src ... --scenes ... --final ../<name>/final.candidate.mp4` (`:948`) | → exit 0 لازم است | ffprobe |
| 16 | انتشار | `mv -f final.candidate.mp4 final.mp4` (`:950`) | → `final.mp4` | shell |
| 17 | gate دوم اپ | `qualityGateNote` → `runVideoQualityGate` (`src/main/orchestrator.js:850-858`، `src/main/video-quality-gate.js:75-84`) | متن پاسخ (regex `FINAL_RE`) → `check-quality.js --final ../<name>/final.mp4 --json`، timeout ۹۰ ثانیه | node child_process |

قوانین فعلی check-quality: `css-motion`، `easing` (فقط نام ناموجود `EASE.*`)، `persian-text`، `component`، `format`،
`audio`، `embedded-motion`، `embedded-scope` و `tooling` (`backend/video-kit/scripts/check-quality.js:7-19`).

## ۶. پایپ‌لاین حالت تدوین فوتیج

**در کد وجود ندارد.** گام به گام:

| گام | وضعیت |
|---|---|
| transcribe | وجود دارد، ولی فقط برای ساخت کپشن (PART L). خروجی کلمه‌به‌کلمه با زمان است و در `captions.json` نوشته می‌شود (`src/main/media-tools.js:342`). برای برش یا تدوین استفاده نمی‌شود. |
| pack / cut / silence / reframe / EDL | وجود ندارد (جست‌وجوی بالا). فقط بند عمومی FFmpeg در `src/main/prompts.js:1061-1062` هست، که مدل هر کاری را با دستور FFmpeg دستی انجام می‌دهد. |
| ترکیب با موشن‌گرافیک | فقط از طریق `MediaLayer` داخل صحنه‌ی Remotion (`src/main/prompts.js:993`). |
| quality gate در این حالت | gate مخصوصی ندارد. اگر کار بدون کیت انجام شود، «H does not apply: use the PART G checklist» (`src/main/prompts.js:964`). gate دوم اپ وقتی کیت در پروژه نباشد `skipped` می‌شود (`src/main/video-quality-gate.js:79`). اگر کیت باشد ولی پوشه‌ی `src/<name>` نباشد، فقط `--final` (و در صورت وجود `--scenes`) اجرا می‌شود (`:51-54`). یعنی یک ویدیوی تدوین‌شده با FFmpeg در پروژه‌ای که کیت دارد، از نظر فرمت و صدا چک می‌شود. |

## ۷. کتابخونه‌ی صحنه

پوشه‌ی `backend/video-kit/src/library/` **وجود ندارد**. `ls backend/video-kit/src` فقط `Root.tsx`، `components`،
`config.ts`، `easing.ts`، `index.ts` و `theme.ts` را نشان می‌دهد. `CATALOG.md` هم در کل repo (به‌جز node_modules)
پیدا نشد. پس مقایسه‌ی کاتالوگ با فایل‌ها ممکن نیست: «صحنه‌ی بدون فایل» و «فایل بدون کاتالوگ» هر دو صفر هستند.

جایگزین فعلی کامپوننت‌های کیت است (`backend/video-kit/src/components/index.ts`). این‌ها کامپوننت‌اند، نه صحنه‌ی آماده:

| کامپوننت | props اصلی |
|---|---|
| `CinematicTransition` | `preset` (dip-black, wipe, whip-pan, zoom-punch, blur-dissolve, light-leak)، `mode` in/out/both، `durationInFrames`، `sceneDuration`، `color`، `direction` (`CinematicTransition.tsx:10-20`) |
| `KineticText` | `children: string`، `preset` (word-rise, word-pop, word-blur, highlight, mask-reveal)، `size`، `weight`، `color`، `accent`، `dir`، `delay`، `stagger` (`KineticText.tsx:11-22`) |
| `CameraMove` | `preset` (zoom-in/out, pan-*, ken-burns)، `intensity`، `ease`، `durationInFrames`، `focus` (`Camera.tsx:9-17`) |
| `ParallaxLayer` | `depth`، `direction`، `distance`، `cover`، `durationInFrames` (`Camera.tsx:62-69`) |
| `MediaLayer` | `fit="blur-contain"`، `dim` (طبق `src/main/prompts.js:993`؛ فایل: `MediaLayer.tsx`) |
| `CaptionTrack` | `words`، `variant`، `offsetMs`، `maxWords`، `position`، `accent`، `color`، `plate`، `dir` (`CaptionTrack.tsx:13-24`) |
| `Scene`، `SafeText`، `TitleCard`، `Transition` | کامپوننت‌های پایه‌ی قبلی |

## ۸. یادگیری سبک

**وجود ندارد.** هیچ کدی سبک ویدیوهای قبلی را تحلیل نمی‌کند و چیزی در `STYLE.md` نمی‌نویسد یا از آن نمی‌خواند (جست‌وجوی
بالا). نزدیک‌ترین چیزها:
(۱) «Look and feel» در G0، که در هر اجرا از نو تعیین می‌شود (`src/main/prompts.js:910-911`).
(۲) حافظه‌ی عمومی `LEARNED:` که فقط در Founder mode است و اختصاصی video نیست (CLAUDE.md پروژه، بخش Founder). اتصالش به
video بررسی نشد.

## ۹. دیاگرام‌ها

### جریان کلی

```mermaid
flowchart TD
  U["کاربر: پرامپت + پیوست<br/>IPC agent:sendPrompt<br/>index.js:962 → runPrompt :861"] --> R["aminDamon<br/>prompts.js:138-142, 182-186"]
  R -->|"target video, opus/high (یا fable)"| P{"applyPick<br/>orchestrator.js:651-677"}
  P -->|"مدل خارج از floor → نادیده"| V["video (Opus 5.5 / high پیش‌فرض)<br/>agent-profiles.js:90"]
  P -->|"opus/fable"| V
  V --> EL{"درخواست صریح ElevenLabs؟<br/>prompts.js:736-739"}
  EL -->|"فقط صوت"| AUD["تحویل فایل صوتی"]
  EL --> A{"PART A: موتور<br/>:746-797"}
  A -->|invideo| C["PART C invideo<br/>:859-867"] --> CHK["چک‌لیست PART G"]
  A -->|"کیت آماده"| G0
  A -->|"هیچ"| WQ["WHY_QUESTION"] --> A
  A -->|"فقط FFmpeg / تدوین"| E["PART E + بند Editing<br/>:884, 1061"] --> CHK
  G0["G0 Creative Director<br/>:902-918"] -->|">30s یا کمپین"| PICK["WHY_QUESTION انتخاب کانسپت"] --> SB
  G0 --> SB["استوری‌بورد G<br/>:921"]
  SB --> MED["مدیا: استوک/ElevenLabs/کاربر<br/>PART J"] --> CAP["کپشن PART L"]
  CAP --> H1["H1 static"] --> RS["رندر صحنه‌ها"] --> H2["H2"] --> JOIN["concat + audio"] --> H3{"H3"}
  H3 -->|"fail ≤2 دور"| FIX["اصلاح"] --> H1
  H3 -->|"fail بعد از ۲ دور"| KEEP["final.candidate.mp4 می‌ماند"]
  H3 -->|pass| MV["mv → final.mp4"] --> GATE{"gate دوم اپ<br/>video-quality-gate.js"}
  CHK --> GATE
  GATE -->|passed/skipped| OUT["پاسخ نهایی"]
  GATE -->|failed| R
  GATE -->|tooling| OUT
```

### جریان صدا (آنچه واقعاً در کد هست)

```mermaid
flowchart LR
  subgraph Music["موزیک"]
    M1["ElevenLabs MCP (OAuth, credit)<br/>prompts.js:736"]
    M2["stock_search type=music → Freesound<br/>media-tools.js:22"]
    M3["فایل کاربر"]
  end
  subgraph Voice["روایت"]
    V1["ElevenLabs MCP TTS<br/>(نام ابزار در repo نیست)"]
    V2["چک تلفظ فارسی: وجود ندارد"]
  end
  subgraph SFX["افکت"]
    S1["ElevenLabs MCP"]
    S2["stock_search type=sfx → Freesound"]
  end
  M1 & M2 & M3 --> ASSETS["marketing/videos/name/assets/"]
  V1 --> ASSETS
  S1 & S2 --> ASSETS
  ASSETS --> BPM["BPM از نام فایل/metadata یا پرسش<br/>beat = 30*60/BPM فریم (prompts.js:934)<br/>beats.json/snap کدی: وجود ندارد"]
  BPM --> CUT["طول صحنه‌ها مضرب میزان (توسط مدل)"]
  ASSETS --> STT["transcribe_audio (scribe_v2) یا whisper.cpp<br/>→ captions.json"]
  CUT --> MIX["میکس نهایی: Audio در Remotion یا FFmpeg<br/>fade in/out، duck زیر گفتار (prompts.js:853, 899)"]
  STT --> CAPT["CaptionTrack"]
  MIX --> H3["H3: rule audio (استریم صدا اجباری)"]
```

## ۱۰. مدیریت خطا

| مورد | رفتار در کد |
|---|---|
| نبود کلید stock/STT | سرور `damon_media` اصلاً attach نمی‌شود (`src/main/index.js:1909`). اگر attach شده ولی env خالی باشد: `NOT_CONNECTED` (`backend/stock/damon-media-mcp.js` در `callBridge`). اگر کلید یک provider نباشد: `NO_KEY` (`src/main/media-tools.js:109`). پرامپت می‌گوید کار را متوقف نکن و با بقیه‌ی منابع ادامه بده (`src/main/prompts.js:984-985`). |
| کلید رد شده / rate limit | `KEY_REJECTED` و `RATE_LIMIT` (`src/main/media-tools.js:119-120`). برای STT هم `KEY_REJECTED` (`:331`). |
| نبود یا قطع ElevenLabs MCP | کد اپ کاری نمی‌کند. فقط پرامپت کاربر را به Video profile → MCP → Connect و شروع چت جدید ارجاع می‌دهد (`src/main/prompts.js:737-738`). چت جدید لازم است چون فایل servers هنگام spawn پردازه ساخته می‌شود (`src/main/agent-manager.js:578`). |
| شکست تولید موزیک یا TTS | **هیچ منطق اختصاصی ندارد.** تنها پیامد مکانیکی: قانون `audio` در H3 یا gate دوم اپ، اگر ویدیو بدون صدا بماند (`src/main/prompts.js:958`). |
| beats.json خراب | فایلی به این نام وجود ندارد، پس منطقی هم برایش نیست. |
| fail شدن gate در حالت edit | حالت edit وجود ندارد. gate دوم اپ در این مورد: `failed` → پیشنهاد به aminDamon که «یک بار» به video برگردد، `tooling` → برنگردد (`src/main/video-quality-gate.js:95-98`). سقف ۳ اجرا در هر پرامپت (`src/main/orchestrator.js:83, 851`). |
| timeoutها | gate اپ: ۹۰ ثانیه (`video-quality-gate.js:18`). API استوک: ۳۰ ثانیه، دانلود: ۲۴۰ ثانیه، STT: ۲۷۰ ثانیه (`media-tools.js:29-31`). تأیید کلید: ۱۵ ثانیه (`media-service.js:21`). چک invideo/ElevenLabs: ۴۵ ثانیه (`invideo-mcp.js:14`). رندر و نصب: سه نوع خطا با `chrome-lib.js classify` (`prompts.js:840-849`). **ناسازگاری:** کامنت `media-tools.js:31` از «MCP forwarder's 300 s fetch limit» حرف می‌زند، ولی `fetch` در `damon-media-mcp.js` هیچ `AbortSignal` یا timeoutی ندارد (grep `AbortSignal` = 0). |
| حجم فایل | دانلود حداکثر ۲۵۰MB، آپلود STT حداکثر ۵۰۰MB (`media-tools.js:27-28`). بدنه‌ی درخواست bridge حداکثر ۲۰KB (`media-service.js:101`). |

## ۱۱. کلیدها، وابستگی‌ها و هزینه

- **npm (کیت):** `@remotion/cli`، `@remotion/google-fonts` و `@remotion/install-whisper-cpp` نسخه‌ی 4.0.546، `react`/`react-dom`
  نسخه‌ی 19.3.1، `remotion` نسخه‌ی 4.0.546. dev: `@types/react` 19.3.0 و `typescript` 5.9.3
  (`backend/video-kit/package.json:12-22`). همین‌ها در `VIDEO_KIT.deps` هم آمده‌اند (`src/main/prompts.js:114-118`).
  `.kit-version` حالا `4` است (قبلاً `2`).
- **باینری:** Node 18-22، Chrome headless (داخل کیت)، ffmpeg/ffprobe (PATH یا `tools\ffmpeg\bin`)، و در صورت نیاز
  whisper.cpp داخل کیت، CLI مربوط به invideo.
- **کلیدها:** Pexels، Pixabay و Freesound اختیاری‌اند (استوک). کلید API الون‌لبز اختیاری است و فقط برای STT استفاده
  می‌شود (`src/main/media-service.js:14-19`). OAuth الون‌لبز و invideo هم اختیاری‌اند و provider آن‌ها را مدیریت می‌کند.
  هیچ کلیدی اجباری نیست.
- **بسته‌بندی:** `electron-builder.yml:50-63` حالا `**/*.js` را هم برمی‌دارد، پس `backend/stock` و `backend/email` بسته‌بندی
  می‌شوند. **ناسازگاری:** بخش Known gaps در CLAUDE.md هنوز می‌گوید ایمیل MCP بسته‌بندی نمی‌شود.

**جدول قیمت داخل کد** (`src/main/providers/anthropic-runtime.js:33-43`، دلار به ازای هر یک میلیون توکن؛ فقط برای provider با
کلید API. برای provider کلاد کد، CLI خودش cost را گزارش می‌کند):

| مدل | in | out | cache read |
|---|---|---|---|
| claude-opus-5-5 | 4 | 20 | 0.2 |
| claude-fable-5-2 | 8 | 40 | 0.2 |
| claude-sonnet-5 | 2 | 10 | 0.2 (پیش‌فرض ۱۰٪) |

**ناسازگاری‌ها:**
- `TOKEN_COST_PER_1K = 0.003` (`src/shared/constants.js:468`) یک نرخ ثابت $3/MTok است که وقتی cost واقعی صفر باشد در
  `token-watcher.js:212` استفاده می‌شود. این عدد با جدول بالا جور نیست: برای Opus، خروجی ۶.۷ برابر کمتر برآورد می‌شود.
- قیمت‌های ElevenLabs و codex برای این ایجنت در کد نیست، پس **نامشخص**.

**برآورد تقریبی هزینه‌ی یک ویدیوی ۳۰ ثانیه‌ای.** این برآورد از کد نیست، فرض شخصی من است:
فرض ۴۰ تا ۷۰ نوبت ابزار، context از حدود ۲۵ هزار تا ۸۰ هزار توکن، پرامپت ویدیو حدود ۱۲ هزار توکن، پایه‌ی CLI حدود ۷.۶
هزار (`src/main/agent-profiles.js:4-8`). مجموعاً حدود ۳M توکن cache read، ۱۵۰k cache write و ۳۰ تا ۵۰ هزار output
(effort high).
- Opus 5.5: ≈ 0.6 + 0.75 + 0.8 ≈ **۲ تا ۲.۵ دلار**
- Fable 5.2: ≈ **۳.۵ تا ۴.۵ دلار**
- مسیریابی aminDamon با sonnet-5/low: چند سنت.
- اگر ElevenLabs MCP وصل باشد، schema ابزارهایش (سرور ده‌ها تا صدها ابزار دارد) به هر نوبت اضافه می‌شود. اینکه CLI آن‌ها را
  defer می‌کند یا نه **نامشخص** است.
- ElevenLabs (موزیک، TTS، STT با `scribe_v2`): از credit اکانت کاربر کم می‌شود. **مقدار نامشخص**، چون در کد نیست.

## ۱۲. تست‌ها

`node --test test/` اجرا شد: **۶۷۷ تست، ۶۷۷ پاس، ۰ fail**، مدت حدود ۶۲ ثانیه. خروجی کامل در scratchpad ذخیره شد.

| بخش | پوشش |
|---|---|
| پروفایل Opus/high و فلگ‌های CLI | «video: runs Opus 5.5 at high effort by default and the CLI gets both flags» (`test/agent-profiles.test.js`) |
| floor در applyPick | «auto pick: video has a model floor (Opus/Fable)…» و «the video floor respects a user-curated enabled-model list» (`test/orchestrator.test.js`). effort floor تست ندارد، چون وجود ندارد. |
| requested_model | «a named model overrides the video agent for the requested task only» |
| قیمت Opus/Fable | «anthropic runtime: list prices for Opus 5.5 … Fable 5.2» |
| Creative Director و روتر | «PART G0 Creative Director runs before the storyboard…»، «router: video always runs on Opus 5.5…»، «taste rules are recommendations…» (`test/prompts.test.js`). این تست‌ها فقط وجود متن در پرامپت را چک می‌کنند. |
| damon_media | `test/media-service.test.js`: کلیدهای رمزشده، دانلود و جلوگیری از traversal، فیلتر لایسنس Freesound، transcribe، توکن bridge. `test/agent-profiles.test.js`: «only video has the stock media MCP». **forwarder** (`backend/stock/damon-media-mcp.js`) تست مستقیم ندارد. |
| ElevenLabs MCP | ثبت، رد پیکربندی متناقض، Codex (`test/invideo-mcp.test.js`). attach شدن واقعی به پروسه‌ی video تست ندارد. |
| check-quality | `test/video-quality.test.js` (۱۸ subtest، شامل قوانین شل‌شده‌ی linear/easing/transitions) و presetها (`test/video-kit-captions.test.js`) |
| whisper و کپشن | `test/video-kit-captions.test.js` |
| **video-quality-gate.js** | **هنوز تست مستقیم ندارد.** تنها ارجاع در `test/orchestrator.test.js:144-145` است که gate را با `async () => null` stub کرده. |
| beats، edit، کتابخونه، STYLE | کدی وجود ندارد، پس تستی هم نیست. |

## ۱۳. بررسی صحت اتصال‌ها

| قابلیت | کد | پرامپت | اتصال واقعی به ایجنت | تست | وضعیت |
|---|---|---|---|---|---|
| Opus/high + floor مدل | ✓ `agent-profiles.js:90`، `orchestrator.js:665` | ✓ `prompts.js:270-274` | ✓ | ✓ | **کامل** (ولی effort floor ندارد) |
| Creative Director G0 | فقط متن | ✓ `:902-918` | — | فقط متن | **کامل (در حد پرامپت)** |
| Beat-sync | ✗ (کدی نیست) | ✓ `:934-936` | — | ✗ | **فقط روی کاغذ** (بدون ابزار BPM) |
| beats.json / snap | ✗ | ✗ | ✗ | ✗ | **وجود ندارد** |
| کتابخونه‌ی صحنه / CATALOG.md | ✗ | ✗ | ✗ | ✗ | **وجود ندارد** |
| یادگیری سبک / STYLE.md | ✗ | ✗ | ✗ | ✗ | **وجود ندارد** |
| حالت تدوین فوتیج | ✗ | فقط بند عمومی `:1061` | — | ✗ | **فقط روی کاغذ** |
| موزیک ElevenLabs | ثبت MCP ✓ | ✓ کلی، بدون نام ابزار | ✓ از طریق `mcp:'servers'` + `knownGood` | فقط ثبت | **ناقص** (به همه‌ی ایجنت‌های servers هم می‌رسد، نام ابزارها مستند نیست) |
| روایت فارسی + چک تلفظ | TTS از MCP؛ چک ✗ | TTS کلی؛ چک ✗ | TTS ✓ | ✗ | **ناقص** |
| افکت صوتی | ElevenLabs یا Freesound sfx ✓ | ✓ | ✓ | search ✓ | **کامل/ناقص** |
| stock_search/download | ✓ | ✓ PART J | ✓ مشروط به کلید | ✓ (به‌جز forwarder) | **کامل** |
| transcribe_audio | ✓ | ✓ PART L | ✓ مشروط به کلید ElevenLabs | ✓ | **کامل** |
| Whisper محلی | ✓ `scripts/transcribe-whisper.js` | ✓ | از طریق Bash | ✓ | **کامل** (اجرای end-to-end نشده، طبق `docs/logic/flows/video/video-production.md:70`) |
| presetهای حرکت | ✓ | ✓ PART K | ✓ | ✓ | **کامل** |
| skillهای bundled | ✓ `agent-catalog.js:106-107` | «if installed» | فقط پس از نصب دستی روی کارت | ✓ | **کامل** (اختیاری) |
| gate دوم اپ | ✓ | ✓ `:952` | ✓ `orchestrator.js:920, 1100` | ✗ | **ناقص** (بی‌تست) |

**موارد پیداشده:**
- **کد مرده:** چیزی پیدا نشد. همه‌ی exportهای `video-quality-gate.js` و `media-*` استفاده می‌شوند.
- **اسکریپت صدا‌زده‌نشده از کد:** `transcribe-whisper.js` و `ensure-chrome.js` فقط از پرامپت (Bash ایجنت) صدا زده می‌شوند، که عمدی است.
- **ابزاری که پرامپت اسم می‌برد ولی تضمین attach ندارد:** `mcp__elevenlabs__*` و `mcp__invideo__*` به ثبت در `~/.claude.json` و `knownGood` وابسته‌اند. پرامپت برای حالت نبودشان دستور دارد.
- **تناقض مستندات و کد:**
  (۱) سطر روتر «renders HTML motion graphics» (`prompts.js:184`).
  (۲) «fable only when user names it» (`:268`) در برابر Fable برای کمپین (`:271-272`). `video-production.md:50` و CHANGELOG
  نسخه‌ی دوم را می‌گویند.
  (۳) کامنت `agent-profiles.js:11` در برابر `:90`.
  (۴) B6 رندر یک‌جا در برابر PART F.
  (۵) کامنت timeout ۳۰۰ ثانیه‌ی forwarder.
  (۶) CLAUDE.md (Known gaps) درباره‌ی بسته‌بندی `.js`.
  (۷) نام تست «invideo MCP is the primary engine (bootstrap + INSTALL_REQUEST)» هنوز INSTALL_REQUEST را ذکر می‌کند، در حالی
  که پرامپت می‌گوید اپ آن را پردازش نمی‌کند (`prompts.js:741-742`). این فقط مشکل نام‌گذاری است.

## ۱۴. قبل و بعد (در مقایسه با `docs/video-agent-explained.md`)

| موضوع | قبل | الان |
|---|---|---|
| مدل/effort | sonnet-5 / medium | **opus-5-5 / high** + floor Opus/Fable (`agent-profiles.js:90`، `constants.js:457`) |
| Creative Director | نبود | **اضافه شد** (G0) |
| قواعد حرکت | سخت (ease اجباری، حداکثر ۳ عنصر) | **شل شد:** «recommendations, not limits» (`prompts.js:927`). قانون‌های `linear`، spring و inline Easing و شمارش ترنزیشن از `quality-lib.js` **حذف شدند** (git diff). `css-motion` جدا شد. |
| Beat-sync | جمله‌ی کلی | فرمول BPM→فریم و مضرب میزان، ولی هنوز بدون ابزار |
| نسخه‌ی کیت | 2 | 4 |
| اتصال ElevenLabs (ریسک ۲ قبلی) | نامشخص | **حل شد:** از `~/.claude.json` → `_serversConfigFile` → `--mcp-config`. ریسک جدید: به همه‌ی ایجنت‌های `servers` هم می‌رسد. |
| تست gate (ریسک ۱ قبلی) | نبود | **هنوز باقی است** |
| پاک نشدن candidateهای ردشده (ریسک ۴) | نبود | **هنوز باقی است.** هیچ کدی جز پرامپت به `final.candidate` اشاره نمی‌کند. |
| `MAX_DELIVERIES = 3` (ریسک ۵) | ۳ | **هنوز ۳** (`video-quality-gate.js:19`) |
| ابهام `QUALITY_GATE_MAX` (ریسک ۳) | — | **همان کامنت قبلی** (`orchestrator.js:83`) |
| کتابخونه، STYLE، beats.json، edit mode، چک تلفظ | — | **اضافه نشده‌اند** |

## ۱۵. نمونه‌ی ردیابی: «یک ویدیوی عمودی ۳۰ ثانیه‌ای معرفی محصول با موزیک و صدای راوی فارسی بساز» + اسکرین‌شات

فرض‌ها: provider کلاد کد است، کیت آماده است، ElevenLabs MCP وصل است و کلید ElevenLabs در Media keys ذخیره شده.

1. رندرر `agent:sendPrompt` را می‌فرستد → `sendPromptImpl` (`index.js:962`) → `runPrompt` (`:861`).
2. aminDamon قاعده‌ی video را می‌زند (`prompts.js:138`). ۳۰ ثانیه است و کمپین نیست، پس انتظار می‌رود خروجی
   `{"target":"video","model":"claude-opus-5-5","effort":"high","heavy":true}` باشد (`:271`).
3. `applyPick`: مدل داخل floor است → `setModelChoice`. effort هم high است (`orchestrator.js:670-674`). اگر روتر اشتباهاً
   sonnet داده بود، مدل نادیده گرفته می‌شد، ولی effort پایین‌تر **قبول می‌شد**.
4. spawn: `--model claude-opus-5-5 --effort high --tools "Read,Write,Bash,Edit,Glob" --strict-mcp-config` + servers
   (invideo/elevenlabs) + `damon_media` + `--setting-sources user` (`claude-runtime.js`).
   env شامل `DAMON_MEDIA_URL`/`TOKEN` و `DAMON_INVIDEO_BIN` است (`index.js:1977`).
5. بند ELEVENLABS: درخواست صوت می‌خواهد ولی «ElevenLabs» را صریحاً نام نبرده، پس به PART A می‌رود. اگر invideo MCP
   وصل باشد، طبق A1 **PART C (invideo) انتخاب می‌شود، نه Remotion** (`prompts.js:747`). در ادامه فرض می‌کنیم invideo نیست
   و کیت آماده است (A3 → PART B).
6. G0: سه کانسپت، هوک، پالت و ریتم. ویدیو «بیش از حدود ۳۰ ثانیه» نیست، پس ایجنت خودش انتخاب می‌کند (`:915-918`). ۳۰ ثانیه
   مرزی است و تفسیر به مدل واگذار شده.
7. استوری‌بورد مثلاً ۴ صحنه در 1080x1920. اسکرین‌شات به `marketing/videos/<name>/assets/` کپی می‌شود (`:805`) و UI محصول با
   استوک جایگزین نمی‌شود (`:976`).
8. روایت فارسی: متن را مدل می‌نویسد و با ابزار TTS سرور ElevenLabs تولید می‌کند. نام ابزار در کد نیست. **چک تلفظ انجام
   نمی‌شود.**
9. موزیک: ElevenLabs یا `stock_search type=music` (Freesound) → `stock_download` → `assets/` + `credits.json`.
10. Beat: BPM از نام فایل یا metadata خوانده می‌شود، وگرنه **از کاربر پرسیده می‌شود** (`:934`). beat = `1800/BPM` فریم.
    برای BPM=120، یک ضرب ۱۵ فریم و یک میزان ۶۰ فریم است، پس صحنه‌ها مضرب ۶۰ فریم می‌شوند (۹۰۰ فریم = ۱۵ میزان).
11. کپشن (روایت دارد، پس اجباری است): `transcribe_audio {file, project, language:'fa'}` → `media-tools.transcribe` → ElevenLabs
    `scribe_v2` → `_kit/src/<name>/captions.json`. بعد املای فارسی اصلاح می‌شود (`:1005-1011`).
12. کامپوزیشن با KineticText و CaptionTrack (rtl) ساخته می‌شود → H1 → رندر هر صحنه → H2 → `list.txt` → concat →
    میکس صدا (duck موزیک زیر راوی) → `final.candidate.mp4` → H3 (rule `audio` و فرمت 1080x1920/30fps) → `mv` → `final.mp4`.
13. پاسخ با مسیر فایل و `CHANGES:` تمام می‌شود. `qualityGateNote` نام پوشه را با `FINAL_RE` پیدا می‌کند و `check-quality.js`
    را با `--src` و `--scenes` و `--final ../<name>/final.mp4 --json` اجرا می‌کند. نتیجه به aminDamon اضافه می‌شود.
    اگر passed باشد، پاسخ نهایی ساخته می‌شود. چون video در `WRITER_AGENTS` است (`orchestrator.js:89`)، auto_doc طبق
    قاعده‌ی عمومی (`prompts.js:340-352`) ممکن است docs را صدا بزند. استثنای صریحی برای ویدیو در آن قاعده نیست، پس این
    بخش **نامشخص** است.

## ۱۶. ریسک‌ها و پیشنهادها (به ترتیب اولویت)

1. **(بالا) قابلیت‌های اعلام‌شده‌ای که کد ندارند.** کتابخونه‌ی صحنه، STYLE.md، beats.json/snap، حالت edit و چک تلفظ.
   اگر این‌ها در جلسه‌های قبل «انجام‌شده» گزارش شده‌اند، یا commit نشده‌اند یا از دست رفته‌اند (مثلاً با snapshot
   `ce0bf74` و تغییرات بعدی). پیشنهاد: `git stash list`، branchها و `docs/agent-reports/coding/2026-11-28-*` بررسی شوند.
   CHANGELOG فعلی هم ادعای این‌ها را ندارد.
2. **(بالا) effort ویدیو قابل پایین‌آمدن است.** floor فقط روی مدل اعمال می‌شود. پیشنهاد: `floorEffort: { video: 'high' }` در
   `AUTO_PICK` و بررسی آن در `applyPick` + تست.
3. **(بالا) `video-quality-gate.js` هنوز بی‌تست است.** پیشنهاد: تست برای `findDeliveries` (شامل `_kit` و بیش از ۳ مورد)،
   `checkOne` با `execFn` جعلی (exit 0/1/2، JSON خراب، vq-ignore، timeout) و `formatGateNote`.
4. **(متوسط) ElevenLabs MCP به coding/analyze/marketing/seo هم می‌رسد.** این هزینه‌ی schema و دسترسی ناخواسته به credit
   دارد. پیشنهاد: `elevenlabs` را از `_serversConfigFile` برای غیر video حذف کنیم، یا آن را مثل `mediaMcp` یک فلگ پروفایل کنیم.
5. **(متوسط) تناقض‌های پرامپت:** B6 در برابر PART F (رندر یک‌جا یا صحنه‌به‌صحنه)، Fable (`:268` در برابر `:271`)، سطر روتر
   «HTML motion graphics»، و کامنت `agent-profiles.js:11`.
6. **(متوسط) beat-sync بدون ابزار.** مدل BPM را حدس می‌زند یا از کاربر می‌پرسد. پیشنهاد: یک اسکریپت کیت (مثلاً تحلیل onset
   با ffmpeg) که `beats.json` بنویسد، به‌اضافه‌ی قاعده‌ی quality.
7. **(متوسط) forwarder بدون timeout** (`damon-media-mcp.js`). کامنت `media-tools.js:31` چیز دیگری فرض می‌کند. پیشنهاد:
   `AbortSignal.timeout(300000)`.
8. **(کم) `TOKEN_COST_PER_1K` ثابت** برای مدل‌های گران ویدیو، تخمین را بسیار پایین نشان می‌دهد.
9. **(کم) ریسک‌های قدیمی باقی‌مانده:** candidateهای ردشده پاک نمی‌شوند، `MAX_DELIVERIES=3`، کامنت مبهم `QUALITY_GATE_MAX`.
10. **(کم) دو credential جدا برای ElevenLabs** (OAuth برای MCP، کلید API برای STT) کاربر را گیج می‌کند. یک خط توضیح در
    `MediaKeysCard` کافی است.

---

*فقط همین فایل نوشته شد. اجرای تست‌ها هیچ فایل پروژه‌ای را تغییر نداد.*
