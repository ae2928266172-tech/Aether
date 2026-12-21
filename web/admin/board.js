// 要货与调拨：看板（待处理 / 进行中 / 已完成，可拖拽）和时间轴
// 数据和“调拨”“驳回”弹窗都在库存页（Inventory）里，这里只负责摆放和拖拽。
const ReqBoard = (() => {
  const { ref, reactive, computed, watch, nextTick, onMounted, onBeforeUnmount } = Vue;
  const COLS = [['todo', '待处理'], ['doing', '进行中'], ['done', '已完成']];
  const parse = (s) => (s ? new Date(s.replace(' ', 'T')) : null);
  const hm = (s) => (s ? s.slice(5, 16) : '');
  const DAY = 86400000;
  const goods = (r) => r.lines.filter(l => +l.qty > 0).map(l => l.name + '×' + l.qty).join('、') || r.lines.map(l => l.name + '×' + l.sent_qty).join('、');
  // 完成度：已调拨按实发/申请（最多 100%），备货中算一半，驳回、撤回、待处理为 0
  const progress = (r) => {
    if (r.status === 'done') {
      const ask = r.lines.reduce((a, l) => a + (+l.qty || 0), 0), sent = r.lines.reduce((a, l) => a + (+l.sent_qty || 0), 0);
      return ask > 0 ? Math.min(1, sent / ask) : 1;
    }
    return r.stage === 'doing' ? 0.5 : 0;
  };
  const tone = (r) => (r.status === 'done' ? 'ok' : r.status !== 'pending' ? 'off' : r.stage === 'doing' ? 'doing' : 'todo');
  const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

  return {
    props: { reqs: Array, stores: Array, focus: Object, fulfill: Function, reject: Function },
    emits: ['reload', 'transfer'],
    template: `
  <div class="rb">
    <div class="toolbar rb-bar">
      <div class="segs mini"><div v-for="x in [['board', '看板'], ['timeline', '时间轴']]" :key="x[0]" class="seg" :class="{on: mode === x[0]}" @click="mode = x[0]">{{x[1]}}</div></div>
      <el-select v-if="stores.length > 1" v-model="store" placeholder="全部门店" clearable style="width:150px"><el-option v-for="s in stores" :key="s.id" :label="s.name" :value="s.id" /></el-select>
      <span class="grow"></span>
      <el-button type="primary" @click="$emit('transfer')">新建调拨单</el-button>
    </div>

    <div v-if="mode === 'board'" class="kb" :class="{dragging: !!drag}">
      <div v-for="c in COLS" :key="c[0]" class="kb-col" :class="['kb-' + c[0], {over: drag && drag.over === c[0], deny: drag && drag.over === c[0] && !canDrop(c[0])}]" :data-col="c[0]">
        <div class="kb-head"><span class="kb-dot"></span>{{c[1]}}<span class="kb-n">{{shown(c[0]).filter(x => x !== PH).length}}</span>
          <span v-if="c[0] === 'done'" class="kb-sub">近 30 天</span></div>
        <transition-group tag="div" name="kb" class="kb-list">
          <div v-for="r in shown(c[0])" :key="r === PH ? 'ph' : r.id" :data-id="r === PH ? null : r.id"
            :class="r === PH ? 'kb-ph' : ['kb-card', 't-' + tone(r), {flash: flashId === r.id, fixed: r.stage === 'done'}]"
            :style="r === PH ? {height: drag.h + 'px'} : null" @pointerdown="r !== PH && down($event, r)">
            <template v-if="r !== PH">
              <div class="kb-top"><b>{{r.store_name}}</b><el-tag v-if="r.stage === 'done'" size="small" :type="{done: 'success', rejected: 'danger', cancelled: 'info'}[r.status]">{{r.status_text}}</el-tag></div>
              <div class="kb-goods">{{goods(r)}}</div>
              <div v-if="r.remark" class="kb-meta">备注：{{r.remark}}</div>
              <div class="kb-meta">{{r.created_by_name || '门店'}} 提交 · {{hm(r.created_at)}}</div>
              <div v-if="r.started_at" class="kb-meta">{{r.started_by_name}} 开始备货 · {{hm(r.started_at)}}</div>
              <div v-if="r.stage === 'done'" class="kb-meta">{{r.handled_by_name}} {{r.status === 'done' ? '调拨' : r.status_text}} · {{hm(r.handled_at)}}<template v-if="r.transfer_doc_no"> · {{r.transfer_doc_no}}</template></div>
              <div v-if="r.handle_note" class="kb-meta">{{r.handle_note}}</div>
              <div v-if="r.stage !== 'done'" class="kb-acts">
                <el-button v-if="r.stage === 'todo'" size="small" @click="move(r, 'doing')">开始备货</el-button>
                <el-button v-else size="small" @click="move(r, 'todo')">退回</el-button>
                <el-button size="small" type="primary" @click="fulfill(r)">调拨</el-button>
                <el-button size="small" link type="danger" @click="reject(r)">驳回</el-button>
              </div>
              <div class="kb-no">{{r.no}}</div>
            </template>
          </div>
        </transition-group>
        <div v-if="!shown(c[0]).length" class="kb-empty">{{ c[0] === 'done' ? '近 30 天没有已完成的要货单' : (c[0] === 'todo' ? '没有待处理的要货申请' : '没有进行中的要货单') }}</div>
      </div>
    </div>

    <div v-else class="tl" @click.self="pin = null">
      <div class="tl-legend"><span class="t-todo"><i></i>待处理</span><span class="t-doing"><i></i>备货中</span><span class="t-ok"><i></i>已调拨</span><span class="t-off"><i></i>驳回 / 撤回</span>
        <span class="muted">条长为提交到完成用时，深色为完成度</span></div>
      <div class="tl-grid">
        <div class="tl-axis"><div class="tl-label"></div><div class="tl-track">
          <span v-for="d in ticks" :key="d.t" class="tl-tick" :style="{left: d.x + '%'}">{{d.text}}</span>
          <span class="tl-now" :style="{left: nowX + '%'}"></span></div></div>
        <div v-for="r in tlRows" :key="r.id" class="tl-row" :class="{flash: flashId === r.id}" :data-id="r.id">
          <div class="tl-label"><b>{{r.store_name}}</b><span>{{goods(r)}}</span></div>
          <div class="tl-track">
            <span v-for="d in ticks" :key="d.t" class="tl-grid-line" :style="{left: d.x + '%'}"></span>
            <div class="tl-bar" :class="'t-' + tone(r)" :style="bar(r)" @mouseenter="tip($event, r)" @mouseleave="untip" @click.stop="tip($event, r, true)">
              <i :style="{width: (progress(r) * 100) + '%'}"></i></div>
            <button v-for="n in nodes(r)" :key="n.k" type="button" class="tl-node" :class="['t-' + tone(r), {on: pin && pin.id === r.id && pin.k === n.k}]" :style="{left: n.x + '%'}"
              :aria-label="n.title" @mouseenter="tip($event, r, false, n)" @mouseleave="untip" @click.stop="tip($event, r, true, n)"></button>
          </div>
        </div>
        <div v-if="!tlRows.length" class="kb-empty" style="padding:40px 0">近 14 天没有要货单</div>
      </div>
      <div v-if="pop" class="tl-pop" :style="{left: pop.x + 'px', top: pop.y + 'px'}" @click.stop>
        <div class="tl-pop-h">{{pop.title}}</div>
        <div v-for="(l, i) in pop.lines" :key="i" class="tl-pop-l"><span>{{l[0]}}</span><b>{{l[1]}}</b></div>
      </div>
    </div>
  </div>`,
    setup(props, { emit }) {
      const PH = { ph: true };
      const mode = ref((() => { try { return localStorage.getItem('admin.reqMode') || 'board'; } catch (e) { return 'board'; } })());
      watch(mode, v => { try { localStorage.setItem('admin.reqMode', v); } catch (e) {} pop.value = null; pin.value = null; });
      const store = ref(null);
      const rows = computed(() => (props.reqs || []).filter(r => !store.value || r.store_id === store.value));
      // 每列的顺序：待处理、进行中按提交先后，已完成按处理时间倒序；拖拽后本次在列内的位置保留
      const order = reactive({ todo: [], doing: [], done: [] });
      const local = reactive({});  // id -> 拖动后、接口返回前的临时列
      const stageOf = (r) => local[r.id] || r.stage;
      const since = Date.now() - 30 * DAY;
      const col = (c) => {
        const list = rows.value.filter(r => stageOf(r) === c && (c !== 'done' || (parse(r.handled_at) || 0) >= since));
        const pos = (r) => { const i = order[c].indexOf(r.id); return i < 0 ? Infinity : i; };
        return list.sort((a, b) => pos(a) - pos(b) || (c === 'done' ? (b.handled_at || '').localeCompare(a.handled_at || '') : a.id - b.id));
      };
      const drag = ref(null);
      // 拖动时：被拖的卡片从原列拿掉，目标列在落点处让出一个空位
      const shown = (c) => {
        const list = col(c);
        const d = drag.value;
        if (!d || !d.started) return list;
        const rest = list.filter(r => r.id !== d.id);
        if (d.over === c && canDrop(c)) rest.splice(Math.min(d.idx, rest.length), 0, PH);
        else if (d.over !== c && d.from === c && !(d.over && canDrop(d.over))) return list;  // 拖到不能放的地方：原位不动
        return rest;
      };
      const canDrop = (c) => drag.value && (c !== 'done' || drag.value.from !== 'done');

      let fly = null, timer = null;
      const down = (ev, r) => {
        if (r.stage === 'done' || ev.button > 0 || ev.target.closest('button, a, .el-button')) return;
        if (ev.pointerType === 'mouse') ev.preventDefault();  // 鼠标拖动时不要选中文字
        const el = ev.currentTarget, box = el.getBoundingClientRect();
        drag.value = { id: r.id, row: r, from: stageOf(r), over: null, idx: 0, started: false, x0: ev.clientX, y0: ev.clientY, dx: ev.clientX - box.left, dy: ev.clientY - box.top, w: box.width, h: box.height, el, touch: ev.pointerType === 'touch' };
        // 手指：按住约 0.3 秒再拖，免得一划屏幕就拖走卡片
        if (ev.pointerType === 'touch') timer = setTimeout(() => begin(ev.clientX, ev.clientY), 300);
        window.addEventListener('pointermove', moveEv, { passive: false });
        window.addEventListener('pointerup', up);
        window.addEventListener('pointercancel', cancel);
        window.addEventListener('touchmove', blockTouch, { passive: false });
      };
      const blockTouch = (e) => { if (drag.value && drag.value.started) e.preventDefault(); };
      const begin = (x, y) => {
        const d = drag.value; if (!d || d.started) return;
        d.started = true;
        fly = d.el.cloneNode(true);
        fly.classList.add('kb-fly');
        Object.assign(fly.style, { width: d.w + 'px', left: '0px', top: '0px' });
        document.body.appendChild(fly);
        document.body.classList.add('kb-grabbing');
        place(x, y);
      };
      const place = (x, y) => {
        const d = drag.value; if (!d) return;
        if (fly) fly.style.transform = `translate(${x - d.dx}px, ${y - d.dy}px) rotate(1.5deg)`;
        const hit = document.elementFromPoint(x, y), colEl = hit && hit.closest('.kb-col');
        d.over = colEl ? colEl.dataset.col : null;
        if (colEl) {
          const cards = [...colEl.querySelectorAll('.kb-card')].filter(c => +c.dataset.id !== d.id);
          d.idx = cards.findIndex(c => { const b = c.getBoundingClientRect(); return y < b.top + b.height / 2; });
          if (d.idx < 0) d.idx = cards.length;
        }
      };
      const moveEv = (ev) => {
        const d = drag.value; if (!d) return;
        if (!d.started) {
          if (d.touch) { if (Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) > 8) cancel(); return; }  // 手指没按住就划动：当作滚动
          if (Math.hypot(ev.clientX - d.x0, ev.clientY - d.y0) < 5) return;
          begin(ev.clientX, ev.clientY);
        }
        ev.preventDefault();
        place(ev.clientX, ev.clientY);
      };
      const cleanup = () => {
        clearTimeout(timer);
        window.removeEventListener('pointermove', moveEv); window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', cancel); window.removeEventListener('touchmove', blockTouch);
        document.body.classList.remove('kb-grabbing');
        if (fly) { fly.remove(); fly = null; }
      };
      const cancel = () => { cleanup(); drag.value = null; };
      const up = () => {
        const d = drag.value; cleanup();
        if (!d || !d.started || !d.over || !canDrop(d.over)) { drag.value = null; return; }
        // 记下新列里的顺序，让卡片落在空位上
        const target = col(d.over).filter(r => r.id !== d.id).map(r => r.id);
        target.splice(Math.min(d.idx, target.length), 0, d.id);
        drag.value = null;
        if (d.over === 'done') { props.fulfill(d.row); return; }  // 完成 = 调拨，弹出调拨单，确认后才算完成
        order[d.over] = target;
        if (d.over !== d.from) move(d.row, d.over);
      };
      const move = async (r, to) => {
        const from = stageOf(r);
        if (from === to) return;
        local[r.id] = to;
        try { await Shouyin.api.post('/api/requisitions/' + r.id + (to === 'doing' ? '/start' : '/unstart'));
          ElementPlus.ElMessage.success(to === 'doing' ? '已开始备货：' + r.store_name : '已退回待处理');
          emit('reload'); }
        catch (e) { delete local[r.id]; ElementPlus.ElMessage.error(e.message || String(e)); }
      };
      // 接口刷新后以服务器为准
      watch(() => props.reqs, () => { Object.keys(local).forEach(k => delete local[k]); });

      // 搜索跳转：滚到那张单子并闪一下
      const flashId = ref(null);
      const focusOn = async (id) => {
        if (!id) return;
        await nextTick();
        const el = document.querySelector(`.rb [data-id="${id}"]`);
        if (!el) return;
        el.scrollIntoView({ block: 'center', behavior: reduce() ? 'auto' : 'smooth' });
        flashId.value = id; setTimeout(() => { if (flashId.value === id) flashId.value = null; }, 1800);
      };
      const fid = () => (props.focus && props.focus.kind === 'req' ? props.focus.id : null);
      watch(() => [props.focus && props.focus.n, props.reqs], () => focusOn(fid()));

      // ---------- 时间轴：近 14 天 ----------
      const now = ref(Date.now());
      const t0 = computed(() => { const d = new Date(now.value - 13 * DAY); d.setHours(0, 0, 0, 0); return +d; });
      const t1 = computed(() => { const d = new Date(now.value); d.setHours(24, 0, 0, 0); return +d; });
      const X = (t) => Math.max(0, Math.min(100, (t - t0.value) / (t1.value - t0.value) * 100));
      const ticks = computed(() => Array.from({ length: 14 }, (_, i) => { const t = t0.value + i * DAY, d = new Date(t);
        return { t, x: X(t), text: (d.getMonth() + 1) + '/' + d.getDate() }; }));
      const nowX = computed(() => X(now.value));
      const endOf = (r) => +(parse(r.handled_at) || now.value);
      const tlRows = computed(() => rows.value.filter(r => endOf(r) >= t0.value).sort((a, b) => a.created_at.localeCompare(b.created_at)));
      const bar = (r) => { const a = X(+parse(r.created_at)), b = X(endOf(r)); return { left: a + '%', width: `max(${b - a}%, 6px)` }; };
      const nodes = (r) => [['c', r.created_at, '提交'], ['s', r.started_at, '开始备货'], ['h', r.handled_at, r.status === 'done' ? '调拨' : r.status_text]]
        .filter(n => n[1] && +parse(n[1]) >= t0.value).map(n => ({ k: n[0], x: X(+parse(n[1])), title: n[2] }));
      const span = (r) => { const h = (endOf(r) - +parse(r.created_at)) / 3600000; return h < 1 ? Math.max(1, Math.round(h * 60)) + ' 分钟' : h < 48 ? h.toFixed(1).replace(/\.0$/, '') + ' 小时' : (h / 24).toFixed(1).replace(/\.0$/, '') + ' 天'; };
      const pop = ref(null), pin = ref(null);
      const tip = (ev, r, click, n) => {
        if (!click && pin.value) return;
        const key = n ? n.k : 'bar';
        if (click && pin.value && pin.value.id === r.id && pin.value.k === key) { pin.value = null; pop.value = null; return; }
        const box = ev.currentTarget.getBoundingClientRect(), host = ev.currentTarget.closest('.tl').getBoundingClientRect();
        let lines;
        if (n && n.k === 'c') lines = [['时间', r.created_at.slice(0, 16)], ['提交人', r.created_by_name || '—'], ['要货', goods(r)]].concat(r.remark ? [['备注', r.remark]] : []);
        else if (n && n.k === 's') lines = [['时间', r.started_at.slice(0, 16)], ['经手人', r.started_by_name || '—']];
        else if (n) lines = [['时间', r.handled_at.slice(0, 16)], ['经手人', r.handled_by_name || '—']].concat(r.transfer_doc_no ? [['调拨单', r.transfer_doc_no]] : [])
          .concat(r.status === 'done' ? [['实发', r.lines.map(l => l.name + '×' + (l.sent_qty || 0)).join('、')]] : []).concat(r.handle_note ? [['说明', r.handle_note]] : []);
        else lines = [['单号', r.no], ['状态', r.status_text], [r.stage === 'done' ? '用时' : '已等', span(r)], ['完成度', Math.round(progress(r) * 100) + '%']];
        pop.value = { title: r.store_name + ' · ' + (n ? n.title : '要货单'), lines,
          x: Math.min(box.left - host.left + (n ? box.width / 2 : Math.min(box.width / 2, 120)), host.width - 260), y: box.bottom - host.top + 8 };
        pin.value = click ? { id: r.id, k: key } : null;
      };
      const untip = () => { if (!pin.value) pop.value = null; };
      const clock = setInterval(() => { now.value = Date.now(); }, 60000);
      const away = () => { pin.value = null; pop.value = null; };
      onMounted(() => { document.addEventListener('click', away); focusOn(fid()); });
      onBeforeUnmount(() => { clearInterval(clock); cancel(); document.removeEventListener('click', away); });

      return { COLS, PH, mode, store, drag, shown, canDrop, down, move, tone, goods, hm, flashId,
        ticks, nowX, tlRows, bar, nodes, progress, pop, pin, tip, untip };
    },
  };
})();
