# Damonix — سند فنی و منطقی صفر تا صد

> این سند یک جمع‌بندی فنی کامل و به‌روز از کدبیس پروژه است: معماری، تمام ایجنت‌ها، مدل اجرا، امنیت فایل‌سیستم، ذخیره‌سازی، UI و نواقص شناخته‌شده. منبع هر بخش، فایل‌های واقعی کد است (نه فقط `CLAUDE.md` یا `docs/reference.md`)؛ هر جا کد با مستندات قبلی تفاوت داشت، در همان بخش و در «نکات اختلاف» در پایان اشاره شده است.

---

## ۱. پروژه چیست؟

**Damonix** یک اپلیکیشن دسکتاپ ویندوزی مبتنی بر **Electron** است که روی یک پوشه‌ی پروژه‌ی واقعی، یک تیم چندایجنتی (multi-agent) راه‌اندازی می‌کند. کاربر یک پوشه انتخاب می‌کند، پرامپت می‌فرستد (مثلاً «این باگ را رفع کن»، «README بنویس»، «SEO را بررسی کن»)، و یک **ایجنت مدیر (`aminDamon`)** تصمیم می‌گیرد کدام ایجنت متخصص باید کار را انجام دهد. هر ایجنت خودش یک پردازه (process) مستقل اجرای **Claude Code CLI** است که زنده نگه داشته می‌شود تا کانتکست خود را حفظ کند.

هدف طراحی: شبیه‌سازی یک «شرکت» کوچک از کارمندان متخصص (برنامه‌نویس، داکیومنت‌نویس، تحلیل‌گر، امنیت، SEO، بازاریابی، گیت‌هاب و…) که مدیر بین آن‌ها کار را مسیریابی می‌کند، با سقف‌های سخت‌گیرانه روی مصرف توکن، تعداد پاس‌های پشت‌سرهم، و دسترسی فایل.

---

## ۲. پشته‌ی فنی (Tech stack)

| لایه | تکنولوژی |
|---|---|
| Main process | Electron (مدیریت پنجره، IPC، زیرپردازه‌ها) |
| Renderer | React 19 + Vite 8 |
| استایل | Tailwind CSS 3 (دارک‌مود با استراتژی `class`) |
| انیمیشن | Framer Motion |
| آیکون | `lucide-react` |
| صحنه‌ی سه‌بعدی دفتر | `three` + `@react-three/fiber` + `@react-three/drei` + `@react-three/postprocessing` (`CompanyFloor.jsx`، با `React.lazy` بارگذاری می‌شود) |
| صحنه‌ی دوبعدی دفتر | DOM + SVG + CSS خام (`CompanyFloor2D.jsx`) برای سیستم‌های ضعیف‌تر |
| رندر مارک‌داون | `react-markdown` + `rehype-highlight` |
| ذخیره‌سازی | `electron-store` (نسخه‌ی ۸، برای سازگاری CommonJS) |
| شناسه‌ها | `uuid` |
| تصاویر/آیکون بیلد | `sharp`، `png-to-ico` |
| تست | `node:test` (اجرا با `npm test`) |
| بسته‌بندی | `electron-builder` (فقط ویندوز، NSIS) |

### اسکریپت‌های npm
- `npm run dev` → `concurrently` اجرای Vite dev server و Electron با `NODE_ENV=development`.
- `npm run build` → `vite build` سپس `electron-builder --win`.
- `npm run preview` → بیلد رندرر و اجرای Electron در `NODE_ENV=production` روی آن.
- `npm test` → `node --test test/` (۲۷ فایل تست).
- `npm run icons` (و به‌صورت خودکار در `prebuild`) → `scripts/build-icons.js`.

### وابستگی‌های کلیدی دیگر
`uuid` برای شناسه‌ی سشن/تسک، و `backend/scraper` (پایتون، stdlib-only) و `backend/email` (Node، MCP stdio) به‌عنوان زیرپردازه‌های جداگانه خارج از asar.

---

## ۳. معماری کلی

### ۳.۱ هر ایجنت یک پردازه‌ی جدا است

هر ایجنت یک پردازه‌ی پایدار **Claude Code CLI** است که با این شکل اجرا می‌شود:

```
claude -p --input-format stream-json --output-format stream-json --verbose
```

- `src/main/agent-manager.js` برای هر جفت `(sessionId, agentId)` یک پردازه می‌سازد و زنده نگه می‌دارد تا کانتکست حفظ شود.
- ارتباط از طریق **stdin** (هر خط یک آبجکت JSON، فرمت `stream-json`) و **stdout** (JSON خط‌به‌خط) انجام می‌شود؛ نتیجه با کانال IPC به نام `agent:event` به رندرر می‌رسد.
- ایجنت‌ها هرگز مستقیماً با هم حرف نمی‌زنند؛ هر تحویل کار (hand-off) حتماً از `aminDamon` یا از خود `AgentManager` می‌گذرد، تا بشود پاس‌ها را شمرد و گیت کرد.

### ۳.۲ فایل‌های کلیدی main process

| مسیر | نقش |
|---|---|
| `src/main/index.js` | پنجره‌ی Electron، همه‌ی هندلرهای IPC، electron-store، چرخه‌ی زمان‌بندی و پاکسازی |
| `src/main/preload.js` | پل امن `contextBridge` که به‌صورت `window.damon` در رندرر قرار می‌گیرد |
| `src/main/agent-manager.js` | مدیریت پردازه‌ها، اسلات‌های تسک، فشرده‌سازی کانتکست، انتخاب مدل/effort |
| `src/main/agent-profiles.js` | مدل، effort، ابزارها، MCP و Chrome هر ایجنت (پروفایل اجرایی) |
| `src/main/prompts.js` | پرامپت سیستمی همه‌ی ایجنت‌ها و بلوک‌های مشترک (WHY، کابینت، TOKEN_HYGIENE، NO_DOCS و…) |
| `src/main/orchestrator.js` | حلقه‌ی مسیریابی، شمارش پاس، قفل فایل، داوری اجباری، auto_doc |
| `src/main/providers/` | تشخیص/انتخاب/اجرای Claude Code در برابر Codex |
| `src/main/fs-guard.js` | دسترسی ایمن به فایل‌های پروژه (خواندن/نوشتن/لیست) |
| `src/main/file-lock.js` | قفل مسیر فایل به ازای هر تسک برای ایجنت‌های نویسنده‌ی موازی |
| `src/main/file-change.js` | استخراج بلوک‌های Write/Edit/MultiEdit/NotebookEdit و ادغام تغییرات per-task |
| `src/main/cabinet-store.js` | داده‌ی کابینت، اعتبارسنجی آیتم، اعمال پیشنهادها |
| `src/main/rules-store.js` | قوانین شرکت/پروژه (فایل‌های markdown) |
| `src/main/chats.js` | گروه‌بندی چت‌های زیر هر پروژه، شمارش تایتل، یادداشت هم‌زمانی بین چت‌ها |
| `src/main/seo-store.js` | چک‌لیست SEO هر پروژه |
| `src/main/scheduler.js` | اجرای زمان‌بندی‌شده‌ی پرامپت‌ها (once/interval/daily) |
| `src/main/auth.js` | کاربران محلی، هش scrypt، قفل‌شدن پس از تلاش ناموفق |
| `src/main/user-store.js` | جداسازی داده‌ی هر کاربر (فایل جدا برای غیر-owner) |
| `src/main/resource-monitor.js` | مانیتور CPU/Memory اپ و درخت پردازه‌های هر ایجنت |
| `src/main/token-watcher.js` | ردیابی بودجه‌ی توکن، سطح هشدار، هزینه |
| `src/main/review-diff.js` | ساخت `git diff` برای پاس دادن به reviewer (صرفه‌جویی توکن) |
| `src/main/email-connect.js` | اتصال Gmail با OAuth PKCE، بریج HTTP لوکال |
| `src/main/read-guard-hook.js` | هوک PreToolUse برای ابزار Read (جلوگیری از خواندن فایل بزرگ بدون limit) |
| `src/main/trust-store.js` | امتیاز 👍/👎 کاربر به هر ایجنت |
| `src/main/skills-manager.js` | مدیریت Skillهای Claude Code/Codex (لیست، فعال/غیرفعال، ساخت، sync) |
| `src/main/command-run.js` | ردیابی دستورهای شل اجراشده توسط ایجنت‌ها (برای پنل Commands) |
| `src/main/blog-config.js` | روشن/خاموش بودن ایجنت `blog` در هر پروژه + فرمت JSON بلاگ پروژه |
| `src/main/scraper.js` | پل Node به سرویس اسکرپر پایتون |
| `src/shared/constants.js` | `AGENTS`، `LOOP`، محدودیت‌های تسک هم‌زمان، نام کانال‌های IPC، کاتالوگ مدل/effort |
| `src/shared/blog-schema.js` | اسکیمای JSON مقالات بلاگ (v1) |

### ۳.۳ سطوح محدودیت هم‌زمانی

از `src/shared/constants.js`:
- **هر چت:** حداکثر `MAX_CONCURRENT_TASKS = 2` تسک هم‌زمان.
- **کل برنامه:** حداکثر `MAX_TOTAL_TASKS = 4` تسک.
- پرامپت سوم در یک چت با کد خطای `TASK_LIMIT` رد می‌شود و UI آن را در صف نگه می‌دارد تا جایی خالی شود.
- هر تسک یک `taskId` (uuid) دارد؛ تسک اول از اسلات پیش‌فرض چت استفاده می‌کند (پردازه‌ها بین تسک‌ها باقی می‌مانند)، تسک‌های اضافی اسلات مستقل خود را می‌گیرند (پردازه‌های جدا، حتی برای همان نام ایجنت).

---

## ۴. مدل Session / Chat

- یک **پروژه (projectPath)** می‌تواند چند **چت** مستقل داشته باشد. هر چت دقیقاً یک **Session** است: id، پردازه‌های ایجنت، کانتکست، تاریخچه و بودجه‌ی توکن خودش را دارد. چت‌های یک پروژه فقط `projectPath` را مشترک دارند، یعنی کابینت و فایل‌های پروژه بین چت‌ها مشترک هستند.
- `sessions:create(projectPath)` برای پوشه‌ای که قبلاً دیده شده، همان چت اول را برمی‌گرداند؛ `sessions:create(projectPath, { newChat: true, title? })` یک چت جدید می‌سازد (پیش‌فرض عنوان: «Chat N»، `src/main/chats.js`).
- حذف چت در حال اجرا رد می‌شود. تغییر عنوان با `sessions:rename`.
- **قفل بین چت‌ها:** قفل فایل یک `scope` (پوشه‌ی پروژه) دارد، پس دسته‌های موازی دو چت مختلف از همان پروژه هم با هم تعارض پیدا می‌کنند. هر `aminDamon` یک یادداشت می‌بیند که چه چت‌های دیگری از همان پروژه الان در حال اجرای چه تسکی هستند (`chats.siblingNote`).
- **ذخیره‌سازی:** `sessions[]`، `activeSessionId` و `settings` با `electron-store` نگه داشته می‌شوند.
- **انتخاب مدل و effort هر ایجنت، به ازای هر چت (در حافظه، نه persistent):** `MODEL_CATALOG` در `constants.js` فهرست مدل‌های Claude Code (Haiku 4.5/5.5، Sonnet 4.5/5/5.5، Opus 4.1/5/5.5، Fable 5.2) و Codex (gpt-5-codex، gpt-5، gpt-5-mini، o4-mini) را دارد. انتخاب به ازای `sessionId::agent` در `agent-manager.js` ذخیره می‌شود و با بسته شدن اپ از بین می‌رود.
  - **خودکار توسط aminDamon:** دیگر دیالوگ کاربر برای انتخاب مدل وجود ندارد؛ خود `aminDamon` در هر تصمیم `route` یک جفت `model`/`effort` ارزان‌ترین‌ممکن (`AUTO_PICK`) انتخاب می‌کند: کار ساده = Haiku 5.5 + low. هرگز Opus/Fable یا effort بالاتر از high را خودکار انتخاب نمی‌کند.
  - تغییر مدل در حین اجرا باعث می‌شود پردازه‌ی فعلی (پس از نوشتن خلاصه‌ی کانتکست یا بی‌درنگ اگر هنوز پیامی نگرفته) با پردازه‌ی تازه جایگزین شود.
- **ارائه‌دهنده (Provider):** `src/main/providers/` تشخیص و انتخاب Claude Code در برابر Codex را مدیریت می‌کند (`detectAll`, `resolveActive`, `buildState`, `login`). اجرا از طریق `claude-runtime.js` و `codex-runtime.js`. Codex بدون گزارش هزینه و بدون diff فایل است؛ ایجنت‌های `analyze` و `testing` روی Codex پشتیبانی نمی‌شوند. تغییر provider روی ایجنت‌های در حال اجرا اثر نمی‌کند — باید Clear context زده شود.
- **کاربران محلی (`auth.js`, `user-store.js`):** دو کاربر از پیش تعریف‌شده (`aminDamon`, `emad`؛ بدون پسورد پیش‌فرض، باید در اولین ورود ست شود) به‌علاوه‌ی هر کسی که ثبت‌نام کند. پسوردها با scrypt هش می‌شوند (حداقل ۸ کاراکتر). پنج تلاش ناموفم قفل ۵ دقیقه‌ای می‌سازد که با هر قفل بعدی دو برابر می‌شود (سقف ۲۴ ساعت). داده‌ی کاربر `aminDamon` همان store ریشه است؛ بقیه‌ی کاربران فایل جدا در `%APPDATA%\damonix\users\u-<username>.json` (or the legacy `damon-agent` folder when it already holds data; see `src/main/userdata-compat.js`) دارند.

---

## ۵. تیم ایجنت‌ها

جدول کامل پروفایل‌ها از `src/main/agent-profiles.js` و `src/shared/constants.js` (نه از حدس). «پیش‌فرض» یعنی فیلد در پروفایل تعریف نشده و `DEFAULT_PROFILE` اعمال می‌شود (`model: null`, `effort: null`, `tools: null` یعنی مجموعه‌ی پیش‌فرض CLI، `mcp: 'all'`, بدون Chrome، `project: true`).

| ایجنت | مدل | effort | ابزارها | MCP | Chrome | CLAUDE.md پروژه |
|---|---|---|---|---|---|---|
| `aminDamon` | claude-sonnet-5 | low | `[]` (هیچ ابزاری؛ پاسخ فقط متنی) | none | خیر | خیر |
| `asking` | claude-haiku-5-5 | پیش‌فرض | Read, Grep, Glob, WebSearch, WebFetch | none | خیر | خیر |
| `flow` | claude-sonnet-5-5 | medium | Read, Grep, Glob | none | خیر | بله |
| `coding` | claude-sonnet-5-5 | medium | Read, Grep, Glob, Write, Edit, MultiEdit, NotebookEdit, Bash, PowerShell, WebSearch, WebFetch | servers | خیر | بله |
| `docs` | claude-haiku-5-5 | پیش‌فرض | Read, Grep, Glob, Write, Edit, WebSearch, WebFetch | none | خیر | خیر |
| `analyze` | claude-sonnet-5 | پیش‌فرض | Read, Grep, Glob, Bash, WebSearch, WebFetch | servers | **on-demand** | خیر |
| `testing` | claude-sonnet-5 | low | Read, Grep, Glob, Write, Edit, MultiEdit, NotebookEdit, Bash, PowerShell, WebSearch, WebFetch | none | **بله** | بله |
| `security` | claude-sonnet-5 | medium | همان لیست `testing` | none | خیر | بله |
| `idea` | claude-sonnet-5 | medium | Read, Grep, Glob, WebSearch, WebFetch | none | خیر | خیر |
| `reviewer` | claude-sonnet-5 | medium | Read, Grep, Glob | none | خیر | بله |
| `github` | claude-sonnet-5 | medium | Bash, PowerShell, Edit | none | خیر | بله |
| `seo` | claude-sonnet-5 | پیش‌فرض | Read, Grep, Glob, Bash, Edit, Write, MultiEdit, WebSearch, WebFetch | servers | خیر | خیر |
| `marketing` | claude-sonnet-5 | پیش‌فرض | Read, Grep, Glob, Edit, Write, MultiEdit, WebSearch, WebFetch (**بدون Bash**) | servers + `damon_email` | خیر (با `DAMON_CHROME_MARKETING=1` بله) | خیر |
| `blog` | claude-sonnet-5 | پیش‌فرض | Read, Grep, Glob, WebSearch, WebFetch, Write, Bash (فقط برای اسکریپت اسکرپر) | none | خیر | خیر |

> نکته‌ی اختلاف با اسناد قبلی: `github` واقعاً ابزار محدود `Bash + Edit` دارد (نه «همه‌ی ابزار پیش‌فرض CLI» که در `docs/project-and-agents.md` آمده بود)؛ کد مرجع است. همچنین `coding` و `testing` و `security` در کد یک allowlist صریح دارند (نه `tools: null`)، دقیقاً برای جلوگیری از spawn پنهان `Agent` (زیرایجنت) — طبق کامنت کد، یک‌بار یک fix ساده‌ی CSS باعث ۳ زیرایجنت و ۵۸ تماس API و ۲.۷ میلیون توکن cache-read خارج از شمارش شد.

**بازنویسی با متغیر محیطی:** `DAMON_MODEL_<AGENT>`, `DAMON_EFFORT_<AGENT>`, `DAMON_MCP_<AGENT>` (`all|servers|none`)، `DAMON_CHROME_<AGENT>` (`1|0`).

**چرا این‌قدر محدود؟** هر نوبت (حتی پاسخ یک‌کلمه‌ای) هزینه‌ی ثابت توکن کانتکست دارد: همه‌ی ابزار + Chrome ≈ ۳۰ هزار توکن، فقط Chrome ≈ ۱۲ هزار، skills list ≈ ۸ هزار، اسکیمای ابزار محدودشده ≈ ۷.۶ هزار. بنابراین هر فیلد پروفایل وجود دارد تا پرداخت برای چیزی که ایجنت استفاده نمی‌کند حذف شود.

### ۵.۱ `aminDamon` — مدیر مسیریابی

بدون ابزار، بدون MCP، بدون CLAUDE.md پروژه، با `promptAsSystem: true` (پرامپت سیستمی کوتاه از طریق `--system-prompt-file` به‌جای پیام اول کاربر، تا کش شود و هزینه‌ی هر پردازه‌ی تازه کمتر شود). فقط JSON برمی‌گرداند: `{ "decision": "route"|"route_parallel"|"answer", ... }`. مسیرهای ممکن (`TARGET_AGENTS`): `asking, flow, coding, docs, analyze, testing, security, seo, marketing, blog, idea, reviewer, github`.

- `route_parallel` حداکثر ۳ کار مستقل، فقط روی ایجنت‌های فقط‌خواندنی (`flow`, `analyze`, `idea`, `asking`, `security`, `reviewer`). ایجنت‌های نویسنده (`WRITER_AGENTS = coding, testing, docs, seo, marketing, blog, github`) هرگز به‌صورت موازی روت نمی‌شوند.
- می‌تواند یک `WHY_QUESTION` برگرداند (حداکثر ۴ سؤال)، یا مستقیم پیشنهاد `cabinet`/`rules` بدهد بدون مسیریابی.
- اگر فایلی تغییر کرده باشد، باید قبل از پاسخ نهایی `docs` را با `auto_doc: true` صدا بزند.

### ۵.۲ `asking` — پاسخ سریع
پاسخ مستقیم به سؤال/تعریف/how-to، بدون تغییر فایل. اگر پاسخ نیاز به تغییر کد دارد، خط اول خروجی را `REROUTE: coding` می‌کند.

### ۵.۳ `flow` — برنامه‌ریزی
فقط وقتی کاربر صریحاً طرح می‌خواهد یا درخواست واقعاً مبهم است (هزینه‌ی بالا: پردازه‌ی جدا که دوباره همان فایل‌ها را می‌خواند؛ اندازه‌گیری‌شده حدود ۲۸ هزار cacheWrite و ۸۶ هزار cacheRead در یک تسک).

### ۵.۴ `coding` — توسعه‌دهنده
تنها ایجنت اصلی پیاده‌سازی (در کنار `testing`, `seo`, `github`, `docs`). پس از تغییر، خروجی باید یک بلوک `CHANGES:` بدهد (فایل + چه/چرا). طبق `NO_DOCS_RULES` نباید `*.md`/`docs/**`/CHANGELOG/`CLAUDE.md` بنویسد.

### ۵.۵ `docs` — تنها مستندساز
روی haiku، کانتکست کوچک. دو حالت: `auto_doc: true` (خودکار پس از `coding`/`testing`/`seo`، با `CHANGES:` به عنوان ورودی؛ فقط یک ورودی CHANGELOG و فقط سند مرتبط را به‌روز می‌کند) یا درخواست مستقیم کاربر (تحلیل عمیق و تولید سند جدید).

### ۵.۶ `analyze` — تحلیل‌گر فنی
کد نمی‌نویسد، فقط گزارش می‌دهد (Summary/Findings/Risks/Recommendations). Chrome به‌صورت `'on-demand'` است: تا وقتی `aminDamon` با `"browser": true` روت نکند یا متن تسک مرورگر بخواهد، خاموش می‌ماند، سپس تا پایان چت روشن می‌ماند (`AgentManager.setBrowserChoice`).

### ۵.۷ `testing` — QA
نوشتن تست واقعی (unit/integration/e2e)؛ فریم‌ورک موجود پروژه را تشخیص می‌دهد. Chrome همیشه روشن (برای e2e). مثل `coding`، `CHANGES:` می‌دهد و مستندات نمی‌نویسد.

### ۵.۸ `security` — امنیت
بررسی سخت‌گیرانه (OWASP Top10، auth/authz، injection، secrets، CVEهای وابستگی) با سطح CRITICAL/HIGH/MEDIUM/LOW. بدون MCP پیش‌فرض (`DAMON_MCP_SECURITY=servers` برای ممیزی سرور). می‌تواند فایل بنویسد.

### ۵.۹ `idea` — نوآوری
کد نمی‌نویسد؛ فقط یک JSON (۳ تا ۶ ایده با `complexity`, `estimatedSteps`, `recommendation`) برمی‌گرداند که در UI به‌صورت کارت نمایش داده می‌شود.

### ۵.۱۰ `reviewer` — داور کد
فقط‌خواندنی (Read/Grep/Glob، بدون MCP، بدون Chrome). ورودی: فهرست `CHANGES:` از `coding` به‌همراه `git diff HEAD` همان فایل‌ها (`review-diff.js`، سقف ۳۰هزار کاراکتر، صرفه‌جویی توکن چون دیگر نیازی به حدس‌زدن تغییرات نیست). خروجی ثابت: `VERDICT: APPROVE` یا `VERDICT: CHANGES_REQUESTED` (اگر حداقل یک BLOCKER/MAJOR باشد).

### ۵.۱۱ `github` — گیت و گیت‌هاب
فقط کاری را انجام می‌دهد که دقیقاً خواسته شده (نه بیشتر). قواعد ایمنی سخت: بدون اجازه‌ی صریح کاربر هرگز force-push، `reset --hard`، `clean -fd`، حذف branch/tag، بازنویسی تاریخچه‌ی push‌شده، یا `--no-verify` اجرا نمی‌کند. ابزار فقط `Bash, PowerShell, Edit`؛ بدون MCP؛ مستندات نمی‌نویسد (auto_doc بعد از آن اجرا نمی‌شود مگر برای گزارش حل تعارض).

### ۵.۱۲ `seo` — متخصص SEO
SEO کلاسیک + AEO (پاسخ به موتور جستجو) + GEO (دیده‌شدن در خروجی هوش مصنوعی). چک‌لیست بسیار مفصل در `SEO_CHECKLIST_CATEGORIES` (`constants.js`) شامل دسته‌های Technical، On-Page، Performance/CWV، Mobile/A11y، Content Quality، Structured Data، E-E-A-T، Off-Page، Local، International، AEO و GEO. خروجی به‌صورت خط `SEO_RESULT: {...}` که `seo-store.js` آن را parse و ذخیره می‌کند. برای کارهای مرورگر واقعی به `analyze` سپرده می‌شود.

### ۵.۱۳ `marketing` — بازاریابی
کپی‌رایتینگ، شبکه‌های اجتماعی، کمپین ایمیل، تحلیل رقبا، گزارش KPI. بدون `Bash` (دلیل امنیتی صریح در کامنت کد: متغیر محیطی `DAMON_EMAIL_TOKEN` در env پردازه است و با Bash می‌شد آن را leak کرد). ایمیل فقط از طریق MCP سرور `damon_email`. بدون CLAUDE.md پروژه. Chrome خاموش پیش‌فرض (`DAMON_CHROME_MARKETING=1` روشنش می‌کند). **نکته‌ی هم‌زمانی:** `marketing` در `CHROME_AGENTS` (`analyze, testing, seo`) نیست؛ آن لیست قاعده‌ی «هرگز هم‌زمان اجرا نشو» دارد، پس وقتی Chrome برای marketing فعال شود می‌تواند هم‌زمان با یکی از آن‌ها اجرا شود.

### ۵.۱۴ `blog` — نویسنده‌ی بلاگ
فقط با فعال‌سازی per-project (`blog-config.js`؛ پروژه‌های قدیمی پیش‌فرض غیرفعال). سه حالت: `suggest` (ایده‌های مقاله)، `write` (نوشتن کامل مقاله طبق `src/shared/blog-schema.js`)، `format` (استخراج فرمت JSON سایت پروژه). خروجی نهایی `write`: یک خط `BLOG_ARTICLE: {json}`. از `backend/scraper/damon_scrape.py` (سرویس پایتون stdlib-only، IP-pinned در برابر DNS rebinding) برای واکشی صفحات استفاده می‌کند. **گپ باز:** چیزی هنوز `BLOG_ARTICLE` را parse یا با `validateBlogOutput` اعتبارسنجی نمی‌کند.

---

## ۶. روند یک تسک (Orchestrator)

```
کاربر پرامپت می‌فرستد
   │
   ▼
aminDamon (JSON) ── answer ─────────────────► پاسخ نهایی
   │                ── WHY_QUESTION ─► پنجره‌ی پرسش ─► جواب به aminDamon
   │ route / route_parallel
   ▼
ایجنت(های) مقصد (هرکدام پردازه‌ی خودش)
   │
   ├─ ایجنت نویسنده فایل را تغییر می‌دهد (قفل فایل per-task فعال)
   │
   ├─ اگر CHANGES: غیرخالی باشد ──► reviewer (یک‌بار، خارج از شمارش پاس)
   │                                   └─ VERDICT به aminDamon
   ▼
aminDamon دوباره تصمیم می‌گیرد:
   • CHANGES_REQUESTED ──► coding (یک پاس عادی)
   • APPROVE/بدون review ──► auto_doc: docs (یک‌بار، خارج از شمارش)
   • پاسخ نهایی
```

### قوانین حلقه (`LOOP` در `constants.js`: `FREE_PASSES: 1`, `EXTRA_PASSES_AFTER_CONFIRM: 2`)
1. `aminDamon` یک بار **آزادانه** می‌تواند کار را به ایجنتی بدهد.
2. پاس دوم نیاز به **تأیید کاربر** دارد (`agent:pass-confirm-request`).
3. پس از تأیید، حداکثر ۲ پاس اضافه.
4. بعد از آن حلقه متوقف می‌شود و کنترل به کاربر برمی‌گردد.
5. شمارنده‌ها با هر پرامپت جدید (تسک جدید) صفر می‌شوند؛ تسک در حال اجرا ریست نمی‌شود.
- **استثنا:** `reviewer` اجباری و `auto_doc` از شمارش پاس و تأیید کاربر معاف‌اند.

### مالکیت مستندات (NO_DOCS_RULES)
فقط `docs` می‌تواند `*.md`، `docs/**`، CHANGELOG، ADR یا `CLAUDE.md` بنویسد. `coding`, `testing`, `security`, `seo` فقط می‌خوانند و در پایان یک `CHANGES:` می‌دهند. `github` حتی auto_doc را هم trigger نمی‌کند (کامیت/پوش مستندسازی‌شدنی نیست).

### قفل فایل و موازی‌سازی
قفل به ازای `sessionId::taskId` است (یا `sessionId::scope` بین چت‌های یک پروژه). دو تسک هم‌زمان نمی‌توانند یک فایل را بنویسند. `route_parallel` فقط روی ایجنت‌های فقط‌خواندنی مجاز است.

### فشرده‌سازی کانتکست (Compress context)
دکمه‌ی سایدبار؛ هر ایجنت یک خلاصه‌ی ساختاریافته (Goal/State/Decisions/Files/Open issues) می‌نویسد، سپس پردازه‌اش با خلاصه در پیام اول جایگزین می‌شود. ایجنت‌های کوچک (کمتر از حدود ۴ هزار توکن / ۱۶۰۰۰ کاراکتر) رد می‌شوند. **خودکار:** بعد از هر نوبت موفق، اگر کانتکست یک ایجنت از آستانه عبور کند (پیش‌فرض ۱۲۰۰۰۰ توکن، حداقل ۲۰۰۰۰، با `DAMON_AUTO_COMPRESS_TOKENS` قابل override) فشرده‌سازی خودکار اجرا می‌شود. نه پاس شمرده می‌شود، نه تأیید کاربر می‌خواهد.

---

## ۷. امنیت فایل‌سیستم پروژه (`fs-guard.js`)

همه‌ی مسیرهای فایل که از رندرر می‌آیند از این ماژول رد می‌شوند — تنها کد مجاز برای تبدیل مسیر رندرر به دیسک.

- **`resolveInProject`:** ریشه‌ی پروژه باید دایرکتوری موجود و مطلق باشد و با `realpath` حل شود؛ با `isKnownRoot` باید یک پوشه‌ی سشن ثبت‌شده باشد (مقایسه روی ویندوز case-insensitive). مسیر نسبی حداکثر ۱۰۲۴ کاراکتر، بدون NUL؛ مسیر مطلق/حرف درایو رد می‌شود. فقط `..` واقعی به‌عنوان traversal شمرده می‌شود (نام‌هایی که فقط با `..` شروع می‌شوند مجازند).
- **ویندوز:** هر segment حاوی `:` (ADS مثل `a.txt:stream`) یا نام رزرو‌شده‌ی دستگاه (`CON`, `PRN`, `AUX`, `NUL`, `COM0-9`, `LPT0-9`، با یا بدون پسوند) رد می‌شود.
- **محدودیت symlink/junction:** مکان واقعی (`realpath`) باید داخل ریشه بماند؛ مسیر برگشتی `abs` همان مکان واقعی است.
- **Deny-list:** `.git`, `.ssh`, `.aws`, `.gnupg` و الگوهای نام مثل `.env*`, `.npmrc`, `.pypirc`, `.netrc`, `id_rsa`/`id_dsa`/`id_ecdsa`/`id_ed25519` (+`.pub`), `*.pem/*.key/*.p12/*.pfx/*.keystore/*.jks`, `credentials(.json)`, `secret(s).json|yaml|yml|toml`. نام‌ها قبل از تطبیق نرمال می‌شوند (نقطه/فاصله‌ی انتهایی حذف، چون ویندوز نادیده می‌گیرد).
- **محدودیت‌ها:** خواندن متنی حداکثر ۵۱۲ کیلوبایت (`truncated: true`)، لیست حداکثر ۵۰۰ مورد، تشخیص باینری با یافتن بایت NUL در ۸ کیلوبایت اول. `listFiles` (برای picker «@») حداکثر ۵۰۰۰ فایل، عمق ۱۲، و پوشه‌های `node_modules`, `dist`, `build`, `out`, `coverage`, `.next`, `.nuxt`, `.cache`, `.turbo`, `.venv`, `__pycache__`, `.idea`, `.vscode` را رد نمی‌شود.
- **خواندن باینری (`readBinary`):** فقط پسوندهای `pdf, png, jpg, jpeg, gif, webp, svg` (`BINARY_MIME`)، هیچ‌وقت truncate نمی‌شود، سقف ۲۰ مگابایت، خروجی base64.
- **نوشتن (`fs:mutate`):** `createFolder/createFile/renameEntry/moveEntry/deleteEntry/writeFile` — هیچ‌وقت overwrite خاموش نمی‌کند (create/rename/move با وجود هدف خطا می‌دهند)؛ `writeFile` فقط فایل موجود را بازمی‌نویسد، با چک mtime مورد انتظار (در غیر این صورت `CONFLICT`)، به‌صورت اتمیک (فایل موقت + rename)، و BOM/line-ending اصلی را حفظ می‌کند. حذف به سطل بازیافت سیستم می‌رود (`shell.trashItem`)، هرگز unlink دائمی نیست.
- نام‌های جدید با `assertValidName` بررسی می‌شوند (بدون جداکننده مسیر، بدون کاراکتر ممنوع، بدون پایان با نقطه/فاصله، بدون نام رزروشده‌ی ویندوز، بدون deny-list).

---

## ۸. کابینت (Cabinet)

بایگانی/تخته‌یادآوری هر پروژه که **کاربر مالک آن است**؛ ایجنت‌ها فقط پیشنهاد می‌دهند، هرگز مستقیم نمی‌نویسند.

- **ذخیره:** `electron-store` زیر کلید `cabinet` به‌صورت `{ [projectPath]: Doc[] }`.
- **Doc:** `{ id, kind: 'checklist'|'qa'|'note'|'article', title, body, items, createdBy, createdAt, updatedAt }`. `qa` فقط کاربر می‌بیند/می‌سازد (ایجنت‌ها اصلاً آن را نمی‌بینند). نوع قدیمی `reminder` حذف شده و به‌صورت `checklist` خوانده می‌شود.
- **Item:** `{ id, text(≤500), done, doneAt, dueAt, description(≤2000), priority: low|normal|high, tags(≤10، هرکدام≤30 کاراکتر), assign }`.
- **پیشنهادها:** خطوط `CABINET_PROPOSE:` در پایان پاسخ ایجنت. عملیات `add`/`update` (`completeItems`, `removeItems`, `appendBody`)/`delete`. بدنه‌ی غیر-article هنگام اعمال به ۲۰۰۰۰ کاراکتر محدود می‌شود؛ مقاله‌ها تا ۲۰۰ کیلوبایت.
- **تأیید:** `cabinet:proposals` → `CabinetProposalModal` → فقط موارد تأییدشده با `apply` نوشته می‌شوند.
- **تحویل به ایجنت (Delegate):** از `CabinetPanel` می‌توان یک آیتم باز را مستقیماً به یک ایجنت یا به تصمیم `aminDamon` واگذار کرد.
- **پیوست (Attachments، idea_3):** حداکثر ۲۰ به ازای هر note، مسیر نسبی پروژه، بدون تکرار case-insensitive. ایجنت‌ها نمی‌توانند پیوست اضافه کنند.
- **ترتیب تخته‌ی یادآوری:** عقب‌افتاده‌ها اول، سپس اولویت (high→low)، سپس نزدیک‌ترین سررسید، سپس تازه‌به‌روزشده‌ترین سند.

---

## ۱۰. ایمیل Gmail (برای `marketing`)

`src/main/email-connect.js` اتصال Gmail با **OAuth 2.0 PKCE** و ریدایرکت loopback (`127.0.0.1`) پیاده‌سازی می‌کند.
- **بدون پسورد خام ذخیره‌شده؛** توکن‌ها با `safeStorage` الکترون (DPAPI در ویندوز) رمزنگاری می‌شوند.
- **Scopeها:** فقط `gmail.readonly` + `gmail.compose`.
- **بریج محلی:** یک سرور HTTP روی `127.0.0.1` با پورت تصادفی و بیرر توکن یک‌باره، فقط در env خود پردازه‌ی `marketing` قرار می‌گیرد (`DAMON_EMAIL_URL`, `DAMON_EMAIL_TOKEN`). بررسی دقیق هدر `Host` برای جلوگیری از DNS rebinding.
- **تأیید کاربر:** `email_draft` و `email_send` هر دو پیش از اجرا دیالوگ تأیید بومی نشان می‌دهند (`confirm` callback).
- **اعتبارسنجی پیام:** حداکثر ۲۰ گیرنده، آدرس‌ها regex-validated، موضوع ≤۳۰۰ کاراکتر، بدنه‌ی ارسال ≤۵۰۰۰۰ کاراکتر، بدنه‌ی خوانده‌شده ≤۸۰۰۰ کاراکتر.
- **MCP server:** `backend/email/damon-email-mcp.js` (stdio، نام `damon_email`) با ابزارهای `email_status/list/read/draft/send`. **گپ باز:** فیلتر `extraResources` در `electron-builder.yml` فعلاً فقط `**/*.py` و `**/*.json` را کپی می‌کند، پس این فایل `.js` هنوز در بیلد نهایی bundle نمی‌شود.

---

## ۱۱. احراز هویت، مانیتورینگ و بودجه‌ی توکن

### کاربران محلی
شرح کامل در بخش ۴. توابع scrypt (`hashPassword`/`verifyPassword`) و منطق قفل تدریجی در `auth.js`؛ جداسازی فایل داده‌ی هر کاربر در `user-store.js` (کلید `auth` همیشه مشترک در روت؛ بقیه‌ی کلیدها per-user).

### مانیتور منابع (`resource-monitor.js`)
- فقط وقتی حداقل یک رندرر subscribe کرده باشد، نمونه‌برداری (هر ۲ ثانیه) اجرا می‌شود.
- CPU/Memory اپ از `app.getAppMetrics()`؛ درخت پردازه‌ی هر ایجنت با یک کوئری واحد کل جدول پردازه‌ها (پاورشل `Win32_Process` در ویندوز، `ps` در POSIX) سپس فیلتر فرزندان.
- بافر حلقوی ۹۰ نمونه‌ای؛ توکن هر سشن هم همراه نمونه‌ها می‌آید.
- IPC: `resource:subscribe/unsubscribe/sample/history`. UI: `ResourcePanel.jsx` (کارت CPU/Memory با sparkline، جدول per-chat، بخش توکن per-agent، RTL فارسی).

### بودجه‌ی توکن (`token-watcher.js`)
- بودجه‌ی پیش‌فرض `TOKEN_BUDGET_DEFAULT = 100000`. سطوح هشدار نسبت به بودجه: CAUTION ۵۰٪، WARNING ۷۵٪، CRITICAL ۹۰٪.
- `recordRealUsage` مصرف واقعی هر نوبت CLI (input/output/cacheWrite/cacheRead/هزینه‌ی دلاری تراکمی) را ثبت می‌کند؛ چون `total_cost_usd` از CLI تراکمی کل عمر پردازه است، فقط **افزایش** نسبت به آخرین مقدار همان (session, agent) ثبت می‌شود.
- **سطح هشدار بر مبنای کانتکست فعلی فول‌ترین ایجنت چت است، نه مصرف تراکمی**؛ `totalTokens` در عوض تراکمی می‌ماند (برای جدول مصرف).
- یک مکانیزم `repairCumulativeCosts` یک‌باره روی داده‌ی قدیمی (قبل از این که هزینه per-agent track شود) اصلاح تدریجی انجام می‌دهد.

### داوری اجباری و `review-diff.js`
بعد از هر `coding` با `CHANGES:` غیرخالی، `orchestrator.js` یک‌بار (خارج از شمارش پاس) `reviewer` را با کانتکست تازه صدا می‌زند؛ پیام شامل `git diff HEAD` فایل‌های تغییریافته است (سقف ۳۰ هزار کاراکتر، تایم‌اوت ۱۰ ثانیه، حداکثر ۲۰ فایل). اگر git نباشد یا repo نباشد، به‌صورت best-effort خالی برمی‌گردد و مرور مثل قبل (بدون diff) کار می‌کند.

---

## ۱۲. سایر زیرسیستم‌ها

- **`trust-store.js`:** امتیاز 👍/👎 کاربر به هر ایجنت (`agentTrust = { [agentId]: { up, down } }`).
- **`skills-manager.js`:** لیست/فعال‌سازی/ساخت/sync اسکیل‌های Claude Code (`<root>/.claude/skills/<name>/SKILL.md`) و Codex (`<root>/.agents/skills/<name>/SKILL.md`)؛ فقط کاربر، `coding` و `aminDamon` مجاز به مدیریت اسکیل‌های مشترک (user/project)؛ بقیه‌ی ایجنت‌ها فقط اسکیل خصوصی خودشان را می‌سازند.
- **`command-run.js`:** هر دستور شل اجراشده توسط ایجنت را ردیابی می‌کند (شروع/پایان/خروجی کلیپ‌شده تا ۴۰۰۰ کاراکتر، حداکثر ۲۰۰ دستور per task)، برای `CommandsPanel` در سایدبار.
- **`rules-store.js`:** قوانین markdown دو scope (`global`, `projects[path]`)؛ فقط کاربر و `aminDamon` (با تأیید) می‌نویسند؛ هر ایجنت دیگر فقط متن قانونِ پیوست‌شده به پرامپت را می‌بیند، نه store را.
- **`seo-store.js`:** چک‌لیست SEO per-project ذخیره‌شده زیر کلید `seo`؛ آیتم‌ها از `SEO_CHECKLIST_CATEGORIES` با وضعیت (`pending/done/warning/error/manual`) ادغام می‌شوند؛ آیتم سفارشی هم پشتیبانی می‌شود.
- **`scheduler.js`:** پرامپت‌های زمان‌بندی‌شده (`once`, `interval` ۱–۴۳۲۰۰ دقیقه، `daily HH:MM`)، بررسی هر ۱۵ ثانیه، حداکثر ۵۰ زمان‌بندی در اپ، ۲ اجرای هم‌زمان per chat و ۴ کل اپ.
- **`blog-config.js`:** فعال/غیرفعال بودن `blog` per-project و فرمت JSON بلاگ پروژه (حداکثر ۸۰۰۰ کاراکتر) که با right-click روی میز blog ویرایش می‌شود.
- **`scraper.js` / `backend/scraper/damon_scrape.py`:** سرویس پایتون stdlib-only که صفحه را واکشی و متن مقاله را استخراج می‌کند؛ اتصالات IP-pinned (در برابر DNS rebinding)، احترام به robots.txt، سقف ۲ مگابایت/۱۵ ثانیه.
- **`read-guard-hook.js`:** هوک PreToolUse برای ابزار Read؛ خواندن کامل فایل متنی بزرگ‌تر از ۶۴ کیلوبایت (بدون `limit`) را با خطای exit-code ۲ مسدود می‌کند و از ایجنت می‌خواهد اول Grep کند، سپس با offset/limit بخواند (fail-open در هر خطای غیرمنتظره).
- **پشتیبان‌گیری محلی (`scripts/backup-local-data.js`):** ساخت/تأیید/بازگردانی آرشیو ZIP از کل داده‌ی محلی (`config.json`, `users/*.json`, `attachments/**`, `agent-skills/**`)؛ محافظت در برابر zip-slip با `safeEntryDest()`.

---

## ۱۳. ساختار UI در renderer

### اجزای اصلی صحنه
- `CompanyFloor.jsx` (سه‌بعدی، three.js، lazy-loaded) و `CompanyFloor2D.jsx` (دوبعدی DOM/SVG، سوئیچ با localStorage کلید `damon.floorMode`) — صحنه‌ی دفتر با میز هر ایجنت (`AgentDesk.jsx`, `AgentAvatar.jsx`).
- `CabinetStation.jsx` — کابینت سه‌بعدی + تخته‌ی یادآوری.
- `TeamControls.jsx` — کنترل مکث/ادامه/لغو هر ایجنت فعال.
- `TaskStatusBar.jsx` — یک ردیف به ازای هر تسک در حال اجرای چت فعال؛ برای `blog`، آخرین ۸ گام کار (جستجو/مطالعه/نگارش) با آیکن.

### پنل‌های کناری/مودال‌ها
`ChatSidebar.jsx`, `SessionSidebar.jsx`, `FileManager.jsx` + `FileViewer.jsx` (مرورگر فایل)، `ClaudeMdEditor.jsx`، `SeoPanel.jsx`، `CabinetPanel.jsx` + `CabinetProposalModal.jsx`، `RulesPanel.jsx` + `RulesProposalModal.jsx`، `WhyPanel.jsx` + `WhyIndicator.jsx`، `ConfirmationModal.jsx`، `IdeaPanel.jsx`، `SchedulePanel.jsx`، `CommandsPanel.jsx`، `ChangedFilesPanel.jsx`، `SkillsPanel.jsx`، `ResourcePanel.jsx`، `ProviderPanel.jsx` + `ContextMeter.jsx`، `TokenWarning.jsx`، `BlogConfigPanel.jsx` + `BlogFormatModal.jsx`، `EmailConnectModal.jsx`، `LoginScreen.jsx`، `SettingsPanel.jsx`، `SessionModal.jsx`، `Notice.jsx`، `AgentBadge.jsx`، `DataFlowLine.jsx`، `ShiShiCharacter.jsx`.

Files، CLAUDE.md، SEO، Cabinet، Rules و Test به‌صورت متقابلاً انحصاری باز می‌شوند (باز کردن یکی بقیه را می‌بندد؛ کلید‌شده با `session.id`).

---

## ۱۴. تست‌ها

۲۷ فایل تست در `test/*.test.js`، اجرا با `node --test test/`:
`fs-guard`, `fs-guard-write`, `file-lock`, `file-change`, `agent-manager`, `agent-profiles`, `orchestrator`, `prompts`, `cabinet-store`, `scheduler`, `chats`, `rules-store`, `rules-selective`, `command-run`, `skills-manager`, `auth`, `user-store`, `providers`, `provider-runtime`, `blog-schema`, `blog-config`, `resource-monitor`, `scraper`, `email-connect`, `backup-local-data`, `review-diff`, `token-watcher`.

---

## ۱۵. نواقص و گپ‌های شناخته‌شده

- **بلاگ:** `BLOG_ARTICLE` هنوز توسط هیچ کدی parse یا با `validateBlogOutput` اعتبارسنجی نمی‌شود.
- **داوری:** هیچ UI اختصاصی برای نمایش نتیجه‌ی reviewer وجود ندارد (نتیجه فقط در جریان پاسخ `aminDamon`). ترکیب با ideaها پیاده نشده.
- **پیشنهاد/ریست تست:** تشخیص فقط مبتنی بر مسیر فایل (بدون گراف وابستگی)، تغییرنام/حذف فایل ردیابی نمی‌شود، ریست کل تیک‌های فلو را پاک می‌کند نه فقط سناریوهای مرتبط.
- **بخش تست UI:** بدون demo stub مرورگر، بدون تست خودکار UI، بدون دکمه در سایدبار (فقط از صحنه‌ی دفتر)، یادداشت تیک در UI ویرایش‌پذیر نیست.
- **MCP ایمیل:** `backend/email/damon-email-mcp.js` هنوز توسط فیلتر `extraResources` در `electron-builder.yml` bundle نمی‌شود (فقط `.py`/`.json` مجازند).

---

## ۱۶. ساختار پوشه‌ها (خلاصه)

```
src/
  main/
    index.js, preload.js
    agent-manager.js, agent-profiles.js, prompts.js, orchestrator.js
    fs-guard.js, file-lock.js, file-change.js
    cabinet-store.js, rules-store.js, seo-store.js, trust-store.js
    chats.js, scheduler.js, scraper.js, blog-config.js, skills-manager.js, command-run.js
    auth.js, user-store.js, email-connect.js, read-guard-hook.js
    resource-monitor.js, token-watcher.js, review-diff.js
    providers/ (detect.js, claude.js, codex.js, index.js, claude-runtime.js, codex-runtime.js)
  renderer/
    App.jsx
    components/ (~۴۰ کامپوننت: صحنه‌ی دفتر، پنل‌های کناری، مودال‌ها — بخش ۱۳)
    lib/ (useModels.js, useProvider.js, agents.js, cabinetStub.js, resourceStub.js, ...)
  shared/
    constants.js (AGENTS, LOOP, IPC, MODEL_CATALOG, EFFORT_LEVELS, AUTO_PICK, SEO_CHECKLIST_CATEGORIES)
    blog-schema.js
backend/
  scraper/ (damon_scrape.py, site_rules.json)   — سرویس پایتون stdlib-only
  email/ (damon-email-mcp.js)                    — سرور MCP ایمیل Gmail
docs/
  reference.md (رفرنس فنی انگلیسی تفصیلی)
  project-and-agents.md (توضیح فارسی قبلی)
  overview-fa.md (همین سند)
scripts/
  backup-local-data.js, build-icons.js
test/
  ۲۷ فایل node:test
```
