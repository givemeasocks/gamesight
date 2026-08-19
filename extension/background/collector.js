import { MSG, PHASE } from '../lib/constants.js';
import { attachDebugger, detachDebugger, dispatchTrustedWheel, dispatchTrustedClick } from './scrollAutomation.js';

const MAX_NO_GROWTH_ATTEMPTS = 6;
const WHEEL_TICKS_PER_STEP = 5;
const WHEEL_DELTA_Y = 380;
const WAIT_AFTER_SCROLL_MS = 450;
// Hard ceiling on the scroll loop's wall-clock time. Without this, a case we
// haven't hit stop conditions for (e.g. a hugely popular app that always has
// "one more page" to load) scrolls indefinitely instead of ever finishing —
// better to stop with whatever's been collected than hang until the user
// gives up and reloads the page.
const MAX_COLLECT_DURATION_MS = 4 * 60 * 1000;

function sendToContentOnce(tabId, type, payload) {
  return new Promise((resolve, reject) => {
    chrome.tabs.sendMessage(tabId, { type, ...payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

// content_scripts only auto-inject into tabs that were (re)loaded *after*
// the extension itself was installed/reloaded. A Play Store tab left open
// from before that has no listener yet, so the first sendMessage fails with
// "Could not establish connection. Receiving end does not exist." — inject
// the script on demand and retry once instead of surfacing that as an error.
async function sendToContent(tabId, type, payload) {
  try {
    return await sendToContentOnce(tabId, type, payload);
  } catch (e) {
    if (!/Receiving end does not exist/.test(e.message)) throw e;
    try {
      await chrome.scripting.executeScript({ target: { tabId }, files: ['content/content.js'] });
    } catch (injectErr) {
      throw new Error('콘텐츠 스크립트를 주입하지 못했습니다: ' + injectErr.message);
    }
    try {
      return await sendToContentOnce(tabId, type, payload);
    } catch (retryErr) {
      throw new Error('콘텐츠 스크립트와 연결하지 못했습니다. 플레이스토어 페이지를 새로고침한 뒤 다시 시도해주세요. (' + retryErr.message + ')');
    }
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * @param {number} tabId
 * @param {{maxCount:number, days:number|null, ratingFilter:number[]|null, sortRecent:boolean}} options
 * @param {(phase:string, info:object)=>void} onProgress
 */
export async function collectReviews(tabId, options, onProgress) {
  const warnings = [];

  onProgress(PHASE.OPENING, { message: '플레이스토어 리뷰 패널을 여는 중...' });
  let openResult = await sendToContent(tabId, MSG.OPEN_REVIEW_DIALOG, {});

  if (!openResult?.ok && openResult?.error === 'see-all-button-not-found') {
    throw new Error('"리뷰 모두 보기" 버튼을 찾지 못했습니다. 플레이스토어 앱 상세 페이지에서 실행 중인지 확인해주세요.');
  }

  if (!openResult?.ok && openResult?.error === 'dialog-did-not-open' && openResult.buttonRect) {
    // The plain .click() didn't open the dialog — retry with a CDP-level
    // trusted click at the button's on-screen position.
    warnings.push('일반 클릭으로 리뷰 패널이 열리지 않아 신뢰된 클릭(디버거)으로 재시도했습니다.');
    await attachDebugger(tabId);
    const { x, y, width, height } = openResult.buttonRect;
    await dispatchTrustedClick(tabId, x + width / 2, y + height / 2);
    await sleep(600);
    openResult = await sendToContent(tabId, MSG.OPEN_REVIEW_DIALOG, {});
  }

  if (!openResult?.ok) {
    throw new Error('리뷰 패널을 여는 데 실패했습니다 (' + (openResult?.error || 'unknown') + '). 셀렉터가 변경되었을 수 있습니다.');
  }

  if (options.sortRecent) {
    onProgress(PHASE.SORTING, { message: '최신순 정렬을 적용하는 중...' });
    const sortResult = await sendToContent(tabId, MSG.TRY_SORT_RECENT, {});
    if (!sortResult?.ok) {
      warnings.push('최신순 정렬 자동 적용에 실패했습니다 (기본 정렬로 진행). 기간 필터 정확도가 낮아질 수 있습니다.');
    } else if (sortResult.needsTrustedClick && sortResult.optionRect) {
      // Opening the menu works with a plain click, but selecting the "최신"
      // radio item only responds to trusted input — same as scrolling.
      await attachDebugger(tabId);
      const { x, y, width, height } = sortResult.optionRect;
      await dispatchTrustedClick(tabId, x + width / 2, y + height / 2);
      await sleep(600);
    }
  }

  onProgress(PHASE.COLLECTING, { collected: 0, target: options.maxCount, message: '리뷰 수집 중...' });

  let state = await sendToContent(tabId, MSG.EXTRACT_LOADED_REVIEWS, {});
  if (!state?.ok) {
    throw new Error('리뷰 목록을 읽는 데 실패했습니다 (' + (state?.error || 'unknown') + ').');
  }

  if (options.sortRecent && state.sortLabel !== '최신' && state.sortLabel !== 'Newest') {
    warnings.push('최신순 정렬 적용 여부를 확인하지 못했습니다 (현재 정렬: ' + (state.sortLabel || '알수없음') + '). 기간 필터 정확도가 낮아질 수 있습니다.');
  }

  const cutoffDate = options.days ? new Date(Date.now() - options.days * 86400000).toISOString().slice(0, 10) : null;

  await attachDebugger(tabId);
  let noGrowth = 0;
  let lastCount = state.reviews.length;
  const collectStartedAt = Date.now();

  try {
    while (true) {
      onProgress(PHASE.COLLECTING, {
        collected: state.reviews.length,
        target: options.maxCount,
        message: `${state.reviews.length} / ${options.maxCount}건 수집 중`
      });

      if (state.reviews.length >= options.maxCount) break;

      if (Date.now() - collectStartedAt > MAX_COLLECT_DURATION_MS) {
        warnings.push(
          `수집이 ${Math.round(MAX_COLLECT_DURATION_MS / 60000)}분을 넘어 중단했습니다. 지금까지 모인 ${state.reviews.length}건으로 진행합니다.`
        );
        break;
      }

      if (cutoffDate && options.sortRecent) {
        const oldest = state.reviews.reduce((min, r) => (r.date && (!min || r.date < min) ? r.date : min), null);
        if (oldest && oldest < cutoffDate) break;
      }

      if (state.atBottom) {
        noGrowth += 1;
        if (noGrowth >= 2) break; // confirmed end of list, not just a slow batch
      }

      const rect = state.scrollerRect;
      const cx = rect.x + rect.width / 2;
      const cy = rect.y + rect.height / 2;
      for (let i = 0; i < WHEEL_TICKS_PER_STEP; i++) {
        await dispatchTrustedWheel(tabId, cx, cy, WHEEL_DELTA_Y);
        await sleep(60);
      }
      await sleep(WAIT_AFTER_SCROLL_MS);

      state = await sendToContent(tabId, MSG.EXTRACT_LOADED_REVIEWS, {});
      if (!state?.ok) {
        warnings.push('수집 도중 리뷰 목록을 다시 읽지 못했습니다: ' + (state?.error || 'unknown'));
        break;
      }

      if (state.reviews.length <= lastCount) {
        noGrowth += 1;
      } else {
        noGrowth = 0;
      }
      lastCount = state.reviews.length;

      if (noGrowth >= MAX_NO_GROWTH_ATTEMPTS) {
        warnings.push('스크롤을 반복해도 새 리뷰가 더 로드되지 않았습니다. 목표 건수에 도달하지 못했을 수 있습니다 (셀렉터 버전: ' + (state.selectorVersion || 'unknown') + ').');
        break;
      }
    }
  } finally {
    await detachDebugger(tabId);
  }

  let reviews = state.reviews;
  if (options.ratingFilter && options.ratingFilter.length > 0) {
    const allow = new Set(options.ratingFilter);
    reviews = reviews.filter((r) => r.rating != null && allow.has(r.rating));
  }
  if (cutoffDate) {
    reviews = reviews.filter((r) => !r.date || r.date >= cutoffDate);
  }
  reviews.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  reviews = reviews.slice(0, options.maxCount);

  return { reviews, warnings };
}
