// Pure timing logic of the captions (no React): groups word timings into pages and finds what is on screen.

/** One word of captions.json (written by transcribe_audio or scripts/transcribe-whisper.js). Times in milliseconds. */
export type CaptionWord = {text: string; startMs: number; endMs: number};

export type CaptionPage = {words: CaptionWord[]; startMs: number; endMs: number};

export type PageOptions = {
  maxWords: number;
  /** A pause longer than this starts a new page. */
  maxGapMs?: number;
  /** How long a page stays after its last word (until the next page starts). */
  holdMs?: number;
};

const SENTENCE_END = /[.!?…؟۔]["'»”)]*$/;

export const paginate = (words: CaptionWord[], {maxWords, maxGapMs = 600, holdMs = 500}: PageOptions): CaptionPage[] => {
  const groups: CaptionWord[][] = [];
  let current: CaptionWord[] = [];
  for (const word of words) {
    const prev = current[current.length - 1];
    if (prev && (current.length >= maxWords || word.startMs - prev.endMs > maxGapMs || SENTENCE_END.test(prev.text))) {
      groups.push(current);
      current = [];
    }
    current.push(word);
  }
  if (current.length) groups.push(current);
  return groups.map((group, i) => {
    const next = groups[i + 1];
    const end = group[group.length - 1].endMs + holdMs;
    return {words: group, startMs: group[0].startMs, endMs: next ? Math.min(end, next[0].startMs) : end};
  });
};

export const pageAt = (pages: CaptionPage[], ms: number): CaptionPage | null => pages.find((p) => ms >= p.startMs && ms < p.endMs) ?? null;

/** Index of the word being spoken: the last one that has started. */
export const activeIndex = (page: CaptionPage, ms: number): number => {
  let active = 0;
  page.words.forEach((word, i) => {
    if (ms >= word.startMs) active = i;
  });
  return active;
};
