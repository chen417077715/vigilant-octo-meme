/* ============================================================================
 * 账号与积分模块（Supabase 版）
 * ----------------------------------------------------------------------------
 * 调用方式：页面里所有读写都走 Supabase 的 RPC 函数，前端不碰表本身。
 * 表已开启 RLS 且无 policy，匿名密钥只能调函数、读不到任何表数据。
 *
 * 配置：把下面 SUPABASE_URL 和 SUPABASE_ANON_KEY 换成你自己项目的值，
 *       位置在 Supabase 控制台 → Project Settings → API。
 * ============================================================================ */
(function () {
  'use strict';

  // ================== 需要你填的两个值 ==================
  var SUPABASE_URL = '';        // 例：https://abcdefghijklmn.supabase.co
  var SUPABASE_ANON_KEY = '';   // 例：eyJhbGciOiJIUzI1NiIsInR5cCI6...
  // ======================================================

  var TOKEN_KEY = 'ddz_auth_token';
  var NICK_KEY = 'ddz_auth_nick';

  var Account = {
    token: null,
    nickname: null,
    points: 0,
    role: 'player',
    ready: false,        // 是否已登录
    configured: false,   // 是否填了配置

    isAdmin: function () { return this.role === 'admin'; },

    /* ---------------------------------------------------------------- RPC */
    rpc: function (fn, params) {
      if (!this.configured) {
        return Promise.reject(new Error('未配置账号服务器'));
      }
      return fetch(SUPABASE_URL.replace(/\/+$/, '') + '/rest/v1/rpc/' + fn, {
        method: 'POST',
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(params || {})
      }).then(function (r) {
        return r.text().then(function (txt) {
          var data = null;
          try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
          if (!r.ok) {
            var msg = (data && (data.message || data.hint || data.msg)) || ('请求失败 ' + r.status);
            throw new Error(msg);
          }
          return data;
        });
      });
    },

    /* -------------------------------------------------------------- 会话 */
    saveSession: function (token, nickname, points, role) {
      this.token = token;
      this.nickname = nickname;
      this.points = Number(points) || 0;
      this.role = role || 'player';
      this.ready = true;
      try {
        localStorage.setItem(TOKEN_KEY, token);
        localStorage.setItem(NICK_KEY, nickname);
      } catch (e) { /* 隐私模式忽略 */ }
      this.syncToGame();
      return this;
    },

    clearSession: function () {
      this.token = null;
      this.nickname = null;
      this.points = 0;
      this.role = 'player';
      this.ready = false;
      try {
        localStorage.removeItem(TOKEN_KEY);
        localStorage.removeItem(NICK_KEY);
      } catch (e) { /* ignore */ }
    },

    /* ------------------------------------------------------- 注册 / 登录 */
    register: function (nick, pass) {
      var self = this;
      return this.rpc('ddz_register', { p_nick: nick, p_pass: pass }).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.msg) || '注册失败');
        return self.saveSession(res.token, res.nickname, res.points, res.role);
      });
    },

    login: function (nick, pass) {
      var self = this;
      return this.rpc('ddz_login', { p_nick: nick, p_pass: pass }).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.msg) || '登录失败');
        return self.saveSession(res.token, res.nickname, res.points, res.role);
      });
    },

    /* 启动时用本地 token 恢复登录态 */
    restore: function () {
      var self = this;
      var tk = null;
      try { tk = localStorage.getItem(TOKEN_KEY); } catch (e) { tk = null; }
      if (!tk || !this.configured) { this.ready = false; return Promise.resolve(false); }

      return this.rpc('ddz_me', { p_token: tk }).then(function (res) {
        if (!res || !res.ok) { self.clearSession(); return false; }
        self.saveSession(tk, res.nickname, res.points, res.role);
        return true;
      }).catch(function () {
        // 网络异常时不清 token，下次启动再试
        return false;
      });
    },

    /* 从服务器刷新积分 */
    refresh: function () {
      var self = this;
      if (!this.token) return Promise.resolve(this.points);
      return this.rpc('ddz_me', { p_token: this.token }).then(function (res) {
        if (res && res.ok) {
          self.points = Number(res.points) || 0;
          self.role = res.role || self.role;
          self.syncToGame();
        }
        return self.points;
      }).catch(function () { return self.points; });
    },

    /* 对局结算把输赢写回服务器（失败不打扰玩家，仅记日志） */
    applyResult: function (delta, reason) {
      var self = this;
      if (!this.token || !delta) return Promise.resolve(this.points);
      return this.rpc('ddz_apply_result', {
        p_token: this.token,
        p_delta: Math.round(delta),
        p_reason: reason || '对局结算'
      }).then(function (res) {
        if (res && res.ok) {
          self.points = Number(res.points) || 0;
          self.syncToGame();
        }
        return self.points;
      }).catch(function (e) {
        console.warn('[积分同步失败]', e && e.message);
        return self.points;
      });
    },

    /* 管理员接口 */
    adminList: function () {
      return this.rpc('ddz_admin_list', { p_token: this.token }).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.msg) || '读取失败');
        return res.players || [];
      });
    },
    adminGrant: function (nick, delta, reason) {
      return this.rpc('ddz_admin_grant', {
        p_token: this.token, p_nick: nick,
        p_delta: Math.round(delta), p_reason: reason || '管理员发放'
      }).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.msg) || '发放失败');
        return res;
      });
    },
    adminLogs: function (limit) {
      return this.rpc('ddz_admin_logs', { p_token: this.token, p_limit: limit || 100 }).then(function (res) {
        if (!res || !res.ok) throw new Error((res && res.msg) || '读取失败');
        return res.logs || [];
      });
    },

    /* 把账号昵称和积分写进牌桌里自己的位置 */
    syncToGame: function () {
      try {
        if (typeof GameState !== 'undefined' && GameState && GameState.players && GameState.players[0]) {
          if (this.ready) {
            GameState.players[0].name = this.nickname + ' (我)';
          }
        }
      } catch (e) { /* 牌局还没初始化时忽略 */ }
      try {
        var nickInput = document.getElementById('nicknameInput');
        if (nickInput && this.nickname) nickInput.value = this.nickname;
      } catch (e) { /* ignore */ }
      if (typeof window.updateAccountBar === 'function') {
        window.updateAccountBar();
      }
    }
  };

  Account.configured = Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
  window.Account = Account;

  /* ================================================================
   * 界面：大厅里的登录 / 注册区
   * ================================================================ */
  window.showAccountPanel = function () {
    var box = document.getElementById('accountBox');
    if (!box) return;
    box.style.display = 'block';
  };

  window.hideAccountPanel = function () {
    var box = document.getElementById('accountBox');
    if (box) box.style.display = 'none';
  };

  window.accountSwitchMode = function (mode) {
    var isReg = mode === 'register';
    var title = document.getElementById('accountBoxTitle');
    var submit = document.getElementById('accountSubmitBtn');
    if (title) title.textContent = isReg ? '注册新账号' : '登录账号';
    if (submit) submit.textContent = isReg ? '注册' : '登录';
    var box = document.getElementById('accountBox');
    if (box) box.dataset.mode = isReg ? 'register' : 'login';
    var err = document.getElementById('accountError');
    if (err) err.textContent = '';
  };

  window.accountSubmit = function () {
    var box = document.getElementById('accountBox');
    var nickEl = document.getElementById('accountNick');
    var passEl = document.getElementById('accountPass');
    var errEl = document.getElementById('accountError');
    var btn = document.getElementById('accountSubmitBtn');

    var nick = (nickEl && nickEl.value || '').trim();
    var pass = (passEl && passEl.value || '');
    var mode = (box && box.dataset.mode) || 'login';

    function fail(msg) { if (errEl) errEl.textContent = msg; }

    if (!Account.configured) {
      fail('还没配置账号服务器，请先填 Supabase 地址和密钥');
      return;
    }
    if (!nick) { fail('请填昵称'); return; }
    if (!pass) { fail('请填密码'); return; }
    if (mode === 'register' && pass.length < 4) { fail('密码至少 4 位'); return; }

    fail('');
    if (btn) { btn.disabled = true; btn.textContent = '处理中…'; }

    var task = mode === 'register'
      ? Account.register(nick, pass)
      : Account.login(nick, pass);

    task.then(function () {
      hideAccountPanel();
      if (typeof showToast === 'function') {
        showToast(mode === 'register' ? '注册成功，初始积分 0' : '登录成功', 1800);
      }
      window.updateAccountBar();
    }).catch(function (e) {
      fail((e && e.message) || '操作失败');
    }).then(function () {
      if (btn) {
        btn.disabled = false;
        btn.textContent = (mode === 'register') ? '注册' : '登录';
      }
    });
  };

  window.accountLogout = function () {
    Account.clearSession();
    window.updateAccountBar();
    if (typeof showToast === 'function') showToast('已退出登录', 1500);
  };

  /* 大厅顶部账号状态条 */
  window.updateAccountBar = function () {
    var bar = document.getElementById('accountBar');
    if (!bar) return;
    if (!Account.configured) {
      bar.innerHTML = '<span style="color:#fbbf24;font-size:11px;font-weight:700;">⚠ 账号系统未配置</span>';
      return;
    }
    if (Account.ready) {
      var adminTag = Account.isAdmin()
        ? '<span style="background:#dc2626;color:#fff;font-size:9px;font-weight:900;padding:1px 5px;border-radius:5px;margin-left:4px;">管理员</span>'
        : '';
      bar.innerHTML =
        '<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">' +
          '<span style="font-size:12px;font-weight:900;color:#fbbf24;">' + escapeHtml(Account.nickname) + '</span>' + adminTag +
          '<span style="font-size:11px;color:#6ee7b7;font-weight:700;">积分 ' + Account.points + '</span>' +
          (Account.isAdmin()
            ? '<button onclick="openAdminPage()" style="padding:2px 8px;border-radius:7px;background:#7c3aed;color:#fff;font-size:10px;font-weight:900;border:none;">管理后台</button>'
            : '') +
          '<button onclick="accountLogout()" style="padding:2px 8px;border-radius:7px;background:rgba(255,255,255,.12);color:#cbd5e1;font-size:10px;font-weight:700;border:1px solid rgba(255,255,255,.2);">退出</button>' +
        '</div>';
    } else {
      bar.innerHTML =
        '<div style="display:flex;align-items:center;gap:6px;">' +
          '<span style="font-size:11px;color:#94a3b8;">未登录账号</span>' +
          '<button onclick="accountSwitchMode(\'login\');showAccountPanel();" style="padding:2px 9px;border-radius:7px;background:#0284c7;color:#fff;font-size:10px;font-weight:900;border:none;">登录</button>' +
          '<button onclick="accountSwitchMode(\'register\');showAccountPanel();" style="padding:2px 9px;border-radius:7px;background:#059669;color:#fff;font-size:10px;font-weight:900;border:none;">注册</button>' +
        '</div>';
    }
  };

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c];
    });
  }
  window.escapeHtml = window.escapeHtml || escapeHtml;

  /* ================================================================
   * 管理后台页面（同页面内的覆盖层，不跳转）
   * ================================================================ */
  window.openAdminPage = function () {
    if (!Account.ready) { showToast('请先登录账号', 1500); return; }
    if (!Account.isAdmin()) { showToast('没有管理员权限', 1500); return; }

    var old = document.getElementById('adminPage');
    if (old) old.remove();

    var wrap = document.createElement('div');
    wrap.id = 'adminPage';
    wrap.style.cssText =
      'position:fixed;inset:0;z-index:120;background:#04150f;' +
      'display:flex;flex-direction:column;padding:10px;box-sizing:border-box;overflow:hidden;';
    wrap.innerHTML =
      '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">' +
        '<div style="font-size:15px;font-weight:900;color:#fbbf24;">⚙️ 积分管理后台</div>' +
        '<button onclick="document.getElementById(\'adminPage\').remove()" style="padding:4px 12px;border-radius:8px;background:rgba(255,255,255,.12);color:#e2e8f0;border:1px solid rgba(255,255,255,.25);font-size:12px;font-weight:700;">关闭</button>' +
      '</div>' +
      '<div style="display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:10px;flex:1;min-height:0;">' +
        '<div style="display:flex;flex-direction:column;min-height:0;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:8px;">' +
          '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">' +
            '<span style="font-size:12px;font-weight:900;color:#e2e8f0;">玩家列表</span>' +
            '<button onclick="adminRefresh()" style="padding:2px 8px;border-radius:7px;background:#334155;color:#e2e8f0;border:1px solid #64748b;font-size:10px;font-weight:700;">刷新</button>' +
          '</div>' +
          '<div id="adminPlayerList" style="flex:1;overflow-y:auto;min-height:0;"></div>' +
        '</div>' +
        '<div style="display:flex;flex-direction:column;min-height:0;gap:8px;">' +
          '<div style="background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:8px;">' +
            '<div style="font-size:12px;font-weight:900;color:#6ee7b7;margin-bottom:6px;">发放积分</div>' +
            '<div style="display:flex;flex-direction:column;gap:6px;">' +
              '<input id="adminTarget" placeholder="玩家昵称" style="padding:5px 8px;border-radius:8px;background:rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.2);color:#fff;font-size:12px;font-weight:700;" />' +
              '<input id="adminAmount" type="number" placeholder="数量，负数表示扣减" style="padding:5px 8px;border-radius:8px;background:rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.2);color:#fff;font-size:12px;font-weight:700;" />' +
              '<input id="adminReason" placeholder="备注（可留空）" style="padding:5px 8px;border-radius:8px;background:rgba(0,0,0,.5);border:1px solid rgba(255,255,255,.2);color:#fff;font-size:12px;" />' +
              '<div style="display:flex;gap:6px;">' +
                '<button onclick="adminDoGrant(100)" style="flex:1;padding:5px;border-radius:8px;background:#059669;color:#fff;font-size:11px;font-weight:900;border:none;">发 100</button>' +
                '<button onclick="adminDoGrant(500)" style="flex:1;padding:5px;border-radius:8px;background:#0d9488;color:#fff;font-size:11px;font-weight:900;border:none;">发 500</button>' +
                '<button onclick="adminDoGrant(0)" style="flex:1;padding:5px;border-radius:8px;background:#b45309;color:#fff;font-size:11px;font-weight:900;border:none;">按输入</button>' +
              '</div>' +
              '<div id="adminMsg" style="font-size:11px;font-weight:700;color:#fbbf24;min-height:14px;"></div>' +
            '</div>' +
          '</div>' +
          '<div style="flex:1;display:flex;flex-direction:column;min-height:0;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.12);border-radius:12px;padding:8px;">' +
            '<div style="font-size:12px;font-weight:900;color:#e2e8f0;margin-bottom:6px;">最近流水</div>' +
            '<div id="adminLogList" style="flex:1;overflow-y:auto;min-height:0;font-size:11px;"></div>' +
          '</div>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    adminRefresh();
  };

  window.adminRefresh = function () {
    var list = document.getElementById('adminPlayerList');
    if (list) list.innerHTML = '<div style="color:#94a3b8;font-size:11px;">读取中…</div>';

    Account.adminList().then(function (players) {
      if (!players.length) {
        list.innerHTML = '<div style="color:#94a3b8;font-size:11px;">还没有玩家注册</div>';
        return;
      }
      list.innerHTML = players.map(function (p) {
        var isAdmin = p.role === 'admin';
        return '<div onclick="document.getElementById(\'adminTarget\').value=' + JSON.stringify(p.nickname).replace(/"/g, '&quot;') + '"' +
          ' style="display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 7px;border-radius:8px;background:rgba(0,0,0,.3);margin-bottom:4px;cursor:pointer;">' +
            '<div style="display:flex;align-items:center;gap:5px;min-width:0;">' +
              '<span style="font-size:12px;font-weight:800;color:#e2e8f0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(p.nickname) + '</span>' +
              (isAdmin ? '<span style="background:#dc2626;color:#fff;font-size:9px;font-weight:900;padding:0 4px;border-radius:4px;">管理员</span>' : '') +
            '</div>' +
            '<span style="font-size:12px;font-weight:900;color:#fbbf24;flex-shrink:0;">' + p.points + '</span>' +
          '</div>';
      }).join('');
    }).catch(function (e) {
      if (list) list.innerHTML = '<div style="color:#fda4af;font-size:11px;">' + escapeHtml(e.message) + '</div>';
    });

    Account.adminLogs(80).then(function (logs) {
      var box = document.getElementById('adminLogList');
      if (!box) return;
      if (!logs.length) { box.innerHTML = '<div style="color:#94a3b8;">暂无记录</div>'; return; }
      box.innerHTML = logs.map(function (l) {
        var positive = l.delta > 0;
        var color = positive ? '#6ee7b7' : '#fda4af';
        var sign = positive ? '+' : '';
        var t = (l.created_at || '').replace('T', ' ').slice(5, 16);
        return '<div style="display:flex;justify-content:space-between;gap:5px;padding:2px 0;border-bottom:1px solid rgba(255,255,255,.06);">' +
          '<span style="color:#cbd5e1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + escapeHtml(l.nickname) + '</span>' +
          '<span style="color:' + color + ';font-weight:900;flex-shrink:0;">' + sign + l.delta + '</span>' +
          '<span style="color:#64748b;flex-shrink:0;">' + t + '</span>' +
        '</div>';
      }).join('');
    }).catch(function () { /* 忽略 */ });
  };

  window.adminDoGrant = function (preset) {
    var targetEl = document.getElementById('adminTarget');
    var amountEl = document.getElementById('adminAmount');
    var reasonEl = document.getElementById('adminReason');
    var msgEl = document.getElementById('adminMsg');
    if (!targetEl || !amountEl) return;

    var nick = (targetEl.value || '').trim();
    var amount = preset || parseInt(amountEl.value, 10);

    function say(text, ok) {
      if (!msgEl) return;
      msgEl.textContent = text;
      msgEl.style.color = ok ? '#6ee7b7' : '#fda4af';
    }

    if (!nick) { say('请填或点选玩家昵称', false); return; }
    if (!amount || isNaN(amount)) { say('请填发放数量', false); return; }

    say('提交中…', true);
    Account.adminGrant(nick, amount, (reasonEl && reasonEl.value || '').trim() || '管理员发放')
      .then(function (res) {
        say('已发放：' + nick + ' 现在有 ' + res.points + ' 积分', true);
        if (amountEl) amountEl.value = '';
        adminRefresh();
      })
      .catch(function (e) { say(e.message || '发放失败', false); });
  };

  /* ================================================================
   * 启动：恢复登录态
   * ================================================================ */
  function boot() {
    window.updateAccountBar();
    if (!Account.configured) {
      console.warn('[账号] 未配置 Supabase，账号功能不可用');
      return;
    }
    Account.restore().then(function () {
      window.updateAccountBar();
      if (Account.ready) Account.refresh();
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();