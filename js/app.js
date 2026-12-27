/**
 * 新規薬テンプレ - UIロジック
 * parser.js(HTML解析)とdrug-headings.js(薬品名見出し判定・五十音順ソート)を
 * 使って、検索・薬品名一覧(あ行・か行…見出し付き)・プレビュー・コピーのUIを構築する。
 */
(function () {
  'use strict';

  var VERSION_KEY = 'yakurekiShinkiyaku.version.v1';

  // 版の切り替え。頻用版はこれまでのテンプレート(Googleドキュメントの書き出し)、
  // 添付文書版は添付文書XMLに基づいて一括作成した薬歴(別リポジトリの
  // scripts/build_app_template.py で作成。手で直さない)。
  var VERSIONS = {
    freq: {
      label: '頻用版',
      templateUrl: 'data/template.html',
      furiganaUrl: null,
      storageKey: 'yakurekiShinkiyaku.headings.v1'
    },
    xml: {
      label: '添付文書版',
      templateUrl: 'data/template_xml.html',
      furiganaUrl: 'data/furigana_xml.json',
      // 約3.6MBあり、ブラウザの保存容量(約5MB)を超えるおそれがあるため保存しない
      storageKey: null
    },
    // 特定薬剤管理指導加算3イ(患者向けRMP資材を用いた指導)の薬歴文。
    // 薬ごとに「全文」と「短い版(単語登録用・60文字以内)」がある。
    rmp: {
      label: 'RMP',
      templateUrl: 'data/template_rmp.html',
      furiganaUrl: null,
      storageKey: 'yakurekiShinkiyaku.headings.rmp.v1'
    }
  };

  var currentVersion = 'freq';
  try {
    var savedVersion = localStorage.getItem(VERSION_KEY);
    if (savedVersion && VERSIONS[savedVersion]) currentVersion = savedVersion;
  } catch (err) { /* ignore */ }

  function versionConf() {
    return VERSIONS[currentVersion];
  }

  var state = {
    headings: [],
    drugList: [],
    selectedName: null,
    filter: '',
    rowFilter: null,
    charFilter: null
  };

  function loadFromStorage() {
    if (!versionConf().storageKey) return null;
    try {
      var raw = localStorage.getItem(versionConf().storageKey);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return null;
      TemplateParser.applyEffectiveBlocks(parsed);
      return parsed;
    } catch (err) {
      return null;
    }
  }

  function saveToStorage(headings) {
    if (!versionConf().storageKey) return true;
    try {
      localStorage.setItem(versionConf().storageKey, JSON.stringify(headings));
      return true;
    } catch (err) {
      return false;
    }
  }

  var listEl = document.getElementById('headingList');
  var emptyEl = document.getElementById('emptyMessage');
  var searchInput = document.getElementById('searchInput');
  var kanaNavEl = document.getElementById('kanaNav');
  var kanaSubNavEl = document.getElementById('kanaSubNav');
  var statusEl = document.getElementById('statusMessage');
  var detailPaneEl = document.getElementById('detailPane');

  function setStatus(message, kind) {
    statusEl.textContent = message;
    statusEl.className = 'status-message' + (kind ? ' status-' + kind : '');
  }

  function escapeHtml(str) {
    return str.replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  // SOAP形式の見出しマーカー(##S##など)を色分けしたバッジ表示に変換する。
  var MARKER_CLASS_MAP = {
    '##S##': 'marker-s',
    '##O##': 'marker-o',
    '##A##': 'marker-a',
    '##EP##': 'marker-ep',
    '##OP##': 'marker-op'
  };

  // EP欄の「薬品名：…」の行のうち、添付文書の標準用法から書いた用法・用量の部分
  // (1回1錠、1日2回、朝食後、就寝前など)を見つける。患者さんの処方と違うことがあるので、
  // 画面上だけ色を付けて「処方どおりか確認」と分かるようにする。コピーされる文には影響しない。
  var DOSE_NUM = '(?:[0-9０-９]+(?:[.．][0-9０-９]+)?(?:[〜~～](?:[0-9０-９]+(?:[.．][0-9０-９]+)?|数))?|数)';
  var DOSE_UNIT = '(?:錠|カプセル|包|滴|吸入|噴霧|枚|本|個|cm|ｃｍ|mL|ｍＬ|ml|g|ｇ|mg|ｍｇ|μg|μｇ|単位|プッシュ|パック|袋|瓶|シート|キット|管)';
  var DOSE_TOKENS = [
    '1回' + DOSE_NUM + DOSE_UNIT + '(?:ずつ)?',
    '(?<=回)' + DOSE_NUM + DOSE_UNIT,
    '(?:1日|毎日)' + DOSE_NUM + '(?:回|' + DOSE_UNIT + ')',
    '(?:週|月)に?' + DOSE_NUM + '回',
    DOSE_NUM + '回(?:に分けて|ずつ)',
    '[0-9０-９]+' + DOSE_UNIT + '(?=を?(?:貼|塗|点眼|吸入|噴霧))',
    '適量',
    DOSE_NUM + '(?:日|週|週間|か月|カ月|ヶ月)(?:に|ごと|ごとに|おきに)' + DOSE_NUM + '回',
    '隔日', '1日おき',
    '(?:朝|昼|夕)(?:・(?:朝|昼|夕))*(?:食後|食前|食直前|食直後)',
    '朝夕食後', '朝夕', '毎食(?:後|前|直前|直後)', '食後', '食前', '食直前', '食直後', '食間',
    '就寝前', '寝る前', '起床時', '空腹時', '発作時'
  ];
  var DOSE_TOKEN_RE = new RegExp('(?:' + DOSE_TOKENS.join('|') + ')', 'g');
  var DOSE_GAP_RE = /^(?:[、・，,\s]|を|と|または|および|及び|や|か|に)*$/;
  var DOSE_AFTER_SKIP_RE = /^(?:の血糖|すぐ|の服用は|に服用してもかまいません|に服用している場合|を避け|は避け|のカフェイン|のお薬|の薬|乾いた布)/;

  function findDosageSpans(line) {
    var spans = [];
    if (!/^[^：]{1,60}：/.test(line)) return spans; // 生活習慣の行(薬品名なし)は対象外
    var m;
    DOSE_TOKEN_RE.lastIndex = 0;
    while ((m = DOSE_TOKEN_RE.exec(line))) {
      var start = m.index;
      var end = start + m[0].length;
      var last = spans[spans.length - 1];
      if (last && start - last[1] <= 6 && DOSE_GAP_RE.test(line.slice(last[1], start))) {
        last[1] = end;
      } else {
        spans.push([start, end]);
      }
    }
    return spans.filter(function (sp) {
      return !DOSE_AFTER_SKIP_RE.test(line.slice(sp[1]));
    });
  }

  function markDosageHtml(line) {
    var spans = findDosageSpans(line);
    if (!spans.length) return escapeHtml(line);
    var html = '';
    var pos = 0;
    spans.forEach(function (sp) {
      html += escapeHtml(line.slice(pos, sp[0]));
      html += '<mark class="dosage-mark" title="添付文書の標準用法です。処方どおりか確認してください">' + escapeHtml(line.slice(sp[0], sp[1])) + '</mark>';
      pos = sp[1];
    });
    return html + escapeHtml(line.slice(pos));
  }

  function renderBlockHtml(text) {
    var inEP = false;
    return text.split('\n').map(function (line) {
      var trimmed = line.trim();
      var markerClass = MARKER_CLASS_MAP[trimmed];
      if (markerClass) {
        inEP = trimmed === '##EP##';
        return '<span class="marker-badge ' + markerClass + '">' + escapeHtml(trimmed) + '</span>';
      }
      return inEP ? markDosageHtml(line) : escapeHtml(line);
    }).join('\n');
  }

  // ひらがなで検索しても(例:「あむろ」)カタカナの薬品名(「アムロジピン」)に
  // ヒットするよう、比較用にひらがなをカタカナへ正規化する(1文字ずつの変換なので
  // 文字数・位置は元の文字列と対応したままになる)。
  function toSearchKey(str) {
    return str.toLowerCase().replace(/[ぁ-ゖ]/g, function (ch) {
      return String.fromCharCode(ch.charCodeAt(0) + 0x60);
    });
  }

  // 「あ」と打ったら「あ」で始まる薬品名だけに絞りたい(途中に「あ」を含むだけの
  // 薬品まで出てくると探しにくいため)、前方一致(先頭が一致するか)で判定する。
  function matchesQuery(text, query) {
    return toSearchKey(text).indexOf(toSearchKey(query)) === 0;
  }

  function highlightMatch(title, query) {
    if (!query || !matchesQuery(title, query)) return escapeHtml(title);
    return (
      '<mark>' + escapeHtml(title.slice(0, query.length)) + '</mark>' +
      escapeHtml(title.slice(query.length))
    );
  }

  function findHeading(id) {
    for (var i = 0; i < state.headings.length; i++) {
      if (state.headings[i].id === id) return state.headings[i];
    }
    return null;
  }

  // あ行・か行…見出しをパステルカラーで色分けするための行→CSSクラス対応表。
  var ROW_COLOR_CLASS = {
    'あ': 'row-a', 'か': 'row-ka', 'さ': 'row-sa', 'た': 'row-ta', 'な': 'row-na',
    'は': 'row-ha', 'ま': 'row-ma', 'や': 'row-ya', 'ら': 'row-ra', 'わ': 'row-wa',
    'ツムラ': 'row-tsumura'
  };

  // 検索ボックス下の「あ・か・さ…」行ジャンプ(絞り込み)ボタンの並び順とラベル。
  // ツムラの漢方薬は「他」ボタンにまとめる。
  var ROW_NAV_ORDER = ['あ', 'か', 'さ', 'た', 'な', 'は', 'ま', 'や', 'ら', 'わ', 'ツムラ'];
  var ROW_NAV_LABEL = {
    'あ': 'あ', 'か': 'か', 'さ': 'さ', 'た': 'た', 'な': 'な',
    'は': 'は', 'ま': 'ま', 'や': 'や', 'ら': 'ら', 'わ': 'わ', 'ツムラ': '他'
  };

  // 現在のデータに実在する行だけボタンを有効化し、該当薬品が無い行はグレーアウトする。
  function buildKanaNav() {
    var present = {};
    state.drugList.forEach(function (d) {
      var row = DrugHeadings.kanaRowFor(d.bareName);
      if (row) present[row] = true;
    });

    kanaNavEl.innerHTML = '';
    ROW_NAV_ORDER.forEach(function (row) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kana-nav-btn ' + (ROW_COLOR_CLASS[row] || '') + (state.rowFilter === row ? ' active' : '');
      btn.textContent = ROW_NAV_LABEL[row] || row;
      btn.dataset.row = row;
      btn.setAttribute('aria-pressed', state.rowFilter === row ? 'true' : 'false');
      if (!present[row]) btn.disabled = true;
      kanaNavEl.appendChild(btn);
    });
    buildKanaSubNav();
  }

  // 行ボタン(あ・か…)を選んだときだけ、その行の文字(あ・い・う・え・お…)で
  // さらに絞り込むボタンを出す。該当薬品が無い文字はグレーアウトする。
  function buildKanaSubNav() {
    if (!kanaSubNavEl) return;
    kanaSubNavEl.innerHTML = '';
    var chars = state.rowFilter ? DrugHeadings.rowChars(state.rowFilter) : [];
    if (!chars.length) {
      kanaSubNavEl.hidden = true;
      return;
    }
    var present = {};
    state.drugList.forEach(function (d) {
      var ch = DrugHeadings.kanaCharFor(d.bareName);
      if (ch) present[ch] = true;
    });
    chars.forEach(function (ch) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'kana-nav-btn kana-sub-btn ' + (ROW_COLOR_CLASS[state.rowFilter] || '') + (state.charFilter === ch ? ' active' : '');
      btn.textContent = ch;
      btn.dataset.char = ch;
      btn.setAttribute('aria-pressed', state.charFilter === ch ? 'true' : 'false');
      if (!present[ch]) btn.disabled = true;
      kanaSubNavEl.appendChild(btn);
    });
    kanaSubNavEl.hidden = false;
  }

  if (kanaSubNavEl) {
    kanaSubNavEl.addEventListener('click', function (e) {
      var btn = e.target.closest('.kana-sub-btn');
      if (!btn || btn.disabled) return;
      var ch = btn.dataset.char;
      state.charFilter = state.charFilter === ch ? null : ch;
      buildKanaSubNav();
      render();
    });
  }

  kanaNavEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.kana-nav-btn');
    if (!btn || btn.disabled) return;
    var row = btn.dataset.row;
    state.rowFilter = state.rowFilter === row ? null : row;
    state.charFilter = null;
    // 検索中に行ボタンを押すと「検索語に一致、かつその行」という分かりにくい絞り込みに
    // なってしまうため、行ボタンを押したら検索語はクリアする(両者は排他的に使う)。
    state.filter = '';
    searchInput.value = '';
    buildKanaNav();
    render();
  });

  function findDrug(bareName) {
    for (var i = 0; i < state.drugList.length; i++) {
      if (state.drugList[i].bareName === bareName) return state.drugList[i];
    }
    return null;
  }

  /**
   * 薬品エントリ(複数の見出しにまたがる可能性がある)から、実際にコピー対象と
   * なる「印刷可能ブロック」の配列を組み立てる。
   * - 通常(1文脈・1ブロック)の薬品はタイトル無しの1ブロックになる。
   * - 同じ見出し自身に本文が無く子孫に複数の用途分岐がある場合(例:タリージェの「（１）痛み」
   *   「（２）しびれ」)は、それぞれ子孫のタイトルをラベルにして分ける。
   * - 複数文脈(例:ロキソプロフェンの①②③)がある場合は、シナリオ区分ラベルを付けて分ける。
   */
  function collectPrintableBlocks(drug) {
    var out = [];
    drug.contexts.forEach(function (ctx) {
      var heading = findHeading(ctx.id);
      if (!heading) return;
      var blocks = heading.effectiveBlocks || [];
      if (blocks.length === 0) {
        if (heading.tooManyToAggregate) {
          out.push({ title: ctx.categoryLabel || ctx.title, block: null, tooManyToAggregate: true });
        }
        return;
      }
      blocks.forEach(function (b) {
        var parts = [];
        if (ctx.categoryLabel) parts.push(ctx.categoryLabel);
        if (blocks.length > 1) parts.push(b.title);
        out.push({ title: parts.join(' ▸ '), block: b.block, tooManyToAggregate: false });
      });
    });
    return out;
  }

  function buildDrugItemEl(drug, query) {
    var li = document.createElement('li');
    li.className = 'drug-item' + (state.selectedName === drug.bareName ? ' selected' : '');
    li.dataset.name = drug.bareName;

    var row = document.createElement('div');
    row.className = 'drug-row';
    row.tabIndex = 0;
    row.setAttribute('role', 'button');
    row.setAttribute('aria-pressed', state.selectedName === drug.bareName ? 'true' : 'false');
    row.dataset.action = 'select';
    var blockCount = collectPrintableBlocks(drug).length;
    row.innerHTML =
      '<span class="drug-title">' + highlightMatch(drug.bareName, query) + '</span>' +
      (blockCount > 1 ? '<span class="drug-context-badge">' + blockCount + '件</span>' : '');
    li.appendChild(row);

    return li;
  }

  // 選択中の薬品の内容(##S##〜##OP##ブロック)を右側の詳細パネルに描画する。
  function renderDetailPane() {
    detailPaneEl.innerHTML = '';

    var drug = state.selectedName ? findDrug(state.selectedName) : null;
    if (!drug) {
      var empty = document.createElement('p');
      empty.className = 'detail-empty';
      empty.textContent = '左の一覧から薬品名を選択すると、ここに内容が表示されます。';
      detailPaneEl.appendChild(empty);
      return;
    }

    var header = document.createElement('div');
    header.className = 'detail-header';
    header.innerHTML = '<span class="detail-title">' + escapeHtml(drug.bareName) + '</span>';
    detailPaneEl.appendChild(header);

    var blocks = collectPrintableBlocks(drug);

    if (blocks.length === 0) {
      var emptyPre = document.createElement('pre');
      emptyPre.className = 'preview-text';
      emptyPre.textContent = '(この薬品にはコピー対象の本文がありません)';
      detailPaneEl.appendChild(emptyPre);
      return;
    }

    blocks.forEach(function (b, i) {
      var blockWrap = document.createElement('div');
      blockWrap.className = 'preview-block';

      if (b.title) {
        var blockTitle = document.createElement('p');
        blockTitle.className = 'preview-block-title';
        blockTitle.textContent = b.title;
        blockWrap.appendChild(blockTitle);
      }

      if (b.tooManyToAggregate) {
        var tooMany = document.createElement('p');
        tooMany.className = 'preview-hint';
        tooMany.textContent = '(この項目の配下には内容が多数あるため、まとめて表示できません)';
        blockWrap.appendChild(tooMany);
        detailPaneEl.appendChild(blockWrap);
        return;
      }

      var copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'copy-btn';
      copyBtn.dataset.action = 'copy';
      copyBtn.dataset.blockIndex = String(i);
      copyBtn.textContent = 'コピー';
      blockWrap.appendChild(copyBtn);

      var pre = document.createElement('pre');
      pre.className = 'preview-text';
      pre.innerHTML = renderBlockHtml(b.block);
      if (pre.querySelector('.dosage-mark')) {
        var dosageNote = document.createElement('p');
        dosageNote.className = 'dosage-note';
        dosageNote.innerHTML = '<mark class="dosage-mark">黄色</mark>の部分は添付文書の標準用法です。処方と違うときは直してから使ってください。';
        blockWrap.appendChild(dosageNote);
      }
      blockWrap.appendChild(pre);

      detailPaneEl.appendChild(blockWrap);
    });

    // renderDetailPane()で使ったblocksをコピー処理でも使えるよう保持しておく
    detailPaneEl._printableBlocks = blocks;
  }

  function render() {
    var query = state.filter.trim();

    listEl.innerHTML = '';

    if (state.drugList.length === 0) {
      emptyEl.textContent = 'まだテンプレートが取り込まれていません。上の「更新」からHTMLファイルを取り込んでください。';
      return;
    }

    var filtered = state.drugList.filter(function (d) {
      // 漢字で始まる薬品名(漢方など)は、読み(ふりがな)でも検索できるようにする。
      if (query && !matchesQuery(d.bareName, query) && !matchesQuery(DrugHeadings.sortKeyFor(d.bareName), query)) return false;
      if (state.rowFilter && DrugHeadings.kanaRowFor(d.bareName) !== state.rowFilter) return false;
      if (state.charFilter && DrugHeadings.kanaCharFor(d.bareName) !== state.charFilter) return false;
      return true;
    });

    if (filtered.length === 0) {
      if (query) {
        emptyEl.textContent = '「' + query + '」に一致する薬品名が見つかりません。';
      } else if (state.charFilter) {
        emptyEl.textContent = '「' + state.charFilter + '」で始まる薬品名が見つかりません。';
      } else if (state.rowFilter) {
        emptyEl.textContent = DrugHeadings.rowDisplayLabel(state.rowFilter) + 'に一致する薬品名が見つかりません。';
      } else {
        emptyEl.textContent = '薬品名が見つかりません。';
      }
      return;
    }
    emptyEl.textContent = '';

    var frag = document.createDocumentFragment();
    var lastRow = null;
    filtered.forEach(function (d) {
      if (!query) {
        var row = DrugHeadings.kanaRowFor(d.bareName);
        if (row && row !== lastRow) {
          var rowHeader = document.createElement('li');
          rowHeader.className = 'kana-row-header ' + (ROW_COLOR_CLASS[row] || '');
          rowHeader.textContent = DrugHeadings.rowDisplayLabel(row);
          frag.appendChild(rowHeader);
          lastRow = row;
        }
      }
      frag.appendChild(buildDrugItemEl(d, query));
    });
    listEl.appendChild(frag);
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.focus();
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('execCommand failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function selectDrug(bareName) {
    state.selectedName = state.selectedName === bareName ? null : bareName;
    render();
    renderDetailPane();
    if (state.selectedName && window.matchMedia('(max-width: 899px)').matches) {
      detailPaneEl.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
  }

  listEl.addEventListener('click', function (e) {
    var actionEl = e.target.closest('[data-action="select"]');
    if (!actionEl) return;
    var li = e.target.closest('.drug-item');
    if (!li) return;
    selectDrug(li.dataset.name);
  });

  listEl.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    var actionEl = e.target.closest('[data-action="select"]');
    if (!actionEl) return;
    e.preventDefault();
    actionEl.click();
  });

  // コピー ボタン自体も2.5秒間だけ「コピーしました!」表示に変える(クリックした実感を持たせる)。
  function showCopyFeedback(btn) {
    if (btn._copyFeedbackTimer) {
      clearTimeout(btn._copyFeedbackTimer);
    } else {
      btn._copyFeedbackOriginalText = btn.textContent;
    }
    btn.textContent = 'コピーしました!✅';
    btn.classList.add('copy-btn-success');
    btn._copyFeedbackTimer = setTimeout(function () {
      btn.textContent = btn._copyFeedbackOriginalText;
      btn.classList.remove('copy-btn-success');
      btn._copyFeedbackTimer = null;
    }, 2500);
  }

  detailPaneEl.addEventListener('click', function (e) {
    var actionEl = e.target.closest('[data-action="copy"]');
    if (!actionEl) return;
    var blocks = detailPaneEl._printableBlocks || [];
    var blockIndex = Number(actionEl.dataset.blockIndex);
    var target = blocks[blockIndex];
    if (!target) return;
    copyText(target.block).then(function () {
      setStatus((target.title ? '「' + target.title + '」' : '「' + state.selectedName + '」') + 'の内容をコピーしました。', 'success');
      showCopyFeedback(actionEl);
    }).catch(function () {
      setStatus('コピーに失敗しました。お手数ですが、選択して手動でコピーしてください。', 'error');
    });
  });

  searchInput.addEventListener('input', function () {
    state.filter = searchInput.value;
    // 検索語を入力したら、行ジャンプボタンの絞り込みは解除する(両者は排他的に使う)。
    if (state.rowFilter) {
      state.rowFilter = null;
      state.charFilter = null;
      buildKanaNav();
    }
    render();
  });

  function importHtml(htmlString, sourceLabel, opts) {
    opts = opts || {};
    try {
      var headings = TemplateParser.parseTemplateHtml(htmlString);
      state.headings = headings;
      state.drugList = DrugHeadings.buildDrugList(headings);
      state.selectedName = null;
      state.filter = '';
      state.rowFilter = null;
      state.charFilter = null;
      searchInput.value = '';
      buildKanaNav();
      render();
      renderDetailPane();

      var saved = saveToStorage(headings);
      if (saved) {
        // 通常の起動時読み込みは、成功しても画面を汚さないよう通知しない
        // (失敗時だけ下のcatchやエラー分岐で知らせる)。
        if (!opts.silentSuccess) {
          setStatus(sourceLabel + 'を取り込みました(薬品' + state.drugList.length + '件)。', 'success');
        } else {
          setStatus('', null);
        }
      } else {
        setStatus(sourceLabel + 'を取り込みましたが、保存に失敗しました(ブラウザのストレージ容量制限などが考えられます)。今回開いている間は利用できますが、次回は復元されません。', 'error');
      }
    } catch (err) {
      setStatus('取り込みに失敗しました: ' + err.message, 'error');
    }
  }

  // テスト(Playwright)専用のフック。アプリ本体にファイル取り込みUIは無いが、
  // テストはサンプルHTMLを直接流し込んで動作確認する必要があるため公開しておく。
  window.__testImportHtml = importHtml;

  // 全端末で同じ内容を見られるよう、まずリポジトリに同梱された共有テンプレート
  // (版ごとのHTML)を自動取得する。取得できない場合(オフライン・file://で
  // 直接開いた場合など)のみ、以前ブラウザに保存された内容にフォールバックする。
  var versionToggleEl = document.getElementById('versionToggle');
  var loadSeq = 0;

  function updateVersionButtons() {
    var btns = versionToggleEl.querySelectorAll('.version-btn');
    for (var i = 0; i < btns.length; i++) {
      var on = btns[i].dataset.version === currentVersion;
      btns[i].classList.toggle('active', on);
      btns[i].setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function fetchFurigana(url) {
    if (!url) return Promise.resolve({});
    return fetch(url, { cache: 'no-store' })
      .then(function (res) { return res.ok ? res.json() : {}; })
      .catch(function () { return {}; });
  }

  function loadVersion() {
    var conf = versionConf();
    var seq = ++loadSeq;
    updateVersionButtons();
    setStatus(conf.label + 'を読み込んでいます…', null);
    fetchFurigana(conf.furiganaUrl).then(function (furi) {
      if (seq !== loadSeq) return;
      DrugHeadings.setExtraFurigana(furi);
      return fetch(conf.templateUrl, { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error('HTTP ' + res.status);
          return res.text();
        })
        .then(function (html) {
          if (seq !== loadSeq) return;
          importHtml(html, conf.label, { silentSuccess: true });
        })
        .catch(function () {
          if (seq !== loadSeq) return;
          var restored = loadFromStorage();
          state.selectedName = null;
          if (restored && restored.length) {
            state.headings = restored;
            state.drugList = DrugHeadings.buildDrugList(restored);
            setStatus(conf.label + 'を取得できなかったため、このブラウザに保存されていた内容を復元しました(薬品' + state.drugList.length + '件)。', 'error');
          } else {
            state.headings = [];
            state.drugList = [];
            setStatus(conf.label + 'を取得できませんでした。接続を確認してください。', 'error');
          }
          buildKanaNav();
          render();
          renderDetailPane();
        });
    });
  }

  versionToggleEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.version-btn');
    if (!btn || btn.dataset.version === currentVersion || !VERSIONS[btn.dataset.version]) return;
    currentVersion = btn.dataset.version;
    try { localStorage.setItem(VERSION_KEY, currentVersion); } catch (err) { /* ignore */ }
    loadVersion();
  });

  loadVersion();
})();
