// ==UserScript==
// @name         X 强制翻译
// @namespace    https://github.com/zky/MyCode
// @version      1.1.1
// @description  时间线上的外文帖子不用点进去，滚到就自动翻译。默认用 X 自带的 Grok 翻译，也可以填自己的 key（OpenAI 兼容接口）
// @match        https://x.com/*
// @match        https://twitter.com/*
// @match        https://m.x.com/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// @connect      *
// @run-at       document-idle
// @noframes
// @license      MIT
// ==/UserScript==

(function () {
  'use strict';

  const pageWin = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;

  // ---------- 设置 ----------
  // engine: grok = 只用 X 自带翻译；custom = 只用自己的 key；grok-fallback = 先用 Grok，额度用完或失败时换自己的 key
  const DEFAULTS = {
    engine: 'grok',
    targetLang: 'zh',
    targetLangName: '简体中文',
    apiBase: 'https://api.openai.com/v1',
    apiKey: '',
    model: '',
    concurrency: 2,
  };
  const settings = { ...DEFAULTS, ...(GM_getValue('settings', {}) || {}) };
  function saveSettings(next) {
    Object.assign(settings, next);
    GM_setValue('settings', settings);
  }
  const customReady = () => Boolean(settings.apiKey && settings.apiBase && settings.model);

  const VISIBLE_DELAY_MS = 400;    // 帖子在屏幕上停留多久才翻译，快速划过的不浪费额度
  const GROK_MIN_REMAINING = 5;    // Grok 剩余额度低于这个数就暂停，给手动点"显示翻译"留一点
  const CACHE_KEY = 'xft-cache-v2';
  const CACHE_LIMIT = 600;

  // 不需要翻译的语言：X 用来标记纯表情/纯话题/纯 @/无法识别的代码
  const SKIP_LANGS = new Set(['zxx', 'und', 'qme', 'qht', 'qam', 'qst', 'qct', 'art']);
  const isTargetLang = (lang) => {
    const t = settings.targetLang.toLowerCase();
    return lang === t || lang.startsWith(t + '-') || t.startsWith(lang + '-');
  };

  // X 网页版公开的固定 Bearer（不是账号凭证），配合 ct0 cookie 以当前登录身份请求
  const BEARER = 'Bearer AAAAAAAAAAAAAAAAAAAAANRILgAAAAAAnNwIzUejRCOuH5E6I8xnZz4puTs%3D1Zv7ttfk8LF81IUq16cHjhLTvJu4FA33AGWWjCpTnA';
  const GROK_API = 'https://api.x.com/2/grok/translation.json';

  // ---------- 缓存（存在页面 localStorage，只放译文，不放 key） ----------
  let cache = {};
  try { cache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch { cache = {}; }
  let cacheSaveTimer = 0;
  const cacheKey = (id) => `${id}:${settings.targetLang}`;
  function cacheSet(id, text, engine) {
    cache[cacheKey(id)] = { t: text, e: engine, at: Date.now() };
    clearTimeout(cacheSaveTimer);
    cacheSaveTimer = setTimeout(() => {
      const keys = Object.keys(cache);
      if (keys.length > CACHE_LIMIT) {
        keys.sort((a, b) => cache[a].at - cache[b].at)
          .slice(0, keys.length - CACHE_LIMIT).forEach((k) => delete cache[k]);
      }
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch {}
    }, 1000);
  }

  // ---------- 样式 ----------
  const style = document.createElement('style');
  style.textContent = `
    .xft-box { margin-top: 6px; padding: 6px 10px; border-left: 3px solid rgb(29,155,240);
      border-radius: 4px; background: rgba(29,155,240,0.07); font-size: 15px; line-height: 1.45;
      white-space: pre-wrap; word-break: break-word; color: inherit; cursor: text; }
    .xft-label { display: block; font-size: 12px; opacity: .6; margin-bottom: 2px; user-select: none; cursor: pointer; }
    .xft-box.xft-collapsed .xft-text { display: none; }
    .xft-box.xft-pending { opacity: .55; }
    .xft-box.xft-error { border-left-color: rgb(244,33,46); background: rgba(244,33,46,0.06); }
    .xft-mask { position: fixed; inset: 0; z-index: 2147483600; background: rgba(0,0,0,.4);
      display: flex; align-items: center; justify-content: center; }
    .xft-dialog { width: min(440px, 92vw); background: #fff; color: #0f1419; border-radius: 14px; padding: 18px 20px;
      font: 14px/1.5 -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; box-shadow: 0 8px 30px rgba(0,0,0,.25); }
    .xft-dialog h3 { margin: 0 0 12px; font-size: 17px; }
    .xft-dialog label { display: block; margin: 10px 0 4px; font-weight: 600; font-size: 13px; }
    .xft-dialog input, .xft-dialog select { width: 100%; box-sizing: border-box; padding: 7px 9px;
      border: 1px solid #cfd9de; border-radius: 8px; font: inherit; background: #fff; color: inherit; }
    .xft-dialog .xft-hint { font-size: 12px; color: #536471; margin-top: 3px; }
    .xft-dialog .xft-row { display: flex; gap: 8px; justify-content: flex-end; margin-top: 16px; }
    .xft-dialog button { padding: 7px 16px; border-radius: 999px; border: 1px solid #cfd9de; background: #fff;
      font: inherit; font-weight: 600; cursor: pointer; color: inherit; }
    .xft-dialog button.xft-primary { background: #0f1419; color: #fff; border-color: #0f1419; }
    .xft-dialog .xft-status { font-size: 12px; margin-top: 8px; min-height: 18px; color: #536471; }
    @media (prefers-color-scheme: dark) {
      .xft-dialog { background: #15202b; color: #e7e9ea; }
      .xft-dialog input, .xft-dialog select, .xft-dialog button { background: #15202b; border-color: #38444d; }
      .xft-dialog button.xft-primary { background: #eff3f4; color: #0f1419; border-color: #eff3f4; }
      .xft-dialog .xft-hint, .xft-dialog .xft-status { color: #8b98a5; }
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  // ---------- 引擎：X 自带 Grok ----------
  let grokPausedUntil = 0;
  class QuotaError extends Error {}

  function readCookie(name) {
    const m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }

  async function translateWithGrok(id) {
    if (Date.now() < grokPausedUntil) throw new QuotaError('Grok 翻译额度暂时用完');
    const ct0 = readCookie('ct0');
    if (!ct0) throw new Error('未登录 X');
    // 用页面自己的 fetch，请求带的是 x.com 的来源和 cookie
    const res = await pageWin.fetch(GROK_API, {
      method: 'POST',
      credentials: 'include',
      headers: {
        authorization: BEARER,
        'x-csrf-token': ct0,
        'x-twitter-auth-type': 'OAuth2Session',
        'x-twitter-active-user': 'yes',
        'x-twitter-client-language': (document.documentElement.lang || 'zh-cn').toLowerCase(),
        'content-type': 'text/plain;charset=UTF-8',
      },
      body: JSON.stringify({ content_type: 'POST', id, dst_lang: settings.targetLang }),
    });
    const remaining = Number(res.headers.get('x-rate-limit-remaining'));
    const reset = Number(res.headers.get('x-rate-limit-reset'));
    if (res.status === 429 || (Number.isFinite(remaining) && remaining <= GROK_MIN_REMAINING)) {
      grokPausedUntil = Number.isFinite(reset) && reset > 0 ? reset * 1000 + 1000 : Date.now() + 15 * 60 * 1000;
    }
    if (res.status === 429) throw new QuotaError('Grok 翻译额度暂时用完');
    if (!res.ok) throw new Error('Grok HTTP ' + res.status);
    const data = await res.json();
    const text = data && data.result && data.result.text;
    if (typeof text !== 'string' || !text.trim()) throw new Error('Grok 没有返回译文');
    return text;
  }

  // ---------- 引擎：自己的 key（OpenAI 兼容 /chat/completions） ----------
  // 走 GM_xmlhttpRequest：不受 x.com 的 CSP/CORS 限制，key 也不会进入页面环境
  function gmRequest(opts) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        timeout: 60000,
        ...opts,
        onload: resolve,
        onerror: () => reject(new Error('网络错误')),
        ontimeout: () => reject(new Error('请求超时')),
      });
    });
  }

  function chatUrl() {
    const base = settings.apiBase.trim().replace(/\/+$/, '');
    return /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
  }

  async function translateWithCustom(text) {
    if (!customReady()) throw new Error('还没填自己的 API 设置');
    if (!text.trim()) throw new Error('没取到帖子正文');
    const res = await gmRequest({
      method: 'POST',
      url: chatUrl(),
      headers: {
        'content-type': 'application/json',
        authorization: 'Bearer ' + settings.apiKey.trim(),
      },
      data: JSON.stringify({
        model: settings.model.trim(),
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: `你是专业翻译。把用户发来的社交媒体帖子翻译成${settings.targetLangName}，语气自然口语化。`
              + '只输出译文，不要解释、不要加引号。网址、@用户名、#话题、表情和换行保持原样。'
              + `如果原文已经是${settings.targetLangName}，原样输出。`,
          },
          { role: 'user', content: text },
        ],
      }),
    });
    let data = null;
    try { data = JSON.parse(res.responseText); } catch {}
    if (res.status === 401 || res.status === 403) throw new Error('key 无效或没有权限（HTTP ' + res.status + '）');
    if (res.status === 429) throw new QuotaError('自己的 key 被限流了');
    if (res.status < 200 || res.status >= 300) {
      const msg = data && data.error && (data.error.message || data.error);
      throw new Error('HTTP ' + res.status + (msg ? '：' + String(msg).slice(0, 80) : ''));
    }
    const out = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (typeof out !== 'string' || !out.trim()) throw new Error('接口没有返回译文');
    return out.trim();
  }

  // ---------- 调度 ----------
  async function translate(job) {
    const useGrok = settings.engine !== 'custom';
    const canFallback = settings.engine === 'grok-fallback' && customReady();
    if (useGrok) {
      try {
        return { text: await translateWithGrok(job.id), engine: 'Grok' };
      } catch (err) {
        if (!canFallback) throw err;
      }
    }
    return { text: await translateWithCustom(job.getText()), engine: settings.model.trim() };
  }

  let inFlight = 0;
  let retryTimer = 0;
  const queue = [];
  const pending = new Map(); // id -> Promise<{text, engine}>

  function pump() {
    while (inFlight < Math.max(1, Number(settings.concurrency) || 2) && queue.length) {
      const job = queue.shift();
      if (!job.box.isConnected) continue;
      inFlight++;
      let p = pending.get(job.id);
      if (!p) {
        p = translate(job);
        pending.set(job.id, p);
        p.then((r) => cacheSet(job.id, r.text, r.engine), () => {}).finally(() => pending.delete(job.id));
      }
      p.then((r) => fillBox(job.box, r))
        .catch((err) => {
          if (err instanceof QuotaError) {
            // 额度用完：放回队列，稍后自动重试
            setLabel(job.box, '⏸ ' + err.message + '，稍后自动继续');
            queue.push(job);
            scheduleRetry();
          } else {
            failBox(job, err);
          }
        })
        .finally(() => { inFlight--; if (!retryTimer) pump(); });
    }
  }

  function scheduleRetry() {
    if (retryTimer) return;
    const wait = settings.engine !== 'custom' && grokPausedUntil > Date.now()
      ? Math.min(grokPausedUntil - Date.now() + 50, 60000) : 20000;
    retryTimer = setTimeout(() => { retryTimer = 0; pump(); }, wait);
  }

  // ---------- DOM ----------
  function setLabel(box, text) { box.querySelector('.xft-label').textContent = text; }

  function makeBox(id) {
    const box = document.createElement('div');
    box.className = 'xft-box xft-pending';
    box.dataset.xftId = id;
    const label = document.createElement('span');
    label.className = 'xft-label';
    label.textContent = '🌐 翻译中…';
    const text = document.createElement('div');
    text.className = 'xft-text';
    box.append(label, text);
    // 点标签折叠/展开；阻止冒泡，免得点进帖子详情
    label.addEventListener('click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (box.classList.contains('xft-error')) return;
      box.classList.toggle('xft-collapsed');
    });
    box.addEventListener('click', (e) => e.stopPropagation());
    return box;
  }

  function fillBox(box, r) {
    box.classList.remove('xft-pending', 'xft-error');
    setLabel(box, `🌐 ${r.engine} 翻译（点此折叠）`);
    box.querySelector('.xft-text').textContent = r.text;
  }

  function failBox(job, err) {
    const { box } = job;
    box.classList.remove('xft-pending');
    box.classList.add('xft-error');
    const label = box.querySelector('.xft-label');
    label.textContent = '⚠️ 翻译失败：' + (err && err.message || '未知错误') + '（点此重试）';
    label.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      label.onclick = null;
      box.classList.remove('xft-error');
      box.classList.add('xft-pending');
      label.textContent = '🌐 翻译中…';
      queue.push(job);
      pump();
    };
  }

  // 正文转纯文本：表情是 <img alt>，innerText 会漏掉
  function extractText(el) {
    let out = '';
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) out += child.nodeValue;
        else if (child.nodeType === 1) {
          if (child.tagName === 'IMG') out += child.getAttribute('alt') || '';
          else if (child.tagName === 'BR') out += '\n';
          else walk(child);
        }
      }
    };
    walk(el);
    return out.replace(/…$/, '').trim();
  }

  // 找主帖的帖子 ID（引用的帖子在 div[role=link] 里，跳过）
  function getMainStatusId(article) {
    for (const a of article.querySelectorAll('a[href*="/status/"]')) {
      if (!a.querySelector('time')) continue;
      if (a.closest('div[role="link"]')) continue;
      const m = a.getAttribute('href').match(/\/status\/(\d+)/);
      if (m) return m[1];
    }
    // 详情页的主帖时间链接有时不在 article 里，用地址栏兜底
    const m = location.pathname.match(/\/status\/(\d+)/);
    if (m && article.matches('[tabindex="-1"]')) return m[1];
    return '';
  }

  function hasNativeTranslation(article) {
    // X 已经自己翻译过（出现"显示原文"/"翻译自"）就不重复
    return [...article.querySelectorAll('button, span')].some((el) => {
      const t = el.textContent.trim();
      return t === '显示原文' || t === '顯示原文' || t === 'Show original' || /^翻译自|^翻譯自|^Translated from/.test(t);
    });
  }

  function processArticle(article) {
    if (article.dataset.xftDone) return;
    const textEl = [...article.querySelectorAll('[data-testid="tweetText"]')]
      .find((el) => !el.closest('div[role="link"]'));
    if (!textEl) return;
    const lang = (textEl.getAttribute('lang') || '').toLowerCase();
    if (!lang || SKIP_LANGS.has(lang) || isTargetLang(lang)) { article.dataset.xftDone = '1'; return; }
    const id = getMainStatusId(article);
    if (!id) return;
    article.dataset.xftDone = '1';
    if (hasNativeTranslation(article)) return;

    const box = makeBox(id);
    textEl.insertAdjacentElement('afterend', box);
    const cached = cache[cacheKey(id)];
    if (cached) { fillBox(box, { text: cached.t, engine: cached.e || 'Grok' }); return; }
    // 正文在请求时再取：被"显示更多"截断的帖子，展开后再重试能拿到全文
    queue.push({ id, box, getText: () => (textEl.isConnected ? extractText(textEl) : '') });
    pump();
  }

  // 只翻译在屏幕上停留了一会儿的帖子
  const timers = new WeakMap();
  const observed = new WeakSet(); // 观察过的帖子（只观察一次）
  const watching = new Set();     // 正在观察、还没处理的帖子，用来清理被 X 移出页面的
  function unwatch(article) {
    io.unobserve(article);
    watching.delete(article);
    const t = timers.get(article);
    if (t) { clearTimeout(t); timers.delete(article); }
  }
  const io = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      const article = entry.target;
      if (entry.isIntersecting) {
        if (timers.has(article)) continue;
        timers.set(article, setTimeout(() => {
          timers.delete(article);
          unwatch(article);
          processArticle(article);
        }, VISIBLE_DELAY_MS));
      } else if (timers.has(article)) {
        clearTimeout(timers.get(article));
        timers.delete(article);
      }
    }
  }, { rootMargin: '150px 0px' });

  function scan() {
    // X 的时间线是虚拟列表，划走的帖子会被移出页面；不解除观察的话它们会一直留在内存里，
    // IntersectionObserver 每帧还要算一遍
    for (const article of watching) {
      if (!article.isConnected) unwatch(article);
    }
    for (const article of document.querySelectorAll('article[data-testid="tweet"]')) {
      if (observed.has(article) || article.dataset.xftDone) continue;
      observed.add(article);
      watching.add(article);
      io.observe(article);
    }
  }

  // X 的 DOM 变动非常频繁（视频计时、时间戳、悬浮卡片……），不能每次变动都全页扫描：
  // 只在有新元素插入时才扫，而且最多每 SCAN_INTERVAL_MS 扫一次，标签页在后台时不扫
  const SCAN_INTERVAL_MS = 300;
  let scanTimer = 0;
  function queueScan() {
    if (scanTimer || document.hidden) return;
    scanTimer = setTimeout(() => { scanTimer = 0; scan(); }, SCAN_INTERVAL_MS);
  }
  new MutationObserver((records) => {
    if (scanTimer || document.hidden) return;
    for (const r of records) {
      for (const n of r.addedNodes) {
        // 文字节点替换（计时器、自己改标签文字）和自己插入的译文框都不触发扫描
        if (n.nodeType === 1 && !n.classList.contains('xft-box')) { queueScan(); return; }
      }
    }
  }).observe(document.body || document.documentElement, { childList: true, subtree: true });
  document.addEventListener('visibilitychange', queueScan);
  scan();

  // ---------- 设置面板 ----------
  function openSettings() {
    if (document.querySelector('.xft-mask')) return;
    const mask = document.createElement('div');
    mask.className = 'xft-mask';
    mask.innerHTML = `
      <div class="xft-dialog" role="dialog" aria-label="X 强制翻译设置">
        <h3>X 强制翻译设置</h3>
        <label>翻译方式</label>
        <select data-k="engine">
          <option value="grok">只用 X 自带的 Grok 翻译（免费，每 15 分钟约 100 条）</option>
          <option value="grok-fallback">先用 Grok，额度用完或失败时换自己的 key</option>
          <option value="custom">只用自己的 key</option>
        </select>
        <label>API 地址（OpenAI 兼容）</label>
        <input data-k="apiBase" placeholder="https://api.openai.com/v1">
        <div class="xft-hint">填到 /v1 即可，会自动补上 /chat/completions。OpenRouter、DeepSeek、硅基流动、自建中转都行。</div>
        <label>API Key</label>
        <input data-k="apiKey" type="password" autocomplete="off" placeholder="sk-...">
        <div class="xft-hint">只存在油猴的脚本存储里，请求经油猴直接发给上面的地址，X 页面拿不到。</div>
        <label>模型</label>
        <input data-k="model" placeholder="例如 gpt-4.1-mini、deepseek-chat">
        <label>目标语言</label>
        <select data-k="targetLang">
          <option value="zh" data-name="简体中文">简体中文</option>
          <option value="zh-TW" data-name="繁体中文（台湾用语）">繁体中文</option>
          <option value="en" data-name="English">English</option>
          <option value="ja" data-name="日本語">日本語</option>
        </select>
        <div class="xft-status"></div>
        <div class="xft-row">
          <button type="button" data-act="test">测试 key</button>
          <button type="button" data-act="cancel">取消</button>
          <button type="button" class="xft-primary" data-act="save">保存</button>
        </div>
      </div>`;
    const $ = (sel) => mask.querySelector(sel);
    for (const el of mask.querySelectorAll('[data-k]')) el.value = settings[el.dataset.k] ?? '';
    const status = $('.xft-status');
    const read = () => {
      const v = {};
      for (const el of mask.querySelectorAll('[data-k]')) v[el.dataset.k] = el.value.trim();
      const opt = $('[data-k="targetLang"]').selectedOptions[0];
      v.targetLangName = opt ? opt.dataset.name : DEFAULTS.targetLangName;
      return v;
    };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    const close = () => { mask.remove(); document.removeEventListener('keydown', onKey, true); };
    mask.addEventListener('click', async (e) => {
      if (e.target === mask) return close();
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'cancel') close();
      if (act === 'save') {
        const v = read();
        if (v.engine !== 'grok' && !(v.apiKey && v.apiBase && v.model)) {
          status.textContent = '⚠️ 用自己的 key 需要填 API 地址、Key 和模型';
          return;
        }
        const langChanged = v.targetLang !== settings.targetLang;
        saveSettings(v);
        close();
        if (langChanged) location.reload();
      }
      if (act === 'test') {
        const v = read();
        const backup = { ...settings };
        Object.assign(settings, v);
        status.textContent = '测试中…';
        try {
          const out = await translateWithCustom('Hello! This is a quick test from my X translator.');
          status.textContent = '✅ 可用：' + out.slice(0, 60);
        } catch (err) {
          status.textContent = '⚠️ ' + err.message;
        } finally {
          Object.assign(settings, backup);
        }
      }
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(mask);
  }

  GM_registerMenuCommand('⚙️ 翻译设置', openSettings);
  GM_registerMenuCommand('🗑 清空译文缓存', () => {
    cache = {};
    try { localStorage.removeItem(CACHE_KEY); } catch {}
    alert('已清空，刷新页面后重新翻译');
  });
})();
