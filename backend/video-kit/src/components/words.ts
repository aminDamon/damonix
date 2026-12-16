// Word-level splitting that is safe for Persian: letters only join INSIDE a word, so animating whole words keeps the
// script intact. Never split further than this (no letter-by-letter motion anywhere in the kit).

const RTL_CHARS = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
const LATIN_CHARS = /[A-Za-z]/;

export const isRtlText = (text: string): boolean => RTL_CHARS.test(text);

export const splitWords = (text: string): string[] => text.split(/[ \t\r\n]+/).filter(Boolean);

export type Run = {ltr: boolean; indexes: number[]};

/**
 * Groups word indexes into runs. Each word is its own inline-block, which the bidi algorithm treats as a neutral
 * object: inside an RTL line, two English words would swap places. So neighbouring Latin words (and the numbers
 * between them) share one dir="ltr" run.
 */
export const wordRuns = (words: string[], rtl: boolean): Run[] => {
  const isLatin = (w: string) => LATIN_CHARS.test(w) && !RTL_CHARS.test(w);
  const isNeutral = (w: string) => !LATIN_CHARS.test(w) && !RTL_CHARS.test(w);
  const runs: Run[] = [];
  let i = 0;
  while (i < words.length) {
    if (!rtl || !isLatin(words[i])) {
      runs.push({ltr: false, indexes: [i]});
      i++;
      continue;
    }
    let end = i;
    for (let j = i + 1; j < words.length && (isLatin(words[j]) || isNeutral(words[j])); j++) {
      if (isLatin(words[j])) end = j;
    }
    runs.push({ltr: true, indexes: Array.from({length: end - i + 1}, (_, k) => i + k)});
    i = end + 1;
  }
  return runs;
};
