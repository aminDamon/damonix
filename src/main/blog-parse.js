'use strict';
// Parsing of the blog agent's final reply. The article metadata travels as a small JSON line and the body as a raw
// markdown block, so no markdown ever has to be JSON-escaped (one stray quote or newline used to break the whole article):
//
//   BLOG_BRIEF: {"mode":"write","topic":"...","language":"fa","targetWords":1000,"keywords":["..."]}   (optional, validateBlogInput)
//   BLOG_ARTICLE: {"mode":"write","title":"...","slug":"...","metaDescription":"...","keywords":["..."],"outputFile":"blog/x.md"}
//   BLOG_BODY:
//   <raw markdown>
//   BLOG_BODY_END
//
// Legacy replies that still carry `body` inside the BLOG_ARTICLE JSON keep working. Several articles = several
// BLOG_ARTICLE / BLOG_BODY pairs, matched by order.

const { extractMarked } = require('./cabinet-store');

const BODY_RE = /^[ \t]*BLOG_BODY:[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*BLOG_BODY_END[ \t]*$/gm;

// Agents sometimes wrap the whole body in a ```markdown fence; unwrap that (only when it wraps everything).
function unwrapFence(body) {
  const m = /^```(?:markdown|md)?[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/.exec(body.trim());
  return m && !/^```/m.test(m[1]) ? m[1] : body;
}

/**
 * Parse a blog reply.
 * Returns { articles: [object with body merged in], brief: object|null, declared, errors: [string], cleaned }.
 *  - declared: number of BLOG_ARTICLE markers in the text (so callers can tell "no output" from "broken output")
 *  - errors: structural problems only (unparsable JSON, unclosed/orphan BLOG_BODY); schema errors come from validateBlogOutput
 *  - cleaned: the reply without any of the blocks
 */
function parseBlogReply(text) {
  const src = String(text || '');
  const errors = [];

  const bodies = [];
  const withoutBodies = src.replace(BODY_RE, (_m, b) => { bodies.push(unwrapFence(b).trim()); return ''; });
  const opened = (src.match(/^[ \t]*BLOG_BODY:/gm) || []).length;
  if (opened > bodies.length) errors.push(`${opened - bodies.length} BLOG_BODY block(s) are not closed with a BLOG_BODY_END line`);

  const declared = (withoutBodies.match(/BLOG_ARTICLE:\s*\{/g) || []).length;
  const art = extractMarked(withoutBodies, 'BLOG_ARTICLE');
  if (art.objects.length < declared) errors.push(`${declared - art.objects.length} BLOG_ARTICLE block(s) are not valid JSON`);
  if (bodies.length > art.objects.length) errors.push('a BLOG_BODY block has no matching BLOG_ARTICLE line');

  const brief = extractMarked(art.cleaned, 'BLOG_BRIEF');
  const articles = art.objects.map((o, i) => {
    if (o === null || typeof o !== 'object' || Array.isArray(o)) return o;
    return bodies[i] !== undefined ? { ...o, body: bodies[i] } : o; // BLOG_BODY wins over a legacy inline body
  });

  return {
    articles,
    brief: brief.objects.length ? brief.objects[brief.objects.length - 1] : null,
    declared,
    errors,
    cleaned: brief.cleaned,
  };
}

module.exports = { parseBlogReply };
