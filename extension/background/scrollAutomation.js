// Trusted-input helpers via the Chrome DevTools Protocol.
//
// Why this exists: Play Store's review list only loads more items in
// response to *trusted* wheel/scroll input. Setting `el.scrollTop` or
// dispatching a synthetic WheelEvent from the content script's page-JS
// context (both isTrusted:false) was verified against a live Play Store
// page to NOT trigger lazy-loading, while a real mouse-wheel tick did.
// chrome.debugger's Input.dispatchMouseEvent goes through the browser's
// real input pipeline, so the page sees it as trusted input.
//
// Trade-off: attaching the debugger shows Chrome's "<ext> is debugging this
// browser" infobar for the duration of a collection run. We detach as soon
// as scrolling finishes (or fails) to minimize how long it's visible.

const attachedTabs = new Set();

export async function attachDebugger(tabId) {
  if (attachedTabs.has(tabId)) return;
  await chrome.debugger.attach({ tabId }, '1.3');
  attachedTabs.add(tabId);
}

export async function detachDebugger(tabId) {
  if (!attachedTabs.has(tabId)) return;
  attachedTabs.delete(tabId);
  try {
    await chrome.debugger.detach({ tabId });
  } catch (e) {
    // Already detached (e.g. user closed the infobar manually) — ignore.
  }
}

export function isAttached(tabId) {
  return attachedTabs.has(tabId);
}

// If the user manually clicks "Cancel" on the debugger infobar, Chrome
// detaches for us — make sure our bookkeeping matches.
chrome.debugger.onDetach.addListener((source) => {
  if (source && typeof source.tabId === 'number') attachedTabs.delete(source.tabId);
});

export async function dispatchTrustedWheel(tabId, x, y, deltaY) {
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
    type: 'mouseWheel',
    x,
    y,
    deltaX: 0,
    deltaY
  });
}

export async function dispatchTrustedClick(tabId, x, y) {
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x,
    y,
    button: 'left',
    clickCount: 1
  });
  await chrome.debugger.sendCommand({ tabId }, 'Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x,
    y,
    button: 'left',
    clickCount: 1
  });
}
