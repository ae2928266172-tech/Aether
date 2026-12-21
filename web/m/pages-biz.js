// 手机功能页第 3 批：经营、门店设置、系统。营收报表、异常中心、收款对账、供应商月结、门店与区域（含点单规则）、小票设置、业务规则、角色权限、助手记录。
// 版式与 pages.js 一致：顶栏、整行列表、底部固定操作栏、分组卡片表单、底部弹层。金额接口单位为分。
(function () {
  const { ref, reactive, computed, onMounted, watch } = Vue;
  const { api, yuan, today } = Shouyin;
  const M = window.MPages, common = M.common, ico = M.ico, money = (v) => Shouyin.parseMoney(v);
  const daysAgo = (k) => { const d = new Date(); d.setDate(d.getDate() - k); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const cash = (v) => (v == null ? '—' : '¥' + yuan(v));
  const METHOD = { cash: '现金', wechat: '微信支付', alipay: '支付宝', other: '其他' };
  const blank = (v) => v == null || String(v).trim() === '';
  const thumbStyle = (img) => (img ? { backgroundImage: 'url(' + JSON.stringify(Shouyin.thumb(img, 240)) + ')' } : {});

  // 门店、供应商只取一次，各页共用
  let storeCache = null, supCache = null;
  const getStores = async (fresh) => (storeCache = (!fresh && storeCache) || await api.get('/api/stores'));
  const getSuppliers = async () => (supCache = supCache || await api.get('/api/suppliers'));

  // 选择按钮（胶囊），点开底部列表
  const MPill = {
    components: common,
    props: { modelValue: [Number, String, null], options: Array, all: String, title: String },
    emits: ['update:modelValue'],
    template: `<button type="button" class="mp-pill" @click="open = true">{{name}}<span v-html="ico('down')"></span></button>
      <m-pick v-if="open" :title="title" :options="options" :clearable="all" :search="(options || []).length > 8" :model-value="modelValue" @update:modelValue="v => $emit('update:modelValue', v)" @close="open = false"></m-pick>`,
    setup(props) {
      const open = ref(false);
      const name = computed(() => ((props.options || []).find(o => o.value === props.modelValue) || {}).label || props.all || props.title);
      return { open, name, ico };
    },
  };

  // 明细弹层：左标签右值，下面放动作按钮
  const MDetail = {
    props: { title: String, items: Array },
    emits: ['close'],
    template: `<div class="m-mask" @click.self="$emit('close')"><section class="m-sheet">
      <div class="m-grab"></div><div class="mp-pick-h"><b>{{title}}</b></div>
      <div class="mp-group mp-kv"><div v-for="(it, i) in items" :key="i" class="mp-row"><span class="mp-rl">{{it[0]}}</span><span class="mp-rv" :class="{warn: it[2]}">{{it[1]}}</span></div></div>
      <slot></slot></section></div>`,
  };

  // 简单柱状图：items [{label, value}]
  const MBars = {
    props: { items: Array, fmt: Function, every: Number },
    template: `<div class="mp-chart"><div v-for="(x, i) in items" :key="i" class="mp-bcol" :title="(x.tip || x.label) + '：' + fmt(x.value)">
      <i :style="{height: Math.max(x.value > 0 ? 3 : 0, x.value / max * 100) + '%'}"></i>
      <small>{{ i % step === 0 ? x.label : '' }}</small></div></div>`,
    setup(props) {
      const max = computed(() => Math.max(1, ...(props.items || []).map(x => x.value)));
      const step = computed(() => props.every || Math.max(1, Math.ceil((props.items || []).length / 7)));
      return { max, step };
    },
  };
  const bizCommon = { ...common, MPill, MDetail, MBars };

  const series = (rows, begin, end, group) => {
    const m = {}; rows.forEach(r => { m[r.period] = (m[r.period] || 0) + (r.net || 0); });
    if (group !== 'day') return Object.keys(m).sort().map(p => ({ label: group === 'week' ? p.slice(5, 10).replace('-', '/') : +p.slice(5) + '月', value: m[p] }));
    const out = [];
    for (let d = new Date(begin + 'T00:00:00'); d <= new Date(end + 'T00:00:00'); d.setDate(d.getDate() + 1)) {
      const k = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
      out.push({ label: k.slice(5).replace('-', '/'), tip: k, value: m[k] || 0 });
    }
    return out;
  };

  // ================= 营收报表 =================
  const MRevenue = {
    components: bizCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="营收报表" @back="$emit('back')"></m-head>
      <div class="mp-bar plain">
        <div class="m-seg"><button v-for="g in groups" :key="g[0]" type="button" :class="{on: group === g[0]}" @click="group = g[0]; load()">{{g[1]}}</button></div>
        <div class="mp-filter wrap"><m-pill v-model="store" :options="storeOpts" all="全部门店" title="门店" @update:modelValue="load"></m-pill>
          <button v-for="x in quick" :key="x[0]" type="button" class="mp-pill" :class="{on: quickOn === x[0]}" @click="setQuick(x[0])">{{x[1]}}</button></div>
        <div class="mp-range"><input v-model="range[0]" type="date" @change="load"><span>至</span><input v-model="range[1]" type="date" @change="load"></div>
      </div>
      <main class="mp-body">
        <div v-if="!data.total" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <template v-else>
          <section class="mp-group mp-hero"><small>实收</small><b>¥{{yuan(t.net)}}</b><span>收款 ¥{{yuan(t.received)}} · 退款 ¥{{yuan(t.refunded)}}</span></section>
          <section class="mp-group mp-grid3">
            <div><small>单数</small><b>{{t.orders}}</b><span>收银 {{t.pos_orders}} · 扫码 {{t.online_orders}}</span></div>
            <div><small>优惠</small><b>¥{{yuan(t.discount)}}</b><span>原价 ¥{{yuan(t.original)}}</span></div>
            <div><small>毛利</small><b class="pos">¥{{yuan(t.profit)}}</b><span>{{t.net > 0 ? '毛利率 ' + (t.profit / t.net * 100).toFixed(1) + '%' : '成本 ¥' + yuan(t.cost)}}</span></div>
          </section>
          <div class="mp-gt">实收走势</div>
          <section class="mp-group mp-pad"><m-bars :items="trend" :fmt="v => '¥' + yuan(v)"></m-bars></section>
          <div class="mp-gt">收款方式</div>
          <section class="mp-group mp-pad">
            <div v-for="m in methodRows" :key="m.k" class="mp-hbar"><div><span>{{m.label}}</span><b>¥{{yuan(m.v)}}</b></div><p><i :class="m.k" :style="{width: m.pct + '%'}"></i></p></div>
          </section>
          <template v-if="ins">
            <div class="mp-gt">下单时段</div>
            <section class="mp-group mp-pad"><m-bars :items="hours" :fmt="v => v + ' 单'" :every="3"></m-bars></section>
            <div class="mp-gt">扫码点单区域排行</div>
            <section class="mp-group">
              <div v-if="!ins.areas.length" class="m-empty">这段时间没有扫码点单</div>
              <div v-for="(a, i) in ins.areas.slice(0, 8)" :key="a.name" class="mp-row"><span class="mp-rank">{{i + 1}}</span><span class="mp-rmain"><span class="mp-rt">{{a.name}}</span></span>
                <span class="mp-qty"><b>¥{{yuan(a.amount)}}</b><small>{{a.orders}} 单</small></span></div>
            </section>
          </template>
          <div class="mp-gt">明细</div>
          <section class="mp-group">
            <div v-if="!data.rows.length" class="m-empty">这段时间没有营收</div>
            <div v-for="(r, i) in data.rows.slice().reverse()" :key="i" class="mp-row tall"><span class="mp-rmain"><span class="mp-rt">{{periodText(r.period)}}</span>
              <small>{{[r.store_name, r.orders + ' 单', '毛利 ¥' + yuan(r.profit)].filter(Boolean).join(' · ')}}</small></span>
              <span class="mp-qty"><b>¥{{yuan(r.net)}}</b><small v-if="r.refunded" class="neg">退 ¥{{yuan(r.refunded)}}</small></span></div>
          </section>
        </template>
      </main>
    </div>`,
    setup(props) {
      const groups = [['day', '日报'], ['week', '周报'], ['month', '月报']];
      const group = ref('day'), store = ref(null), range = reactive([daysAgo(6), today()]), data = ref({ rows: [], total: null }), ins = ref(null), storeOpts = ref([]);
      const t = computed(() => data.value.total || {});
      const quick = [['today', '今天'], ['d7', '近7天'], ['month', '本月'], ['d30', '近30天']];
      const quickRange = (k) => k === 'today' ? [today(), today()] : k === 'd7' ? [daysAgo(6), today()] : k === 'month' ? [today().slice(0, 8) + '01', today()] : [daysAgo(29), today()];
      const quickOn = computed(() => (quick.find(x => { const q = quickRange(x[0]); return q[0] === range[0] && q[1] === range[1]; }) || [])[0]);
      const setQuick = (k) => { const q = quickRange(k); range[0] = q[0]; range[1] = q[1]; load(); };
      let serial = 0;
      const load = async () => {
        if (range[0] > range[1]) return props.ctx.tip('开始日期不能晚于结束日期');
        const n = ++serial, p = { store_id: store.value, begin: range[0], end: range[1] };
        try {
          const [d, i] = await Promise.all([api.get('/api/reports/revenue', { ...p, group: group.value }), api.get('/api/reports/insights', p)]);
          if (n === serial) { data.value = d; ins.value = i; }
        } catch (e) { props.ctx.tip(e.message); }
      };
      const trend = computed(() => data.value.total ? series(data.value.rows, data.value.begin, data.value.end, data.value.group) : []);
      const methodRows = computed(() => {
        const m = t.value.methods || {}; const rows = Object.keys(METHOD).map(k => ({ k, label: METHOD[k], v: m[k] || 0 })).filter(r => r.v || r.k !== 'other');
        const mx = Math.max(1, ...rows.map(r => r.v)); return rows.sort((a, b) => b.v - a.v).map(r => ({ ...r, pct: Math.max(0, r.v) / mx * 100 }));
      });
      const hours = computed(() => {
        if (!ins.value) return []; const hs = Array(24).fill(0); ins.value.heat.forEach(r => r.forEach((v, h) => { hs[h] += v; }));
        let a = 8, b = 20; hs.forEach((v, h) => { if (v) { a = Math.min(a, h); b = Math.max(b, h); } });
        return hs.slice(a, b + 1).map((v, i) => ({ label: (a + i) + '时', tip: (a + i) + ':00', value: v }));
      });
      const periodText = (p) => group.value === 'month' ? p.replace('-', ' 年 ') + ' 月' : group.value === 'week' ? p.replace('~', ' 至 ') : p + ' 周' + '日一二三四五六'[new Date(p + 'T00:00:00').getDay()];
      onMounted(async () => { load(); try { storeOpts.value = (await getStores()).map(s => ({ value: s.id, label: s.name })); } catch (e) {} });
      return { groups, group, store, range, data, ins, t, quick, quickOn, setQuick, load, trend, methodRows, hours, periodText, storeOpts, yuan };
    },
  };

  // 记录处理（异常中心、收款对账共用）：只留痕，不改收付款
  const noteSheet = `<div v-if="noteRow" class="m-mask" @click.self="noteRow = null"><section class="m-sheet">
      <div class="m-grab"></div><div class="mp-pick-h"><b>记录处理</b></div>
      <div class="mp-group mp-kv"><div class="mp-row"><span class="mp-rl">单号</span><span class="mp-rv">{{noteRow.no}}</span></div>
        <div class="mp-row"><span class="mp-rl">原因</span><span class="mp-rv warn">{{noteRow.reason}}</span></div>
        <div v-if="noteRow.amount != null" class="mp-row"><span class="mp-rl">金额</span><span class="mp-rv">{{cash(noteRow.amount)}}</span></div></div>
      <textarea v-model="noteText" class="mp-text" rows="4" maxlength="300" placeholder="核查结果，如：已核对微信凭证，属正常收款"></textarea>
      <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="noteRow = null">取消</button>
        <button type="button" class="mp-b1" :disabled="busy" @click="saveNote">保存记录</button></div></section></div>`;
  const useNote = (ctx, day, reload, busy) => {
    const noteRow = ref(null), noteText = ref('');
    const openNote = (r) => { noteRow.value = r; noteText.value = r.note || ''; };
    const saveNote = async () => {
      const v = noteText.value.trim(); if (!v) return ctx.tip('请填写处理记录');
      busy.value = true;
      try { await api.put('/api/finance/daily/' + day() + '/notes/' + noteRow.value.key, { note: v }); ctx.tip('已记录'); noteRow.value = null; await reload(); }
      catch (e) { ctx.tip(e.message); } finally { busy.value = false; }
    };
    return { noteRow, noteText, openNote, saveNote };
  };

  // ================= 异常中心 =================
  const MExceptions = {
    components: bizCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="异常中心" @back="$emit('back')"></m-head>
      <div class="mp-bar plain">
        <div class="mp-range one"><input v-model="day" type="date" :max="today()" @change="load"></div>
        <m-search v-model.trim="kw" placeholder="单号或原因"></m-search>
        <div class="mp-chips"><button v-for="s in ['待核查', '已记录', '全部']" :key="s" type="button" :class="{on: filter === s}" @click="filter = s">{{s}} {{count(s)}}</button></div>
      </div>
      <main class="mp-list card">
        <div v-if="loading" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">{{rows.length ? '没有符合条件的' : '这天没有异常'}}</div>
        <button v-for="r in shown" :key="r.key" type="button" class="mp-row tall" @click="openNote(r)">
          <span class="mp-rmain"><span class="mp-rt mp-clamp">{{r.reason}}</span><small>{{[r.no, storeName(r.store_id)].filter(Boolean).join(' · ')}}</small>
            <small v-if="r.note" class="mp-done">已记录：{{r.note}}</small></span>
          <span v-if="r.amount != null" class="mp-rside">{{cash(r.amount)}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
      </main>
      ${noteSheet}
    </div>`,
    setup(props) {
      const day = ref(today()), filter = ref('待核查'), kw = ref(''), rows = ref([]), loading = ref(true), busy = ref(false), stores = ref([]);
      const match = (r, s) => s === '全部' || !!r.note === (s === '已记录');
      const count = (s) => rows.value.filter(r => match(r, s)).length;
      const shown = computed(() => rows.value.filter(r => match(r, filter.value) && (r.no + ' ' + r.reason).includes(kw.value)));
      let serial = 0;
      const load = async () => {
        const n = ++serial; loading.value = true;
        try { const d = await api.get('/api/finance/exceptions', { day: day.value }); if (n === serial) rows.value = d; }
        catch (e) { props.ctx.tip(e.message); } finally { if (n === serial) loading.value = false; }
      };
      const storeName = (id) => (stores.value.find(s => s.id === id) || {}).name || '';
      onMounted(async () => { load(); try { stores.value = await getStores(); } catch (e) {} });
      return { day, filter, kw, rows, loading, busy, count, shown, load, storeName, cash, today, ico, ...useNote(props.ctx, () => day.value, load, busy) };
    },
  };

  // ================= 收款对账 =================
  const MFinance = {
    components: bizCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="收款对账" @back="$emit('back')"><button type="button" class="mp-htext" @click="billSheet = true">账单</button></m-head>
      <div class="mp-bar plain">
        <div class="mp-range one"><input v-model="day" type="date" :max="today()" @change="load"></div>
        <div class="mp-tabs small"><button v-for="(v, k) in VIEWS" :key="k" type="button" :class="{on: tab === k}" @click="tab = k; limit = 60">{{v + (data ? ' ' + data[k].length : '')}}</button></div>
      </div>
      <main class="mp-body">
        <p v-if="message" class="mp-err">{{message}}</p>
        <div v-else-if="!data" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <template v-else>
          <section class="mp-group mp-grid2">
            <div v-for="c in data.channels" :key="c.provider"><small>{{METHOD[c.provider] || c.provider}} · {{c.source}}</small><b>{{cash(c.net)}}</b><span v-if="c.count != null">{{c.count}} 笔</span></div>
            <div><small>待核对</small><b :class="{warn: data.issues.length}">{{data.issues.length}} 项</b></div>
          </section>
          <p v-if="data.last_auto" class="mp-note pad">上次自动核对 {{data.last_auto.checked_at}}，当时 {{data.last_auto.issues}} 项<template v-if="data.last_auto.missing.length">，账单未取得：{{data.last_auto.missing.map(m => METHOD[m] || m).join('、')}}</template></p>
          <section class="mp-group">
            <div v-if="!list.length" class="m-empty">{{tab === 'issues' ? '这天没有待核对的' : '没有记录'}}</div>
            <template v-if="tab === 'issues'">
              <button v-for="r in list" :key="r.key" type="button" class="mp-row tall" @click="openNote(r)">
                <span class="mp-rmain"><span class="mp-rt mp-clamp">{{r.reason}}</span><small>{{[r.no, METHOD[r.provider], storeName(r.store_id)].filter(Boolean).join(' · ')}}</small>
                  <small v-if="r.note" class="mp-done">已记录：{{r.note}}</small></span>
                <span v-if="r.amount != null" class="mp-rside">{{cash(r.amount)}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
            </template>
            <template v-else-if="tab === 'rows'">
              <div v-for="(r, i) in list" :key="i" class="mp-row tall">
                <span class="mp-rmain"><span class="mp-rt">{{r.no}}</span><small>{{[METHOD[r.provider], r.kind === 'pay' ? '收款' : '退款', storeName(r.store_id)].filter(Boolean).join(' · ')}}</small></span>
                <span class="mp-qty"><b>{{cash(r.amount)}}</b><small :class="r.status === '一致' ? '' : 'neg'">{{r.status}}<template v-if="r.status !== '一致' && r.channel != null"> · 账单 {{cash(r.channel)}}</template></small></span></div>
            </template>
            <template v-else>
              <div v-for="(r, i) in list" :key="i" class="mp-row"><span class="mp-rmain"><span class="mp-rt">{{storeName(r.store_id) || '—'}}</span><small>{{METHOD[r.method] || r.method}}</small></span>
                <span class="mp-rside">{{cash(r.amount)}}</span></div>
            </template>
            <button v-if="data[tab].length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, data[tab].length - limit)}} 条</button>
          </section>
          <p class="mp-note pad">按营业日核对。账单未取得时不判断为一致。</p>
        </template>
      </main>
      <div v-if="billSheet" class="m-mask" @click.self="billSheet = false"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{day}} 商户账单</b></div>
        <div class="m-seg"><button v-for="c in ['wechat', 'alipay']" :key="c" type="button" :class="{on: channel === c}" @click="channel = c">{{METHOD[c]}}</button></div>
        <p class="mp-note pad">取得账单后会替换这天、这个渠道原有的对账明细。</p>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" :disabled="busy" @click="$refs.bill.click()">导入明细文件</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="sync()">{{busy ? '正在处理…' : '下载商户账单'}}</button></div>
        <input ref="bill" hidden type="file" accept=".zip,.csv" @change="sync($event.target)">
      </section></div>
      ${noteSheet}
    </div>`,
    setup(props) {
      const VIEWS = { issues: '异常核查', rows: '渠道明细', totals: '门店汇总' };
      const day = ref(daysAgo(1)), tab = ref('issues'), data = ref(null), message = ref(''), busy = ref(false), limit = ref(60), stores = ref([]);
      const billSheet = ref(false), channel = ref('wechat');
      const list = computed(() => (data.value ? data.value[tab.value] : []).slice(0, limit.value));
      let serial = 0;
      const load = async () => {
        const n = ++serial; data.value = null; message.value = ''; limit.value = 60;
        try { const d = await api.get('/api/finance/daily', { day: day.value }); if (n === serial) data.value = d; }
        catch (e) { if (n === serial) message.value = e.message; }
      };
      const sync = async (input) => {
        if (input && !input.files.length) return;
        const had = data.value && (data.value.channels.find(c => c.provider === channel.value) || {}).count != null;
        if (had && !confirm('将替换这天、这个渠道原有的对账明细。继续吗？')) { if (input) input.value = ''; return; }
        const url = '/api/finance/bills/' + channel.value + '/' + day.value;
        busy.value = true;
        try {
          if (input) { const f = new FormData(); f.append('file', input.files[0]); await api.request('POST', url + '/import', f); } else await api.post(url);
          props.ctx.tip('账单已更新'); billSheet.value = false; await load();
        } catch (e) { props.ctx.tip(e.message); } finally { if (input) input.value = ''; busy.value = false; }
      };
      const storeName = (id) => (stores.value.find(s => s.id === id) || {}).name || '';
      onMounted(async () => { load(); try { stores.value = await getStores(); } catch (e) {} });
      return { VIEWS, METHOD, day, tab, data, message, busy, limit, list, billSheet, channel, load, sync, storeName, cash, today, ico, ...useNote(props.ctx, () => day.value, load, busy) };
    },
  };

  // ================= 供应商月结 =================
  const MMonthly = {
    components: bizCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="供应商月结" @back="$emit('back')"><button v-if="canLock" type="button" class="mp-htext" @click="closeMonth">锁账</button></m-head>
      <div class="mp-bar plain">
        <div class="mp-filter wrap"><input v-model="month" type="month" class="mp-pill" :max="today().slice(0, 7)" @change="load">
          <m-pill v-model="supplier" :options="supOpts" all="全部供应商" title="供应商" @update:modelValue="load"></m-pill></div>
        <div class="mp-tabs small"><button v-for="(v, k) in VIEWS" :key="k" type="button" :class="{on: tab === k}" @click="tab = k; limit = 60">{{v}}</button></div>
      </div>
      <main class="mp-body">
        <p v-if="message" class="mp-err">{{message}}</p>
        <div v-else-if="!data" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <template v-else>
          <section class="mp-group mp-hero"><small>已定价结算额</small><b>¥{{yuan(data.priced_total)}}</b>
            <span>{{data.locked ? '全月已锁账 · ' + data.operator + ' · ' + String(data.closed_at).replace('T', ' ').slice(0, 16) : '待核对 ' + data.missing + ' 项'}}</span></section>
          <section class="mp-group">
            <div v-if="!list.length" class="m-empty">没有记录</div>
            <button v-for="(r, i) in list" :key="i" type="button" class="mp-row tall" @click="detail = r">
              <span class="mp-rmain"><span class="mp-rt">{{title(r)}}</span><small>{{sub(r)}}</small><small v-if="r.note" class="neg">{{r.note}}</small></span>
              <span class="mp-qty"><b>{{side(r)}}</b><small>{{side2(r)}}</small></span><span class="mp-chev" v-html="ico('chev')"></span></button>
            <button v-if="data[tab].length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, data[tab].length - limit)}} 条</button>
          </section>
          <p class="mp-note pad">退供、调出按负数列示。填价即设为代销，按月、供应商和库存品共用；自购只核数量，不计入结算额。</p>
        </template>
      </main>
      <m-detail v-if="detail" :title="title(detail)" :items="kv(detail)" @close="detail = null">
        <div v-if="tab === 'rows' && !data.locked && detail.supplier_id && detail.sid" class="mp-sheet-btns">
          <button v-if="!detail.batch_mode && detail.mode !== '自购'" type="button" class="mp-b2" @click="owned(detail)">设为自购</button>
          <button v-if="detail.batch_mode !== 'owned'" type="button" class="mp-b1" @click="price(detail)">{{detail.mode === '自购' ? '改为代销' : (detail.price == null ? '填写单价' : '改单价')}}</button></div>
      </m-detail>
    </div>`,
    setup(props) {
      const VIEWS = { rows: '销量与结算', suppliers: '供应商汇总', stock: '库存核对', docs: '库存单据' };
      const COLS = {
        rows: [['supplier', '供应商'], ['product', '商品'], ['sku', '规格'], ['net', '净销量'], ['qty', '结算数量'], ['unit', '单位'], ['mode', '结算方式'], ['price', '结算单价'], ['due', '结算额'], ['note', '待核对'],
          ['sold', '销售'], ['returned', '退货'], ['ex_out', '换出'], ['ex_in', '换回'], ['factor', '扣减量'], ['stock', '库存品'], ['orders', '原单号']],
        suppliers: [['supplier', '供应商'], ['owned', '自购规格数'], ['consigned', '代销规格数'], ['missing', '待确认规格数'], ['due', '已定价结算额']],
        stock: [['supplier', '当前绑定供应商'], ['stock', '库存品'], ['unit', '单位'], ['opening', '期初'], ['in', '入库'], ['returned_supplier', '退供'], ['out', '其他出库'], ['transfer_in', '调入'],
          ['transfer_out', '调出'], ['adjust', '盘点'], ['net_move', '公司销售净出库'], ['net_sold', '筛选结算数量'], ['company_sold', '公司结算数量'], ['delta', '公司差异'], ['closing', '公司结余'], ['mixed', '归属提示']],
        docs: [['supplier', '供应商'], ['stock', '库存品'], ['no', '单号'], ['time', '时间'], ['action', '业务'], ['qty', '变动'], ['unit', '单位'], ['location', '地点ID']],
      };
      const month = ref(today().slice(0, 7)), supplier = ref(null), tab = ref('rows'), data = ref(null), message = ref(''), limit = ref(60), detail = ref(null), supOpts = ref([]);
      const list = computed(() => (data.value ? data.value[tab.value] : []).slice(0, limit.value));
      const canLock = computed(() => data.value && !data.value.locked && !supplier.value && !data.value.missing && month.value < today().slice(0, 7));
      const fmt = (k, v) => {
        if (['price', 'due'].includes(k)) return cash(v);
        if (k === 'mixed') return v ? '多供应商或改绑，请复核' : '';
        if (Array.isArray(v)) return v.join('、');
        return v == null || v === '' ? (tab.value === 'stock' ? '0' : '—') : String(v);
      };
      const kv = (r) => COLS[tab.value].map(([k, l]) => [l, fmt(k, r[k]), ['note', 'delta', 'mixed'].includes(k) && !!r[k]]).filter(x => x[1] !== '');
      const title = (r) => ({ rows: r.product + (r.sku && r.sku !== '默认' ? ' · ' + r.sku : ''), suppliers: r.supplier, stock: r.stock, docs: r.no }[tab.value] || '');
      const sub = (r) => ({ rows: [r.supplier, r.mode].filter(Boolean).join(' · '), suppliers: '自购 ' + r.owned + ' · 代销 ' + r.consigned + (r.missing ? ' · 待确认 ' + r.missing : ''),
        stock: [r.supplier, '期初 ' + (r.opening || 0) + ' · 入库 ' + (r['in'] || 0)].filter(Boolean).join(' · '), docs: [r.stock, r.action, String(r.time || '').replace('T', ' ').slice(0, 16)].filter(Boolean).join(' · ') }[tab.value] || '');
      const side = (r) => ({ rows: r.due == null ? '' : cash(r.due), suppliers: cash(r.due), stock: (r.closing || 0) + ' ' + (r.unit || ''), docs: (r.qty > 0 ? '+' : '') + r.qty + ' ' + (r.unit || '') }[tab.value]);
      const side2 = (r) => ({ rows: '结算 ' + (r.qty == null ? 0 : r.qty) + ' ' + (r.unit || ''), stock: r.delta ? '差异 ' + r.delta : '结余' }[tab.value] || '');
      let serial = 0;
      const load = async () => {
        const n = ++serial; data.value = null; message.value = ''; limit.value = 60;
        try { const d = await api.get('/api/finance/month/' + month.value, { supplier_id: supplier.value }); if (n === serial) data.value = d; }
        catch (e) { if (n === serial) message.value = e.message; }
      };
      const closeMonth = async () => {
        if (!confirm(month.value + ' 全部供应商将按当前结果永久锁账，后续补单和改价不会改变这个月的报表。确认已核对吗？')) return;
        try { await api.post('/api/finance/month/' + month.value + '/close'); props.ctx.tip('已锁账'); load(); } catch (e) { props.ctx.tip(e.message); }
      };
      const owned = async (r) => {
        if (!confirm(r.supplier + ' · ' + r.stock + ' 未指定结算方式的规格标为自购，保留数量，不再计入应付。')) return;
        try { await api.put('/api/finance/month/' + month.value + '/prices/' + r.sid, { mode: 'owned', price: 0, supplier_id: r.supplier_id }); detail.value = null; load(); }
        catch (e) { props.ctx.tip(e.message); }
      };
      const price = async (r) => {
        const v = prompt(r.supplier + ' · ' + r.stock + ' 本月代销结算单价（元/' + r.unit + '）', r.price == null ? '' : yuan(r.price));
        if (v == null) return;
        const p = money(v); if (p === null) return props.ctx.tip('请输入金额，最多两位小数');
        try { await api.put('/api/finance/month/' + month.value + '/prices/' + r.sid, { price: p, supplier_id: r.supplier_id }); detail.value = null; load(); }
        catch (e) { props.ctx.tip(e.message); }
      };
      onMounted(async () => { load(); try { supOpts.value = (await getSuppliers()).map(s => ({ value: s.id, label: s.name })); } catch (e) {} });
      return { VIEWS, month, supplier, tab, data, message, limit, detail, supOpts, list, canLock, kv, title, sub, side, side2, load, closeMonth, owned, price, yuan, today, ico };
    },
  };

  // ================= 门店与区域 =================
  const MStores = {
    components: bizCommon,
    props: { ctx: Object, active: Boolean },
    emits: ['back', 'open'],
    template: `<div class="mp-page">
      <m-head title="门店与区域" @back="$emit('back')"></m-head>
      <div class="mp-bar plain"><div class="m-seg"><button type="button" :class="{on: seg === 'stores'}" @click="seg = 'stores'">门店 {{stores.length}}</button>
        <button type="button" :class="{on: seg === 'areas'}" @click="seg = 'areas'">区域与二维码 {{areas.length}}</button></div></div>
      <main class="mp-list card has-foot">
        <div v-if="loading" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <template v-else-if="seg === 'stores'">
          <div v-if="!stores.length" class="m-empty">还没有门店</div>
          <button v-for="s in stores" :key="s.id" type="button" class="mp-row tall" @click="editStore(s)">
            <span class="mp-rmain"><span class="mp-rt">{{s.name}}</span><small>{{[s.address, s.phone].filter(Boolean).join(' · ') || '未填地址电话'}}</small>
              <small>{{s.print_mode === 'agent' ? '打印小助手出票' : '本机浏览器出票'}} · 店员{{s.staff_can_view_stock ? '可看' : '不可看'}}库存{{s.staff_can_edit_stock ? '、可盘点' : ''}}</small></span>
            <span class="mp-tags"><span v-if="!s.active" class="mp-tag gray">停用</span><span v-else class="mp-tag" :class="{warn: !s.accept_online_orders}">{{s.accept_online_orders ? '接单中' : '暂停接单'}}</span></span>
            <span class="mp-chev" v-html="ico('chev')"></span></button>
        </template>
        <template v-else>
          <div v-if="!areas.length" class="m-empty">还没有区域</div>
          <button v-for="a in areas" :key="a.id" type="button" class="mp-row tall" @click="areaAct = a">
            <span class="mp-rmain"><span class="mp-rt">{{a.name}}</span><small>{{a.store_name}}</small></span>
            <span class="mp-tags"><span v-if="!a.active" class="mp-tag gray">停用</span><span v-if="a.no_qty_limit" class="mp-tag">不限数量</span></span>
            <span class="mp-chev" v-html="ico('chev')"></span></button>
        </template>
      </main>
      <div class="mp-foot"><button type="button" class="mp-b1" @click="seg === 'stores' ? editStore(null) : editArea(null)">{{seg === 'stores' ? '新增门店' : '新增区域'}}</button></div>

      <div v-if="sf" class="m-mask" @click.self="sf = null"><section class="m-sheet tall">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{sf.id ? '编辑门店' : '新增门店'}}</b></div>
        <div class="mp-sheet-scroll">
          <div class="mp-group">
            <label class="mp-row"><span class="mp-rl">门店名称</span><input v-model.trim="sf.name" class="mp-rin" placeholder="必填"></label>
            <label class="mp-row"><span class="mp-rl">地址</span><input v-model.trim="sf.address" class="mp-rin" placeholder="选填"></label>
            <label class="mp-row"><span class="mp-rl">电话</span><input v-model.trim="sf.phone" class="mp-rin" inputmode="tel" placeholder="选填"></label></div>
          <div class="mp-gt">权限与营业</div>
          <div class="mp-group">
            <div class="mp-row"><span class="mp-rl wide">允许门店看库存</span><m-switch v-model="sf.staff_can_view_stock" label="允许门店看库存"></m-switch></div>
            <div class="mp-row"><span class="mp-rl wide">允许门店改库存</span><m-switch v-model="sf.staff_can_edit_stock" label="允许门店改库存"></m-switch></div>
            <div class="mp-row"><span class="mp-rl wide">接收扫码点单</span><m-switch v-model="sf.accept_online_orders" label="接收扫码点单"></m-switch></div>
            <div class="mp-row"><span class="mp-rl wide">营业</span><m-switch v-model="sf.active" label="营业"></m-switch></div></div>
          <div class="mp-gt">出票方式</div>
          <div class="mp-group">
            <button type="button" class="mp-opt" :class="{on: sf.print_mode === 'browser'}" @click="sf.print_mode = 'browser'"><span>开门店工作台的这台电脑</span><span class="mp-ok" v-html="ico('check')"></span></button>
            <button type="button" class="mp-opt" :class="{on: sf.print_mode === 'agent'}" @click="sf.print_mode = 'agent'"><span>另一台电脑（打印小助手）</span><span class="mp-ok" v-html="ico('check')"></span></button>
            <template v-if="sf.print_mode === 'agent'">
              <div class="mp-row"><span class="mp-rl wide">新扫码订单自动出票</span><m-switch v-model="sf.auto_print_online" label="新扫码订单自动出票"></m-switch></div>
              <div class="mp-row"><span class="mp-rl wide">收银后自动出票</span><m-switch v-model="sf.auto_print_pos" label="收银后自动出票"></m-switch></div>
              <div v-if="sf.id" class="mp-row"><span class="mp-rl">打印密钥</span><span class="mp-rv mp-mono">{{printer.print_key || '还没生成'}}</span>
                <button type="button" class="mp-link" @click="resetKey">{{printer.print_key ? '换新' : '生成'}}</button></div>
              <div v-if="sf.id" class="mp-row"><span class="mp-rl">打印小助手</span><span class="mp-rv">{{printer.agent_online ? '在线' : (printer.agent_seen_at ? '离线，最后联网 ' + printer.agent_seen_at : '还没连接过')}}</span>
                <button type="button" class="mp-link" :disabled="!printer.print_key" @click="testPrint">打印测试页</button></div>
            </template>
          </div>
          <p v-if="sf.print_mode === 'agent'" class="mp-note pad">在接小票机的电脑上打开 {{agentUrl}} 下载打印小助手，安装时填系统地址 {{origin}} 和上面的打印密钥。</p>
        </div>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="sf = null">取消</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="saveStore">{{busy ? '正在保存…' : '保存'}}</button></div>
      </section></div>

      <div v-if="areaAct" class="m-mask" @click.self="areaAct = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{areaAct.store_name}} · {{areaAct.name}}</b></div>
        <div class="mp-group">
          <button type="button" class="mp-row" @click="showQr(areaAct)"><span class="mp-rl wide">二维码</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button type="button" class="mp-row" @click="$emit('open', 'areaRules', {id: areaAct.id}); areaAct = null"><span class="mp-rl wide">点单规则</span><span class="mp-rv ph">可点商品、起订量、限购</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button type="button" class="mp-row" @click="editArea(areaAct)"><span class="mp-rl wide">编辑区域</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button type="button" class="mp-row" @click="resetCode(areaAct)"><span class="mp-rl wide neg">作废旧码</span></button></div>
      </section></div>

      <div v-if="af" class="m-mask" @click.self="af = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{af.id ? '编辑区域' : '新增区域'}}</b></div>
        <div class="mp-group">
          <button type="button" class="mp-row" @click="pickStore = true"><span class="mp-rl">门店</span><span class="mp-rv" :class="{ph: !af.store_id}">{{storeName(af.store_id) || '选择门店'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <label class="mp-row"><span class="mp-rl">区域名称</span><input v-model.trim="af.name" class="mp-rin" placeholder="如：一病区、3 楼"></label>
          <label class="mp-row"><span class="mp-rl">排序</span><input v-model="af.sort" class="mp-rin" inputmode="numeric" placeholder="数字小的排前面"></label>
          <div class="mp-row"><span class="mp-rl wide">启用</span><m-switch v-model="af.active" label="启用"></m-switch></div>
          <div class="mp-row"><span class="mp-rl wide">不限数量</span><m-switch v-model="af.no_qty_limit" label="不限数量"></m-switch></div></div>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="af = null">取消</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="saveArea">{{busy ? '正在保存…' : '保存'}}</button></div>
      </section></div>
      <m-pick v-if="pickStore && af" title="门店" :options="stores.map(s => ({value: s.id, label: s.name}))" v-model="af.store_id" @close="pickStore = false"></m-pick>

      <div v-if="qr" class="m-mask" @click.self="qr = null"><section class="m-sheet mp-qr">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{qr.area.store_name}} · {{qr.area.name}}</b></div>
        <img :src="qr.img" alt="区域二维码"><p class="mp-note">{{qr.url}}</p>
        <p v-if="qr.local" class="mp-err">这个码只能在本机或同一局域网扫开。正式张贴前，请先在“业务规则”填好顾客访问网址。</p>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="qr = null">关闭</button><a class="mp-b1" :href="qr.img" :download="qr.area.store_name + '_' + qr.area.name + '.gif'">保存图片</a></div>
      </section></div>
    </div>`,
    setup(props) {
      const seg = ref('stores'), stores = ref([]), areas = ref([]), loading = ref(true), busy = ref(false);
      const sf = ref(null), af = ref(null), areaAct = ref(null), pickStore = ref(false), qr = ref(null), printer = ref({}), publicUrl = ref('');
      const origin = location.origin, agentUrl = location.origin + '/api/print-agent/download';
      const load = async () => {
        try { [stores.value, areas.value] = await Promise.all([getStores(true), api.get('/api/areas')]); } catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; }
      };
      const storeName = (id) => (stores.value.find(s => s.id === id) || {}).name || '';
      const loadPrinter = async () => { printer.value = sf.value && sf.value.id ? await api.get('/api/stores/' + sf.value.id + '/printer').catch(() => ({})) : {}; };
      const editStore = (s) => {
        sf.value = s ? { ...s } : { id: null, name: '', address: '', phone: '', staff_can_view_stock: false, staff_can_edit_stock: false, accept_online_orders: true, active: true,
          print_mode: 'browser', auto_print_online: true, auto_print_pos: true };
        printer.value = {}; loadPrinter();
      };
      const saveStore = async () => {
        if (!sf.value.name) return props.ctx.tip('请填写门店名称');
        busy.value = true;
        try { if (sf.value.id) await api.put('/api/stores/' + sf.value.id, sf.value); else await api.post('/api/stores', sf.value); props.ctx.tip('已保存'); sf.value = null; load(); }
        catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      const resetKey = async () => {
        if (printer.value.print_key && !confirm('换新密钥后，打印小助手要用新密钥重新安装才能出票。确定吗？')) return;
        try { printer.value = await api.post('/api/stores/' + sf.value.id + '/printer/key'); } catch (e) { props.ctx.tip(e.message); }
      };
      const testPrint = async () => {
        const saved = stores.value.find(s => s.id === sf.value.id) || {};
        if (saved.print_mode !== 'agent') return props.ctx.tip('请先保存，把出票方式存为“打印小助手”，再打印测试页');
        try { printer.value = { ...printer.value, ...(await api.post('/api/stores/' + sf.value.id + '/printer/test')) }; props.ctx.tip('测试页已发送'); } catch (e) { props.ctx.tip(e.message); }
      };
      const editArea = (a) => { areaAct.value = null; af.value = a ? { ...a } : { id: null, store_id: (stores.value[0] || {}).id, name: '', sort: 0, active: true, no_qty_limit: false }; };
      const saveArea = async () => {
        if (!af.value.store_id) return props.ctx.tip('请选择门店');
        if (!af.value.name) return props.ctx.tip('请填写区域名称');
        if (!/^-?\d+$/.test(String(af.value.sort || 0).trim())) return props.ctx.tip('排序请填整数');
        busy.value = true;
        const body = { store_id: af.value.store_id, name: af.value.name, sort: +af.value.sort || 0, active: af.value.active, no_qty_limit: af.value.no_qty_limit };
        try { if (af.value.id) await api.put('/api/areas/' + af.value.id, body); else await api.post('/api/areas', body); props.ctx.tip('已保存'); af.value = null; load(); }
        catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      const resetCode = async (a) => {
        if (!confirm('作废后，已经贴出去的旧二维码将无法点单，需要重新打印。确定吗？')) return;
        try { await api.post('/api/areas/' + a.id + '/reset-code'); props.ctx.tip('已生成新二维码'); areaAct.value = null; load(); } catch (e) { props.ctx.tip(e.message); }
      };
      const showQr = (a) => {
        if (!window.qrcode) return props.ctx.tip('二维码组件没加载，请刷新');
        const base = (publicUrl.value || location.origin).replace(/\/+$/, ''), url = base + '/web/h5/?area=' + a.code;
        const q = qrcode(0, 'M'); q.addData(url); q.make();
        qr.value = { area: a, url, img: q.createDataURL(8, 16), local: !publicUrl.value && /^https?:\/\/(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(location.origin) };
        areaAct.value = null;
      };
      watch(() => props.active, (v, o) => { if (v && !o) load(); });
      onMounted(async () => { load(); try { publicUrl.value = (await api.get('/api/settings/rules')).public_url || ''; } catch (e) {} });
      return { seg, stores, areas, loading, busy, sf, af, areaAct, pickStore, qr, printer, origin, agentUrl, storeName, editStore, saveStore, resetKey, testPrint, editArea, saveArea, resetCode, showQr, ico };
    },
  };

  // 区域点单规则：每个商品能不能点、起订量、限购量。留空用商品自己的设置，0 不限
  const MAreaRules = {
    components: bizCommon,
    props: { ctx: Object, id: Number },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head :title="area ? area.name + ' 点单规则' : '点单规则'" @back="$emit('back')"><button type="button" class="mp-htext" :disabled="busy || !area" @click="save">保存</button></m-head>
      <div class="mp-bar plain"><m-search v-model.trim="kw" placeholder="搜索商品"></m-search>
        <div class="mp-chips"><button type="button" @click="rows.forEach(r => { if (!r.area_limited) r.allowed = true; })">全部可点</button>
          <button type="button" @click="rows.forEach(r => { if (!r.area_limited) r.allowed = false; })">全部不可点</button></div></div>
      <p v-if="area" class="mp-note pad">留空用商品自己的设置，填 0 不限。<b v-if="area.no_qty_limit">这个区域已设为“不限数量”，数量设置不生效。</b></p>
      <main class="mp-list card">
        <div v-if="!area" class="m-skel"><i v-for="k in 5" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">没有商品</div>
        <div v-for="r in shown.slice(0, limit)" :key="r.product_id" class="mp-row tall mp-rule">
          <span class="mp-rmain"><span class="mp-rt">{{r.name}}</span>
            <small :class="{neg: !r.area_limited && !r.allowed}">{{r.area_limited ? '商品设了只在其他区域可点' : (r.allowed ? effText(r) : '不能点')}}</small>
            <span v-if="r.allowed && !r.area_limited" class="mp-rule-q"><label>起订<input v-model="r.min_qty" inputmode="numeric" :placeholder="r.product_min_qty ? String(r.product_min_qty) : '不限'"></label>
              <label>限购<input v-model="r.max_qty" inputmode="numeric" :placeholder="r.product_max_qty ? String(r.product_max_qty) : '不限'"></label></span></span>
          <m-switch v-model="r.allowed" :disabled="r.area_limited" label="可点"></m-switch></div>
        <button v-if="shown.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, shown.length - limit)}} 个</button>
      </main>
    </div>`,
    setup(props, { emit }) {
      const area = ref(null), rows = ref([]), kw = ref(''), busy = ref(false), limit = ref(60);
      const shown = computed(() => kw.value ? rows.value.filter(r => r.name.includes(kw.value)) : rows.value);
      const fill = (res) => { area.value = res.area; rows.value = res.rules.map(r => ({ ...r, min_qty: r.min_qty == null ? '' : r.min_qty, max_qty: r.max_qty == null ? '' : r.max_qty })); };
      const effText = (r) => { const e = r.effective || {}; return [e.min_qty ? e.min_qty + ' 件起' : '', e.max_qty ? '每单最多 ' + e.max_qty + ' 件' : ''].filter(Boolean).join('，') || '可点，不限数量'; };
      const save = async () => {
        const qty = (v) => blank(v) ? null : (/^\d+$/.test(String(v).trim()) ? +v : NaN);
        const body = [];
        for (const r of rows.value) {
          const mn = qty(r.min_qty), mx = qty(r.max_qty);
          if (Number.isNaN(mn) || Number.isNaN(mx)) return props.ctx.tip(r.name + '：数量请填整数');
          if (mn && mx && mn > mx) return props.ctx.tip(r.name + '：起订量不能大于限购量');
          body.push({ product_id: r.product_id, allowed: r.allowed, min_qty: mn, max_qty: mx });
        }
        busy.value = true;
        try { fill(await api.put('/api/areas/' + area.value.id + '/rules', body)); props.ctx.tip('已保存'); } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(async () => { try { fill(await api.get('/api/areas/' + props.id + '/rules')); } catch (e) { props.ctx.tip(e.message); emit('back'); } });
      return { area, rows, kw, busy, limit, shown, effText, save };
    },
  };

  // 图片上传按钮（小票底部图片、备案凭证）
  const MImage = {
    props: { modelValue: String, label: String, ctx: Object },
    emits: ['update:modelValue'],
    template: `<div class="mp-group mp-imgs"><button type="button" class="mp-img" :style="thumbStyle(modelValue)" @click="$refs.f.click()"><span v-if="!modelValue" v-html="ico('camera')"></span><small>{{modelValue ? '更换' : label}}</small></button>
      <span class="mp-note">{{modelValue ? '' : '点图片拍照或从相册选'}}<button v-if="modelValue" type="button" class="mp-link neg" @click="$emit('update:modelValue', '')">删除图片</button></span>
      <input ref="f" type="file" accept="image/*" hidden @change="up"></div>`,
    setup(props, { emit }) {
      const up = async (e) => {
        const fl = e.target.files[0]; e.target.value = ''; if (!fl) return;
        try { const r = await api.upload(fl); emit('update:modelValue', r.url); props.ctx.tip('图片已上传，保存后生效'); } catch (er) { props.ctx.tip(er.message); }
      };
      return { up, ico, thumbStyle };
    },
  };

  // ================= 小票设置 =================
  const MReceipt = {
    components: { ...bizCommon, MImage },
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="小票设置" @back="$emit('back')"><button type="button" class="mp-htext" :disabled="busy || !loaded" @click="save">保存</button></m-head>
      <main v-if="!loaded" class="mp-body"><div class="m-skel"><i v-for="k in 4" :key="k"></i></div></main>
      <main v-else class="mp-body has-foot">
        <div class="mp-gt">内容</div>
        <section class="mp-group">
          <div class="mp-row"><span class="mp-rl">纸宽</span><span class="mp-segs"><button v-for="w in [58, 80]" :key="w" type="button" :class="{on: f.paper_width === w}" @click="f.paper_width = w">{{w}}mm</button></span></div>
          <label class="mp-row"><span class="mp-rl">标题</span><input v-model="f.title" class="mp-rin"></label>
          <label class="mp-row tall"><span class="mp-rl">抬头文字</span><textarea v-model="f.header" class="mp-rin" rows="2" placeholder="可用 {门店}{单号}{时间}"></textarea></label>
          <label class="mp-row tall"><span class="mp-rl">底部文字</span><textarea v-model="f.footer" class="mp-rin" rows="2" placeholder="可用 {单号}{时间}{应收}{找零}"></textarea></label>
          <div class="mp-row"><span class="mp-rl">打印份数</span><span class="mp-step"><button type="button" @click="f.copies = Math.max(1, f.copies - 1)">−</button><input :value="f.copies" readonly><button type="button" @click="f.copies = Math.min(3, f.copies + 1)">＋</button></span></div>
        </section>
        <div class="mp-gt">底部图片</div>
        <m-image v-model="f.footer_image" label="底部图片" :ctx="ctx"></m-image>
        <div class="mp-gt">打印字段</div>
        <section class="mp-group">
          <div v-for="(t, k) in toggles" :key="k" class="mp-row"><span class="mp-rl wide">{{t}}</span><m-switch v-model="f[k]" :label="t"></m-switch></div>
          <div class="mp-row"><span class="mp-rl wide">商品详细资料</span><m-switch v-model="f.show_medical" label="商品详细资料"></m-switch></div>
          <button v-if="f.show_medical" type="button" class="mp-row" @click="pickMed = true"><span class="mp-rl">打印哪些</span><span class="mp-rv" :class="{ph: !f.medical_fields.length}">{{medText || '未选'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
        </section>
        <div class="mp-gt">排版</div>
        <section class="mp-group">
          <div v-for="p in parts" :key="p.k" class="mp-row tall mp-fmt"><span class="mp-rl">{{p.label}}</span>
            <span class="mp-fmt-c"><span class="mp-segs"><button v-for="s in SIZES" :key="s[0]" type="button" :class="{on: f[p.k + '_size'] === s[0]}" @click="f[p.k + '_size'] = s[0]">{{s[1]}}</button></span>
              <span v-if="p.bold || p.align" class="mp-fmt-r"><button v-if="p.bold" type="button" class="mp-tog" :class="{on: f[p.k + '_bold']}" @click="f[p.k + '_bold'] = !f[p.k + '_bold']">加粗</button>
                <span v-if="p.align" class="mp-segs"><button v-for="a in ALIGNS" :key="a[0]" type="button" :class="{on: f[p.align + '_align'] === a[0]}" @click="f[p.align + '_align'] = a[0]">{{a[1]}}</button></span></span></span></div>
          <div class="mp-row tall mp-fmt"><span class="mp-rl">分隔线</span><span class="mp-segs wrap"><button v-for="s in SEPS" :key="s[0]" type="button" :class="{on: f.separator === s[0]}" @click="f.separator = s[0]">{{s[1]}}</button></span></div>
          <div class="mp-row"><span class="mp-rl">行距</span><span class="mp-segs"><button v-for="s in SPACES" :key="s[0]" type="button" :class="{on: f.line_spacing === s[0]}" @click="f.line_spacing = s[0]">{{s[1]}}</button></span></div>
          <label class="mp-row"><span class="mp-rl">图片大小</span><input v-model.number="f.image_width" type="range" min="20" max="100" step="5" class="mp-range-in"><span class="mp-unit">{{f.image_width}}%</span></label>
          <div class="mp-row"><span class="mp-rl">顶部留白</span><span class="mp-step"><button type="button" @click="f.top_blank = Math.max(0, f.top_blank - 1)">−</button><input :value="f.top_blank + ' 行'" readonly><button type="button" @click="f.top_blank = Math.min(10, f.top_blank + 1)">＋</button></span></div>
          <div class="mp-row"><span class="mp-rl">底部走纸</span><span class="mp-step"><button type="button" @click="f.bottom_blank = Math.max(0, f.bottom_blank - 1)">−</button><input :value="f.bottom_blank + ' 行'" readonly><button type="button" @click="f.bottom_blank = Math.min(10, f.bottom_blank + 1)">＋</button></span></div>
        </section>
      </main>
      <div v-if="loaded" class="mp-foot"><button type="button" class="mp-b2 wide" @click="preview">预览小票</button><button type="button" class="mp-b1" :disabled="busy" @click="save">{{busy ? '正在保存…' : '保存'}}</button></div>
      <div v-if="html" class="m-mask" @click.self="html = ''"><section class="m-sheet tall mp-receipt">
        <div class="m-grab"></div><div class="mp-pick-h"><b>预览</b><button type="button" class="mp-link" @click="html = ''">关闭</button></div>
        <iframe :srcdoc="html" title="小票预览"></iframe></section></div>
      <m-pick v-if="pickMed" title="打印哪些资料" multi :options="MED" v-model="f.medical_fields" @close="pickMed = false"></m-pick>
    </div>`,
    setup(props) {
      const f = reactive({ medical_fields: [] }), loaded = ref(false), busy = ref(false), html = ref(''), pickMed = ref(false);
      const parts = [
        { k: 'title', label: '标题', bold: true, align: 'title' }, { k: 'store', label: '门店名', bold: true }, { k: 'header', label: '抬头文字', align: 'header' },
        { k: 'info', label: '单号、时间' }, { k: 'area', label: '区域、位置', bold: true }, { k: 'item', label: '商品名称', bold: true },
        { k: 'medical', label: '器械资料' }, { k: 'total', label: '应收金额', bold: true }, { k: 'footer', label: '底部文字', align: 'footer' },
      ];
      const toggles = { show_store: '门店名', show_order_no: '单号', show_time: '时间', show_area: '区域、位置', show_phone: '顾客电话', show_cashier: '操作员',
        show_sku: '规格', show_unit_price: '单价', show_discount: '优惠', show_payment: '收款方式', show_remark: '备注' };
      const MED = [['reg_cert_no', '注册证号'], ['production_license_no', '生产许可证号'], ['registrant', '注册人'], ['production_address', '生产地址']].map(([value, label]) => ({ value, label }));
      const medText = computed(() => MED.filter(m => (f.medical_fields || []).includes(m.value)).map(m => m.label).join('、'));
      const SIZES = [['s', '正常'], ['m', '加高'], ['l', '加大']], ALIGNS = [['left', '左'], ['center', '中'], ['right', '右']];
      const SEPS = [['-', '- - -'], ['=', '= = ='], ['*', '* * *'], ['.', '· · ·'], ['_', '——'], [' ', '空行']], SPACES = [['compact', '紧凑'], ['normal', '正常'], ['loose', '宽松']];
      const preview = async () => { try { html.value = Shouyin.receiptHtml(await api.post('/api/settings/receipt/preview', { ...f })); } catch (e) { props.ctx.tip(e.message); } };
      const save = async () => { busy.value = true; try { await api.put('/api/settings/receipt', { ...f }); props.ctx.tip('已保存'); } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; } };
      onMounted(async () => { try { Object.assign(f, await api.get('/api/settings/receipt')); f.medical_fields = f.medical_fields || []; loaded.value = true; } catch (e) { props.ctx.tip(e.message); } });
      return { f, loaded, busy, html, pickMed, parts, toggles, MED, medText, SIZES, ALIGNS, SEPS, SPACES, preview, save, ico };
    },
  };

  // ================= 业务规则 =================
  const MRules = {
    components: { ...bizCommon, MImage },
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="业务规则" @back="$emit('back')"><button type="button" class="mp-htext" :disabled="busy || !loaded" @click="save">保存</button></m-head>
      <main v-if="!loaded" class="mp-body"><div class="m-skel"><i v-for="k in 4" :key="k"></i></div></main>
      <main v-else class="mp-body has-foot">
        <div class="mp-gt">订单与库存</div>
        <section class="mp-group">
          <div class="mp-row"><span class="mp-rl wide">扫码点单自动接单</span><m-switch v-model="f.online_auto_accept" label="扫码点单自动接单"></m-switch></div>
          <div class="mp-row"><span class="mp-rl wide">扫码订单扣库存</span><span class="mp-segs"><button type="button" :class="{on: f.online_deduct_on === 'create'}" @click="f.online_deduct_on = 'create'">下单时</button><button type="button" :class="{on: f.online_deduct_on === 'accept'}" @click="f.online_deduct_on = 'accept'">接单时</button></span></div>
          <div class="mp-row"><span class="mp-rl wide">门店收银库存不够也能卖</span><m-switch v-model="f.pos_allow_negative" label="门店收银库存不够也能卖"></m-switch></div>
          <div class="mp-row"><span class="mp-rl wide">扫码点单库存不够也能下单</span><m-switch v-model="f.online_allow_negative" label="扫码点单库存不够也能下单"></m-switch></div>
        </section>
        <div class="mp-gt">扫码点单</div>
        <section class="mp-group">
          <label class="mp-row"><span class="mp-rl">区域叫法</span><input v-model.trim="f.area_label" class="mp-rin" placeholder="如：病区、楼层"></label>
          <label class="mp-row"><span class="mp-rl">位置叫法</span><input v-model.trim="f.location_label" class="mp-rin" placeholder="如：床号、桌号"></label>
          <div class="mp-row"><span class="mp-rl wide">下单必须填位置</span><m-switch v-model="f.online_location_required" label="下单必须填位置"></m-switch></div>
        </section>
        <div class="mp-gt">退款与临期</div>
        <section class="mp-group">
          <label class="mp-row"><span class="mp-rl auto">退款期限（天，0 不限）</span><input v-model.number="f.refund_days" class="mp-rin mp-num" inputmode="numeric"></label>
          <label class="mp-row"><span class="mp-rl auto">临期提醒（天内到期）</span><input v-model.number="f.expiry_alert_days" class="mp-rin mp-num" inputmode="numeric"></label>
        </section>
        <div class="mp-gt">企业资质与备案</div>
        <section class="mp-group">
          <label class="mp-row"><span class="mp-rl">经营企业</span><input v-model.trim="f.company_name" class="mp-rin"></label>
          <label class="mp-row"><span class="mp-rl auto">网络销售备案</span><input v-model.trim="f.online_sales_filing_no" class="mp-rin" placeholder="编号"></label>
          <label class="mp-row"><span class="mp-rl auto">信息服务备案</span><input v-model.trim="f.info_service_filing_no" class="mp-rin" placeholder="编号"></label>
          <label class="mp-row"><span class="mp-rl auto">器械经营备案</span><input v-model.trim="f.license_no" class="mp-rin" placeholder="二类器械经营备案编号"></label>
          <label class="mp-row"><span class="mp-rl">售后电话</span><input v-model.trim="f.service_phone" class="mp-rin" inputmode="tel" placeholder="留空用门店电话"></label>
        </section>
        <m-image v-model="f.license_image" label="备案凭证" :ctx="ctx"></m-image>
        <div class="mp-gt">访问网址</div>
        <section class="mp-group"><label class="mp-row"><span class="mp-rl auto">顾客访问网址</span><input v-model.trim="f.public_url" class="mp-rin" inputmode="url" placeholder="正式域名，区域二维码用"></label></section>
        <div class="mp-gt">智能助手</div>
        <section class="mp-group">
          <div class="mp-row"><span class="mp-rl wide">智能助手</span><m-switch v-model="f.assistant_enabled" label="智能助手"></m-switch></div>
          <label class="mp-row"><span class="mp-rl auto">每人每天最多提问（次）</span><input v-model.number="f.assistant_daily_limit" class="mp-rin mp-num" inputmode="numeric"></label>
          <label class="mp-row"><span class="mp-rl auto">每月费用上限（元，0 不限）</span><input v-model.number="f.assistant_monthly_budget" class="mp-rin mp-num" inputmode="numeric"></label>
        </section>
      </main>
      <div v-if="loaded" class="mp-foot"><button type="button" class="mp-b1" :disabled="busy" @click="save">{{busy ? '正在保存…' : '保存'}}</button></div>
    </div>`,
    setup(props) {
      const f = reactive({}), loaded = ref(false), busy = ref(false);
      const NUMS = { refund_days: [0, 3650, '退款期限'], expiry_alert_days: [0, 3650, '临期提醒'], assistant_daily_limit: [0, 10000, '每天提问次数'], assistant_monthly_budget: [0, 100000, '每月费用上限'] };
      const save = async () => {
        for (const [k, [a, b, n]] of Object.entries(NUMS)) { const v = f[k]; if (!Number.isInteger(v) || v < a || v > b) return props.ctx.tip(n + '请填 ' + a + ' 到 ' + b + ' 的整数'); }
        busy.value = true;
        try { await api.put('/api/settings/rules', { ...f }); props.ctx.tip('已保存'); } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(async () => { try { Object.assign(f, await api.get('/api/settings/rules')); loaded.value = true; } catch (e) { props.ctx.tip(e.message); } });
      return { f, loaded, busy, save };
    },
  };

  // ================= 角色权限 =================
  const ADMIN_ONLY = ['catalog', 'inventory', 'stores', 'users', 'receipt_config', 'reports'];
  const MRoles = {
    components: bizCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="角色权限" @back="$emit('back')"></m-head>
      <main class="mp-list card has-foot">
        <div v-if="loading" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <button v-for="r in roles" :key="r.id" type="button" class="mp-row tall" @click="edit(r)">
          <span class="mp-rmain"><span class="mp-rt">{{r.name}}</span><small>{{r.is_admin ? '后台角色 · 可看所有门店和营收' : '门店角色'}} · {{r.permissions.length}} 项权限</small>
            <small>{{r.min_discount_rate > 1 ? '最低 ' + r.min_discount_rate / 10 + ' 折' : '折扣不限'}} · {{r.max_adjust_amount == null ? '调低金额不限' : '单笔最多调低 ¥' + yuan(r.max_adjust_amount)}}</small></span>
          <span class="mp-chev" v-html="ico('chev')"></span></button>
      </main>
      <div class="mp-foot"><button type="button" class="mp-b1" @click="edit(null)">新增角色</button></div>
      <div v-if="f" class="m-mask" @click.self="f = null"><section class="m-sheet tall">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{f.id ? '编辑角色' : '新增角色'}}</b></div>
        <div class="mp-sheet-scroll">
          <div class="mp-group">
            <label class="mp-row"><span class="mp-rl">角色名称</span><input v-model.trim="f.name" class="mp-rin" placeholder="必填"></label>
            <div class="mp-row"><span class="mp-rl">类型</span><span class="mp-segs"><button type="button" :class="{on: f.is_admin}" @click="f.is_admin = true">后台</button><button type="button" :class="{on: !f.is_admin}" @click="f.is_admin = false">门店</button></span></div>
            <label class="mp-row"><span class="mp-rl">最低折扣</span><input v-model="f.min_rate" class="mp-rin mp-num" inputmode="decimal" placeholder="0.1 表示不限"><span class="mp-unit">折</span></label>
            <label class="mp-row"><span class="mp-rl auto">单笔最多调低</span><input v-model="f.max_adj" class="mp-rin mp-num" inputmode="decimal" placeholder="留空不限"><span class="mp-unit">元</span></label></div>
          <div class="mp-gt">权限</div>
          <div class="mp-group">
            <div v-for="p in perms" :key="p.key" class="mp-row tall"><span class="mp-rmain"><span class="mp-rt">{{p.label.split('：')[0]}}</span><small v-if="p.label.includes('：')">{{p.label.split('：').slice(1).join('：')}}</small>
              <small v-if="!f.is_admin && ADMIN_ONLY.includes(p.key)" class="neg">仅后台角色可用</small></span>
              <m-switch :model-value="f.permissions.includes(p.key)" :disabled="!f.is_admin && ADMIN_ONLY.includes(p.key)" :label="p.label" @update:modelValue="v => toggle(p.key, v)"></m-switch></div></div>
        </div>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="f = null">取消</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="save">{{busy ? '正在保存…' : '保存'}}</button></div>
      </section></div>
    </div>`,
    setup(props) {
      const roles = ref([]), perms = ref([]), loading = ref(true), f = ref(null), busy = ref(false);
      const load = async () => { try { [roles.value, perms.value] = await Promise.all([api.get('/api/roles'), api.get('/api/permissions')]); } catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; } };
      const edit = (r) => {
        const x = r ? { ...r, permissions: [...r.permissions] } : { id: null, name: '', is_admin: false, permissions: [], min_discount_rate: 1, max_adjust_amount: null };
        x.min_rate = String((x.min_discount_rate || 1) / 10); x.max_adj = x.max_adjust_amount == null ? '' : yuan(x.max_adjust_amount); f.value = x;
      };
      const toggle = (k, v) => { const p = f.value.permissions, i = p.indexOf(k); if (v && i < 0) p.push(k); if (!v && i >= 0) p.splice(i, 1); };
      const save = async () => {
        const x = f.value; if (!x.name) return props.ctx.tip('请填写角色名称');
        const rate = Math.round(parseFloat(x.min_rate) * 10);
        if (!isFinite(rate) || rate < 1 || rate > 100) return props.ctx.tip('最低折扣请填 0.1 到 10 之间的数（0.1 表示不限）');
        const adj = blank(x.max_adj) ? null : money(x.max_adj);
        if (!blank(x.max_adj) && adj === null) return props.ctx.tip('单笔最多调低请填金额，或留空表示不限');
        const body = { name: x.name, is_admin: x.is_admin, permissions: x.is_admin ? x.permissions : x.permissions.filter(p => !ADMIN_ONLY.includes(p)), min_discount_rate: rate, max_adjust_amount: adj };
        busy.value = true;
        try { if (x.id) await api.put('/api/roles/' + x.id, body); else await api.post('/api/roles', body); props.ctx.tip('已保存'); f.value = null; load(); }
        catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(load);
      return { roles, perms, loading, f, busy, edit, toggle, save, yuan, ico, ADMIN_ONLY };
    },
  };

  // ================= 助手记录 =================
  const TOOL = { revenue_summary: '营收', product_sales: '商品销量', stock_query: '库存', expiring_batches: '批次效期', low_stock: '低库存', find_orders: '订单', requisitions: '要货单',
    my_shift: '本班', propose_stock_doc: '出入库单', propose_create_product: '新增商品', propose_set_price: '改价', propose_create_stock_item: '新建库存品' };
  const MAssistantLogs = {
    components: bizCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="助手记录" @back="$emit('back')"></m-head>
      <div class="mp-bar plain">
        <div class="mp-chips"><button v-for="x in quick" :key="x[0]" type="button" :class="{on: period === x[0]}" @click="period = x[0]; load(1)">{{x[1]}}</button></div>
        <m-search v-model.trim="kw" placeholder="问题或提问人"></m-search>
      </div>
      <div class="mp-meta"><span>本月费用 ¥{{d.month_cost.toFixed(2)}} · 共 {{d.total}} 条</span><span>记录保留 90 天</span></div>
      <main class="mp-list card">
        <div v-if="busy && !d.items.length" class="m-skel"><i v-for="k in 5" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">{{kw ? '没有匹配的记录' : '这段时间没有提问'}}</div>
        <button v-for="r in shown" :key="r.id" type="button" class="mp-row tall" @click="cur = r">
          <span class="mp-rmain"><span class="mp-rt mp-clamp" :class="{neg: !r.ok}">{{r.question}}</span>
            <small>{{[r.at, r.user_name, r.tools.map(t => TOOL[t] || t).join('、')].filter(Boolean).join(' · ')}}</small>
            <small v-for="a in r.actions" :key="a.id">{{a.status_text}}：{{a.title}}</small></span>
          <span class="mp-rside">¥{{r.cost.toFixed(4)}}</span></button>
        <button v-if="d.items.length < d.total" type="button" class="mp-more" :disabled="busy" @click="load(page + 1)">{{busy ? '正在加载…' : '加载更多'}}</button>
      </main>
      <div v-if="cur" class="m-mask" @click.self="cur = null"><section class="m-sheet tall">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{cur.user_name}} · {{cur.at}}</b><button type="button" class="mp-link" @click="cur = null">关闭</button></div>
        <div class="mp-sheet-scroll"><p class="mp-q">{{cur.question}}</p><div class="mp-answer" v-html="md(cur.answer)"></div>
          <div v-for="a in cur.actions" :key="a.id" class="mp-group mp-act"><b>{{a.title}}</b><ul><li v-for="(x, i) in a.detail" :key="i">{{x}}</li></ul>
            <small>{{a.status_text}}<template v-if="a.result">：{{a.result}}</template><template v-if="a.done_at">（{{a.done_at}}）</template></small></div>
          <p class="mp-note pad">查询：{{cur.tools.map(t => TOOL[t] || t).join('、') || '无'}} · 费用 ¥{{cur.cost.toFixed(4)}}</p></div>
      </section></div>
    </div>`,
    setup(props) {
      const quick = [['month', '本月'], ['d7', '近7天'], ['last', '上月']];
      const period = ref('month'), kw = ref(''), page = ref(1), busy = ref(false), cur = ref(null), d = reactive({ items: [], total: 0, month_cost: 0 });
      const rangeOf = (k) => {
        if (k === 'd7') return [daysAgo(6), today()];
        if (k === 'month') return [today().slice(0, 8) + '01', today()];
        const t = new Date(); const e = new Date(t.getFullYear(), t.getMonth(), 0); const pad = (x) => String(x).padStart(2, '0');
        return [e.getFullYear() + '-' + pad(e.getMonth() + 1) + '-01', e.getFullYear() + '-' + pad(e.getMonth() + 1) + '-' + pad(e.getDate())];
      };
      const shown = computed(() => d.items.filter(r => !kw.value || (String(r.question || '') + (r.user_name || '')).includes(kw.value)));
      let serial = 0;
      const load = async (p) => {
        const n = ++serial, [b, e] = rangeOf(period.value); busy.value = true;
        try {
          const r = await api.get('/api/assistant/logs', { begin: b, end: e, page: p });
          if (n !== serial) return;
          d.items = p > 1 ? d.items.concat(r.items) : r.items; d.total = r.total; d.month_cost = r.month_cost; page.value = p;
        } catch (er) { props.ctx.tip(er.message); } finally { if (n === serial) busy.value = false; }
      };
      const md = (t) => window.ShouyinAssistant && ShouyinAssistant.markdown ? ShouyinAssistant.markdown(t) : Shouyin.esc(t || '');
      onMounted(() => load(1));
      return { quick, period, kw, page, busy, cur, d, shown, load, md, TOOL };
    },
  };

  Object.assign(M.pages, {
    revenue: MRevenue, exceptions: MExceptions, dailyFinance: MFinance, monthlyFinance: MMonthly,
    stores: MStores, areaRules: MAreaRules, receipt: MReceipt, rules: MRules, roles: MRoles, assistantLogs: MAssistantLogs,
  });
})();
