// PlaySight content script — runs on Play Store app detail pages.
// Responsible only for reading/opening the reviews dialog and parsing whatever
// is currently loaded in the DOM. Scrolling itself is driven by the background
// service worker via chrome.debugger (see background/scrollAutomation.js) —
// Play Store's review list ignores synthetic scroll/wheel events dispatched
// from page JS, so this script cannot "auto-scroll" on its own.

(() => {
  const MSG = {
    OPEN_REVIEW_DIALOG: 'psight:openReviewDialog',
    EXTRACT_LOADED_REVIEWS: 'psight:extractLoadedReviews',
    TRY_SORT_RECENT: 'psight:trySortRecent',
    PING_CONTENT: 'psight:pingContent'
  };

  // --- Selector config -------------------------------------------------
  // Play Store's DOM uses minified/obfuscated class names that Google
  // reshuffles across deploys. Each entry below is tried in order; when the
  // page changes, add a new candidate at the front rather than replacing —
  // that keeps older fallbacks alive for accounts still on a previous build.
  const SELECTORS = {
    version: '2026-08-19', // date these were last verified against a live page
    seeAllReviewsButton: [
      'button' // filtered further by text match below (label text isn't a stable selector on its own)
    ],
    dialog: ['div[role="dialog"]'],
    scroller: ['.fysCi.Vk3ZVd'],
    reviewItem: ['.RHo1pe'],
    author: ['.X5PpBb'],
    date: ['.bp9Aid'],
    bodyText: ['.h3YV2d']
  };

  const SEE_ALL_TEXT = ['리뷰 모두 보기', 'See all reviews'];
  const RATING_ARIA_RE = /별표\s*\d+\s*개\s*만점에\s*(\d+)\s*개를\s*받았습니다|Rated\s+(\d+)\s+stars?\s+out\s+of\s+5/i;
  const KO_DATE_RE = /(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일/;
  const USEFUL_RE = /사용자\s*([\d,]+)\s*명이\s*이\s*리뷰가\s*유용하다고\s*평가함/;
  const DEV_REPLY_RE = /님의\s*답변/;
  const SORT_LABELS = ['관련성순', '최신', '평점', 'Most relevant', 'Newest', 'Rating'];
  const RECENT_LABELS = ['최신순', '최신', 'newest'];

  function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
  }

  function hashReview(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
    return 'r' + (h >>> 0).toString(36);
  }

  function findSeeAllReviewsButton() {
    const candidates = Array.from(document.querySelectorAll('button'));
    return candidates.find((b) => SEE_ALL_TEXT.some((t) => b.textContent.trim() === t)) || null;
  }

  function findDialog() {
    for (const sel of SELECTORS.dialog) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findRatingElsIn(root) {
    return Array.from(root.querySelectorAll('[aria-label]')).filter((el) => RATING_ARIA_RE.test(el.getAttribute('aria-label') || ''));
  }

  function findScroller(dialog) {
    for (const sel of SELECTORS.scroller) {
      const el = dialog.querySelector(sel);
      if (el && el.scrollHeight > el.clientHeight) return el;
    }
    // Generic fallback: scan descendants for a scrollable element that hosts
    // multiple star-rating nodes — this is what makes it "the review list"
    // regardless of what Google names its CSS classes this week.
    const all = Array.from(dialog.querySelectorAll('*'));
    let best = null;
    let bestScore = 0;
    for (const el of all) {
      const style = getComputedStyle(el);
      const scrollable = (style.overflowY === 'auto' || style.overflowY === 'scroll') && el.scrollHeight > el.clientHeight + 10;
      if (!scrollable) continue;
      const score = findRatingElsIn(el).length;
      if (score > bestScore) {
        best = el;
        bestScore = score;
      }
    }
    return best;
  }

  function findSortButton(dialog) {
    return (
      Array.from(dialog.querySelectorAll('[role="button"][aria-label]')).find((el) =>
        SORT_LABELS.includes(el.getAttribute('aria-label'))
      ) || null
    );
  }

  function findReviewItemContainer(ratingEl) {
    // Preferred: known class.
    const known = ratingEl.closest(SELECTORS.reviewItem[0]);
    if (known) return known;
    // Structural fallback: rating lives inside a <header>, whose parent is the item.
    const header = ratingEl.closest('header');
    if (header && header.parentElement) return header.parentElement;
    return ratingEl.parentElement;
  }

  function extractOne(ratingEl) {
    const item = findReviewItemContainer(ratingEl);
    if (!item) return null;

    const ariaLabel = ratingEl.getAttribute('aria-label') || '';
    const ratingMatch = ariaLabel.match(RATING_ARIA_RE);
    const rating = ratingMatch ? Number(ratingMatch[1] || ratingMatch[2]) : null;

    const header = ratingEl.closest('header') || item;
    const authorEl = header.querySelector(SELECTORS.author[0]);
    const author = authorEl ? authorEl.textContent.trim() : (header.textContent.match(/^[^\n]{1,40}/) || [''])[0].trim();

    const dateEl = header.querySelector(SELECTORS.date[0]);
    let dateText = dateEl ? dateEl.textContent.trim() : '';
    if (!KO_DATE_RE.test(dateText)) {
      const m = header.textContent.match(KO_DATE_RE);
      dateText = m ? m[0] : dateText;
    }
    const dm = dateText.match(KO_DATE_RE);
    const date = dm ? `${dm[1]}-${String(dm[2]).padStart(2, '0')}-${String(dm[3]).padStart(2, '0')}` : null;

    const bodyEl = item.querySelector(SELECTORS.bodyText[0]);
    let text = bodyEl ? bodyEl.textContent.trim() : '';
    if (!text) {
      // Fallback: longest direct-child text block that isn't the header/footer.
      let longest = '';
      for (const child of item.children) {
        if (child === header) continue;
        const t = child.textContent.trim();
        if (t.length > longest.length) longest = t;
      }
      text = longest;
    }

    const fullText = item.textContent || '';
    const usefulMatch = fullText.match(USEFUL_RE);
    const usefulCount = usefulMatch ? Number(usefulMatch[1].replace(/,/g, '')) : 0;
    const hasDeveloperReply = DEV_REPLY_RE.test(fullText);

    if (!text) return null; // nothing usable

    const id = hashReview(`${author}|${date}|${text}`);
    return { id, author, date, rating, text, usefulCount, hasDeveloperReply };
  }

  function extractAllLoaded() {
    const dialog = findDialog();
    if (!dialog) return { ok: false, error: 'dialog-not-found', reviews: [] };
    const scroller = findScroller(dialog);
    if (!scroller) return { ok: false, error: 'scroller-not-found', reviews: [] };
    const ratingEls = findRatingElsIn(scroller);
    const seen = new Set();
    const reviews = [];
    for (const el of ratingEls) {
      const r = extractOne(el);
      if (r && !seen.has(r.id)) {
        seen.add(r.id);
        reviews.push(r);
      }
    }
    const rect = scroller.getBoundingClientRect();
    const sortBtn = findSortButton(dialog);
    return {
      ok: true,
      reviews,
      scrollerRect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      atBottom: scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 4,
      sortLabel: sortBtn ? sortBtn.getAttribute('aria-label') : null,
      selectorVersion: SELECTORS.version
    };
  }

  async function openReviewDialog() {
    if (findDialog()) {
      const state = extractAllLoaded();
      return { ok: true, alreadyOpen: true, ...state };
    }

    const btn = findSeeAllReviewsButton();
    if (!btn) {
      return { ok: false, error: 'see-all-button-not-found' };
    }
    btn.scrollIntoView({ block: 'center' });
    await sleep(150);
    btn.click();

    for (let i = 0; i < 20; i++) {
      await sleep(200);
      const dialog = findDialog();
      if (dialog) {
        const scroller = findScroller(dialog);
        if (scroller) {
          const state = extractAllLoaded();
          return { ok: true, ...state };
        }
      }
    }

    // .click() didn't open it (Play Store may ignore untrusted clicks on this
    // control too) — hand back the button's viewport rect so the background
    // worker can retry with a CDP-dispatched trusted click.
    const r = btn.getBoundingClientRect();
    return { ok: false, error: 'dialog-did-not-open', buttonRect: { x: r.x, y: r.y, width: r.width, height: r.height } };
  }

  async function trySortRecent() {
    try {
      const dialog = findDialog();
      if (!dialog) return { ok: false, error: 'dialog-not-found' };
      const sortBtn = findSortButton(dialog);
      if (!sortBtn) return { ok: false, error: 'sort-button-not-found' };
      if (sortBtn.getAttribute('aria-label') === '최신') return { ok: true, alreadySorted: true };

      // Opening the menu tolerates a plain (untrusted) click just fine.
      sortBtn.click();
      await sleep(350);

      const option = Array.from(document.querySelectorAll('[role="menuitemradio"], [role="menuitem"]')).find((el) => {
        const t = (el.textContent || el.getAttribute('aria-label') || '').trim().toLowerCase();
        return RECENT_LABELS.some((l) => t === l.toLowerCase());
      });
      if (!option) return { ok: false, error: 'sort-option-not-found' };
      const r = option.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return { ok: false, error: 'sort-option-not-visible' };

      // Selecting the radio item itself does NOT respond to element.click()
      // (verified live: aria-expanded flips fine on the trigger button, but
      // the menu never closes and the sort never changes from an untrusted
      // click on the item) — hand the rect back so the background worker can
      // click it via chrome.debugger, same trick used for scroll.
      return { ok: true, needsTrustedClick: true, optionRect: { x: r.x, y: r.y, width: r.width, height: r.height } };
    } catch (e) {
      return { ok: false, error: String(e && e.message) };
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return false;
    switch (msg.type) {
      case MSG.PING_CONTENT:
        sendResponse({ ok: true });
        return false;
      case MSG.OPEN_REVIEW_DIALOG:
        openReviewDialog().then(sendResponse);
        return true;
      case MSG.EXTRACT_LOADED_REVIEWS:
        sendResponse(extractAllLoaded());
        return false;
      case MSG.TRY_SORT_RECENT:
        trySortRecent().then(sendResponse);
        return true;
      default:
        return false;
    }
  });
})();
