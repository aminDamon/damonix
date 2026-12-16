// Shared between main (CommonJS require) and preload.
const AGENTS = {
  aminDamon: { id: 'aminDamon', label: 'aminDamon', role: 'Orchestrator' },
  asking: { id: 'asking', name: 'asking', label: 'asking', role: 'Quick Answer', color: '#f59e0b', icon: 'message-circle' }, // accent
  flow: { id: 'flow', label: 'flow', role: 'Planning' },
  coding: { id: 'coding', label: 'coding', role: 'Coding' },
  docs: { id: 'docs', label: 'docs', role: 'Documentation' },
  analyze: { id: 'analyze', label: 'analyze', role: 'Technical Analysis', color: '#3b82f6' }, // info blue
  testing: { id: 'testing', label: 'testing', role: 'QA / Testing', color: '#ec4899' }, // pink
  security: { id: 'security', label: 'security', role: 'Security', color: '#f97316' }, // warning orange
  idea: { id: 'idea', label: 'idea', role: 'Innovation', color: '#f59e0b' }, // amber
  seo: { id: 'seo', name: 'seo', label: 'seo', role: 'SEO Specialist', color: '#10b981', icon: 'search' }, // emerald
  marketing: { id: 'marketing', name: 'marketing', label: 'marketing', role: 'Marketing Specialist', color: '#d946ef', icon: 'megaphone' }, // fuchsia
  blog: { id: 'blog', name: 'blog', label: 'blog', role: 'Blog Writer', color: '#f43f5e', icon: 'pen-line' }, // rose
  reviewer: { id: 'reviewer', name: 'reviewer', label: 'reviewer', role: 'Code Reviewer', color: '#3b82f6', icon: 'eye' }, // info blue
  github: { id: 'github', name: 'github', label: 'github', role: 'Git & GitHub Specialist', color: '#e6edf3', icon: 'github' }, // GitHub white
  video: { id: 'video', name: 'video', label: 'video', role: 'Video Producer', color: '#b45309', icon: 'video' }, // accent-dim
};
const AGENT_IDS = Object.keys(AGENTS);
const TARGET_AGENTS = ['asking', 'flow', 'coding', 'docs', 'analyze', 'testing', 'security', 'seo', 'marketing', 'blog', 'idea', 'reviewer', 'github', 'video'];

// Accent colors for the new specialists (UI phase will use these later).
const AGENT_COLORS = {
  asking: '#f59e0b',
  analyze: '#3b82f6',
  testing: '#ec4899',
  security: '#f97316',
  seo: '#10b981',
  marketing: '#d946ef',
  blog: '#f43f5e',
  idea: '#f59e0b',
  reviewer: '#3b82f6',
  github: '#e6edf3',
  video: '#b45309',
};

const SEO_CHECKLIST_CATEGORIES = [
  {
    id: 'technical', label: 'Technical SEO', icon: 'settings',
    items: [
      { id: 'tech_robots', label: 'robots.txt is reviewed (no accidental Disallow, sitemap referenced)', priority: 'high' },
      { id: 'tech_sitemap', label: 'XML sitemap exists, is valid, lists only 200/indexable canonical URLs, submitted in Search Console', priority: 'high' },
      { id: 'tech_canonical', label: 'Canonical tags are self-referencing and consistent (no conflicts with redirects/hreflang)', priority: 'high' },
      { id: 'tech_https', label: 'HTTPS everywhere, valid certificate, HSTS, no mixed content', priority: 'high' },
      { id: 'tech_pagespeed', label: 'Server speed is optimized (TTFB, gzip/brotli compression, HTTP/2 or 3)', priority: 'medium' },
      { id: 'tech_mobile', label: 'Site is mobile-friendly with content parity to desktop (mobile-first indexing)', priority: 'high' },
      { id: 'tech_404', label: '404 / soft-404 pages handled correctly: helpful custom page and real 404 status', priority: 'medium' },
      { id: 'tech_redirect', label: 'Redirects reviewed: 301 for permanent, no chains/loops, one canonical host (www, trailing slash)', priority: 'medium' },
      { id: 'tech_indexability', label: 'Indexability: no accidental noindex / X-Robots-Tag, key pages indexed (Search Console coverage)', priority: 'high' },
      { id: 'tech_crawl_budget', label: 'Crawl budget: faceted/parameter URLs, infinite spaces and session IDs controlled', priority: 'medium' },
      { id: 'tech_architecture', label: 'Flat architecture: important pages within 3 clicks, no orphan pages', priority: 'medium' },
      { id: 'tech_js_render', label: 'JavaScript rendering: key content and links exist in rendered HTML (SSR/SSG/prerender), links are real <a href>', priority: 'high' },
      { id: 'tech_pagination', label: 'Pagination and infinite scroll use crawlable links', priority: 'low' },
      { id: 'tech_logs', label: 'Server log analysis: Googlebot/Bingbot crawl frequency, 4xx/5xx spikes, wasted crawls', priority: 'low' },
      { id: 'tech_security_headers', label: 'Security headers (CSP, X-Content-Type-Options, Referrer-Policy); no malware/spam injection', priority: 'low' },
      { id: 'tech_indexnow', label: 'IndexNow enabled for fast Bing/Yandex discovery of new and changed URLs', priority: 'low' },
      { id: 'tech_urls_clean', label: 'Clean URLs: lowercase, hyphens, no session IDs, stable permalinks', priority: 'medium' },
    ],
  },
  {
    id: 'onpage', label: 'On-Page SEO', icon: 'file-text',
    items: [
      { id: 'onpage_title', label: 'Title tags unique, ~50-60 chars, primary keyword first, brand last', priority: 'high' },
      { id: 'onpage_meta', label: 'Meta descriptions unique, ~120-160 chars, value proposition and CTA', priority: 'high' },
      { id: 'onpage_h1', label: 'One H1 per page, logical H2-H6 hierarchy, headings describe sections', priority: 'high' },
      { id: 'onpage_alt', label: 'Image alt text is descriptive; decorative images use empty alt', priority: 'medium' },
      { id: 'onpage_url', label: 'URL structure is short, descriptive and keyword-relevant', priority: 'medium' },
      { id: 'onpage_keyword', label: 'Primary + semantic/related keywords covered naturally (no stuffing)', priority: 'medium' },
      { id: 'onpage_internal', label: 'Internal links with descriptive anchors, topic clusters (hub and spoke), no broken links', priority: 'medium' },
      { id: 'onpage_intent', label: 'Each page targets one clear search intent; no keyword cannibalization', priority: 'high' },
      { id: 'onpage_breadcrumbs', label: 'Breadcrumbs are visible and marked up (BreadcrumbList)', priority: 'low' },
      { id: 'onpage_external', label: 'Outbound links go to authoritative sources; rel nofollow/sponsored/ugc used correctly', priority: 'low' },
      { id: 'onpage_image_files', label: 'Image file names and captions are descriptive; image sitemap for key images', priority: 'low' },
      { id: 'onpage_snippet', label: 'Title/meta/first paragraph written to win the SERP snippet (CTR tested)', priority: 'medium' },
      { id: 'onpage_video', label: 'Video pages: transcript, VideoObject markup, thumbnail, video sitemap', priority: 'low' },
    ],
  },
  {
    id: 'performance', label: 'Performance & Core Web Vitals', icon: 'zap',
    items: [
      { id: 'perf_lcp', label: 'LCP is 2.5s or less (75th percentile, field data)', priority: 'high' },
      { id: 'perf_cls', label: 'CLS is 0.1 or less', priority: 'high' },
      { id: 'perf_inp', label: 'INP is 200ms or less (replaced FID as the responsiveness vital)', priority: 'high' },
      { id: 'perf_images', label: 'Images compressed, WebP/AVIF, responsive srcset, width/height set, lazy-load below the fold only', priority: 'medium' },
      { id: 'perf_cache', label: 'Caching configured (Cache-Control, ETag, CDN) with long-lived hashed assets', priority: 'medium' },
      { id: 'perf_minify', label: 'CSS/JS minified, unused code removed, code-splitting applied', priority: 'low' },
      { id: 'perf_render_blocking', label: 'No render-blocking resources; critical CSS inlined; JS deferred', priority: 'medium' },
      { id: 'perf_fonts', label: 'Fonts: font-display swap, preload key fonts, subset, self-host', priority: 'low' },
      { id: 'perf_third_party', label: 'Third-party scripts audited and deferred (tags, chat, ads)', priority: 'medium' },
      { id: 'perf_field_data', label: 'Field data checked (CrUX, Search Console CWV report), not only lab Lighthouse', priority: 'medium' },
      { id: 'perf_lcp_priority', label: 'LCP image preloaded with fetchpriority=high and not lazy-loaded', priority: 'medium' },
    ],
  },
  {
    id: 'mobile', label: 'Mobile & Accessibility', icon: 'smartphone',
    items: [
      { id: 'mob_viewport', label: 'Viewport meta tag exists', priority: 'high' },
      { id: 'mob_responsive', label: 'Design is responsive with no horizontal scroll', priority: 'high' },
      { id: 'mob_touch', label: 'Touch targets are at least 48px with spacing', priority: 'medium' },
      { id: 'mob_font', label: 'Font size is legible (16px+ body) without zoom', priority: 'medium' },
      { id: 'mob_interstitials', label: 'No intrusive interstitials/popups blocking content', priority: 'medium' },
      { id: 'mob_a11y', label: 'Accessibility basics: contrast, labels, focus, ARIA landmarks, semantic HTML (also helps AI parsers)', priority: 'medium' },
    ],
  },
  {
    id: 'content', label: 'Content Quality', icon: 'book-open',
    items: [
      { id: 'cont_duplicate', label: 'No duplicate or near-duplicate content; parameter/print versions canonicalized', priority: 'high' },
      { id: 'cont_thin', label: 'Thin or low-value pages removed, merged or improved', priority: 'medium' },
      { id: 'cont_freshness', label: 'Content is up to date; visible last-updated date and dateModified match reality', priority: 'medium' },
      { id: 'cont_readability', label: 'Readability is high: short paragraphs, lists, tables, plain language', priority: 'medium' },
      { id: 'cont_helpful', label: 'Helpful-content check: original value, first-hand experience, answers the full task (people-first)', priority: 'high' },
      { id: 'cont_gap', label: 'Topical gap and competitor content analysis done; topic clusters planned', priority: 'medium' },
      { id: 'cont_pruning', label: 'Content audit: prune, consolidate or refresh decaying pages', priority: 'low' },
      { id: 'cont_media', label: 'Original images, data, diagrams or video that add information', priority: 'low' },
      { id: 'cont_no_ai_spam', label: 'No scaled/low-quality auto-generated content (spam policy); any AI use is edited and fact-checked', priority: 'high' },
      { id: 'cont_cta', label: 'Clear next step / CTA and internal path for the user', priority: 'low' },
    ],
  },
  {
    id: 'structured', label: 'Structured Data & Social', icon: 'code',
    items: [
      { id: 'str_schema', label: 'Schema.org markup matches visible content (Organization, WebSite, Article, Product, LocalBusiness, FAQ, HowTo as applicable)', priority: 'high' },
      { id: 'str_jsonld', label: 'JSON-LD is implemented and validated (Rich Results Test, Schema Markup Validator)', priority: 'high' },
      { id: 'str_opengraph', label: 'Open Graph tags set (og:title, description, image 1200x630, url, type)', priority: 'medium' },
      { id: 'str_twitter', label: 'Twitter/X Card tags added', priority: 'low' },
      { id: 'str_organization', label: 'Organization/Person schema with sameAs links, logo and contact info', priority: 'high' },
      { id: 'str_breadcrumb', label: 'BreadcrumbList schema is present', priority: 'low' },
      { id: 'str_product_review', label: 'Product, Offer, AggregateRating, Review markup (only for genuine, visible reviews)', priority: 'medium' },
      { id: 'str_nodes', label: 'Entities linked with an @id graph (Organization, WebSite, WebPage, Article, Author)', priority: 'medium' },
      { id: 'str_monitor', label: 'Structured data errors/warnings monitored in Search Console', priority: 'low' },
    ],
  },
  {
    id: 'eeat', label: 'E-E-A-T & Trust', icon: 'shield-check',
    items: [
      { id: 'eeat_author', label: 'Author bylines with bio, credentials and profile pages (Person schema)', priority: 'high' },
      { id: 'eeat_about', label: 'About, Contact, Editorial policy and Team pages are present and clear', priority: 'high' },
      { id: 'eeat_sources', label: 'Claims cite authoritative primary sources; references listed', priority: 'high' },
      { id: 'eeat_ymyl', label: 'YMYL topics (health, finance, legal): expert-authored or reviewed and disclosed', priority: 'high' },
      { id: 'eeat_policies', label: 'Privacy policy, terms, refund/shipping policy and visible business address', priority: 'medium' },
      { id: 'eeat_reviews', label: 'Real third-party reviews and reputation (Google, Trustpilot, G2) monitored and answered', priority: 'medium' },
      { id: 'eeat_experience', label: 'First-hand experience shown: original photos, case studies, test results', priority: 'medium' },
      { id: 'eeat_brand_serp', label: 'Brand SERP is clean and controlled (knowledge panel, social profiles, no negative results)', priority: 'low' },
    ],
  },
  {
    id: 'links', label: 'Off-Page & Authority', icon: 'link',
    items: [
      { id: 'link_profile', label: 'Backlink profile audited: quality, relevance, anchor distribution, spam links (disavow only if needed)', priority: 'medium' },
      { id: 'link_earned', label: 'Link-earning strategy: digital PR, original data/research, free tools, expert contributions', priority: 'medium' },
      { id: 'link_competitor', label: 'Competitor link-gap analysis done', priority: 'low' },
      { id: 'link_broken', label: 'Broken backlinks reclaimed with 301s; unlinked brand mentions converted', priority: 'low' },
      { id: 'link_mentions', label: 'Brand mentions and citations across the web (press, forums, directories, Wikipedia/Wikidata where eligible)', priority: 'medium' },
      { id: 'link_social', label: 'Social profiles complete, consistent branding, linked from the site', priority: 'low' },
    ],
  },
  {
    id: 'local', label: 'Local SEO', icon: 'map-pin',
    items: [
      { id: 'local_gbp', label: 'Google Business Profile claimed and complete: categories, photos, posts, Q&A', priority: 'high' },
      { id: 'local_nap', label: 'NAP (name, address, phone) is consistent across site and citations', priority: 'high' },
      { id: 'local_schema', label: 'LocalBusiness schema with geo, hours, areaServed', priority: 'medium' },
      { id: 'local_reviews', label: 'Review acquisition and response process exists', priority: 'medium' },
      { id: 'local_pages', label: 'Unique location/service-area pages (no doorway pages)', priority: 'medium' },
      { id: 'local_apple_bing', label: 'Bing Places and Apple Business Connect listings', priority: 'low' },
    ],
  },
  {
    id: 'international', label: 'International SEO', icon: 'globe',
    items: [
      { id: 'intl_hreflang', label: 'hreflang correct: reciprocal, self-referencing, valid codes, x-default', priority: 'high' },
      { id: 'intl_structure', label: 'URL structure chosen (ccTLD / subdirectory / subdomain) and used consistently', priority: 'medium' },
      { id: 'intl_lang', label: 'Pages are truly localized (no raw auto-translation); html lang attribute set', priority: 'high' },
      { id: 'intl_rtl', label: 'RTL languages (Persian, Arabic): dir=rtl, proper fonts, correct punctuation and numerals', priority: 'medium' },
      { id: 'intl_geo_targeting', label: 'No forced redirect by IP/language; users can switch; crawlers can reach every version', priority: 'medium' },
      { id: 'intl_local_se', label: 'Local search engines considered (Baidu, Yandex, Naver, Bing) where relevant', priority: 'low' },
    ],
  },
  {
    id: 'aeo', label: 'AEO - Answer Engine Optimization', icon: 'message-square',
    items: [
      { id: 'aeo_direct_answer', label: 'Direct answer in the first 40-60 words under each question heading (featured snippet / voice ready)', priority: 'high' },
      { id: 'aeo_question_headings', label: 'H2/H3 written as real user questions (People Also Ask, autocomplete, forums research)', priority: 'high' },
      { id: 'aeo_faq', label: 'FAQ sections with concise 1-3 sentence answers; FAQPage markup only where it matches visible content', priority: 'medium' },
      { id: 'aeo_lists_tables', label: 'Snippet formats: numbered steps, bullet lists, comparison tables, definitions (40-60 word paragraph, 5-8 item list)', priority: 'high' },
      { id: 'aeo_howto', label: 'How-to content with clear numbered steps, images and a short summary', priority: 'medium' },
      { id: 'aeo_entities', label: 'Entity clarity: define the subject, use consistent names, add context, link to canonical entity pages', priority: 'high' },
      { id: 'aeo_speakable', label: 'Voice search: conversational long-tail phrasing, local intent, fast mobile', priority: 'low' },
      { id: 'aeo_snippet_monitor', label: 'Featured snippets, PAA and other zero-click SERP features tracked; lost ones recovered', priority: 'medium' },
      { id: 'aeo_summary', label: 'TL;DR / key-takeaways block at the top of long pages', priority: 'medium' },
      { id: 'aeo_glossary', label: 'Definition and glossary pages for the core terms of the niche', priority: 'low' },
      { id: 'aeo_freshness', label: 'Answers verified and refreshed; statistics carry a year and a source', priority: 'medium' },
    ],
  },
  {
    id: 'geo', label: 'GEO - Generative Engine Optimization', icon: 'sparkles',
    items: [
      { id: 'geo_crawler_access', label: 'AI crawlers handled deliberately in robots.txt (GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot, Claude-SearchBot, PerplexityBot, Google-Extended, Applebot-Extended, CCBot) with a documented policy', priority: 'high' },
      { id: 'geo_llms_txt', label: 'llms.txt (optional llms-full.txt) published as a curated guide to key pages; optional, effect not guaranteed', priority: 'low' },
      { id: 'geo_ssr', label: 'Key content is in server-rendered HTML (most AI crawlers do not run JavaScript)', priority: 'high' },
      { id: 'geo_citable_passages', label: 'Self-contained, citable passages (~130-170 words), one idea each, answer first, no dependence on earlier context', priority: 'high' },
      { id: 'geo_stats_quotes', label: 'Original statistics, expert quotes and cited sources (shown to raise AI citation likelihood)', priority: 'high' },
      { id: 'geo_entity_graph', label: 'Brand/entity consistency: same name, description and sameAs across site, LinkedIn, Wikidata, Crunchbase, GitHub', priority: 'high' },
      { id: 'geo_brand_mentions', label: 'Brand mentions on third-party sources AI cites (Reddit, Wikipedia, YouTube, review sites, industry press, listicles)', priority: 'high' },
      { id: 'geo_prompt_research', label: 'Prompt research: list the real questions users ask ChatGPT/Perplexity/Gemini/AI Overviews in this niche', priority: 'medium' },
      { id: 'geo_visibility_test', label: 'Citation, share-of-voice and sentiment tracked per engine (ChatGPT, Perplexity, Gemini, Copilot, Claude, AI Overviews/AI Mode)', priority: 'high' },
      { id: 'geo_ai_overviews', label: 'Eligible for Google AI Overviews/AI Mode: indexed, snippet-eligible (no nosnippet), helpful, well structured', priority: 'high' },
      { id: 'geo_comparison', label: 'Comparison, "best X for Y", alternatives and vs. pages with transparent, balanced tables', priority: 'medium' },
      { id: 'geo_unique_value', label: 'Information gain: unique data, original research, proprietary examples that LLMs cannot get elsewhere', priority: 'high' },
      { id: 'geo_structure', label: 'Clean semantic HTML: headings, lists, tables, descriptive anchors; no key content hidden in tabs or images only', priority: 'medium' },
      { id: 'geo_referral_tracking', label: 'AI referral traffic tracked in analytics (chatgpt.com, perplexity.ai, gemini, copilot referrers; UTM)', priority: 'medium' },
      { id: 'geo_updated_dates', label: 'Visible published/updated dates and changelog (recency is a strong citation signal)', priority: 'medium' },
      { id: 'geo_negative_check', label: 'Audit what AI says about the brand; fix hallucinations or outdated facts at the source (site, profiles, press)', priority: 'medium' },
      { id: 'geo_multimodal', label: 'Images, charts and video have descriptive text and transcripts so multimodal models can use them', priority: 'low' },
      { id: 'geo_api_feeds', label: 'Product/pricing/inventory feeds and public docs available for AI agents and shopping surfaces (Merchant Center)', priority: 'low' },
    ],
  },
  {
    id: 'analytics', label: 'Analytics & Monitoring', icon: 'bar-chart',
    items: [
      { id: 'an_gsc', label: 'Google Search Console verified (domain property); sitemaps, performance, indexing and CWV reviewed monthly', priority: 'high' },
      { id: 'an_ga4', label: 'GA4 configured with key events/conversions and organic landing-page reporting', priority: 'medium' },
      { id: 'an_bing', label: 'Bing Webmaster Tools verified (also feeds Copilot and ChatGPT search)', priority: 'medium' },
      { id: 'an_rank', label: 'Rank tracking for target keywords by location and device', priority: 'medium' },
      { id: 'an_alerts', label: 'Alerts for traffic drops, indexing problems and 5xx errors', priority: 'low' },
      { id: 'an_kpi', label: 'KPIs defined: organic clicks, CTR, conversions, share of voice, AI citations', priority: 'medium' },
      { id: 'an_core_updates', label: 'Algorithm/core update impact reviewed', priority: 'low' },
    ],
  },
];

const LOOP = {
  FREE_PASSES: 1,
  EXTRA_PASSES_AFTER_CONFIRM: 2,
  // Founder mode: aminDamon runs his own multi-department company (build -> review -> fix), so more hand-offs run without
  // asking; the user's confirmation is still needed beyond this, then EXTRA_PASSES_AFTER_CONFIRM more. Was 5: with the
  // review capped at 2 rounds per request (orchestrator FOUNDER_REVIEW_ROUNDS) a longer free chain was mostly rework.
  // Not lower: unattended auto-task runs wait for a confirmation beyond this.
  FOUNDER_FREE_PASSES: 4,
  // Autopilot mode (autopilot-store.js): nobody is there to confirm, so a run gets this many hand-offs (plus
  // EXTRA_PASSES_AFTER_CONFIRM, confirmed automatically). The weekly token budget is the real limit.
  AUTOPILOT_FREE_PASSES: 8,
};

// How many prompts (tasks) one session may run at the same time. Each task gets its own agent slot.
const MAX_CONCURRENT_TASKS = 2;
// Across ALL chats/sessions of the app (each running task has its own agent processes: RAM and credits add up).
const MAX_TOTAL_TASKS = 6;

const IPC = {
  SESSIONS_LIST: 'sessions:list',
  SESSION_CREATE: 'sessions:create',
  SESSION_RENAME: 'sessions:rename',
  SESSION_SELECT: 'sessions:select',
  SESSION_DELETE: 'sessions:delete',
  SESSION_PIN: 'sessions:pin', // (id, pinned) -> { ok, pinned }
  SESSION_SET_POWER: 'sessions:setPower', // (id, 'low'|'medium'|'high') -> { ok, power } (per chat, see main/power-level.js)
  SESSION_UPDATED: 'sessions:updated', // main -> renderer { sessionId, patch } (e.g. auto-suggested title)
  // Goal mode (one goal per chat, see src/main/goal-store.js). Every handler returns { ok, goal } | { ok:false, error[, code] }.
  GOAL_GET: 'goal:get', // (sessionId) -> { ok, goal|null }
  GOAL_START: 'goal:start', // ({ sessionId, text, budgetUsd? }) -> { ok, goal }; starts the runGoal loop in the background (API-key providers need budgetUsd: code BUDGET_REQUIRED)
  GOAL_PAUSE: 'goal:pause', // ({ sessionId }) -> { ok, goal }; pauses ('user') and cancels the iteration in flight
  GOAL_RESUME: 'goal:resume', // ({ sessionId }) -> { ok, goal }; refuses while the cap is reached (raise it first)
  GOAL_CANCEL: 'goal:cancel', // ({ sessionId }) -> { ok, goal }; ends the goal for good
  GOAL_RAISE_BUDGET: 'goal:raise-budget', // ({ sessionId, budgetUsd }) -> { ok, goal }; budgetUsd null = no cap; a goal paused for 'budget' resumes if there is room
  GOAL_ANSWER: 'goal:answer', // ({ sessionId, answer }) -> { ok, goal }; answers aminDamon's GOAL_QUESTION and continues
  GOAL_UPDATE: 'goal:update', // main -> renderer { sessionId, goal|null }: any change of a goal (status, spend, steps, agents)
  GOAL_BUDGET_REACHED: 'goal:budget-reached', // main -> renderer { sessionId, spentUsd, budgetUsd }: the loop stopped on the spending cap
  // Founder mode (founder-store.js): per-project company that aminDamon builds and trains himself.
  FOUNDER_GET: 'founder:get', // ({ projectPath }) -> { ok, state|null, limits }
  FOUNDER_SET_MODE: 'founder:set-mode', // ({ projectPath, enabled }) -> { ok, state }; refused while a task/goal of the project runs
  FOUNDER_EXPLAIN: 'founder:explain', // ({ projectPath, agentId, lang: 'fa'|'en', force }) -> { ok, text, cached }; any agent, classic or founder
  FOUNDER_REFLECT: 'founder:reflect', // ({ projectPath }) -> { ok, message }: consolidate the project's memory now
  FOUNDER_ACTION: 'founder:action', // ({ projectPath, id, status: 'done'|'dismissed'|'open', note }) -> { ok, action }
  FOUNDER_AUTO_TASK: 'founder:auto-task', // ({ projectPath, id, decision: 'approve'|'reject'|'pause'|'resume'|'run_now'|'cancel_run_now'|'delete' }) -> { ok, task }
  FOUNDER_FIRE: 'founder:fire', // ({ projectPath, employeeId }) -> { ok }: the user lets an employee go
  FOUNDER_FORGET: 'founder:forget', // ({ projectPath, employeeId|null, memoryId }) -> { ok }: drop one learned item
  FOUNDER_CARD: 'founder:card', // ({ projectPath, employeeId }) -> { ok, employee, department, skills[] (installed files) }
  FOUNDER_CHANGED: 'founder:changed', // main -> renderer { projectPath }: the company or its memory changed
  // Autopilot mode (autopilot-store.js / autopilot-main.js): one mission per project, run by aminDamon without approvals.
  // FOUNDER_SET_MODE takes { mode: 'classic'|'founder'|'autopilot' } to switch into it.
  AUTOPILOT_GET: 'autopilot:get', // ({ projectPath }) -> { ok, state|null, limits }
  AUTOPILOT_START: 'autopilot:start', // ({ projectPath, title?, brief, briefName, budgetTokens, durationHours, power, maxWeeklyPct?, fiveHourGuard? }) -> { ok, state } (starts with the assessment)
  AUTOPILOT_UPDATE: 'autopilot:update', // ({ projectPath, title?, brief?, briefName?, budgetTokens?, durationHours?, power?, maxWeeklyPct?, fiveHourGuard? }) -> { ok, state }
  AUTOPILOT_CONTROL: 'autopilot:control', // ({ projectPath, action: 'pause'|'resume'|'finish'|'stop'|'accept'|'reassess'|'extend', hours? (extend) }) -> { ok, state }
  AUTOPILOT_EXPORT: 'autopilot:export', // ({ projectPath, missionId? }) -> { ok, path } | { ok, canceled }: mission + reports as Markdown
  AUTOPILOT_CHANGED: 'autopilot:changed', // main -> renderer { projectPath }
  AUTOPILOT_ACCOUNT: 'autopilot:account-refresh', // ({ projectPath }) -> { ok, account }: read the Claude 5-hour/weekly limits now (usage-calibration.js)
  AUTOPILOT_ADVISOR_GET: 'autopilot:advisor-get', // ({ projectPath }) -> { ok, advisor: { model, defaultModel, models, messages, busy } }
  AUTOPILOT_ADVISOR_SEND: 'autopilot:advisor-send', // ({ projectPath, text, attachments?: [{ name, text }], draft? }) -> { ok, message, advisor }
  AUTOPILOT_ADVISOR_MODEL: 'autopilot:advisor-model', // ({ projectPath, model|null }) -> { ok, advisor }
  AUTOPILOT_ADVISOR_RESET: 'autopilot:advisor-reset', // ({ projectPath }) -> { ok, advisor }: a new conversation
  AUTOPILOT_ADVISOR_COMPACT: 'autopilot:advisor-compact', // ({ projectPath }) -> { ok, advisor }: summarise the chat, continue from the summary
  AUTOPILOT_ADVISOR_APPLY: 'autopilot:advisor-apply', // ({ projectPath, messageId, target: 'form'|'mission' }) -> { ok, proposal, state? }
  AUTOPILOT_ADVISOR_SAVE: 'autopilot:advisor-save', // ({ projectPath, messageId }) -> { ok, path } | { ok, canceled }: save the proposed brief as .md
  AUTOPILOT_ADVISOR_CHANGED: 'autopilot:advisor-changed', // main -> renderer { projectPath }
  SETTINGS_GET: 'settings:get',
  SETTINGS_SET: 'settings:set',
  TOOLS_CHECK: 'tools:check',
  PICK_FOLDER: 'dialog:pick-folder',
  SEND_PROMPT: 'agent:sendPrompt',
  PROGRESS: 'agent:progress',
  CONFIRMATION_REQUIRED: 'agent:confirmationRequired',
  CONFIRMATION_RESPONSE: 'agent:confirmationResponse',
  CLEAR_CONTEXT: 'agent:clearContext',
  AGENT_SET_DISABLED: 'agent:setDisabled', // (agentId, disabled) -> { ok, disabledAgents }
  EMAIL_STATUS: 'email:status', // () -> { ok, connected, email, clientId, readEnabled, encryption }
  EMAIL_CONNECT: 'email:connect', // ({ clientId, clientSecret? }) -> status | { ok:false, error }; opens the browser for Google consent
  EMAIL_DISCONNECT: 'email:disconnect', // () -> status; revokes the token and deletes the stored credentials
  EMAIL_SET_READ: 'email:setRead', // (boolean) -> status; lets the marketing agent read mail
  UMAMI_STATUS: 'umami:status', // () -> { ok, connected, url, websiteId }
  UMAMI_CONNECT: 'umami:connect', // ({ url, token, websiteId }) -> status | { ok:false, error }; validates via GET /api/me
  UMAMI_DISCONNECT: 'umami:disconnect', // () -> status; clears the stored token
  LICENSE_STATUS: 'license:status', // () -> { enforced, ok, state, reason, creditsMc, credits, expiresAt, resetAt?, plan?, features? }; read-only, no plan/decision logic in the renderer
  // Shared projects (one fixed Damon server, see src/main/server-link.js DEFAULT_SERVER_URL). A folder opened in the app IS
  // a project; inviting someone by username lazily turns it into a server project (the inviter becomes owner). The cabinet
  // data lives behind the server's API, so every member sees every change (src/main/server-sync.js pushes them live),
  // while each member keeps their own folder path on their own computer. The renderer never supplies a serverUrl or a
  // server password: identity is whoever is logged into the app (src/main/auth.js). Every handler returns
  // { ok:false, error[, needsLogin] } on failure; tokens never reach the renderer.
  SERVER_STATUS: 'server:status', // (projectPath?) -> { ok, encryption, accounts:[{ serverUrl, username, displayName, userId }] (at most one, auto-provisioned), binding:{ serverUrl, projectId, role }|null }
  SERVER_SIGN_IN: 'server:signIn', // ({ username, password, register?, displayName? }) -> status; unused by the UI (identity is automatic), kept for scripted/manual use
  SERVER_SIGN_OUT: 'server:signOut', // ({}) -> status; bindings are kept
  SERVER_MEMBERS: 'server:members', // ({ projectPath }) -> { ok, binding, members:[{ userId, username, displayName, role }], invites:[pending, owner only] }; a not-yet-shared folder -> { ok, binding:null, members:[], invites:[] }
  SERVER_INVITE: 'server:invite', // ({ projectPath, username }) -> { ok, invite, shared, skipped }; username only (role is editor). First invite creates + binds the server project and copies existing local cabinet up
  SERVER_REVOKE_INVITE: 'server:revokeInvite', // ({ projectPath, inviteId }) -> { ok }; owner only
  SERVER_REMOVE_MEMBER: 'server:removeMember', // ({ projectPath, userId }) -> { ok, left, ...status }; owner removes anyone, a member can leave (left:true unbinds)
  SERVER_INBOX: 'server:inbox', // ({}) -> { ok, invites:[{ id, role, project:{id,name}, inviter:{username,displayName} }] }
  SERVER_ACCEPT_INVITE: 'server:acceptInvite', // ({ inviteId, projectPath }) -> { ok, project }; projectPath = the folder the invitee picked on THIS computer (must not already be shared); emits cabinet:changed
  SERVER_DECLINE_INVITE: 'server:declineInvite', // ({ inviteId }) -> { ok }
  SERVER_INVITES_CHANGED: 'server:invitesChanged', // main -> renderer, no payload: the inbox changed (new / revoked invite); re-run SERVER_INBOX
  SERVER_MEMBERS_CHANGED: 'server:membersChanged', // main -> renderer { projectPath }: members / roles / invites of a shared project changed
  SERVER_ACCESS_LOST: 'server:accessLost', // main -> renderer { projectPath }: removed from the project (or it was deleted); the folder is local again
  BLOG_GET_CONFIG: 'blog:getConfig', // (projectPath) -> { ok, config|null, enabled }
  BLOG_GET_FORMAT: 'blog:getFormat', // (projectPath) -> { ok, format|null }
  BLOG_SET_FORMAT: 'blog:setFormat', // (projectPath, format|null) -> { ok, format }; null removes it
  BLOG_SET_CONFIG: 'blog:setConfig', // (projectPath, config|null) -> { ok, config, enabled }; null removes the entry (blog disabled)
  COMPRESS_CONTEXT: 'agent:compressContext', // (sessionId) -> { ok, results: [{ agent, status, before, after }], contextUsage }
  UPDATE_STATUS: 'update:status', // invoke () -> status; also the push event name: { state: idle|checking|downloading|downloaded|not-available|error|disabled, version?, percent?, error?, reason? }
  UPDATE_CHECK: 'update:check', // invoke () -> status; user-initiated check (errors are shown only for this one)
  UPDATE_INSTALL: 'update:install', // invoke () -> { ok, error? }; silent quitAndInstall, only valid in state 'downloaded' (user click)
  INVIDEO_STATE: 'invideo:state', // invoke () -> { status: not-installed|installing|installed|failed, step, version, binPath, installDir, error, log, logDropped, pinnedVersion }
  INVIDEO_INSTALL: 'invideo:install', // invoke () -> { ok, alreadyRunning, state }; starts the pinned, non-global install into <userData>/invideo-cli (no-op if already installing)
  INVIDEO_CANCEL: 'invideo:cancel', // invoke () -> { ok, state }; cancels an in-progress install, cleaning up partial files
  INVIDEO_CHANGED: 'invideo:changed', // main -> renderer, no payload: install state changed; re-run INVIDEO_STATE
  INVIDEO_MCP_STATUS: 'invideo-mcp:status', // invoke () -> { ok, registered, url, urlOk }; reads ~/.claude.json
  INVIDEO_MCP_CHECK: 'invideo-mcp:check', // invoke () -> status + state connected|needs-auth|failed|unknown (runs `claude mcp get invideo`, a few seconds)
  INVIDEO_MCP_REGISTER: 'invideo-mcp:register', // invoke () -> { ok, already?, error? }; fixed `claude mcp add --transport http --scope user invideo <url>`
  INVIDEO_MCP_AUTHORIZE: 'invideo-mcp:authorize', // invoke () -> { ok, manual?, error? }; opens a terminal on `claude /mcp` (OAuth opens the browser)
  INVIDEO_MCP_OPEN_SITE: 'invideo-mcp:open-site', // invoke () -> { ok }; opens https://invideo.io in the browser
  ELEVENLABS_MCP_STATUS: 'elevenlabs-mcp:status',
  ELEVENLABS_MCP_CHECK: 'elevenlabs-mcp:check',
  ELEVENLABS_MCP_REGISTER: 'elevenlabs-mcp:register',
  ELEVENLABS_MCP_AUTHORIZE: 'elevenlabs-mcp:authorize',
  ELEVENLABS_MCP_OPEN_SITE: 'elevenlabs-mcp:open-site',
  // Stock media + captions API keys (video agent); keys are stored encrypted and never returned to the renderer
  MEDIA_KEYS_STATUS: 'media-keys:status', // () -> { ok, providers: { pexels, pixabay, freesound, elevenlabs: bool } }
  MEDIA_KEYS_SAVE: 'media-keys:save', // ({ provider, key }) -> status (+ warning when unverified) | { ok:false, error }
  MEDIA_KEYS_REMOVE: 'media-keys:remove', // ({ provider }) -> status
  MEDIA_KEYS_OPEN_SITE: 'media-keys:open-site', // ({ provider }) -> { ok }; opens the provider's API key page
  RESOURCE_SUBSCRIBE: 'resource:subscribe', // () -> { ok, history, last }; sampling runs only while subscribed
  RESOURCE_UNSUBSCRIBE: 'resource:unsubscribe', // () -> { ok }
  RESOURCE_SAMPLE: 'resource:sample', // event: { t, app, agents[], agentsCpu, agentsMem, tokens{sessionId}, queryFailed }
  RESOURCE_HISTORY: 'resource:history', // () -> { ok, history: [{ t, appCpu, appMem, agentsCpu, agentsMem }] } (max 90)
  TASK_STARTED: 'task:started', // { sessionId, taskId, prompt }
  TASK_FINISHED: 'task:finished', // { sessionId, taskId, ok }
  COMMAND_RUN: 'agent:commandRun',
  COMMAND_CANCEL: 'agent:commandCancel',
  FILE_CHANGE: 'agent:fileChange', // { sessionId, taskId, agent, agents, path, kind, status, edits, additions, deletions, diff, truncated, denied }
  FS_LIST: 'fs:list',
  FS_FILES: 'fs:files',
  FS_READ: 'fs:read',
  FS_READ_BINARY: 'fs:readBinary',
  FS_MUTATE: 'fs:mutate', // { projectPath, action: createFolder|createFile|rename|move|delete|write|zip|unzip, rel, name?, destRel?, content?, expectedMtimeMs? } -> { ok, cancelled?, result }
  FS_IMPORT: 'fs:import', // { projectPath, rel, paths? } -> { ok, cancelled?, results: [{ ok, rel?, name?, error? }] }. No `paths`: opens a native multi-file picker first.
  ATTACH_SAVE_IMAGE: 'attachments:saveImage',
  PROVIDER_DETECT: 'provider:detect', // () -> { ok, state: { choice, active, activeReady, providers, checkedAt } }
  PROVIDER_LIMITS: 'provider:limits', // (claude|codex) -> account quota windows and optional credit balance
  PROVIDER_SET: 'provider:set', // (choice: auto|claude|codex) -> { ok, state }
  PROVIDER_LOGIN: 'provider:login', // (providerId) -> { ok, error?, openModal? } (opens a terminal, or signals the renderer to open the API key modal)
  PROVIDER_CHANGED: 'provider:changed', // event: state
  // Generic, provider-parameterized key storage (anthropic, openai-compatible, google-genai - see providers/index.js's API_KEY_PROVIDER_IDS).
  API_KEY_STATUS: 'apiKey:status', // (providerId) -> { ok, hasKey, encryption, preset, baseURL }
  API_KEY_SET: 'apiKey:set', // (providerId, key, extra?: {preset?, baseURL?}) -> { ok, hasKey, encryption, preset, baseURL, error? }
  API_KEY_CLEAR: 'apiKey:clear', // (providerId) -> { ok, hasKey, encryption, preset, baseURL }
  API_KEY_PRESETS: 'apiKey:presets', // () -> { ok, presets: [{id, label, baseURL, defaultModels}] } (providers/openai-presets.js)
  // Earlier single-provider channels (anthropic only); kept as aliases of API_KEY_* above.
  ANTHROPIC_KEY_STATUS: 'anthropic:keyStatus', // () -> { ok, hasKey, encryption }
  ANTHROPIC_KEY_SET: 'anthropic:keySet', // (key) -> { ok, hasKey, encryption, error? }
  ANTHROPIC_KEY_CLEAR: 'anthropic:keyClear', // () -> { ok, hasKey, encryption }
  // Local user login (src/main/auth.js). Every other invoke channel answers { ok:false, code:'AUTH_REQUIRED' } until a user is signed in.
  AUTH_STATE: 'auth:state', // () -> { users: [{id, username, needsSetup}], unlocked, user, username }
  AUTH_LOGIN: 'auth:login', // (username, password) -> { ok, ...state } | { ok:false, code: BAD_CREDENTIALS|SETUP_REQUIRED|LOCKED, retryAfterMs?, attemptsLeft? }
  AUTH_REGISTER: 'auth:register', // (username, email, password): new account with its own empty data store; signs in
  AUTH_SETUP: 'auth:setup', // (username, newPassword): forced first-login password; only while the user has none
  AUTH_CHANGE: 'auth:change', // (oldPassword, newPassword) for the signed-in user
  AUTH_LOGOUT: 'auth:logout',
  SKILLS_LIST: 'skills:list', // { projectPath? } -> { ok, result: [{ provider, scope, name, title, description, enabled, legacy, dir }] }
  SKILLS_SET_ENABLED: 'skills:setEnabled', // { provider: 'claude', scope, projectPath?, name, enabled } -> { ok, result }
  SKILLS_CREATE: 'skills:create', // { target: claude|codex, scope, projectPath?, name, description?, body } -> { ok, result: { dir } } (user only)
  SKILLS_SYNC: 'skills:sync', // { from, to, scope, projectPath?, name, overwrite? } -> { ok, result: { dir } }
  // Employee card (click a desk): overview + the employee's own skills (agent-catalog.js / agent-skills.js).
  AGENT_CARD_GET: 'agentCard:get', // { agentId, projectPath? } -> { ok, result }; installed skill rows include scope
  AGENT_CARD_INSTALL_SKILL: 'agentCard:installSkill', // { agentId, skillId } -> { ok, message }; skillId is a catalog id, the source is never taken from the renderer
  AGENT_CARD_REMOVE_SKILL: 'agentCard:removeSkill', // { agentId, name, scope?, projectPath? } -> { ok, message }; only the selected folder goes to the OS trash
  MODELS_GET: 'models:get', // (sessionId) -> { ok, provider, list: [{id,label}], effortList: [{id,label}], amin: {id,label,effort}, agents: { [agent]: { id, label, effort, effortLabel } } }
  MODELS_CHANGED: 'models:changed', // event { sessionId } an agent's model OR effort was chosen for this chat (reused for both)
  MODEL_CATALOG_GET: 'models:catalogGet', // (providerId, { force }?) -> { ok, models: [{id,label,contextLength,pricing}], enabled: [id...] } | { ok:false, error }
  MODEL_CATALOG_SET_ENABLED: 'models:catalogSetEnabled', // (providerId, modelId, enabled) -> { ok, enabled: [id...] }
  MODELS_SET_CHOICE: 'models:setChoice', // (sessionId, agent, modelId|null) -> { ok } — user's direct pick (e.g. aminDamon's default model from the enabled catalog)
};

/** Models the user may pick per agent, by active provider (Claude Code -> Claude, Codex -> OpenAI). */
const MODEL_CATALOG = {
  claude: [
    { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
    { id: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
    { id: 'claude-sonnet-5', label: 'Claude Sonnet 5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-opus-4-1', label: 'Claude Opus 4.1' },
    { id: 'claude-opus-5', label: 'Claude Opus 5' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
  ],
  codex: [ // Also offer these models when the CLI catalog omits them.
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
    { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
  ],
};
MODEL_CATALOG.anthropic = MODEL_CATALOG.claude; // same model ids, called directly via the Messages API instead of the CLI
// openai-compatible spans many presets (OpenRouter/OpenAI/DeepSeek/Groq/Together/custom - see providers/openai-presets.js)
// with no single fixed model list; this is a starting suggestion list only - the UI also allows free-text model entry for this provider.
MODEL_CATALOG['openai-compatible'] = [
  { id: 'gpt-5', label: 'GPT-5' },
  { id: 'gpt-5-mini', label: 'GPT-5 mini' },
  { id: 'openai/gpt-5', label: 'OpenRouter: GPT-5' },
  { id: 'anthropic/claude-sonnet-5-5', label: 'OpenRouter: Claude Sonnet 5.5' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat' },
  { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner' },
];
MODEL_CATALOG['google-genai'] = [
  { id: 'gemini-3-pro', label: 'Gemini 3 Pro' },
  { id: 'gemini-3-flash', label: 'Gemini 3 Flash' },
];
const MODEL_DEFAULT_LABEL = 'Default'; // Codex with no explicit model: the CLI's own default

/** Effort levels the user may pick per agent, by active provider. Claude Code supports all 5; Codex collapses xhigh/max into high (see providers/codex-runtime.js EFFORT map). */
const EFFORT_LEVELS = {
  claude: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
    { id: 'xhigh', label: 'Extra high' },
    { id: 'max', label: 'Max' },
  ],
  codex: [
    { id: 'low', label: 'Low' },
    { id: 'medium', label: 'Medium' },
    { id: 'high', label: 'High' },
  ],
};
EFFORT_LEVELS.anthropic = EFFORT_LEVELS.claude;
// openai-compatible / google-genai runtimes don't map an effort level to a reasoning parameter (yet) -
// only to the same low/medium/high... -> max-output-tokens budget every API-key runtime uses (see
// providers/api-key-shared.js's EFFORT_BUDGET), so they share Claude's level list rather than offering none.
EFFORT_LEVELS['openai-compatible'] = EFFORT_LEVELS.claude;
EFFORT_LEVELS['google-genai'] = EFFORT_LEVELS.claude;
const EFFORT_DEFAULT_LABEL = 'Default'; // profile's own effort (or none)

/**
 * What aminDamon may pick on its own per task (cost saving). Anything outside these lists is ignored and the agent keeps
 * its current / profile model and effort. Ordered cheapest first. No xhigh/max (project policy).
 * `heavy` models (Opus/Fable) are NOT in the normal list: they are honored only when aminDamon's routing decision carries
 * "heavy": true (the user explicitly asked for that model, or the task is very heavy) — see orchestrator.js applyPick.
 * `floor` pins an agent to a model set: aminDamon's pick for that agent is honored only inside it (no "heavy" flag needed),
 * so the router can never move it down to sonnet/haiku. Only the user's explicit "requested_model" bypasses it.
 * video is a creative agent: Opus 5.5 by default (agent-profiles.js), Fable 5.2 for heavy creative work.
 */
const AUTO_PICK = {
  claude: {
    models: ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-sonnet-5-5'],
    heavy: ['claude-opus-5-5', 'claude-fable-5-2'],
    floor: { video: ['claude-opus-5-5', 'claude-fable-5-2'] },
    efforts: ['low', 'medium', 'high'],
  },
  codex: { models: [], efforts: ['low', 'medium', 'high'] },
};
AUTO_PICK.anthropic = AUTO_PICK.claude;
AUTO_PICK['openai-compatible'] = { models: ['gpt-5-mini', 'gpt-5'], efforts: ['low', 'medium', 'high'] };
AUTO_PICK['google-genai'] = { models: ['gemini-3-flash', 'gemini-3-pro'], efforts: ['low', 'medium', 'high'] };

const TOKEN_BUDGET_DEFAULT = 100000;
const TOKEN_WARNING_LEVELS = { CAUTION: 0.5, WARNING: 0.75, CRITICAL: 0.9 };
const TOKEN_COST_PER_1K = 0.003; // rough estimate
const ELEVENLABS_MCP = { name: 'elevenlabs', url: 'https://api.elevenlabs.io/v1/mcp', site: 'https://elevenlabs.io/mcp' };
// Remote (HTTP + OAuth) MCP servers the app knows by their official address. A founder employee can be granted one
// (mcp_add with "source":"connector"); it then reuses the user's own Claude Code registration and login.
const MCP_CONNECTORS = {
  elevenlabs: { ...ELEVENLABS_MCP, label: 'ElevenLabs', use: 'speech/narration, voices, music, sound effects, transcription, images and video' },
  invideo: { name: 'invideo', url: 'https://mcp.invideo.io/mcp', site: 'https://invideo.io', label: 'invideo', use: 'AI video projects, timelines and exports' },
};

module.exports = {
  AGENTS, AGENT_COLORS, AGENT_IDS, TARGET_AGENTS, SEO_CHECKLIST_CATEGORIES, LOOP, MAX_CONCURRENT_TASKS, MAX_TOTAL_TASKS, IPC,
  TOKEN_BUDGET_DEFAULT, TOKEN_WARNING_LEVELS, TOKEN_COST_PER_1K, MODEL_CATALOG, MODEL_DEFAULT_LABEL, EFFORT_LEVELS, EFFORT_DEFAULT_LABEL, AUTO_PICK, ELEVENLABS_MCP, MCP_CONNECTORS,
};
