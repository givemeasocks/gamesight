import { maskAuthorName } from '../lib/textUtils.js';

/** De-dupe, anonymize, and normalize raw scraped reviews before analysis. */
export function refineReviews(rawReviews, { maskAuthor }) {
  const seen = new Set();
  const cleaned = [];
  for (const r of rawReviews) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    cleaned.push({
      id: r.id,
      author: maskAuthor ? maskAuthorName(r.author) : r.author,
      rating: r.rating,
      text: r.text,
      date: r.date,
      usefulCount: r.usefulCount || 0,
      hasDeveloperReply: !!r.hasDeveloperReply
    });
  }
  return cleaned;
}

export function computeStats(reviews) {
  const total = reviews.length;
  const ratingSum = reviews.reduce((sum, r) => sum + (r.rating || 0), 0);
  const ratingCount = reviews.filter((r) => r.rating != null).length;
  const avgRating = ratingCount ? ratingSum / ratingCount : null;

  const dates = reviews.map((r) => r.date).filter(Boolean).sort();
  return {
    total,
    avgRating: avgRating != null ? Math.round(avgRating * 100) / 100 : null,
    dateFrom: dates[0] || null,
    dateTo: dates[dates.length - 1] || null
  };
}
