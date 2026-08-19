// Small text helpers shared by background (refining) and content (extraction).
// Kept dependency-free so content.js (classic script, no ES modules) can also
// use a copy of the same logic — see content/content.js for the inlined version.

/** Parse a Korean-locale Play Store date string ("2026년 6월 13일") into an ISO date. */
export function parseKoreanDate(text) {
  if (!text) return null;
  const m = text.match(/(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/);
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

/** Mask an author nickname, keeping only the first visible character. */
export function maskAuthorName(name) {
  if (!name) return '익명';
  const trimmed = name.trim();
  if (trimmed.length <= 1) return trimmed + '*';
  return trimmed[0] + '*'.repeat(Math.min(trimmed.length - 1, 4));
}

/** Cheap stable hash for de-duplicating reviews (author+date+text). */
export function hashReview(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  }
  return 'r' + (h >>> 0).toString(36);
}
