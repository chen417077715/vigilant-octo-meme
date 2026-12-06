/* ============================================================================
   记牌器 card-tracker.js
   ----------------------------------------------------------------------------
   数据来源严格限定为"牌桌上已经公开"的信息：
     1) 牌河 —— 任何人打到桌面上的牌（复用游戏自己的出牌渲染函数采集，
        因此单机与联机模式下别人出的牌同样能统计）
     2) 底牌 —— 定地主后系统在顶栏公开亮出的 5 张
     3) 自己手上的牌
     4) 各家剩余牌张数（只取张数，不读牌面）
     5) 结算时系统公开亮出的各家剩余手牌
   本文件刻意不去读取其他玩家 hand 数组里的牌面，所以它是把"人脑记牌"
   自动化，而不是"看别人的牌"。

   入口：「📜 规则」手册底部的「四人」按钮（文字不体现功能，
         开/关只靠背景色区分：灰=未开启，绿=已开启）。
         开启需输入密码；关闭不需要密码，点面板上的 ✕ 即可。
         每次进入页面都要重新输入密码（刻意不记住开启状态，
         否则下次免密直接显示，密码等于形同虚设）。
   桌面端另有键盘 ` 键快速开关，同样要过密码。
   ============================================================================ */
(function () {
  var LS_PANEL = 'ddz_tracker_on';
  var LS_COLLAPSED = 'ddz_tracker_collapsed';
  var POLL_MS = 350;

  /* 开启密码。这里只存校验值，脚本里看不到明文密码本身。
     说明：这是防顺手翻看的"障眼法"，不是安全机制——懂调试的人
     仍可在控制台里改开。用来挡住随手翻看的人足够，防不了有心人。 */
  var PWD_HASH = 3593164054;
  function hash(s) {
    var x = 5381;
    for (var i = 0; i < s.length; i++) { x = (((x << 5) + x) + s.charCodeAt(i)) >>> 0; }
    return x >>> 0;
  }
  var mask = null;   /* 密码弹窗节点，null 表示未弹出 */

  /* 牌组构成：3~A 每种 4 张，2 只有 2 张，癞子 3 张各 1 张 —— 共 53 张 */
  var TOTALS = [
    { k: '3', n: 4 }, { k: '4', n: 4 }, { k: '5', n: 4 }, { k: '6', n: 4 },
    { k: '7', n: 4 }, { k: '8', n: 4 }, { k: '9', n: 4 }, { k: '10', n: 4 },
    { k: 'J', n: 4 }, { k: 'Q', n: 4 }, { k: 'K', n: 4 }, { k: 'A', n: 4 },
    { k: '2', n: 2 }, { k: '小王', n: 1, lz: 1 }, { k: '大王', n: 1, lz: 1 },
    { k: '配牌', n: 1, lz: 1 }
  ];

  var T = {
    on: false,
    /* 默认收起成一条窄签，不遮挡牌桌；点窄签上的 ▤ 展开完整面板 */
    collapsed: true,
    played: {},          // 已打到桌面上的牌：label -> 张数
    seen: {},            // 已统计过的牌面唯一 id，防止重复渲染时重复计数
    seatPlay: [0, 0, 0, 0],
    seatBomb: [0, 0, 0, 0],
    seatPass: [0, 0, 0, 0],
    passShown: [false, false, false, false],
    bottom: [],
    finalHands: null
  };

  function g(id) { return document.getElementById(id); }
  function keyOf(c) { return c && c.label ? String(c.label) : null; }

  /* GameState 是用 const 声明的全局词法绑定，不是 window 属性，
     所以必须先按裸名取，取不到再退回 window。 */
  function gs() {
    try {
      if (typeof GameState !== 'undefined' && GameState) return GameState;
    } catch (e) {}
    return window.GameState || null;
  }

  /* ------------------------------------------------------- 采集：出牌 */
  function countPlay(seat, cards, combo) {
    var added = 0;
    (cards || []).forEach(function (c) {
      if (!c || !c.id || T.seen[c.id]) return;   // 同一次出牌被重复渲染时只算一次
      T.seen[c.id] = 1;
      var k = keyOf(c); if (!k) return;
      T.played[k] = (T.played[k] || 0) + 1;
      added++;
    });
    if (!added) return false;
    T.seatPlay[seat] = (T.seatPlay[seat] || 0) + added;
    if (combo && combo.bombTier > 0) T.seatBomb[seat] = (T.seatBomb[seat] || 0) + 1;
    return true;
  }

  function reset() {
    T.played = {}; T.seen = {};
    T.seatPlay = [0, 0, 0, 0]; T.seatBomb = [0, 0, 0, 0]; T.seatPass = [0, 0, 0, 0];
    T.passShown = [false, false, false, false];
    T.bottom = []; T.finalHands = null;
    render();
  }

  /* 新一局判定：叫分阶段且四家手牌都是 12 张 —— 这正好是刚发完牌的状态，
     此刻牌河里不可能有牌，清零不会误伤。 */
  function isFreshDeal(G) {
    if (G.phase !== 'BIDDING' || !G.players) return false;
    for (var i = 0; i < 4; i++) {
      var h = G.players[i] && G.players[i].hand;
      if (!h || h.length !== 12) return false;
    }
    return true;
  }

  /* ------------------------------------------------------- 轮询采集 */
  function poll() {
    var G = gs(); if (!G) return;
    try {
      if (isFreshDeal(G)) reset();

      /* 底牌：定地主后顶栏公开显示，这里只是把已经显示出来的字抄下来 */
      if ((G.phase === 'PLAYING' || G.phase === 'ENDED') && G.bottomCards && G.bottomCards.length) {
        var b = G.bottomCards.map(keyOf).filter(Boolean);
        if (b.join(',') !== T.bottom.join(',')) { T.bottom = b; render(); }
      }

      /* 结算亮牌：读牌桌上已经翻开的牌面文字 */
      if (G.phase === 'ENDED' && !T.finalHands) {
        var list = [];
        for (var i = 1; i <= 3; i++) {
          var area = g('p' + i + 'PlayArea'); if (!area) continue;
          var nodes = area.querySelectorAll('[data-card-id]');
          if (!nodes.length) {
            if (area.textContent.indexOf('已出完') >= 0) {
              list.push({ tag: seatTag(i), cards: [] });
            }
            continue;
          }
          var cards = [];
          nodes.forEach(function (nd) {
            var sp = nd.querySelector('span');
            if (sp && sp.textContent.trim()) cards.push(sp.textContent.trim());
          });
          if (cards.length) list.push({ tag: seatTag(i), cards: cards });
        }
        if (list.length) { T.finalHands = list; render(); }
      }

      /* "不出"提示：只在提示词出现的那一次计数 */
      for (var s = 0; s < 4; s++) {
        var ar = g('p' + s + 'PlayArea');
        var shown = !!ar && ar.textContent.indexOf('不出') >= 0;
        if (shown && !T.passShown[s]) { T.seatPass[s]++; T.passShown[s] = true; render(); }
        else if (!shown && T.passShown[s]) { T.passShown[s] = false; }
      }

      /* 无论展开还是窄条，只要开着就要刷新计数 */
      if (T.on) render();
    } catch (e) { /* 页面切换瞬间可能取不到节点，忽略本轮 */ }
  }

  /* ------------------------------------------------------- 推断与提醒 */
  function countIn(cards) {
    var m = {};
    (cards || []).forEach(function (c) {
      var k = keyOf(c); if (k) m[k] = (m[k] || 0) + 1;
    });
    return m;
  }

  function analyse() {
    var G = gs(); if (!G) return null;
    var mine = countIn(G.players[0] ? G.players[0].hand : []);
    var rows = TOTALS.map(function (t) {
      var played = T.played[t.k] || 0;
      var myHand = mine[t.k] || 0;
      var out = Math.max(0, t.n - played - myHand);   // 还握在别人手里的张数
      return { k: t.k, n: t.n, played: played, mine: myHand, out: out, lz: !!t.lz };
    });

    var tips = [];
    if (G.phase === 'PLAYING') {
      var lz = (T.played['小王'] || 0) + (T.played['大王'] || 0) + (T.played['配牌'] || 0);
      if (lz === 3) tips.push('✅ 3 张癞子已全部出完');
      else if (lz === 2) tips.push('⚠️ 外面只剩 1 张癞子');
      else tips.push('🃏 外面还有 ' + (3 - lz) + ' 张癞子');

      var two = T.played['2'] || 0;
      if (two === 2) tips.push('✅ 两张 2 已出完');
      else if (two === 1) tips.push('⚠️ 外面还有 1 张 2');

      /* 大小王是否还在外面，要看"别人手里还剩几张"，
         不能只看是否被打出 —— 我自己握着的时候同样不在别人手里。 */
      var idxOf = {};
      rows.forEach(function (r) { idxOf[r.k] = r; });
      if (idxOf['大王'] && idxOf['大王'].out > 0) tips.push('👑 大王还在别人手里');

      /* 成炸风险：只统计"4 张一张都没露面"的点数。开局时几乎每个点数
         都满足，逐个列出会把有用提示挤掉，所以汇总成一句数量提示。 */
      var bombRisk = rows.filter(function (r) { return !r.lz && r.out >= 4; });
      if (bombRisk.length) {
        tips.push('💣 还有 ' + bombRisk.length + ' 种牌 4 张未露面（可能成炸）');
      }
    }
    return { rows: rows, tips: tips, G: G };
  }

  /* ------------------------------------------------------------- 渲染 */
  var TAGS = { 0: '我', 1: '右', 2: '对', 3: '左' };
  function seatTag(i) { return TAGS[i] || ('座' + i); }

  function seatLine(G, idx) {
    var p = G.players[idx]; if (!p) return '';
    var left = p.hand ? p.hand.length : 0;
    var cls = left === 0 ? 'tracker-done' : (left <= 2 ? 'tracker-hot' : '');
    var crown = p.isLandlord ? '<i class="tracker-crown">👑</i>' : '';
    var nm = String(p.name || '').replace(/\s*\(我\)$/, '').slice(0, 4);
    return '<div class="tracker-seat">' + crown +
      '<span class="tracker-tag">' + seatTag(idx) + '</span>' +
      '<span class="tracker-name">' + nm + '</span>' +
      '<span class="tracker-left ' + cls + '">' + left + '</span>' +
      '<span class="tracker-x">炸' + (T.seatBomb[idx] || 0) + ' 过' + (T.seatPass[idx] || 0) + '</span></div>';
  }

  function render() {
    var box = g('trackerPanel'); if (!box) return;
    box.style.display = T.on ? 'block' : 'none';
    if (!T.on) return;

    /* 收起态：整块面板缩成一条窄签，只留"记牌 外面N张" */
    if (T.collapsed) {
      if (box.classList) box.classList.add('tracker-min');
    } else if (box.classList) {
      box.classList.remove('tracker-min');
    }

    var a = analyse(); if (!a) return;
    var body = box.querySelector('.tracker-body');
    var sum = box.querySelector('.tracker-sum');
    var playedTotal = Object.keys(T.played).reduce(function (s, k) { return s + T.played[k]; }, 0);
    var outLeft = a.G.players.slice(1).reduce(function (s, p) { return s + (p.hand ? p.hand.length : 0); }, 0);

    if (T.collapsed) {
      if (sum) sum.textContent = '外面 ' + outLeft + ' 张';
      body.innerHTML = '';
      return;
    }
    if (sum) sum.textContent = '河' + playedTotal + ' · 外' + outLeft;

    var chips = a.rows.map(function (r) {
      var st = r.out === 0 ? 'tracker-zero' : (r.out >= r.n ? 'tracker-full' : '');
      return '<div class="tracker-chip ' + st + (r.lz ? ' tracker-lz' : '') + '">' +
        '<b>' + r.k + '</b><span>' + r.out + '</span></div>';
    }).join('');

    var bottomHtml = T.bottom.length
      ? '<div class="tracker-row"><span class="tracker-lab">底</span><span class="tracker-val">' +
        T.bottom.join(' ') + '</span></div>' : '';

    var finalHtml = T.finalHands && T.finalHands.length
      ? '<div class="tracker-div">' + T.finalHands.map(function (f) {
        return '<div class="tracker-row"><span class="tracker-lab">' + f.tag + '</span>' +
          '<span class="tracker-val">' + (f.cards.length ? f.cards.join(' ') : '已出完') + '</span></div>';
      }).join('') + '</div>' : '';

    var tipsHtml = a.tips.length
      ? '<div class="tracker-tips">' + a.tips.slice(0, 4).map(function (t) {
        return '<div>' + t + '</div>';
      }).join('') + '</div>' : '';

    body.innerHTML =
      '<div class="tracker-grid">' + chips + '</div>' +
      '<div class="tracker-seats">' + seatLine(a.G, 3) + seatLine(a.G, 2) + seatLine(a.G, 1) + '</div>' +
      bottomHtml + finalHtml + tipsHtml;
  }

  /* 对外接口。syncBtn 是函数声明会被提升，可安全在回调中调用。 */
  window.CardTracker = {
    toggle: function (v) {
      T.on = (typeof v === 'boolean') ? v : !T.on;
      /* 刻意不持久化开启状态：若写入本地存储，下次进入可能免密显示 */
      render();
      if (typeof syncBtn === 'function') syncBtn();
    },
    collapse: function () {
      T.collapsed = !T.collapsed;
      try { localStorage.setItem(LS_COLLAPSED, T.collapsed ? '1' : '0'); } catch (e) {}
      render();
      if (typeof syncBtn === 'function') syncBtn();
    },
    reset: reset,
    isOn: function () { return T.on; },
    _poll: function () { poll(); }   // 供调试/自测手动触发一次采集
  };

  /* ------------------------------------------------------------- 样式 */
  var css = document.createElement('style');
  css.textContent = [
    '#trackerPanel{position:fixed;right:6px;top:46px;width:176px;z-index:60;',
    'background:rgba(6,20,15,.9);border:1px solid rgba(251,191,36,.45);border-radius:12px;',
    'box-shadow:0 6px 22px rgba(0,0,0,.55);color:#e6f5ec;font-size:10px;line-height:1.35;',
    'font-family:system-ui,-apple-system,sans-serif;backdrop-filter:blur(4px);touch-action:none}',
    '#trackerPanel .tracker-hd{display:flex;align-items:center;gap:4px;padding:4px 6px;',
    'border-bottom:1px solid rgba(255,255,255,.12);cursor:move;font-weight:700;color:#fcd34d}',
    '#trackerPanel .tracker-hd i{font-style:normal;opacity:.7;padding:0 4px;cursor:pointer}',
    '#trackerPanel .tracker-body{padding:5px 6px}',
    '#trackerPanel .tracker-sum{margin-left:auto;font-weight:400;color:#a7f3d0;font-size:9px}',
    '#trackerPanel .tracker-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:3px}',
    '#trackerPanel .tracker-chip{background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.14);',
    'border-radius:6px;padding:2px 0;text-align:center}',
    '#trackerPanel .tracker-chip b{display:block;font-size:11px;color:#fff;line-height:1.1}',
    '#trackerPanel .tracker-chip span{font-size:11px;font-weight:800;color:#fbbf24}',
    '#trackerPanel .tracker-zero{opacity:.28}',
    '#trackerPanel .tracker-zero span{color:#94a3b8}',
    '#trackerPanel .tracker-full{border-color:rgba(244,63,94,.6);background:rgba(244,63,94,.16)}',
    '#trackerPanel .tracker-full span{color:#fb7185}',
    '#trackerPanel .tracker-lz b{color:#fcd34d}',
    '#trackerPanel .tracker-seats{margin-top:5px;display:flex;flex-direction:column;gap:2px}',
    '#trackerPanel .tracker-seat{display:flex;align-items:center;gap:3px;background:rgba(255,255,255,.05);',
    'border-radius:5px;padding:1px 4px}',
    '#trackerPanel .tracker-tag{color:#7dd3fc;font-weight:700}',
    '#trackerPanel .tracker-name{flex:1;color:#cbd5e1;overflow:hidden;white-space:nowrap}',
    '#trackerPanel .tracker-left{font-weight:800;color:#fde68a}',
    '#trackerPanel .tracker-hot{color:#fb7185}',
    '#trackerPanel .tracker-done{color:#34d399}',
    '#trackerPanel .tracker-x{color:#64748b;font-size:9px}',
    '#trackerPanel .tracker-crown{font-style:normal}',
    '#trackerPanel .tracker-row{display:flex;gap:4px;margin-top:3px;align-items:baseline}',
    '#trackerPanel .tracker-lab{color:#94a3b8;flex-shrink:0}',
    '#trackerPanel .tracker-val{color:#fde68a;word-break:break-all}',
    '#trackerPanel .tracker-tips{margin-top:4px;padding-top:3px;border-top:1px dashed rgba(255,255,255,.18);',
    'color:#fca5a5;line-height:1.5}',
    '#trackerPanel .tracker-div{margin-top:3px;padding-top:3px;border-top:1px dashed rgba(255,255,255,.18)}',
    /* 收起成窄条时只留标题行，尽量不遮挡牌桌 */
    '#trackerPanel.tracker-min{width:auto;min-width:104px}',
    '#trackerPanel.tracker-min .tracker-body{display:none}',
    '#trackerPanel.tracker-min .tracker-hd{border-bottom:none}',
    /* 密码弹窗 */
    '#trackerPwMask{position:absolute;left:0;top:0;right:0;bottom:0;z-index:80;',
    'background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;',
    'font-family:system-ui,-apple-system,sans-serif}',
    '#trackerPwMask .tracker-pw{width:238px;padding:12px;border-radius:14px;',
    'background:#0f172a;border:1px solid rgba(251,191,36,.55);',
    'box-shadow:0 10px 30px rgba(0,0,0,.6)}',
    '#trackerPwMask .tracker-pw-t{color:#fcd34d;font-size:13px;font-weight:800;margin-bottom:8px}',
    '#trackerPwMask input{width:100%;box-sizing:border-box;padding:6px 8px;border-radius:8px;',
    'background:rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.25);color:#fff;font-size:13px}',
    '#trackerPwMask .tracker-pw-err{color:#fb7185;font-size:10px;min-height:13px;margin-top:4px}',
    '#trackerPwMask .tracker-pw-row{display:flex;gap:8px;margin-top:6px}',
    '#trackerPwMask .tracker-pw-row button{flex:1;padding:6px 0;border-radius:8px;',
    'font-size:12px;font-weight:700;border:1px solid rgba(255,255,255,.22);',
    'background:rgba(255,255,255,.1);color:#e2e8f0;cursor:pointer}',
    '#trackerPwMask .tracker-pw-row button[data-pw="ok"]{background:#f59e0b;color:#000;border-color:#fbbf24}'
  ].join('\n');
  document.head.appendChild(css);

  /* ------------------------------------------------------------- 面板 */
  /* 面板与齿轮都挂进 #appCanvas：画布由脚本按屏幕等比缩放，
     挂进去后坐标体系与牌桌一致，任何机型上位置都稳定、不会跑出屏幕。 */
  var canvas = document.getElementById('appCanvas') || document.body;

  var box = document.createElement('div');
  box.id = 'trackerPanel';
  box.innerHTML =
    '<div class="tracker-hd"><span>♠ 四人</span><span class="tracker-sum"></span>' +
    '<i data-a="min" title="展开/收起">▤</i><i data-a="off" title="关闭">✕</i></div>' +
    '<div class="tracker-body"></div>';
  canvas.appendChild(box);

  /* 标题条：点击 ▤ 收起/展开，点击 ✕ 关闭
     ------------------------------------------------------------
     不做拖动：画布整体被等比缩放，拖拽时屏幕坐标与画布逻辑坐标
     不一致，容易把面板拖出可视区再也找不到。位置固定在右上角。 */
  (function () {
    var hd = box.querySelector('.tracker-hd');
    if (!hd) return;
    hd.addEventListener('click', function (e) {
      var a = e.target.dataset && e.target.dataset.a;
      if (a === 'min') window.CardTracker.collapse();
      if (a === 'off') window.CardTracker.toggle(false);
    });
  })();

  /* --------------------------------------------------- 入口：规则手册内 */
  /* 开关按钮做在「📜 规则」弹窗底部（"我明白了"左边），位置固定、
     一眼可见，不再依赖长按手势——触屏上手指抖动会取消长按，实测很难触发。 */
  var tBtn = document.getElementById('trackerToggleBtn');

  /* 按钮文字固定为「四人」，不出现"记牌器"字样；
     开/关只靠背景色区分：灰=未开启，绿=已开启。 */
  function syncBtn() {
    if (!tBtn) return;
    tBtn.textContent = '四人';
    if (T.on) {
      tBtn.style.background = '#16a34a';
      tBtn.style.color = '#fff';
      tBtn.style.borderColor = 'rgba(74,222,128,.6)';
    } else {
      tBtn.style.background = '#334155';
      tBtn.style.color = '#cbd5e1';
      tBtn.style.borderColor = 'rgba(255,255,255,.2)';
    }
  }

  /* 页面上的 onclick 会优先找全局函数，这里挂出去。
     开启需要密码；关闭不需要，避免随手关不掉。 */
  window.toggleTrackerPanel = function () {
    if (T.on) {
      /* 已开启时再点一次 = 在"展开 / 窄条"之间切换；彻底关闭点面板上的 ✕ */
      if (!T.collapsed) { T.collapsed = true; }
      else { window.CardTracker.toggle(false); }
      syncBtn();
      return;
    }
    askPassword();
  };

  /* --------------------------------------------------------- 密码门 */
  function askPassword() {
    if (mask) { return; }                 /* 弹窗已开着，别叠两层 */
    mask = document.createElement('div');
    mask.id = 'trackerPwMask';
    mask.innerHTML =
      '<div class="tracker-pw">' +
        '<div class="tracker-pw-t">开启</div>' +
        '<input id="trackerPwInput" type="password" placeholder="请输入密码" autocomplete="off" />' +
        '<div class="tracker-pw-err" id="trackerPwErr"></div>' +
        '<div class="tracker-pw-row">' +
          '<button type="button" data-pw="no">取消</button>' +
          '<button type="button" data-pw="ok">确定</button>' +
        '</div>' +
      '</div>';
    canvas.appendChild(mask);

    var input = document.getElementById('trackerPwInput');
    var err = document.getElementById('trackerPwErr');
    var tries = 0;

    function close() {
      if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
      mask = null;
    }

    function submit() {
      if (hash(input.value) === PWD_HASH) {
        close();
        T.collapsed = false;              /* 验证通过后直接展开，让人看到内容 */
        window.CardTracker.toggle(true);
        syncBtn();
        return;
      }
      tries++;
      err.textContent = '密码不正确' + (tries >= 3 ? '（已尝试 ' + tries + ' 次）' : '');
      input.value = '';
      input.focus();
    }

    mask.addEventListener('click', function (e) {
      var a = e.target.dataset && e.target.dataset.pw;
      if (a === 'no') close();
      else if (a === 'ok') submit();
      else if (e.target === mask) close();   /* 点空白处关闭 */
    });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') submit();
      if (e.key === 'Escape') close();
    });
    setTimeout(function () { try { input.focus(); } catch (e) {} }, 60);
  }

  /* 旧版长按唤出方案已废弃（触屏手指抖动会取消长按，实测难以触发），
     入口统一改为规则手册底部的固定按钮。 */

  /* 键盘 ` 键同样走密码门，避免绕过验证 */
  document.addEventListener('keydown', function (e) {
    if (mask) return;                        /* 弹窗打开时不重复触发 */
    if (e.key === '`' || e.key === '~') {
      if (T.on) { window.CardTracker.toggle(false); syncBtn(); }
      else askPassword();
    }
  });

  /* ------------------------------------------- 挂钩：复用游戏的出牌渲染 */
  /* renderPlayedCards 是经典脚本里的函数声明，同时就是 window 属性，
     包一层即可在"牌被亮到桌面上"这一刻采集，单机与联机两条路径都覆盖。 */
  (function () {
    var orig = window.renderPlayedCards;
    if (typeof orig !== 'function') return;
    window.renderPlayedCards = function (playerId, cards, combo) {
      try { if (countPlay(playerId, cards, combo)) render(); } catch (e) {}
      return orig.apply(this, arguments);
    };
  })();

  /* ---------------------------------------------------------- 恢复状态
     刻意不恢复"已开启"状态：若记住开启，下次进来免密就显示，
     密码等于形同虚设。所以每次都必须重新输密码。
     只记住展开/收起这个显示偏好，它不涉及功能开关。 */
  try {
    localStorage.removeItem(LS_PANEL);
    var c = localStorage.getItem(LS_COLLAPSED);
    if (c === '1') T.collapsed = true;
    else if (c === '0') T.collapsed = false;
  } catch (e) {}
  T.on = false;
  render();
  if (typeof syncBtn === 'function') syncBtn();
  setInterval(poll, POLL_MS);
})();
