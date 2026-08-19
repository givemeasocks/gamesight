// Minimal Gemini REST client for Phase 1 sentiment analysis.
// Called from the background service worker (batch sentiment calls) and from
// the options page (connection test) — the API key never leaves the
// extension either way (chrome.storage.local -> fetch straight to Google,
// no proxy).

const API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

// 429 (rate limit) and 5xx (server-side, e.g. "model is currently
// experiencing high demand") are transient — worth a few retries with
// backoff before giving up. 400/401/403/404 are the caller's fault and
// retrying won't help.
const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
// A 429 with this in the body is a quota/billing wall, not a short-lived
// rate limit — retrying (even with backoff) can't succeed until the quota
// resets, so treat it as fatal-for-the-run instead of burning ~50s per
// batch on doomed retries.
const QUOTA_EXCEEDED_RE = /exceeded your current quota|quota exceeded/i;

export class QuotaExceededError extends Error {}
const MAX_ATTEMPTS = 5;
const BASE_RETRY_DELAY_MS = 2000;
const MAX_RETRY_DELAY_MS = 20000;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function retryDelay(attempt) {
  return Math.min(BASE_RETRY_DELAY_MS * 2 ** (attempt - 1), MAX_RETRY_DELAY_MS);
}

const SENTIMENT_SCHEMA = {
  type: 'ARRAY',
  items: {
    type: 'OBJECT',
    properties: {
      id: { type: 'STRING' },
      sentiment: { type: 'STRING', enum: ['positive', 'negative', 'neutral'] },
      confidence: { type: 'NUMBER' },
      rating_mismatch: { type: 'BOOLEAN' }
    },
    required: ['id', 'sentiment', 'confidence', 'rating_mismatch']
  }
};

function buildPrompt(batch) {
  const lines = batch.map(
    (r) => `- id: ${r.id} | 별점: ${r.rating ?? '알수없음'} | 리뷰: ${r.text.replace(/\s+/g, ' ').slice(0, 600)}`
  );
  return [
    '당신은 모바일 게임 리뷰를 분석하는 어시스턴트입니다.',
    '아래 각 리뷰에 대해 감성을 positive/negative/neutral 중 하나로 분류하고, 0~1 사이 confidence(신뢰도)를 매기세요.',
    '"과금 유도", "밸붕"(밸런스 붕괴), "핵/불법 프로그램", "서버 렉/튕김" 같은 게임 도메인 은어의 부정적 뉘앙스를 반영하세요.',
    '별점이 높은데(4~5점) 리뷰 본문이 실제로는 부정적이거나, 별점이 낮은데(1~2점) 본문이 긍정적인 경우 rating_mismatch를 true로 표시하세요. 그 외에는 false로 표시하세요.',
    '각 리뷰의 id를 그대로 반환값에 포함하고, 반환 개수는 입력 개수와 정확히 일치해야 합니다.',
    '',
    '리뷰 목록:',
    ...lines
  ].join('\n');
}

/**
 * @param {string} apiKey
 * @param {string} model
 * @param {{id:string, rating:number|null, text:string}[]} batch up to ~20 reviews
 * @returns {Promise<Map<string, {sentiment:string, confidence:number, ratingMismatch:boolean}>>}
 */
export async function analyzeSentimentBatch(apiKey, model, batch, onRetry) {
  if (!apiKey) throw new Error('Gemini API 키가 설정되어 있지 않습니다. 옵션 페이지에서 입력해주세요.');
  if (batch.length === 0) return new Map();

  const url = `${API_BASE}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const body = {
    contents: [{ role: 'user', parts: [{ text: buildPrompt(batch) }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema: SENTIMENT_SCHEMA,
      temperature: 0.1
    }
  };

  let lastError;
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
    } catch (e) {
      lastError = new Error('Gemini API 호출에 실패했습니다 (네트워크 오류): ' + e.message);
      if (attempt === MAX_ATTEMPTS) throw lastError;
      const delay = retryDelay(attempt);
      if (onRetry) onRetry(attempt, delay, lastError.message);
      await sleep(delay);
      continue;
    }

    if (!res.ok) {
      if (res.status === 401 || res.status === 403) {
        throw new Error('Gemini API 키가 유효하지 않습니다 (401/403). 옵션 페이지에서 키를 다시 확인해주세요.');
      }
      const errText = await res.text().catch(() => '');
      if (res.status === 429 && QUOTA_EXCEEDED_RE.test(errText)) {
        throw new QuotaExceededError(
          'Gemini API 할당량을 초과했습니다. 무료 등급 일일/분당 한도를 다 썼거나 결제 정보가 필요할 수 있어요. ' +
            'Google AI Studio에서 사용량/요금제를 확인한 뒤 나중에 다시 시도해주세요.'
        );
      }
      lastError = new Error(`Gemini API 오류 (${res.status}): ${errText.slice(0, 300)}`);
      if (!RETRYABLE_STATUS.has(res.status) || attempt === MAX_ATTEMPTS) throw lastError;
      const delay = retryDelay(attempt);
      if (onRetry) onRetry(attempt, delay, lastError.message);
      await sleep(delay);
      continue;
    }

    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('Gemini 응답이 비어 있습니다.');

    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new Error('Gemini 응답을 JSON으로 파싱하지 못했습니다: ' + e.message);
    }

    const map = new Map();
    for (const item of parsed) {
      if (!item || !item.id) continue;
      map.set(item.id, {
        sentiment: ['positive', 'negative', 'neutral'].includes(item.sentiment) ? item.sentiment : 'neutral',
        confidence: typeof item.confidence === 'number' ? Math.max(0, Math.min(1, item.confidence)) : 0.5,
        ratingMismatch: !!item.rating_mismatch
      });
    }
    return map;
  }

  throw lastError;
}

/**
 * Verify a Gemini API key/model pair with a single cheap, tokenless call
 * (GET model metadata) instead of guessing validity from key format.
 * @returns {Promise<{ok:true}|{ok:false, message:string}>}
 */
export async function testApiKey(apiKey, model) {
  if (!apiKey) return { ok: false, message: 'API 키를 입력해주세요.' };

  const url = `${API_BASE}/${encodeURIComponent(model)}?key=${encodeURIComponent(apiKey)}`;
  let res;
  try {
    res = await fetch(url);
  } catch (e) {
    return { ok: false, message: '네트워크 오류로 연결하지 못했습니다: ' + e.message };
  }

  if (res.ok) return { ok: true };

  if (res.status === 401 || res.status === 403) {
    return { ok: false, message: 'API 키가 유효하지 않습니다 (' + res.status + ').' };
  }
  if (res.status === 404) {
    return { ok: false, message: `모델 "${model}"을 찾을 수 없습니다. 모델 ID를 확인해주세요 (키는 정상일 수 있습니다).` };
  }
  if (res.status === 429) {
    return { ok: false, message: 'API 요청 한도를 초과했습니다 (429). 잠시 후 다시 시도해주세요.' };
  }
  const errText = await res.text().catch(() => '');
  return { ok: false, message: `연결 실패 (${res.status}): ${errText.slice(0, 200)}` };
}

/**
 * Run sentiment analysis over the full review list in fixed-size batches.
 * A batch that still fails after analyzeSentimentBatch's internal retries
 * (e.g. persistent 503 "high demand") is skipped rather than aborting the
 * whole run — its reviews come back without a map entry (background.js
 * marks those 'unknown') and a warning is returned for the UI.
 * @param {(done:number, total:number, message?:string)=>void} onProgress
 *   `message`, when passed, overrides the default "N / M건" status text —
 *   used to surface "retrying in Ns..." during backoff so a long retry
 *   window doesn't just look like the UI froze.
 * @returns {Promise<{results: Map, warnings: string[]}>}
 */
export async function analyzeAllReviews(apiKey, model, reviews, batchSize, onProgress) {
  const results = new Map();
  const warnings = [];
  for (let i = 0; i < reviews.length; i += batchSize) {
    const slice = reviews.slice(i, i + batchSize);
    const batch = slice.map((r) => ({ id: r.id, rating: r.rating, text: r.text }));
    try {
      const onRetry = (attempt, delayMs) => {
        if (!onProgress) return;
        const secs = Math.round(delayMs / 1000);
        onProgress(i, reviews.length, `일시적인 API 오류로 재시도 중 (${attempt}/${MAX_ATTEMPTS}) — ${secs}초 후 다시 시도합니다...`);
      };
      const batchResult = await analyzeSentimentBatch(apiKey, model, batch, onRetry);
      for (const [id, v] of batchResult) results.set(id, v);
    } catch (e) {
      if (e instanceof QuotaExceededError) {
        // Every remaining batch would fail the exact same way — stop now
        // instead of grinding through the rest of the list one doomed
        // batch at a time. Reviews from here on stay unmapped -> 'unknown'.
        console.error('[PlaySight] quota exceeded, stopping analysis early:', e);
        warnings.push(
          `${i + 1}번째 리뷰부터 ${reviews.length - i}건은 분석하지 못했습니다 (${e.message})`
        );
        break;
      }
      console.error('[PlaySight] sentiment batch failed, skipping:', e);
      warnings.push(`${i + 1}~${i + slice.length}번째 리뷰 감성분석 실패 (${slice.length}건 미분석 처리): ${e.message}`);
    }
    if (onProgress) onProgress(Math.min(i + batchSize, reviews.length), reviews.length);
  }
  return { results, warnings };
}
