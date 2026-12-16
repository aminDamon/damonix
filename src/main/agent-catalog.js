'use strict';
/**
 * Employee card content (main process only): a short markdown overview of every built-in agent and the curated list of
 * skills suggested for it. Shown by AgentProfileModal.jsx through IPC.AGENT_CARD_GET.
 *
 * Every suggested skill is a real, public skill folder (SKILL.md + optional references) in one of the repositories in
 * REPOS, pinned to the commit that was listed when this catalog was written (see `ref`). The installer fetches exactly
 * that commit (installer.js, 40-hex version), so a later change upstream never reaches a user unreviewed. To update a
 * repository: check the new commit's skill folders, change its `ref` here, then run
 * `node scripts/build-skill-manifest.js` to regenerate agent-catalog.files.json (test/agent-skills.test.js checks both).
 *
 * Selection rules used for this list:
 *   - the skill matches what the agent actually does (its prompt in prompts.js) and the tools it has (agent-profiles.js);
 *     e.g. read-only agents only get instruction-style skills, nothing that depends on running scanners;
 *   - small, text-only folders (well under the installer's 500 files / 5 MB limit); no bundled fonts or binaries;
 *   - no skill whose SKILL.md is too large to read in one go (the Read guard blocks full reads over 64 KB).
 * The description here is OUR one-line reason for suggesting it; the agent itself gets the skill's own description.
 * The one exception to "public repository": skills of the `damonix` entry ship inside the app (backend/skills/<name>),
 * describe the app's own tooling and are installed by copying that folder (agent-skills.js), with no download.
 */

const REPOS = {
  damonix: { bundled: true, author: 'Damonix', license: 'Bundled with Damonix' },
  anthropic: { owner: 'anthropics', repo: 'skills', ref: 'e4bb5d960d87126ff3b3a8af1a104b7db67560ba', author: 'Anthropic', license: 'Apache-2.0', dir: (n) => `skills/${n}` },
  superpowers: { owner: 'obra', repo: 'superpowers', ref: '22f0b463e7a5e579904dd6211a520321035526f7', author: 'Jesse Vincent (obra)', license: 'MIT', dir: (n) => `skills/${n}` },
  marketing: { owner: 'coreyhaines31', repo: 'marketingskills', ref: '8fd2fcade2fd6629026e9dfe6d133b55b36968b9', author: 'Corey Haines', license: 'MIT', dir: (n) => `skills/${n}` },
  trailofbits: { owner: 'trailofbits', repo: 'skills', ref: '149d7b21f4067765b82e67029730b42d228ef4b4', author: 'Trail of Bits', license: 'CC-BY-SA-4.0', dir: (n, plugin) => `plugins/${plugin || n}/skills/${n}` },
  vercel: { owner: 'vercel-labs', repo: 'agent-skills', ref: '5a37a6329fbad3666c3207392a6a7c0110e92efb', author: 'Vercel', license: 'MIT', dir: (n) => `skills/${n}` },
  remotion: { owner: 'remotion-dev', repo: 'skills', ref: '89c8afa3eee9cdd83838ac31979c2ba1384615aa', author: 'Remotion', license: 'See repository', dir: (n) => `skills/${n}` },
  firecrawl: { owner: 'firecrawl', repo: 'firecrawl-cursor-plugin', ref: '134fd2f364b3cfe3e1f9530a043f033d2696bb92', author: 'Firecrawl', license: 'MIT', dir: (n) => `skills/${n}` },
  uiUxProMax: { owner: 'nextlevelbuilder', repo: 'ui-ux-pro-max-skill', ref: '10c940056cce709c05df020b40e7113d62b3a30e', author: 'NextLevelBuilder', license: 'MIT', dir: (n) => `.claude/skills/${n}` },
  googleWorkspace: { owner: 'googleworkspace', repo: 'cli', ref: '8e945eed02a8230af122ec6247cc218d28c1f1ce', author: 'Google Workspace CLI', license: 'Apache-2.0', dir: () => 'skills/gws-docs' },
};

// name -> { repo, title, plugin? }. `name` is the install folder; the repository maps it to the upstream folder.
const SKILLS = {
  // Anthropic
  'frontend-design': { repo: 'anthropic', title: 'Frontend design' },
  'mcp-builder': { repo: 'anthropic', title: 'MCP server builder' },
  'webapp-testing': { repo: 'anthropic', title: 'Web app testing (Playwright)' },
  'doc-coauthoring': { repo: 'anthropic', title: 'Doc co-authoring' },
  'internal-comms': { repo: 'anthropic', title: 'Internal communications' },
  'theme-factory': { repo: 'anthropic', title: 'Theme factory' },
  'slack-gif-creator': { repo: 'anthropic', title: 'Animated GIF creator' },
  // UI/UX Pro Max (searchable design database: styles, palettes, font pairings, UX rules per stack; its scripts need Python 3)
  'ui-ux-pro-max': { repo: 'uiUxProMax', title: 'UI/UX Pro Max (design intelligence)' },
  // Superpowers
  brainstorming: { repo: 'superpowers', title: 'Brainstorming' },
  'writing-plans': { repo: 'superpowers', title: 'Writing plans' },
  'test-driven-development': { repo: 'superpowers', title: 'Test-driven development' },
  'systematic-debugging': { repo: 'superpowers', title: 'Systematic debugging' },
  'verification-before-completion': { repo: 'superpowers', title: 'Verification before completion' },
  'receiving-code-review': { repo: 'superpowers', title: 'Receiving code review' },
  'finishing-a-development-branch': { repo: 'superpowers', title: 'Finishing a development branch' },
  'using-git-worktrees': { repo: 'superpowers', title: 'Using git worktrees' },
  // Vercel
  'react-best-practices': { repo: 'vercel', title: 'React & Next.js best practices' },
  'composition-patterns': { repo: 'vercel', title: 'React composition patterns' },
  'web-design-guidelines': { repo: 'vercel', title: 'Web interface guidelines' },
  'writing-guidelines': { repo: 'vercel', title: 'Writing guidelines' },
  // Trail of Bits
  'audit-context-building': { repo: 'trailofbits', title: 'Audit context building' },
  'differential-review': { repo: 'trailofbits', title: 'Differential security review' },
  'sharp-edges': { repo: 'trailofbits', title: 'Sharp edges' },
  'variant-analysis': { repo: 'trailofbits', title: 'Variant analysis' },
  'fp-check': { repo: 'trailofbits', title: 'False-positive check' },
  'supply-chain-risk-auditor': { repo: 'trailofbits', title: 'Supply-chain risk audit' },
  semgrep: { repo: 'trailofbits', title: 'Semgrep scan', plugin: 'static-analysis' },
  codeql: { repo: 'trailofbits', title: 'CodeQL scan', plugin: 'static-analysis' },
  'cvss-scoring': { repo: 'trailofbits', title: 'CVSS scoring' },
  'agentic-actions-auditor': { repo: 'trailofbits', title: 'AI-agent GitHub Actions audit' },
  'spec-to-code-compliance': { repo: 'trailofbits', title: 'Spec-to-code compliance' },
  'property-based-testing': { repo: 'trailofbits', title: 'Property-based testing' },
  'modern-python': { repo: 'trailofbits', title: 'Modern Python tooling' },
  'gh-cli': { repo: 'trailofbits', title: 'gh CLI workflows' },
  'github-triage': { repo: 'trailofbits', title: 'GitHub issue & PR triage' },
  'open-sourcing': { repo: 'trailofbits', title: 'Open-sourcing a repository' },
  // Marketing skills
  'product-marketing': { repo: 'marketing', title: 'Product marketing context' },
  copywriting: { repo: 'marketing', title: 'Copywriting' },
  'copy-editing': { repo: 'marketing', title: 'Copy editing' },
  emails: { repo: 'marketing', title: 'Email sequences' },
  social: { repo: 'marketing', title: 'Social content' },
  'content-strategy': { repo: 'marketing', title: 'Content strategy' },
  'marketing-plan': { repo: 'marketing', title: 'Marketing plan' },
  ads: { repo: 'marketing', title: 'Paid ads' },
  'competitor-profiling': { repo: 'marketing', title: 'Competitor profiling' },
  'marketing-psychology': { repo: 'marketing', title: 'Marketing psychology' },
  'marketing-ideas': { repo: 'marketing', title: 'Marketing ideas' },
  'customer-research': { repo: 'marketing', title: 'Customer research' },
  'free-tools': { repo: 'marketing', title: 'Free tools as marketing' },
  pricing: { repo: 'marketing', title: 'Pricing & packaging' },
  launch: { repo: 'marketing', title: 'Launch planning' },
  'seo-audit': { repo: 'marketing', title: 'SEO audit' },
  'ai-seo': { repo: 'marketing', title: 'AI search optimization' },
  schema: { repo: 'marketing', title: 'Schema markup (JSON-LD)' },
  'programmatic-seo': { repo: 'marketing', title: 'Programmatic SEO' },
  'site-architecture': { repo: 'marketing', title: 'Site architecture' },
  'link-building': { repo: 'marketing', title: 'Link building' },
  competitors: { repo: 'marketing', title: 'Comparison & alternative pages' },
  analytics: { repo: 'marketing', title: 'Analytics tracking' },
  'conversion-tracking': { repo: 'marketing', title: 'Conversion tracking' },
  cro: { repo: 'marketing', title: 'Conversion rate optimization' },
  video: { repo: 'marketing', title: 'Marketing video approach' },
  image: { repo: 'marketing', title: 'Marketing images' },
  // Remotion (one folder that bundles every Remotion sub-skill: create, markup, captions, render, maps, ...)
  'remotion-best-practices': { repo: 'remotion', title: 'Remotion best practices' },
  // Shipped with the app: guides to the video kit's own presets
  'remotion-motion-library': { repo: 'damonix', title: 'Remotion motion library' },
  'caption-styling': { repo: 'damonix', title: 'Caption styling' },
  // Blog research and publishing
  firecrawl: { repo: 'firecrawl', title: 'Firecrawl' },
  'read-docs': { repo: 'firecrawl', title: 'Read official docs' },
  'brand-identity': { repo: 'firecrawl', title: 'Brand identity' },
  'google-docs': { repo: 'googleWorkspace', title: 'Google Docs' },
};

// agent -> [[skill name, why it is suggested for this agent]] (aminDamon has no tools, so none).
const AGENT_SKILLS = {
  aminDamon: [],
  asking: [
    ['audit-context-building', 'Understand what a piece of code assumes and guarantees before answering a question about it.'],
    ['spec-to-code-compliance', 'Answer “does the code really do what the docs say?” with evidence from both sides.'],
    ['systematic-debugging', 'Explain why something fails by finding the root cause instead of guessing.'],
    ['react-best-practices', 'Grounded answers to React / Next.js performance questions.'],
    ['web-design-guidelines', 'Answer UI, UX and accessibility questions against a concrete rule list.'],
    ['writing-guidelines', 'Review a text for clarity, voice and tone when asked “is this well written?”.'],
  ],
  flow: [
    ['writing-plans', 'Turn a spec into small, verifiable implementation steps with exact files and checks.'],
    ['brainstorming', 'Explore intent, constraints and alternatives before committing to a design.'],
    ['audit-context-building', 'Map the existing code (assumptions, dependencies) before planning a change to it.'],
    ['spec-to-code-compliance', 'Find the gaps between the requirements and the current code, to plan only what is missing.'],
    ['composition-patterns', 'Plan React component APIs that scale instead of piling up boolean props.'],
    ['site-architecture', 'Plan page hierarchy, navigation and URL structure for website projects.'],
  ],
  coding: [
    ['test-driven-development', 'Write the failing test first, then the code: fewer regressions on features and bug fixes.'],
    ['systematic-debugging', 'Four-phase root-cause process for bugs and failing tests, before any fix is proposed.'],
    ['verification-before-completion', 'Run the checks and read the output before reporting that something works.'],
    ['receiving-code-review', 'Handle the reviewer’s CHANGES_REQUESTED with technical rigor, not blind agreement.'],
    ['frontend-design', 'Distinctive, intentional UI instead of templated defaults when building screens.'],
    ['ui-ux-pro-max', 'Design-system choices (style, palette, type, spacing) and UX/accessibility rules per stack, from a searchable database.'],
    ['react-best-practices', 'Vercel’s React / Next.js performance rules for writing and refactoring components.'],
    ['composition-patterns', 'Compound components and flexible APIs when a component grows too many props.'],
    ['mcp-builder', 'Build well-designed MCP servers (tool design, schemas, evaluation).'],
    ['modern-python', 'Set up Python projects and scripts with uv, ruff and ty.'],
  ],
  docs: [
    ['doc-coauthoring', 'A structured workflow for specs, proposals and decision docs.'],
    ['writing-guidelines', 'Check docs for clarity, voice and tone before saving them.'],
    ['copy-editing', 'Tighten and proofread existing text without rewriting it from scratch.'],
    ['internal-comms', 'Formats for status reports, updates, FAQs and incident write-ups.'],
    ['spec-to-code-compliance', 'Detect drift between the documentation and what the code actually does.'],
    ['open-sourcing', 'README, license and readiness checklist when a repository is going public.'],
  ],
  analyze: [
    ['audit-context-building', 'Build a precise model of a codebase before judging its architecture.'],
    ['systematic-debugging', 'Trace a reported problem to its root cause with evidence.'],
    ['seo-audit', 'Technical and on-page SEO diagnosis of a live site.'],
    ['web-design-guidelines', 'Audit an interface for UX and accessibility problems.'],
    ['cro', 'Find why a page or form does not convert and what to change first.'],
    ['analytics', 'Audit tracking plans, events and whether a metric is calculated correctly.'],
    ['conversion-tracking', 'Diagnose missing or doubled conversions in GA4, GTM and ad pixels.'],
    ['webapp-testing', 'Drive a local web app with Playwright scripts to capture screenshots and logs.'],
  ],
  testing: [
    ['webapp-testing', 'Playwright recipes for testing local web apps: server lifecycle, selectors, screenshots.'],
    ['test-driven-development', 'Red-green-refactor discipline and the testing anti-patterns to avoid.'],
    ['property-based-testing', 'Cover a whole input domain with fast-check, Hypothesis or proptest instead of a few examples.'],
    ['systematic-debugging', 'Find out why a test fails before changing the test or the code.'],
    ['verification-before-completion', 'Never report “tests pass” without running them and reading the output.'],
    ['spec-to-code-compliance', 'Derive test cases from the documented requirements and find untested ones.'],
    ['web-design-guidelines', 'Accessibility and UX checks to include in UI test passes.'],
  ],
  security: [
    ['audit-context-building', 'Understand trust boundaries and invariants before hunting for bugs.'],
    ['differential-review', 'Security review of a diff: blast radius, callers, test coverage of the change.'],
    ['sharp-edges', 'Spot error-prone APIs, dangerous defaults and footgun configurations.'],
    ['variant-analysis', 'After one bug is found, hunt for the other instances of the same root cause.'],
    ['fp-check', 'Verify a suspected vulnerability and document a true/false-positive verdict.'],
    ['supply-chain-risk-auditor', 'Audit dependencies: advisories, abandoned packages, publisher risk.'],
    ['semgrep', 'Run a Semgrep scan with the right rulesets (needs semgrep installed).'],
    ['codeql', 'Run CodeQL data-flow and taint analysis (needs the CodeQL CLI installed).'],
    ['cvss-scoring', 'Score a finding with a CVSS v4.0 vector, metric by metric.'],
    ['agentic-actions-auditor', 'Audit GitHub Actions workflows that run AI agents for injection paths.'],
  ],
  idea: [
    ['brainstorming', 'Structured idea generation: intent, constraints, then several distinct options.'],
    ['marketing-ideas', 'A large bank of growth tactics to pick from when attention is the problem.'],
    ['customer-research', 'Ground ideas in what customers actually say, and know what is safe to conclude.'],
    ['competitor-profiling', 'Research what rivals offer, charge and claim before proposing a direction.'],
    ['free-tools', 'Judge whether a free tool (calculator, grader, generator) is worth building.'],
    ['pricing', 'Ideas for tiers, value metrics and packaging.'],
    ['launch', 'Shape an idea into a launch: beta, waitlist, announcement moments.'],
  ],
  seo: [
    ['seo-audit', 'Full technical and on-page audit: canonicals, hreflang, redirects, why traffic dropped.'],
    ['ai-seo', 'Get cited in AI answers (ChatGPT, Perplexity, AI Overviews).'],
    ['schema', 'Add, fix and validate JSON-LD structured data for the right page types.'],
    ['programmatic-seo', 'Template-driven pages at scale without thin content.'],
    ['site-architecture', 'Hierarchy, navigation, URL structure and internal linking.'],
    ['link-building', 'Earn backlinks and mentions safely.'],
    ['content-strategy', 'Topic clusters and what to write next.'],
    ['competitors', '“X vs Y” and “X alternatives” pages that rank and stay fair.'],
    ['analytics', 'Check that SEO results are measured correctly (GA4, events, naming).'],
  ],
  marketing: [
    ['product-marketing', 'Create the product/ICP/positioning context the other marketing skills build on. Install first.'],
    ['copywriting', 'Homepage, landing, pricing and feature page copy.'],
    ['copy-editing', 'Tighten and refresh existing copy line by line.'],
    ['emails', 'Welcome, onboarding, nurture and win-back email sequences.'],
    ['social', 'Organic posts for LinkedIn, X, Instagram, TikTok and Facebook.'],
    ['content-strategy', 'Editorial calendar and topic priorities.'],
    ['marketing-plan', 'A sequenced go-to-market plan across several initiatives.'],
    ['ads', 'Plan and fix paid campaigns on Google, Meta and LinkedIn.'],
    ['competitor-profiling', 'Dated competitor profiles: pricing, claims, moves.'],
    ['marketing-psychology', 'Use (and sanity-check) persuasion principles honestly.'],
  ],
  blog: [
    ['content-strategy', 'Choose topics and angles that bring customers, not just traffic.'],
    ['copy-editing', 'Edit a draft for clarity, rhythm and proof before it is delivered.'],
    ['writing-guidelines', 'A final pass for voice, tone and plain language.'],
    ['ai-seo', 'Structure articles so AI answers cite them.'],
    ['seo-audit', 'On-page checks for an article: headings, intent match, internal links.'],
    ['schema', 'Article / FAQ JSON-LD that fits the post.'],
    ['programmatic-seo', 'Series of templated posts (locations, integrations, comparisons) that are not thin.'],
    ['firecrawl', 'Find current sources and retrieve web pages for articles. Requires Firecrawl MCP.'],
    ['read-docs', 'Verify technical claims against official documentation. Requires Firecrawl MCP.'],
    ['google-docs', 'Create and edit article drafts in Google Docs. Requires an authenticated Google Workspace CLI (gws).'],
    ['brand-identity', 'Use homepage messaging and brand assets to align article drafts with the brand. Requires Firecrawl MCP.'],
  ],
  reviewer: [
    ['differential-review', 'Review a diff by risk: blast radius, callers, what the tests do not cover.'],
    ['sharp-edges', 'Flag APIs and defaults in the change that invite mistakes.'],
    ['variant-analysis', 'When a bug is found in the change, check the rest of the code for the same pattern.'],
    ['fp-check', 'Confirm a suspected problem before reporting it as BLOCKER/MAJOR.'],
    ['spec-to-code-compliance', 'Check the change against the task and the documented behaviour.'],
    ['react-best-practices', 'Review React / Next.js changes against known performance rules.'],
    ['composition-patterns', 'Review component API design in React changes.'],
  ],
  github: [
    ['finishing-a-development-branch', 'Decide how to integrate finished work: merge, PR or clean up.'],
    ['using-git-worktrees', 'Isolated workspaces for parallel branches.'],
    ['verification-before-completion', 'Run checks and confirm output before committing or opening a PR.'],
    ['gh-cli', 'Authenticated gh workflows for PRs, issues, releases and API access.'],
    ['github-triage', 'Triage open issues and pull requests through the gh CLI.'],
    ['open-sourcing', 'Prepare a repository for public release: license, secrets, history.'],
  ],
  video: [
    ['remotion-best-practices', 'The official Remotion guide (create, markup, captions, maps, render) in one skill.'],
    ['remotion-motion-library', 'Ready presets for cinematic transitions, kinetic typography and camera moves (zoom, parallax, easing).'],
    ['caption-styling', 'Word-timed transcription (ElevenLabs or Whisper) and styled word-by-word captions in Remotion.'],
    ['video', 'Choose the right approach per video: screen recording, templated, generated.'],
    ['frontend-design', 'Give scenes a deliberate visual identity: type, color, layout.'],
    ['theme-factory', 'Ready-made color and font themes to keep a video consistent.'],
    ['image', 'Thumbnails, covers and still graphics for a video.'],
    ['slack-gif-creator', 'Short animated GIFs with size and frame-rate constraints.'],
  ],
};

const OVERVIEWS = {
  aminDamon: `**aminDamon** is the director. It reads every prompt once and hands it to the right employee; it never does the work itself.

### What it does
- Routes each task to one employee and decides the next hand-off
- Picks model and effort for a task when you did not choose them
- Runs the mandatory review after code changes and the documentation step

### Good to know
- It has **no tools**: it cannot read files, browse or run commands
- The first hand-off is free; a second one asks for your confirmation
- It cannot use skills. Install skills on the employees that do the work`,

  asking: `**asking** gives quick answers. Use it for questions that need no change to the project.

### What it does
- Explains concepts, errors and how-to questions
- Looks things up on the web and in the project files (read-only)

### Good to know
- Runs on a small, fast model to keep answers cheap
- It never edits files; if a question turns into a change, the task goes to another employee`,

  flow: `**flow** is the planner. It turns an unclear or large request into a step-by-step implementation plan.

### What it does
- Breaks work into ordered steps with risks and open questions
- Asks you clarifying questions through a proper question dialog

### Good to know
- Read-only: it plans, it does not write code
- Used only when you ask for a plan or the request is ambiguous; clear tasks go straight to **coding**`,

  coding: `**coding** is the senior developer. It writes, changes and fixes code directly in the project folder.

### What it does
- Implements features and bug fixes with file edits and shell commands
- Reports a \`CHANGES:\` list, which triggers the independent review and the docs update

### Good to know
- It does not write documentation; **docs** does
- Uses your own MCP servers (for example SSH/VPS) when a task needs them`,

  docs: `**docs** is the documentation specialist and the only employee allowed to write documentation.

### What it does
- Updates the knowledge base, reports and CHANGELOG after a change
- Reads and analyses existing documents in depth

### Good to know
- It never touches source code
- Runs on a small model and works from the \`CHANGES:\` summary to stay cheap`,

  analyze: `**analyze** is the technical analyst. It studies code, architecture and live sites and reports what it finds.

### What it does
- Architecture, logic-flow and bottleneck analysis
- Audits of live sites and admin panels, in a real browser when the task needs one
- Structured reports: summary, findings, risks, recommendations

### Good to know
- It does not write code
- The browser is attached only when a task asks for it`,

  testing: `**testing** is the QA engineer. It writes and runs tests that are meant to catch real bugs.

### What it does
- Unit, integration and end-to-end tests in the project's own framework
- Browser testing through Playwright

### Good to know
- Aims for meaningful coverage rather than line counts
- It can edit files and run commands in the project`,

  security: `**security** is the security specialist. It audits code and configuration and can harden what it finds.

### What it does
- Checks for OWASP Top 10 issues, injection, auth and data exposure
- Reviews dependencies and insecure configuration
- Reports findings by severity and can apply fixes

### Good to know
- Runs without MCP servers by default
- Scanner skills (Semgrep, CodeQL) need those tools installed on your machine`,

  idea: `**idea** is the innovation specialist. It proposes concrete ideas grounded in your actual project.

### What it does
- Feature, product and improvement ideas with value, effort and risk
- Ranks options and recommends the best one or two
- Challenges assumptions and suggests alternatives

### Good to know
- Read-only, with web access for research
- It does not write code`,

  seo: `**seo** is the SEO specialist. It analyses the project's code and the live site for search problems.

### What it does
- Meta tags, structure, structured data, performance and accessibility checks
- Fixes SEO issues in the project files
- Reads traffic data from Umami Analytics when it is connected

### Good to know
- No browser by default; browser-based SEO work is routed to **analyze**
- It never installs tools by itself`,

  marketing: `**marketing** is the marketing specialist. It writes in your language and works from data when it has some.

### What it does
- Copy, headlines, landing and ad text
- Social calendars and posts, email campaigns and sequences
- Competitor and market analysis, KPI and campaign reports

### Good to know
- Sends email only through the connected Gmail account
- It has no shell access, by design
- Install **Product marketing context** first: the other marketing skills build on it`,

  blog: `**blog** is the blog writer. It proposes article ideas and writes full articles in your project's JSON format.

### What it does
- Article ideas and briefs
- Complete articles that pass a quality check
- Builds the project's article format when asked

### Good to know
- It must be enabled per project; see the **JSON** tab
- It reads the web with the built-in search and the internal scraper only`,

  reviewer: `**reviewer** is the independent code reviewer. It checks every non-trivial change made by **coding**.

### What it does
- Reviews the real diff, not just the description
- Returns \`VERDICT: APPROVE\` or \`CHANGES_REQUESTED\` with findings

### Good to know
- Strictly read-only: it never edits files
- Each review starts from a fresh context
- Only instruction-style skills make sense here`,

  github: `**github** is the Git and GitHub specialist. It does exactly the git job it was given, nothing more.

### What it does
- Commits, branches, merges, rebases, tags and stashes
- Pull requests, issues and releases through the \`gh\` CLI

### Good to know
- It never runs a destructive git operation without your explicit request; no skill changes that
- It does not trigger the documentation step`,

  video: `**video** is the video producer. It builds motion graphics and short videos for your campaigns.

### What it does
- Motion graphics with Remotion (React), rendered locally
- Scene assembly and fallbacks with FFmpeg
- Uses the invideo server when it is connected
- Fills scenes with free stock footage, photos and music (Pexels, Pixabay, Freesound) once you add API keys
- Adds word-by-word captions from ElevenLabs speech-to-text or local Whisper
- Generates narration, music and sound effects with the connected ElevenLabs MCP server

### Good to know
- It writes only under \`marketing/videos/\`
- A campaign brief from **marketing** keeps the video consistent with the article and copy`,
};

// File list + git blob id of every skill at its pinned commit (scripts/build-skill-manifest.js). Optional: without it
// the installer falls back to git.
let MANIFEST = {};
try { MANIFEST = require('./agent-catalog.files.json'); } catch { MANIFEST = {}; }

function resolve(name, why) {
  const s = SKILLS[name];
  const r = s && REPOS[s.repo];
  if (!r) return null;
  if (r.bundled) return { id: name, name, title: s.title, description: why, author: r.author, license: r.license, url: '', bundled: true };
  return {
    id: name,
    name,
    title: s.title,
    description: why,
    author: r.author,
    license: r.license,
    url: `https://github.com/${r.owner}/${r.repo}`,
    source: `git:github.com/${r.owner}/${r.repo}`.toLowerCase(),
    ref: r.ref,
    subdir: r.dir(name, s.plugin),
    manifest: MANIFEST[name] && MANIFEST[name].ref === r.ref ? MANIFEST[name] : null,
  };
}

/** Suggested skills of one agent, fully resolved (source, pinned ref, subdir). [] for unknown agents. */
function skillsFor(agentId) {
  const list = Object.prototype.hasOwnProperty.call(AGENT_SKILLS, agentId) ? AGENT_SKILLS[agentId] : [];
  return list.map(([name, why]) => resolve(name, why)).filter(Boolean);
}

/** One suggested skill of an agent by catalog id, or null (a skill can only be installed for an agent it is listed for). */
function findSkill(agentId, skillId) {
  if (typeof skillId !== 'string') return null;
  return skillsFor(agentId).find((s) => s.id === skillId) || null;
}

/** Markdown overview of an agent ('' for unknown agents). */
function overviewFor(agentId) {
  return Object.prototype.hasOwnProperty.call(OVERVIEWS, agentId) ? OVERVIEWS[agentId] : '';
}

/** An agent without tools (the router) cannot open a skill file. */
function supportsSkills(profile) {
  return !(profile && Array.isArray(profile.tools) && profile.tools.length === 0);
}

/** Founder mode: any catalog skill by name (aminDamon may give any of them to any employee), or null. */
function anySkill(name, why = 'Chosen by aminDamon for this employee.') {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(SKILLS, name)) return null;
  return resolve(name, why);
}

/** Compact "name (title)" list of the whole catalog, for aminDamon's founder prompt. */
function catalogIndex() {
  return Object.entries(SKILLS).map(([name, s]) => `${name} (${s.title})`).join(', ');
}

module.exports = { REPOS, SKILLS, AGENT_SKILLS, OVERVIEWS, skillsFor, findSkill, overviewFor, supportsSkills, anySkill, catalogIndex };
