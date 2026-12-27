// Amazon商品ページからISBNを抽出し、図書館の蔵書状況パネルを挿入する。

(() => {
  const PANEL_ID = 'calil-library-panel';
  // 代表ステータスの優先順(良い状態ほど先)
  const STATUS_PRIORITY = ['貸出可', '蔵書あり', '館内のみ', '貸出中', '予約中', '準備中', '休館中'];
  const STATUS_ICONS = {
    貸出可: '✅',
    蔵書あり: '✅',
    館内のみ: '📖',
    貸出中: '⏳',
    予約中: '⏳',
    準備中: '⏳',
    休館中: '🚫',
  };

  // レビュー欄の「フォーマット: 単行本」などから紙版を見分ける
  const PRINT_FORMATS = /単行本|文庫|新書|ペーパーバック|ハードカバー|大型本|コミック|ムック/;

  let lastUrl = '';
  let running = false;

  main();
  // AmazonはSPA的に遷移することがあるため、URL変化を監視して再実行する
  setInterval(() => {
    if (location.href !== lastUrl) main();
  }, 1000);

  async function main() {
    lastUrl = location.href;
    if (running) return;
    if (!/\/(dp|gp\/product)\//.test(location.pathname)) {
      removePanel();
      return;
    }

    running = true;
    try {
      removePanel();
      const isbn = findIsbn();
      if (!isbn) {
        if (looksLikeBookPage()) showNoIsbnPanel();
        return;
      }

      const panel = createPanel();
      setPanelBody(panel, textEl('p', '蔵書状況を確認中…'));

      const res = await chrome.runtime.sendMessage({ type: 'check', isbn });
      if (!res) {
        setPanelBody(panel, textEl('p', '拡張機能内部でエラーが発生しました。'));
      } else if (!res.ok && res.error === 'NO_APPKEY') {
        showSetupPrompt(panel, 'カーリルAPIのアプリケーションキーが未設定です。', true);
      } else if (!res.ok && res.error === 'NO_SYSTEMS') {
        showSetupPrompt(panel, '利用する図書館が未設定です。設定画面で選択してください。', false);
      } else if (!res.ok) {
        setPanelBody(panel, textEl('p', `エラー: ${res.error}`));
      } else {
        renderResults(panel, res.systems, res.results);
      }
    } finally {
      running = false;
    }
  }

  // ---------- ISBN抽出 ----------

  function findIsbn() {
    return findIsbnInDetails() || findIsbnInUrl() || findPrintEditionIsbn();
  }

  function findIsbnInDetails() {
    const selectors = [
      '#detailBullets_feature_div',
      '#detailBulletsWrapper_feature_div',
      '#productDetails_detailBullets_sections1',
      '#prodDetails',
    ];
    let text = '';
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) text += el.textContent + '\n';
    }
    for (const [attr, label] of [
      ['#rpi-attribute-book_details-isbn13 .rpi-attribute-value', 'ISBN-13'],
      ['#rpi-attribute-book_details-isbn10 .rpi-attribute-value', 'ISBN-10'],
    ]) {
      const el = document.querySelector(attr);
      if (el) text += `${label} : ${el.textContent}\n`;
    }

    const m13 = text.match(/ISBN-13[^0-9]{0,20}(97[89][\d-]{10,14})/);
    if (m13) {
      const isbn = m13[1].replace(/-/g, '');
      if (isbn.length === 13) return isbn;
    }
    const m10 = text.match(/ISBN-10[^0-9X]{0,20}([\d][\d-]{7,12}[\dXx])/);
    if (m10) {
      const isbn = m10[1].replace(/-/g, '').toUpperCase();
      if (isbn.length === 10 && isValidIsbn10(isbn)) return isbn;
    }
    return null;
  }

  // 紙書籍はASIN=ISBN-10
  function findIsbnInUrl() {
    const m = location.pathname.match(/\/(?:dp|gp\/product)\/(\d{9}[\dX])(?:[/?]|$)/);
    return m && isValidIsbn10(m[1]) ? m[1] : null;
  }

  // Kindleページから紙版のASIN(=ISBN-10)を探す。
  // おすすめ商品など別の本を拾わないよう、この本の別フォーマットを指す要素だけを見る。
  function findPrintEditionIsbn() {
    return findIsbnInSwatches() || findIsbnInOfferPopover() || findIsbnInReviews();
  }

  // 旧レイアウト: フォーマット切替欄
  function findIsbnInSwatches() {
    const links = document.querySelectorAll(
      '#tmmSwatches a[href*="/dp/"], [id^="tmm-grid-swatch"] a[href*="/dp/"], #formats a[href*="/dp/"]'
    );
    for (const a of links) {
      const isbn = isbnFromHref(a, /\/dp\/(\d{9}[\dX])(?:[/?]|$)/);
      if (isbn) return isbn;
    }
    return null;
  }

  // 新レイアウト: 「その他中古品、新品、コレクター商品」ポップアップの紙版リンク
  function findIsbnInOfferPopover() {
    const links = document.querySelectorAll('#mediaMatrixGridAODPopover_feature_div a');
    for (const a of links) {
      const id = a.getAttribute('data-csa-c-item-id') || '';
      if (/^\d{9}[\dX]$/.test(id) && isValidIsbn10(id)) return id;
      const isbn = isbnFromHref(a, /\/gp\/offer-listing\/(\d{9}[\dX])(?:[/?]|$)/);
      if (isbn) return isbn;
    }
    return null;
  }

  // 予備: 紙版に付いたレビューのリンク(同じ作品の別の版を指すことがあるため最後に使う)
  function findIsbnInReviews() {
    for (const a of document.querySelectorAll('a[data-hook="format-strip"]')) {
      if (!PRINT_FORMATS.test(a.textContent)) continue;
      const isbn = isbnFromHref(a, /\/customer-reviews\/(\d{9}[\dX])(?:[/?]|$)/);
      if (isbn) return isbn;
    }
    return null;
  }

  function isbnFromHref(a, pattern) {
    const m = (a.getAttribute('href') || '').match(pattern);
    return m && isValidIsbn10(m[1]) ? m[1] : null;
  }

  function isValidIsbn10(isbn) {
    let sum = 0;
    for (let i = 0; i < 10; i++) {
      const c = isbn[i];
      const d = c === 'X' ? 10 : Number(c);
      if (Number.isNaN(d)) return false;
      sum += (10 - i) * d;
    }
    return sum % 11 === 0;
  }

  function looksLikeBookPage() {
    if (document.querySelector('#tmmSwatches, [id^="tmm-grid-swatch"]')) return true;
    const crumb = document.querySelector('#wayfinding-breadcrumbs_feature_div');
    return !!crumb && /(^|\s)(本|Kindleストア)(\s|$|›)/.test(crumb.textContent);
  }

  // ---------- パネル ----------

  function removePanel() {
    const old = document.getElementById(PANEL_ID);
    if (old) old.remove();
  }

  function createPanel() {
    removePanel();
    const panel = document.createElement('div');
    panel.id = PANEL_ID;
    const title = document.createElement('div');
    title.className = 'calil-title';
    title.textContent = '📚 図書館の蔵書';
    const body = document.createElement('div');
    body.className = 'calil-body';
    panel.append(title, body);

    const rightCol = document.querySelector('#rightCol');
    const centerCol = document.querySelector('#centerCol');
    if (rightCol) rightCol.prepend(panel);
    else if (centerCol) centerCol.prepend(panel);
    else document.body.prepend(panel);
    return panel;
  }

  function setPanelBody(panel, ...children) {
    const body = panel.querySelector('.calil-body');
    body.replaceChildren(...children);
  }

  function renderResults(panel, systems, results) {
    const rows = systems.map(({ id, label }) => renderSystemRow(label, results[id]));
    setPanelBody(panel, ...rows);
  }

  function renderSystemRow(label, result) {
    const row = document.createElement('div');
    row.className = 'calil-row';

    if (!result || result.status === 'Error') {
      row.append(textEl('span', `${label}: 取得エラー`));
      return row;
    }
    if (result.status === 'Timeout') {
      row.append(textEl('span', `${label}: 時間内に結果を取得できませんでした`));
      return row;
    }

    const statuses = Object.values(result.libkey);
    if (statuses.length === 0) {
      row.append(textEl('span', `${label}  ❌ 蔵書なし`));
      return row;
    }

    const best =
      STATUS_PRIORITY.find((s) => statuses.includes(s)) || statuses[0];
    const icon = STATUS_ICONS[best] || 'ℹ️';

    // 館別の内訳は <details> で開閉できるようにする
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = `${label}  ${icon} ${best}`;
    details.append(summary);

    const list = document.createElement('ul');
    list.className = 'calil-branches';
    for (const [branch, status] of Object.entries(result.libkey)) {
      list.append(textEl('li', `${branch}: ${status}`));
    }
    details.append(list);
    row.append(details);

    if (result.reserveurl) {
      const link = document.createElement('a');
      link.href = result.reserveurl;
      link.target = '_blank';
      link.rel = 'noopener';
      link.className = 'calil-reserve';
      link.textContent = '予約ページ →';
      row.append(link);
    }
    return row;
  }

  function showNoIsbnPanel() {
    const panel = createPanel();
    const p = textEl('p', 'ISBNを特定できませんでした。');
    const title = document.querySelector('#productTitle');
    const children = [p];
    if (title) {
      const link = document.createElement('a');
      link.href = `https://calil.jp/search?q=${encodeURIComponent(title.textContent.trim())}`;
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'カーリルで書名検索する →';
      children.push(link);
    }
    setPanelBody(panel, ...children);
  }

  function showSetupPrompt(panel, message, showKeyLink) {
    const p = textEl('p', message);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'calil-options-btn';
    button.textContent = '設定画面を開く';
    button.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'openOptions' });
    });
    const children = [p, button];
    if (showKeyLink) {
      const link = document.createElement('a');
      link.href = 'https://calil.jp/api/dashboard/';
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'キーの取得はこちら(無料) →';
      children.push(link);
    }
    setPanelBody(panel, ...children);
  }

  function textEl(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
})();
