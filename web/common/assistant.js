// 智能助手：右下角按钮 + 右侧对话面板。后台、手机管理、门店工作台共用，不依赖 Vue。
// 服务器调用 DeepSeek，只能查账号本来能看的数据，见 backend/app/services/assistant.py。
// 用法：await ShouyinAssistant.mount({ storeId: () => 当前门店 id, touch, fab })，能用时返回 true；fab:false 时页面自己放入口调 open()。
// 退出登录时 ShouyinAssistant.unmount()。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ShouyinAssistant = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const escH = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // 极简 Markdown：粗体、行内代码、列表、表格、标题，其余按段落。先转义再排版，不会插入任意 HTML。
  function inline(s) {
    return escH(s).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
  }
  function markdown(text) {
    const lines = String(text || '').replace(/\r/g, '').split('\n');
    const out = [];
    let i = 0;
    const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
    while (i < lines.length) {
      const l = lines[i];
      if (/^\s*\|.*\|\s*$/.test(l) && i + 1 < lines.length && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1])) {
        const head = cells(l);
        i += 2;
        const body = [];
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) body.push(cells(lines[i++]));
        out.push('<div class="ai-table"><table><thead><tr>' + head.map(c => '<th>' + inline(c) + '</th>').join('') + '</tr></thead><tbody>' +
          body.map(r => '<tr>' + r.map(c => '<td>' + inline(c) + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      if (/^\s*([-*•]|\d+[.、])\s+/.test(l)) {
        const ordered = /^\s*\d/.test(l);
        const items = [];
        while (i < lines.length && /^\s*([-*•]|\d+[.、])\s+/.test(lines[i])) items.push(lines[i++].replace(/^\s*([-*•]|\d+[.、])\s+/, ''));
        out.push((ordered ? '<ol>' : '<ul>') + items.map(t => '<li>' + inline(t) + '</li>').join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      const h = l.match(/^#{1,4}\s+(.*)$/);
      if (h) { out.push('<p class="ai-h">' + inline(h[1]) + '</p>'); i++; continue; }
      if (!l.trim()) { i++; continue; }
      const para = [inline(lines[i++])];  // 不完整的表格行也必须前进
      while (i < lines.length && lines[i].trim() && !/^\s*([-*•]|\d+[.、])\s+/.test(lines[i]) && !/^\s*\|/.test(lines[i]) && !/^#{1,4}\s/.test(lines[i])) para.push(inline(lines[i++]));
      out.push('<p>' + para.join('<br>') + '</p>');
    }
    return out.join('');
  }

  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/></svg>';
  let state = null;

  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

  async function mount(opts) {
    unmount();
    const o = Object.assign({ storeId: () => null, touch: false, fab: true }, opts || {});
    const api = window.Shouyin && window.Shouyin.api;
    if (!api) return false;
    let st;
    try { st = await api.get('/api/assistant/status'); } catch (e) { return false; }
    if (!st.allowed || !st.enabled) return false;
    unmount();  // 等状态期间可能又调用过一次
    const s = state = { o, st, history: [], busy: false };
    const btn = s.btn = el('button', 'ai-fab' + (o.touch ? ' touch' : ''), ICON + '<span>智能助手</span>');
    btn.type = 'button';
    // 入口外面包一层，带一个“贴边收起”小按钮；收起后只在右边缘露出把手，不挡页面（本机记住）
    const dock = s.dock = el('div', 'ai-dock');
    const fold = el('button', 'ai-fold', '›');
    fold.type = 'button';
    const setMin = (v) => {
      dock.classList.toggle('min', v);
      fold.title = v ? '展开' : '贴边收起';
      fold.setAttribute('aria-label', fold.title);
      btn.title = v ? '展开智能助手' : '';
      btn.setAttribute('aria-label', v ? '展开智能助手' : '智能助手');
      try { localStorage.setItem('ai.fabMin', v ? '1' : '0'); } catch (e) {}
    };
    let min0 = false; try { min0 = localStorage.getItem('ai.fabMin') === '1'; } catch (e) {}
    setMin(min0);
    fold.addEventListener('click', (e) => { e.stopPropagation(); setMin(!dock.classList.contains('min')); });
    dock.appendChild(btn); dock.appendChild(fold);
    if (!o.fab) dock.style.display = 'none';  // 页面自己放入口，调用 open()
    const panel = s.panel = el('div', 'ai-panel' + (o.touch ? ' touch' : ''));
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', '智能助手');
    panel.innerHTML = `
      <div class="ai-head"><span class="ai-title">智能助手</span><span class="ai-grow"></span>
        <button type="button" class="ai-icon ai-clear" title="清空对话">清空</button>
        <button type="button" class="ai-icon ai-close" aria-label="关闭">×</button></div>
      <div class="ai-body"></div>
      <form class="ai-input"><input type="text" maxlength="500" autocomplete="off" placeholder="输入问题，例如：今天卖了多少钱" aria-label="输入问题">
        <button type="submit" class="ai-send">发送</button></form>`;
    document.body.appendChild(dock);
    document.body.appendChild(panel);
    const body = panel.querySelector('.ai-body'), input = panel.querySelector('input'), form = panel.querySelector('form');
    s.body = body; s.input = input; s.clear = panel.querySelector('.ai-clear');
    // 贴边收起时点把手先展开入口，再点才打开对话
    btn.addEventListener('click', () => { if (dock.classList.contains('min')) setMin(false); else toggle(true); });
    panel.querySelector('.ai-close').addEventListener('click', () => toggle(false));
    panel.querySelector('.ai-clear').addEventListener('click', () => { s.history = []; welcome(); });
    form.addEventListener('submit', (e) => { e.preventDefault(); send(input.value); });
    s.onKey = (e) => { if (e.key === 'Escape' && panel.classList.contains('open')) toggle(false); };
    window.addEventListener('keydown', s.onKey);
    welcome();
    return true;
  }

  function welcome() {
    const s = state;
    s.body.innerHTML = '';
    s.clear.disabled = true;  // 没有对话记录时“清空”不可点
    if (s.st.configured && !s.st.over_budget) {
      s.body.appendChild(el('div', 'ai-hello', '<b>你好，我是智能助手</b><span>可以帮你查营收、库存、订单和临期批次，也能帮你起草出入库单（执行前会让你确认）。可以直接提问，或点下面的问题试试：</span>'));
    }
    if (!s.st.configured) {
      s.body.appendChild(el('div', 'ai-note', '智能助手还没有配置。请管理员在服务器上填写 DeepSeek 密钥（见 docs/上线配置.md）。'));
      s.input.disabled = true;
    } else if (s.st.over_budget) {
      s.body.appendChild(el('div', 'ai-note', '本月费用已到上限，智能助手暂停使用。可在后台“业务规则”里调整上限。'));
      s.input.disabled = true;
    }
    const sug = el('div', 'ai-sugs');
    (s.st.suggestions || []).forEach(t => {
      const b = el('button', 'ai-sug', escH(t)); b.type = 'button';
      b.disabled = s.input.disabled;
      b.addEventListener('click', () => send(t));
      sug.appendChild(b);
    });
    s.body.appendChild(sug);
  }

  function toggle(open) {
    const s = state;
    if (!s) return;
    s.panel.classList.toggle('open', open);
    s.dock.classList.toggle('hidden', open);
    if (!open && document.activeElement === s.input) s.input.blur();
    if (open && !s.o.touch && !s.input.disabled) setTimeout(() => s.input.focus(), 50);
  }

  function bubble(role, html) {
    const b = el('div', 'ai-msg ' + role, html);
    state.body.appendChild(b);
    state.body.scrollTop = state.body.scrollHeight;
    return b;
  }

  async function send(text) {
    const s = state;
    text = String(text || '').trim();
    if (!s || s.busy || !text || s.input.disabled) return;
    s.busy = true;
    s.input.value = '';
    s.input.blur();
    const sug = s.body.querySelector('.ai-sugs');
    if (sug) sug.remove();
    bubble('user', escH(text));
    s.clear.disabled = false;
    const wait = bubble('bot pending', '<span class="ai-dots"><i></i><i></i><i></i></span>正在查询');
    const send = s.panel.querySelector('.ai-send');
    send.disabled = true;
    try {
      const r = await window.Shouyin.api.post('/api/assistant/ask', { question: text, store_id: s.o.storeId(), history: s.history });
      if (state !== s) return;
      wait.classList.remove('pending');
      wait.innerHTML = markdown(r.answer) + (r.sources && r.sources.length ? '<div class="ai-src">数据来源：' + r.sources.map(escH).join('；') + '</div>' : '');
      (r.actions || []).forEach(a => wait.appendChild(actionCard(a)));
      s.history.push({ role: 'user', content: text }, { role: 'assistant', content: r.answer });
      s.history = s.history.slice(-6);
      s.st.used_today += 1;
    } catch (e) {
      if (state !== s) return;
      wait.className = 'ai-msg bot error';
      wait.textContent = e.message || '出错了，请稍后再试';
    } finally {
      if (state === s) {
        s.busy = false; send.disabled = false;
        s.body.scrollTop = s.body.scrollHeight;
      }
    }
  }

  // 待确认单：智能助手提出的新增商品、改价、出入库，点“确认执行”后服务器才执行
  function actionCard(a) {
    const box = el('div', 'ai-act');
    const draw = (x) => {
      const pending = x.status === 'pending';
      box.className = 'ai-act ' + x.status;
      box.innerHTML = '<div class="ai-act-title">' + escH(x.title) + '</div>' +
        '<ul>' + (x.detail || []).map(d => '<li>' + escH(d) + '</li>').join('') + '</ul>' +
        (pending ? '<div class="ai-act-btns"><button type="button" class="ai-act-ok">确认执行</button><button type="button" class="ai-act-no">取消</button></div>'
          : '<div class="ai-act-st">' + escH(x.status_text) + (x.result ? '：' + escH(x.result) : '') + '</div>');
      if (x.status === 'unknown' || x.status === 'running') {
        const check = el('button', 'ai-act-ok', '查询原操作');
        check.type = 'button';
        check.onclick = async () => {
          check.disabled = true;
          try { draw(await window.Shouyin.api.get('/api/assistant/actions/' + x.id)); }
          catch (e) { check.disabled = false; check.textContent = '查询失败，重新查询'; }
        };
        box.appendChild(check);
      }
      if (!pending) return;
      const go = async (what, btn) => {
        box.querySelectorAll('button').forEach(b => { b.disabled = true; });
        btn.textContent = what === 'confirm' ? '执行中…' : '取消中…';
        try { draw(await window.Shouyin.api.post('/api/assistant/actions/' + x.id + '/' + what)); }
        catch (e) { draw(Object.assign({}, x, { status: 'unknown', status_text: '结果待核实，请勿重复操作', result: e.message || '' })); }
      };
      box.querySelector('.ai-act-ok').addEventListener('click', (e) => go('confirm', e.target));
      box.querySelector('.ai-act-no').addEventListener('click', (e) => go('cancel', e.target));
    };
    draw(a);
    return box;
  }

  function unmount() {
    if (!state) return;
    state.dock.remove(); state.panel.remove();
    window.removeEventListener('keydown', state.onKey);
    state = null;
  }

  return { mount, unmount, markdown, open: () => toggle(true) };
});
