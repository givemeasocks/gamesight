import { getApiKey, setApiKey, clearApiKey, getModel, setModel, getMaskAuthor, setMaskAuthor } from '../lib/storage.js';
import { DEFAULT_MODEL } from '../lib/constants.js';
import { testApiKey } from '../lib/gemini.js';

const apiKeyEl = document.getElementById('apiKey');
const modelEl = document.getElementById('model');
const maskAuthorEl = document.getElementById('maskAuthor');
const toggleBtn = document.getElementById('toggleVisibility');
const saveBtn = document.getElementById('saveBtn');
const testBtn = document.getElementById('testBtn');
const clearBtn = document.getElementById('clearBtn');
const statusLine = document.getElementById('statusLine');

function setStatus(text, kind) {
  statusLine.textContent = text;
  statusLine.className = 'status-line' + (kind ? ' ' + kind : '');
}

async function load() {
  const [key, model, maskAuthor] = await Promise.all([getApiKey(), getModel(), getMaskAuthor()]);
  apiKeyEl.value = key;
  modelEl.value = model || DEFAULT_MODEL;
  maskAuthorEl.checked = maskAuthor;
}

toggleBtn.addEventListener('click', () => {
  const show = apiKeyEl.type === 'password';
  apiKeyEl.type = show ? 'text' : 'password';
  toggleBtn.textContent = show ? '숨기기' : '표시';
});

saveBtn.addEventListener('click', async () => {
  const key = apiKeyEl.value.trim();
  const model = modelEl.value.trim() || DEFAULT_MODEL;
  await Promise.all([setApiKey(key), setModel(model), setMaskAuthor(maskAuthorEl.checked)]);
  setStatus('저장되었습니다. 실제 키 유효성은 "연결 테스트" 또는 첫 분석 실행 시 확인됩니다.', 'ok');
});

testBtn.addEventListener('click', async () => {
  const key = apiKeyEl.value.trim();
  const model = modelEl.value.trim() || DEFAULT_MODEL;
  if (!key) {
    setStatus('테스트할 API 키를 입력해주세요.', 'error');
    return;
  }
  testBtn.disabled = true;
  setStatus('Gemini API에 연결하는 중...', null);
  const result = await testApiKey(key, model);
  testBtn.disabled = false;
  if (result.ok) {
    setStatus('✓ 키가 정상적으로 작동합니다.', 'ok');
  } else {
    setStatus(result.message, 'error');
  }
});

clearBtn.addEventListener('click', async () => {
  await clearApiKey();
  apiKeyEl.value = '';
  setStatus('API 키를 삭제했습니다.', 'ok');
});

load();
