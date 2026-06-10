const PREF = '東京都';
// 公共図書館のみを対象にする(UNIV=大学、SPECIAL=専門は除外)
const PUBLIC_CATEGORIES = new Set(['SMALL', 'MEDIUM', 'LARGE', 'BM']);
const LIST_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MANY_SYSTEMS_THRESHOLD = 10;

const input = document.getElementById('appkey');
const saveButton = document.getElementById('save');
const statusEl = document.getElementById('status');
const loadButton = document.getElementById('loadLibraries');
const libraryStatusEl = document.getElementById('libraryStatus');
const libraryListEl = document.getElementById('libraryList');

init();

async function init() {
  const { appkey, systems } = await chrome.storage.sync.get(['appkey', 'systems']);
  if (appkey) input.value = appkey;

  const { systemList, listFetchedAt } = await chrome.storage.local.get([
    'systemList',
    'listFetchedAt',
  ]);
  if (systemList && systemList.length > 0) {
    renderList(systemList, systems || []);
    if (Date.now() - (listFetchedAt || 0) > LIST_CACHE_TTL_MS && appkey) {
      refreshLibraryList(appkey); // 古いリストは表示しつつ裏で更新
    }
  } else if (appkey) {
    refreshLibraryList(appkey);
  } else {
    setLibraryStatus('先にAPIキーを保存すると、図書館リストを取得できます。', '');
  }
}

saveButton.addEventListener('click', async () => {
  const appkey = input.value.trim();
  if (!appkey) {
    setStatus('キーを入力してください。', 'error');
    return;
  }

  setStatus('接続テスト中…', 'ok');
  saveButton.disabled = true;
  try {
    // ダミーISBNで1回だけ /check を叩いてキーの有効性を確認する
    const params = new URLSearchParams({
      appkey,
      isbn: '9784101010014',
      systemid: 'Tokyo_Pref',
      format: 'json',
      callback: 'no',
    });
    const res = await fetch(`https://api.calil.jp/check?${params}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (typeof data.session !== 'string') throw new Error('予期しない応答');

    await chrome.storage.sync.set({ appkey });
    setStatus('✅ 保存しました。キーは有効です。', 'ok');
    await refreshLibraryList(appkey);
  } catch (err) {
    setStatus(`❌ 接続テストに失敗しました(${err.message})。キーを確認してください。`, 'error');
  } finally {
    saveButton.disabled = false;
  }
});

loadButton.addEventListener('click', async () => {
  const { appkey } = await chrome.storage.sync.get('appkey');
  if (!appkey) {
    setLibraryStatus('先にAPIキーを保存してください。', 'error');
    return;
  }
  await refreshLibraryList(appkey);
});

async function refreshLibraryList(appkey) {
  setLibraryStatus(`${PREF}の図書館リストを取得中…`, '');
  loadButton.disabled = true;
  try {
    const params = new URLSearchParams({
      appkey,
      pref: PREF,
      format: 'json',
      callback: '', // 空を指定すると純粋なJSONが返る
    });
    const res = await fetch(`https://api.calil.jp/library?${params}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const libraries = await res.json();

    // 図書館(分館)単位のレスポンスをシステム(自治体)単位にまとめる
    const bySystem = new Map();
    for (const lib of libraries) {
      if (!PUBLIC_CATEGORIES.has(lib.category)) continue;
      if (!bySystem.has(lib.systemid)) {
        bySystem.set(lib.systemid, { id: lib.systemid, label: lib.systemname });
      }
    }
    const systemList = [...bySystem.values()].sort((a, b) =>
      a.label.localeCompare(b.label, 'ja')
    );
    if (systemList.length === 0) throw new Error('図書館が見つかりませんでした');

    await chrome.storage.local.set({ systemList, listFetchedAt: Date.now() });
    const { systems } = await chrome.storage.sync.get('systems');
    renderList(systemList, systems || []);
  } catch (err) {
    setLibraryStatus(`❌ リストの取得に失敗しました(${err.message})。`, 'error');
  } finally {
    loadButton.disabled = false;
  }
}

function renderList(systemList, selectedSystems) {
  const selectedIds = new Set(selectedSystems.map((s) => s.id));
  libraryListEl.replaceChildren(
    ...systemList.map(({ id, label }) => {
      const row = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.value = id;
      checkbox.dataset.label = label;
      checkbox.checked = selectedIds.has(id);
      checkbox.addEventListener('change', saveSelection);
      row.append(checkbox, document.createTextNode(label));
      return row;
    })
  );
  updateSelectionStatus(selectedIds.size);
}

async function saveSelection() {
  const systems = [...libraryListEl.querySelectorAll('input:checked')].map((cb) => ({
    id: cb.value,
    label: cb.dataset.label,
  }));
  await chrome.storage.sync.set({ systems });
  updateSelectionStatus(systems.length);
}

function updateSelectionStatus(count) {
  if (count === 0) {
    setLibraryStatus('図書館が選択されていません。1つ以上選択してください。', 'warn');
  } else if (count > MANY_SYSTEMS_THRESHOLD) {
    setLibraryStatus(
      `${count}館を選択中です。選択数が多いと検索が遅くなり、API利用枠の消費も増えます。`,
      'warn'
    );
  } else {
    setLibraryStatus(`✅ ${count}館を選択中(自動保存済み)`, 'ok');
  }
}

function setStatus(text, className) {
  statusEl.textContent = text;
  statusEl.className = className;
}

function setLibraryStatus(text, className) {
  libraryStatusEl.textContent = text;
  libraryStatusEl.className = className;
}
