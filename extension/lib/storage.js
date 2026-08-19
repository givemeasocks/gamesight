import { STORAGE_KEYS, DEFAULT_MODEL } from './constants.js';

export async function getApiKey() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.GEMINI_API_KEY);
  return data[STORAGE_KEYS.GEMINI_API_KEY] || '';
}

export async function setApiKey(key) {
  await chrome.storage.local.set({ [STORAGE_KEYS.GEMINI_API_KEY]: key });
}

export async function clearApiKey() {
  await chrome.storage.local.remove(STORAGE_KEYS.GEMINI_API_KEY);
}

export async function getModel() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.GEMINI_MODEL);
  return data[STORAGE_KEYS.GEMINI_MODEL] || DEFAULT_MODEL;
}

export async function setModel(model) {
  await chrome.storage.local.set({ [STORAGE_KEYS.GEMINI_MODEL]: model || DEFAULT_MODEL });
}

export async function getMaskAuthor() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.MASK_AUTHOR);
  return data[STORAGE_KEYS.MASK_AUTHOR] !== false; // default: on
}

export async function setMaskAuthor(value) {
  await chrome.storage.local.set({ [STORAGE_KEYS.MASK_AUTHOR]: !!value });
}

export async function getLastResult() {
  const data = await chrome.storage.local.get(STORAGE_KEYS.LAST_RESULT);
  return data[STORAGE_KEYS.LAST_RESULT] || null;
}

export async function setLastResult(result) {
  await chrome.storage.local.set({ [STORAGE_KEYS.LAST_RESULT]: result });
}
