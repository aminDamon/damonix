import React from 'react';

const RTL_RE = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/;

/** True if the text contains Persian/Arabic script. */
export function detectRTL(text) {
  return RTL_RE.test(String(text || ''));
}

export const dirOf = (text) => (detectRTL(text) ? 'rtl' : 'ltr');

/** Flatten React children to plain text (for per-block direction detection). */
export function nodeText(node) {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (React.isValidElement(node)) return nodeText(node.props.children);
  return '';
}
