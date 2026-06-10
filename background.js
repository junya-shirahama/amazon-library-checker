// カーリル蔵書検索APIの呼び出しを担当する service worker。
// api.calil.jp はCORSヘッダを返さないため、content script ではなくここで fetch する。

const API_BASE = 'https://api.calil.jp/check';
const POLL_INTERVAL_MS = 2100; // API規約: ポーリングは2秒以上の間隔
const MAX_POLLS = 15;
const CACHE_TTL_MS = 60 * 60 * 1000;

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'check') {
    checkLibraries(message.isbn)
      .then((result) => sendResponse(result))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true; // 非同期で sendResponse する
  }
  if (message.type === 'openOptions') {
    chrome.runtime.openOptionsPage();
  }
});

async function checkLibraries(isbn) {
  const { appkey, systems } = await chrome.storage.sync.get(['appkey', 'systems']);
  if (!appkey) {
    return { ok: false, error: 'NO_APPKEY' };
  }
  if (!Array.isArray(systems) || systems.length === 0) {
    return { ok: false, error: 'NO_SYSTEMS' };
  }

  const systemIds = systems.map((s) => s.id);
  const cacheKey = `calil:${isbn}:${systemIds.join('|')}`;
  const cached = (await chrome.storage.session.get(cacheKey))[cacheKey];
  if (cached && Date.now() - cached.savedAt < CACHE_TTL_MS) {
    return { ok: true, systems, results: cached.results, fromCache: true };
  }

  let data = await callApi({
    appkey,
    isbn,
    systemid: systemIds.join(','),
    format: 'json',
    callback: 'no',
  });

  let polls = 0;
  while (data.continue === 1 && polls < MAX_POLLS) {
    await sleep(POLL_INTERVAL_MS);
    data = await callApi({
      appkey,
      session: data.session,
      format: 'json',
      callback: 'no',
    });
    polls++;
  }

  const book = (data.books && data.books[isbn]) || {};
  const results = {};
  for (const systemId of systemIds) {
    const entry = book[systemId];
    if (!entry || entry.status === 'Error') {
      results[systemId] = { status: 'Error' };
    } else if (entry.status === 'Running') {
      results[systemId] = { status: 'Timeout' };
    } else {
      results[systemId] = {
        status: entry.status, // "OK" or "Cache"
        libkey: entry.libkey || {},
        reserveurl: entry.reserveurl || '',
      };
    }
  }

  await chrome.storage.session.set({
    [cacheKey]: { results, savedAt: Date.now() },
  });
  return { ok: true, systems, results };
}

async function callApi(params) {
  const url = `${API_BASE}?${new URLSearchParams(params)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`カーリルAPIエラー (HTTP ${res.status})`);
  }
  return res.json();
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
