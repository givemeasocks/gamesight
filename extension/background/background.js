import { MSG, PHASE, PLAY_STORE_DETAILS_PATTERN } from '../lib/constants.js';
import { getApiKey, getModel, getMaskAuthor, setLastResult, getLastResult } from '../lib/storage.js';
import { collectReviews } from './collector.js';
import { refineReviews, computeStats } from './refine.js';
import { analyzeAllReviews } from '../lib/gemini.js';
import { detachDebugger } from './scrollAutomation.js';

const SENTIMENT_BATCH_SIZE = 15;

// Bump this string whenever background.js changes and print it on load, so
// it's obvious from the service worker console whether "reload extension"
// actually picked up the new code (MV3 workers don't always hot-swap).
const BUILD_TAG = '2026-08-19-sentiment-retry-3';
console.log('[PlaySight] background service worker loaded — build:', BUILD_TAG);

// Defense in depth: if something outside runPipeline's own try/catch ever
// throws (a bug we haven't caught yet), log it instead of failing silently
// with nothing in the console.
self.addEventListener('unhandledrejection', (e) => {
  console.error('[PlaySight] unhandled rejection:', e.reason);
});
self.addEventListener('error', (e) => {
  console.error('[PlaySight] uncaught error:', e.error || e.message);
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

let currentRun = null; // { tabId, cancelled }

function broadcast(type, payload) {
  chrome.runtime.sendMessage({ type, ...payload }).catch(() => {
    // No listener open (side panel closed) — safe to ignore.
  });
}

class CancelledError extends Error {}

async function runPipeline(tabId, options) {
  currentRun = { tabId, cancelled: false };
  const isCancelled = () => currentRun?.cancelled === true;

  try {
    const tab = await chrome.tabs.get(tabId);
    if (!tab?.url || !PLAY_STORE_DETAILS_PATTERN.test(tab.url)) {
      throw new Error('현재 탭이 플레이스토어 앱 상세 페이지가 아닙니다.');
    }

    const apiKey = await getApiKey();
    if (!apiKey) {
      throw new Error('Gemini API 키가 설정되어 있지 않습니다. 옵션 페이지에서 먼저 입력해주세요.');
    }
    const model = await getModel();
    const maskAuthor = await getMaskAuthor();

    const { reviews: rawReviews, warnings } = await collectReviews(tabId, options, (phase, info) => {
      if (isCancelled()) throw new CancelledError('cancelled');
      broadcast(MSG.PROGRESS, { phase, ...info });
    });

    if (isCancelled()) throw new CancelledError('cancelled');
    if (rawReviews.length === 0) {
      throw new Error('수집된 리뷰가 없습니다. 필터 조건(별점/기간)을 확인하거나 페이지를 새로고침한 뒤 다시 시도해주세요.');
    }

    broadcast(MSG.PROGRESS, { phase: PHASE.REFINING, message: '수집 결과 정제 중...' });
    const cleaned = refineReviews(rawReviews, { maskAuthor });
    const stats = computeStats(cleaned);

    broadcast(MSG.PROGRESS, { phase: PHASE.ANALYZING, analyzed: 0, target: cleaned.length, message: `감성분석 중 0 / ${cleaned.length}` });
    const { results: sentimentMap, warnings: sentimentWarnings } = await analyzeAllReviews(
      apiKey,
      model,
      cleaned,
      SENTIMENT_BATCH_SIZE,
      (done, total, message) => {
        if (isCancelled()) throw new CancelledError('cancelled');
        broadcast(MSG.PROGRESS, { phase: PHASE.ANALYZING, analyzed: done, target: total, message: message || `감성분석 중 ${done} / ${total}` });
      }
    );
    warnings.push(...sentimentWarnings);

    const analyzed = cleaned.map((r) => {
      const s = sentimentMap.get(r.id);
      return {
        ...r,
        sentiment: s?.sentiment || 'unknown', // no map entry = batch failed even after retries, not "genuinely neutral"
        confidence: s?.confidence ?? null,
        ratingMismatch: s?.ratingMismatch || false
      };
    });

    const sentimentCounts = { positive: 0, negative: 0, neutral: 0, unknown: 0 };
    let mismatchCount = 0;
    for (const r of analyzed) {
      sentimentCounts[r.sentiment] = (sentimentCounts[r.sentiment] || 0) + 1;
      if (r.ratingMismatch) mismatchCount += 1;
    }

    const result = {
      appUrl: tab.url,
      appTitle: tab.title || '',
      generatedAt: new Date().toISOString(),
      options,
      stats,
      sentimentCounts,
      mismatchCount,
      warnings,
      reviews: analyzed
    };

    await setLastResult(result);
    broadcast(MSG.PROGRESS, { phase: PHASE.DONE, message: '완료' });
    broadcast(MSG.RESULT, { result });
  } catch (e) {
    if (e instanceof CancelledError) {
      broadcast(MSG.PROGRESS, { phase: PHASE.CANCELLED, message: '사용자에 의해 취소되었습니다.' });
    } else {
      console.error('[PlaySight] pipeline failed:', e);
      broadcast(MSG.ERROR, { message: e?.message || String(e) });
    }
  } finally {
    await detachDebugger(tabId);
    currentRun = null;
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return false;

  if (msg.type === MSG.START_COLLECTION) {
    if (currentRun) {
      sendResponse({ ok: false, error: '이미 진행 중인 수집 작업이 있습니다.' });
      return false;
    }
    sendResponse({ ok: true });
    runPipeline(msg.tabId, msg.options);
    return false;
  }

  if (msg.type === MSG.CANCEL_COLLECTION) {
    if (currentRun) currentRun.cancelled = true;
    sendResponse({ ok: true });
    return false;
  }

  if (msg.type === MSG.GET_LAST_RESULT) {
    getLastResult().then((result) => sendResponse({ result }));
    return true;
  }

  return false;
});
