'use strict';
// Per-project activation of the blog agent. Stored in settings.blogByProject as
// { [normalizedProjectPath]: { enabled: boolean, ...optional fields } }.
// Projects without an entry (all legacy projects) keep blog disabled.

const MAX_JSON_CHARS = 4000;

function projectKey(projectPath) {
  if (typeof projectPath !== 'string' || !projectPath) return '';
  let k = projectPath.replace(/[\\/]+$/, '');
  if (process.platform === 'win32') k = k.replace(/\//g, '\\').toLowerCase();
  return k;
}

// Validates a user-supplied config object. Returns { ok, value } or { ok:false, error }.
function validateBlogConfig(cfg) {
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return { ok: false, error: 'Config must be a JSON object.' };
  if (typeof cfg.enabled !== 'boolean') return { ok: false, error: '"enabled" must be true or false.' };
  if (JSON.stringify(cfg).length > MAX_JSON_CHARS) return { ok: false, error: `Config is larger than ${MAX_JSON_CHARS} characters.` };
  return { ok: true, value: cfg };
}

function getConfig(settings, projectPath) {
  const map = (settings && settings.blogByProject) || {};
  return map[projectKey(projectPath)] || null;
}

function isBlogEnabled(settings, projectPath) {
  const c = getConfig(settings, projectPath);
  return !!(c && c.enabled === true);
}

// Per-project article JSON format (the "json" item of the blog desk menu). Stored separately from the activation
// config in settings.blogFormatByProject so it can be edited while blog is disabled and never alters "enabled".
// Free-form JSON object describing the blog page of that project (sections, fields, length hints, ...).
const MAX_FORMAT_CHARS = require('../shared/blog-schema').BLOG_LIMITS.FORMAT_MAX_CHARS; // one limit for schema + settings

function validateBlogFormat(fmt) {
  if (!fmt || typeof fmt !== 'object' || Array.isArray(fmt)) return { ok: false, error: 'Format must be a JSON object.' };
  if (Object.keys(fmt).length === 0) return { ok: false, error: 'Format must not be empty.' };
  if (JSON.stringify(fmt).length > MAX_FORMAT_CHARS) return { ok: false, error: `Format is larger than ${MAX_FORMAT_CHARS} characters.` };
  return { ok: true, value: fmt };
}

function getFormat(settings, projectPath) {
  const map = (settings && settings.blogFormatByProject) || {};
  return map[projectKey(projectPath)] || null;
}

// Returns the new settings.blogFormatByProject map (fmt === null removes the entry).
function withFormat(settings, projectPath, fmt) {
  const map = { ...((settings && settings.blogFormatByProject) || {}) };
  const key = projectKey(projectPath);
  if (fmt === null) delete map[key]; else map[key] = fmt;
  return map;
}

module.exports = { projectKey, validateBlogConfig, getConfig, isBlogEnabled, MAX_JSON_CHARS, MAX_FORMAT_CHARS, validateBlogFormat, getFormat, withFormat };
