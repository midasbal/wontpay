/**
 * Recognising "too many requests". The public Pharos gateway was seen to answer code -32011,
 * "cu limit exceeded; Request too fast per second" (2026-12-07). What it answers over its five
 * minute limit has not been seen, so the usual forms are matched too. A revert is never one: a
 * contract can say anything.
 */
const SAYS_LIMITED =
  /cu limit|too fast|rate[ _-]?limit|too many requests|requests? limit|(rate|requests?|qps|capacity)\b[^.]{0,20}\bexceed|exceed(ed|s)?\b[^.]{0,40}\b(rate|requests?|qps|capacity)|throttl/i;

export const limitText = (text: string): boolean =>
  SAYS_LIMITED.test(text) && !/revert|\bgas\b/i.test(text);

export const limitError = (error: { code: number; message: string }): boolean =>
  error.code !== 3 && (error.code === 429 || limitText(String(error.message)));
