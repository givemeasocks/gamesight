import { MSG, PHASE, PLAY_STORE_DETAILS_PATTERN } from '../lib/constants.js';

const el = (id) => document.getElementById(id);

const tabHint = el('tabHint');
const startBtn = el('startBtn');
const cancelBtn = el('cancelBtn');
const setupStatus = el('setupStatus');
const maxCountEl = el('maxCount');
const daysEl = el('days');
const sortRecentEl = el('sortRecent');
const starFilter = el('starFilter');

const progressCard = el('progressCard');
const progressFill = el('progressFill');
const progressPhase = el('progressPhase');
const progressCount = el('progressCount');
const progressMessage = el('progressMessage');
const warningList = el('warningList');

const resultCard = el('resultCard');
const resultMeta = el('resultMeta');
const statTotal = el('statTotal');
const statAvgRating = el('statAvgRating');
const statPos = el('statPos');
const statNeg = el('statNeg');
const statNeu = el('statNeu');
const mismatchNote = el('mismatchNote');

const listCard = el('listCard');
const reviewListEl = el('reviewList');
const sentimentFilters = el('sentimentFilters');

let activeTabId = null;
let lastReviews = [];
let currentFilter = 'all';

const PHASE_LABEL = {
  [PHASE.OPENING]: '리뷰 패널 여는 중',
  [PHASE.SORTING]: '정렬 적용 중',
  [PHASE.COLLECTING]: '리뷰 수집 중',
  [PHASE.REFINING]: '수집 결과 정제 중',
  [PHASE.ANALYZING]: '감성분석 중',
  [PHASE.DONE]: '완료',
  [PHASE.ERROR]: '오류',
  [PHASE.CANCELLED]: '취소됨'
};

function setSetupStatus(text, kind) {
  setupStatus.textContent = text || '';
  setupStatus.className = 'status-line' + (kind ? ' ' + kind : '');
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}

async function refreshTabHint() {
  const tab = await getActiveTab();
  activeTabId = tab?.id ?? null;
  const valid = tab?.url && PLAY_STORE_DETAILS_PATTERN.test(tab.url);
  tabHint.textContent = valid ? '플레이스토어 리뷰 분석' : '플레이스토어 앱 상세 페이지를 열어주세요';
  startBtn.disabled = !valid;
  return valid;
}

function readOptions() {
  const maxCount = Math.max(20, Math.min(3000, Number(maxCountEl.value) || 300));
  const daysRaw = daysEl.value.trim();
  const days = daysRaw ? Math.max(1, Number(daysRaw)) : null;
  const ratingFilter = Array.from(starFilter.querySelectorAll('input:checked')).map((cb) => Number(cb.value));
  const sortRecent = sortRecentEl.checked;
  return { maxCount, days, ratingFilter, sortRecent };
}

function resetProgressUI() {
  progressCard.hidden = false;
  progressFill.style.width = '2%';
  progressPhase.textContent = PHASE_LABEL[PHASE.OPENING];
  progressCount.textContent = '';
  progressMessage.textContent = '';
  progressMessage.className = 'status-line';
  warningList.innerHTML = '';
}

function progressPercentFor(phase, info) {
  switch (phase) {
    case PHASE.OPENING:
      return 4;
    case PHASE.SORTING:
      return 8;
    case PHASE.COLLECTING: {
      const ratio = info.target ? Math.min(1, info.collected / info.target) : 0;
      return 10 + ratio * 40;
    }
    case PHASE.REFINING:
      return 52;
    case PHASE.ANALYZING: {
      const ratio = info.target ? Math.min(1, info.analyzed / info.target) : 0;
      return 55 + ratio * 44;
    }
    case PHASE.DONE:
      return 100;
    default:
      return null;
  }
}

function handleProgress(msg) {
  progressCard.hidden = false;
  progressPhase.textContent = PHASE_LABEL[msg.phase] || msg.phase;
  if (msg.phase === PHASE.COLLECTING) {
    progressCount.textContent = `${msg.collected} / ${msg.target}건`;
  } else if (msg.phase === PHASE.ANALYZING) {
    progressCount.textContent = `${msg.analyzed} / ${msg.target}건`;
  } else {
    progressCount.textContent = '';
  }
  progressMessage.textContent = msg.message || '';
  const pct = progressPercentFor(msg.phase, msg);
  if (pct != null) progressFill.style.width = pct + '%';

  if (msg.phase === PHASE.CANCELLED) {
    progressMessage.className = 'status-line error';
    finishRun();
  }
}

function handleError(msg) {
  progressCard.hidden = false;
  progressMessage.textContent = msg.message || '알 수 없는 오류가 발생했습니다.';
  progressMessage.className = 'status-line error';
  finishRun();
}

function finishRun() {
  startBtn.hidden = false;
  startBtn.disabled = false;
  cancelBtn.hidden = true;
}

function renderResult(result) {
  lastReviews = result.reviews;
  resultCard.hidden = false;
  listCard.hidden = false;

  resultMeta.textContent = new Date(result.generatedAt).toLocaleString('ko-KR');
  statTotal.textContent = result.stats.total.toLocaleString('ko-KR') + '건';
  statAvgRating.textContent = result.stats.avgRating != null ? result.stats.avgRating.toFixed(2) + ' ★' : '-';
  statPos.textContent = result.sentimentCounts.positive ?? 0;
  statNeg.textContent = result.sentimentCounts.negative ?? 0;
  statNeu.textContent = result.sentimentCounts.neutral ?? 0;

  if (result.mismatchCount > 0) {
    mismatchNote.hidden = false;
    mismatchNote.textContent = `⚠ 별점과 실제 리뷰 감성이 불일치하는 리뷰 ${result.mismatchCount}건이 발견되었습니다. 아래 목록에서 확인하세요.`;
  } else {
    mismatchNote.hidden = true;
  }

  if (result.warnings && result.warnings.length) {
    warningList.innerHTML = '';
    for (const w of result.warnings) {
      const li = document.createElement('li');
      li.textContent = w;
      warningList.appendChild(li);
    }
  }

  currentFilter = 'all';
  Array.from(sentimentFilters.children).forEach((c) => c.classList.toggle('active', c.dataset.filter === 'all'));
  renderReviewList();
}

const SENT_LABEL = { positive: '긍정', negative: '부정', neutral: '중립', unknown: '미분석' };
const SENT_CLASS = { positive: 'p', negative: 'n', neutral: 'u', unknown: 'u' };

function renderReviewList() {
  reviewListEl.innerHTML = '';
  const items = currentFilter === 'all' ? lastReviews : lastReviews.filter((r) => r.sentiment === currentFilter);

  if (items.length === 0) {
    const div = document.createElement('div');
    div.className = 'empty-hint';
    div.textContent = '표시할 리뷰가 없습니다.';
    reviewListEl.appendChild(div);
    return;
  }

  for (const r of items) {
    const row = document.createElement('div');
    row.className = 'review-row';

    const head = document.createElement('div');
    head.className = 'review-row-head';

    const badge = document.createElement('span');
    badge.className = 'sent-badge ' + (SENT_CLASS[r.sentiment] || 'u');
    badge.textContent = '● ' + (SENT_LABEL[r.sentiment] || r.sentiment);
    head.appendChild(badge);

    if (r.rating != null) {
      const stars = document.createElement('span');
      stars.className = 'stars';
      stars.textContent = '★'.repeat(r.rating) + '☆'.repeat(5 - r.rating);
      head.appendChild(stars);
    }

    if (r.ratingMismatch) {
      const flag = document.createElement('span');
      flag.className = 'mismatch-flag';
      flag.textContent = '⚠ 불일치';
      head.appendChild(flag);
    }

    const author = document.createElement('span');
    author.className = 'review-author';
    author.textContent = r.author || '익명';
    head.appendChild(author);

    const date = document.createElement('span');
    date.className = 'review-date mono';
    date.textContent = r.date || '';
    head.appendChild(date);

    const text = document.createElement('div');
    text.className = 'review-text';
    text.textContent = r.text;

    row.appendChild(head);
    row.appendChild(text);
    reviewListEl.appendChild(row);
  }
}

sentimentFilters.addEventListener('click', (e) => {
  const btn = e.target.closest('.sf-btn');
  if (!btn) return;
  currentFilter = btn.dataset.filter;
  Array.from(sentimentFilters.children).forEach((c) => c.classList.toggle('active', c === btn));
  renderReviewList();
});

startBtn.addEventListener('click', async () => {
  const valid = await refreshTabHint();
  if (!valid || activeTabId == null) {
    setSetupStatus('플레이스토어 앱 상세 페이지에서 실행해주세요.', 'error');
    return;
  }
  setSetupStatus('');
  const options = readOptions();
  resetProgressUI();
  resultCard.hidden = true;
  listCard.hidden = true;
  startBtn.hidden = true;
  cancelBtn.hidden = false;

  chrome.runtime.sendMessage({ type: MSG.START_COLLECTION, tabId: activeTabId, options }, (resp) => {
    if (chrome.runtime.lastError) {
      handleError({ message: chrome.runtime.lastError.message });
      return;
    }
    if (!resp?.ok) {
      handleError({ message: resp?.error || '수집을 시작하지 못했습니다.' });
    }
  });
});

cancelBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: MSG.CANCEL_COLLECTION });
});

el('openOptionsBtn').addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.onMessage.addListener((msg) => {
  if (!msg || !msg.type) return;
  if (msg.type === MSG.PROGRESS) {
    handleProgress(msg);
    if (msg.phase === PHASE.DONE) finishRun();
  } else if (msg.type === MSG.RESULT) {
    renderResult(msg.result);
    finishRun();
  } else if (msg.type === MSG.ERROR) {
    handleError(msg);
  }
});

(async function init() {
  await refreshTabHint();
  chrome.runtime.sendMessage({ type: MSG.GET_LAST_RESULT }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp?.result) renderResult(resp.result);
  });
})();

chrome.tabs.onActivated.addListener(refreshTabHint);
chrome.tabs.onUpdated.addListener((_, changeInfo) => {
  if (changeInfo.status === 'complete') refreshTabHint();
});
