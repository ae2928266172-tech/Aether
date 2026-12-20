// 手机功能页第 2 批：库存。库存总览、入库出库（单据列表 + 开单页）、按表盘点、要货调拨、批次效期、单据台账。
// 版式与 pages.js 一致：顶栏、整行列表、底部固定操作栏、分组卡片表单、底部弹层。
(function () {
  const { ref, reactive, computed, onMounted, watch } = Vue;
  const { api, yuan, rid, today } = Shouyin;
  const M = window.MPages, common = M.common, ico = M.ico, money = (v) => Shouyin.parseMoney(v);
  const n3 = (v) => +(+v || 0).toFixed(3);
  const daysAgo = (k) => { const d = new Date(); d.setDate(d.getDate() - k); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const short = (t) => (t ? String(t).slice(5, 16) : '');
  const KIND = { in: '入库', out: '出库', transfer: '调拨', adjust: '盘点' };
  const OUT_REASONS = ['领用', '报损', '退供应商', '其他'];

  // 地点（仓库 / 门店）只取一次，各页共用
  let locCache = null;
  const getLocations = async () => (locCache = locCache || await api.get('/api/locations'));

  // 地点选择按钮（胶囊）
  const MLoc = {
    components: common,
    props: { modelValue: Number, locations: Array, all: String },
    emits: ['update:modelValue'],
    template: `<button type="button" class="mp-pill" @click="open = true">{{name}}<span v-html="ico('down')"></span></button>
      <m-pick v-if="open" title="选择地点" :options="opts" :clearable="all" :model-value="modelValue" @update:modelValue="v => $emit('update:modelValue', v)" @close="open = false"></m-pick>`,
    setup(props) {
      const open = ref(false);
      const opts = computed(() => (props.locations || []).map(l => ({ value: l.id, label: l.name, sub: l.kind === 'warehouse' ? '仓库' : '门店' })));
      const name = computed(() => { const l = (props.locations || []).find(x => x.id === props.modelValue); return l ? l.name + (l.kind === 'warehouse' ? '（仓库）' : '（门店）') : (props.all || '选择地点'); });
      return { open, opts, name, ico };
    },
  };
  const stockCommon = { ...common, MLoc };

  // ================= 库存总览 =================
  const MInventory = {
    components: stockCommon,
    props: { ctx: Object, active: Boolean },
    emits: ['back', 'open'],
    template: `<div class="mp-page">
      <m-head title="库存总览" @back="$emit('back')"></m-head>
      <div class="mp-bar">
        <div class="mp-stat-top"><m-loc v-model="loc" :locations="locations" @update:modelValue="load"></m-loc></div>
        <div class="mp-stats">
          <div><small>库存品</small><b>{{rows.length}}</b></div>
          <div v-if="hasCost"><small>库存金额</small><b>{{wan(totalAmt)}}</b></div>
          <div><small>需补货</small><b :class="{warn: lowCount}">{{lowCount}}</b></div>
        </div>
        <m-search v-model.trim="kw" placeholder="搜索名称或编码"></m-search>
        <div class="mp-chips scroll">
          <button v-for="c in chips" :key="c[0]" type="button" :class="{on: filter === c[0]}" @click="filter = c[0]">{{c[1]}}</button></div>
      </div>
      <main class="mp-list" style="margin-top:8px">
        <div v-if="loading && !rows.length" class="m-skel"><i v-for="k in 6" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">{{kw ? '没有匹配的库存品' : (filter === 'all' ? '这个地点还没有库存品' : '没有符合条件的库存品')}}</div>
        <button v-for="r in shown.slice(0, limit)" :key="r.stock_item_id" type="button" class="mp-row tall" @click="openMoves(r)">
          <span class="mp-rmain"><span class="mp-rt">{{r.name}}</span><small>{{meta(r)}}</small></span>
          <span class="mp-qty"><b :class="r.current <= 0 ? 'bad' : (r.low ? 'warn' : '')">{{n3(r.current)}}<small>{{r.unit}}</small></b>
            <small v-if="hasCost">¥{{yuan(amt(r))}}</small></span></button>
        <button v-if="shown.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, shown.length - limit)}} 个</button>
      </main>
      <div class="mp-foot grid3">
        <button type="button" class="mp-b2" @click="$emit('open', 'stockDoc', {kind: 'out', loc})">出库</button>
        <button type="button" class="mp-b2" @click="$emit('open', 'stockCount', {loc})">盘点</button>
        <button type="button" class="mp-b1" @click="$emit('open', 'stockDoc', {kind: 'in', loc})">入库</button></div>
      <div v-if="mv" class="m-mask" @click.self="mv = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{mv.name}} · 近 30 天进出</b></div>
        <div class="mp-pick-list">
          <div v-if="!mv.rows" class="m-empty">加载中…</div>
          <div v-else-if="!mv.rows.length" class="m-empty">近 30 天没有进出</div>
          <div v-for="m in mv.rows" :key="m.id" class="mp-opt"><span><span>{{m.kind_text}} <b :class="m.qty < 0 ? 'neg' : 'pos'">{{m.qty > 0 ? '+' : ''}}{{m.qty}}</b></span><small>{{short(m.created_at)}} {{m.ref}}</small></span><span class="mp-rside">余 {{m.balance_after}}</span></div>
        </div></section></div>
    </div>`,
    setup(props) {
      const locations = ref([]), loc = ref(null), rows = ref([]), costs = ref({}), loading = ref(true), kw = ref(''), filter = ref('all'), limit = ref(60), mv = ref(null);
      const hasCost = computed(() => Object.keys(costs.value).length > 0);
      const amt = (r) => Math.round((+r.current || 0) * (costs.value[r.stock_item_id] || 0));
      const totalAmt = computed(() => rows.value.reduce((a, r) => a + Math.max(0, amt(r)), 0));
      const lowCount = computed(() => rows.value.filter(r => r.low || r.current <= 0).length);
      const chips = computed(() => [['all', '全部'], ['low', '低于预警 ' + rows.value.filter(r => r.low).length], ['zero', '缺货 ' + rows.value.filter(r => r.current <= 0).length],
        ['expired', '有过期 ' + rows.value.filter(r => +r.expired_qty > 0).length]]);
      const shown = computed(() => {
        const words = kw.value.toLowerCase().split(/\s+/).filter(Boolean);
        return rows.value.filter(r => (filter.value !== 'low' || r.low) && (filter.value !== 'zero' || r.current <= 0) && (filter.value !== 'expired' || +r.expired_qty > 0)
          && words.every(w => (r.name + ' ' + (r.code || '')).toLowerCase().includes(w)));
      });
      const wan = (fen) => Math.abs(fen) >= 1000000 ? '¥' + (fen / 1000000).toFixed(2) + ' 万' : '¥' + yuan(fen);
      const meta = (r) => [r.alert_qty != null ? '预警 ' + r.alert_qty + ' ' + r.unit : '', +r.expired_qty ? '其中过期 ' + r.expired_qty : '', r.earliest_expiry ? '最早到期 ' + r.earliest_expiry : ''].filter(Boolean).join(' · ') || (r.code || '');
      const load = async () => {
        if (!loc.value) { loading.value = false; return; }
        loading.value = true;
        try { const d = today(); rows.value = await api.get('/api/stock-ledger', { location_id: loc.value, begin: d, end: d }); }
        catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; }
      };
      const openMoves = async (r) => {
        mv.value = { name: r.name, rows: null };
        try { mv.value.rows = (await api.get('/api/stock-moves', { location_id: loc.value, stock_item_id: r.stock_item_id, begin: daysAgo(29), end: today() })).reverse(); }
        catch (e) { props.ctx.tip(e.message); mv.value = null; }
      };
      onMounted(async () => {
        try { locations.value = await getLocations(); loc.value = (locations.value.find(l => l.kind === 'store') || locations.value[0] || {}).id || null; } catch (e) { props.ctx.tip(e.message); }
        load();
        if (props.ctx.can('catalog')) { try { costs.value = Object.fromEntries((await api.get('/api/stock-items')).filter(i => i.cost != null).map(i => [i.id, i.cost])); } catch (e) {} }
      });
      watch(() => props.active, (a, was) => { if (a && was === false) load(); });
      return { locations, loc, rows, loading, kw, filter, limit, mv, hasCost, amt, totalAmt, lowCount, chips, shown, wan, meta, load, openMoves, n3, yuan, short };
    },
  };

  // 开单页标题行里的“扫码添加”
  const MSearchScan = {
    components: common, emits: ['code'],
    template: `<button type="button" class="mp-link mp-scanlink" @click="open = true"><span v-html="ico('scan')"></span>扫码添加</button>
      <m-scanner v-if="open" @close="open = false" @code="c => { open = false; $emit('code', c); }"></m-scanner>`,
    setup: () => ({ open: ref(false), ico }),
  };

  // ================= 开单：入库 / 出库 / 调拨 =================
  const MStockDoc = {
    components: { ...stockCommon, MSearchScan },
    props: { ctx: Object, kind: { type: String, default: 'in' }, loc: Number },
    emits: ['back', 'open'],
    template: `<div class="mp-page">
      <m-head :title="'新建' + KIND[kind] + '单'" @back="leave"></m-head>
      <main class="mp-body has-foot">
        <div class="mp-gt">单据信息</div>
        <section class="mp-group">
          <button v-if="kind !== 'in'" type="button" class="mp-row" @click="pick = 'from'"><span class="mp-rl">{{kind === 'out' ? '从哪出库' : '调出'}}</span><span class="mp-rv" :class="{ph: !from}">{{locName(from) || '请选择'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button v-if="kind !== 'out'" type="button" class="mp-row" @click="pick = 'to'"><span class="mp-rl">{{kind === 'in' ? '入库到' : '调入'}}</span><span class="mp-rv" :class="{ph: !to}">{{locName(to) || '请选择'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button v-if="kind === 'out'" type="button" class="mp-row" @click="pick = 'reason'"><span class="mp-rl">出库原因</span><span class="mp-rv" :class="{ph: !reason}">{{reason || '请选择'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button v-if="kind === 'in' || reason === '退供应商'" type="button" class="mp-row" @click="pick = 'sup'"><span class="mp-rl">供应商</span><span class="mp-rv" :class="{ph: !supplier}">{{supName || '未选'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <button v-if="kind === 'in' && supplier" type="button" class="mp-row" @click="pick = 'mode'"><span class="mp-rl">结算方式</span><span class="mp-rv">{{modeText}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
        </section>
        <div class="mp-gt">{{KIND[kind]}}明细<template v-if="lines.length"> · {{lines.length}} 种</template>
          <span class="mp-meta-btns"><m-search-scan v-if="cam" @code="onCode"></m-search-scan></span></div>
        <section v-if="lines.length" class="mp-group">
          <div v-for="(l, i) in lines" :key="l.id" class="mp-row tall mp-line">
            <button type="button" class="mp-rmain" @click="edit = l"><span class="mp-rt">{{l.name}}</span>
              <small>{{lineMeta(l)}}</small></button>
            <span class="mp-step"><button type="button" aria-label="减少" @click="step(l, -1)">−</button>
              <input v-model="l.qty" inputmode="decimal" :aria-label="l.name + ' 数量'"><button type="button" aria-label="增加" @click="step(l, 1)">＋</button></span>
          </div>
        </section>
        <button type="button" class="mp-addline" @click="pick = 'item'">＋ 选择库存品</button>
        <section class="mp-group" style="margin-top:10px"><label class="mp-row"><span class="mp-rl">备注</span><input v-model.trim="remark" class="mp-rin" placeholder="选填"></label></section>
      </main>
      <div class="mp-foot"><span class="mp-count"><small>{{lines.length}} 种 · {{n3(totalQty)}} 件</small><b v-if="kind === 'in' && totalAmt">¥{{yuan(totalAmt)}}</b></span>
        <button type="button" class="mp-b1 fit" :disabled="busy || !lines.length" @click="submit">{{busy ? '正在提交…' : '提交' + KIND[kind]}}</button></div>

      <div v-if="edit" class="m-mask" @click.self="edit = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{edit.name}}</b><small class="mp-note" v-if="edit.stock != null">现有 {{edit.stock}} {{edit.unit}}</small></div>
        <div class="mp-group">
          <label class="mp-row"><span class="mp-rl">数量（{{edit.unit}}）</span><input v-model="edit.qty" class="mp-rin mp-num" inputmode="decimal"></label>
          <template v-if="kind === 'in'">
            <label class="mp-row"><span class="mp-rl">进价（元）</span><input v-model.trim="edit.price" class="mp-rin mp-num" inputmode="decimal" placeholder="不填按库存品成本"></label>
            <label class="mp-row"><span class="mp-rl">批号</span><input v-model.trim="edit.batch_no" class="mp-rin" placeholder="选填"></label>
            <label class="mp-row"><span class="mp-rl">生产日期</span><input v-model="edit.production_date" type="date" class="mp-rin"></label>
            <label class="mp-row"><span class="mp-rl">有效期至</span><input v-model="edit.expiry_date" type="date" class="mp-rin"></label>
          </template>
        </div>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2 dng" @click="lines.splice(lines.indexOf(edit), 1); edit = null">移除</button>
          <button type="button" class="mp-b1" @click="edit = null">确定</button></div>
      </section></div>
      <m-pick v-if="pick === 'item'" title="选择库存品（可多选）" :options="itemOptions" multi search :model-value="lines.map(l => l.id)" @update:modelValue="setItems" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'from'" title="选择地点" :options="locOptions" v-model="from" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'to'" title="选择地点" :options="locOptions" v-model="to" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'reason'" title="出库原因" :options="OUT_REASONS.map(r => ({value: r, label: r}))" v-model="reason" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'sup'" title="供应商" :options="supOptions" clearable="不选" v-model="supplier" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'mode'" title="结算方式" :options="[{value: 'owned', label: '自购'}, {value: 'consignment', label: '代销'}]" clearable="跟随月结设置" v-model="mode" @close="pick = ''"></m-pick>
    </div>`,
    setup(props, { emit }) {
      const locations = ref([]), items = ref([]), sups = ref([]), stock = ref({}), lines = ref([]), pick = ref(''), edit = ref(null), busy = ref(false);
      const from = ref(props.kind === 'in' ? null : props.loc || null), to = ref(props.kind === 'out' ? null : props.loc || null);
      const reason = ref(''), supplier = ref(null), mode = ref(null), remark = ref('');
      let requestId = rid();
      const locName = (id) => (locations.value.find(l => l.id === id) || {}).name || '';
      const locOptions = computed(() => locations.value.map(l => ({ value: l.id, label: l.name, sub: l.kind === 'warehouse' ? '仓库' : '门店' })));
      const supOptions = computed(() => sups.value.filter(s => s.active).map(s => ({ value: s.id, label: s.name })));
      const supName = computed(() => (sups.value.find(s => s.id === supplier.value) || {}).name || '');
      const modeText = computed(() => ({ owned: '自购', consignment: '代销' })[mode.value] || '跟随月结设置');
      const stockLoc = computed(() => props.kind === 'in' ? to.value : from.value);
      const itemOptions = computed(() => items.value.map(i => ({ value: i.id, label: i.name + (i.active ? '' : '（已停用）'),
        sub: [i.code, stockLoc.value && stock.value[i.id] != null ? '现有 ' + stock.value[i.id] + ' ' + i.unit : ''].filter(Boolean).join(' · ') })));
      const totalQty = computed(() => lines.value.reduce((a, l) => a + (+l.qty || 0), 0));
      const totalAmt = computed(() => lines.value.reduce((a, l) => a + Math.round((+l.qty || 0) * (money(l.price) || 0)), 0));
      const lineMeta = (l) => {
        const s = [stock.value[l.id] != null ? '现有 ' + stock.value[l.id] + ' ' + l.unit : ''];
        if (props.kind === 'in') s.push(l.price !== '' ? '进价 ¥' + l.price : '', l.batch_no ? '批号 ' + l.batch_no : '', l.expiry_date ? '效期 ' + l.expiry_date : '点此填批号效期');
        return s.filter(Boolean).join(' · ');
      };
      const loadStock = async () => {
        stock.value = {};
        if (!stockLoc.value) return;
        try { stock.value = Object.fromEntries((await api.get('/api/stock', { location_id: stockLoc.value })).map(x => [x.stock_item_id, x.qty])); } catch (e) {}
      };
      watch(stockLoc, loadStock);
      const addItem = (id, qty) => {
        const i = items.value.find(x => x.id === id); if (!i) return;
        const ex = lines.value.find(l => l.id === id);
        if (ex) { ex.qty = n3((+ex.qty || 0) + (qty || 1)); return ex; }
        const l = { id, name: i.name, unit: i.unit, qty: qty || 1, price: i.cost == null ? '' : yuan(i.cost), batch_no: '', production_date: '', expiry_date: '' };
        lines.value.push(l); return l;
      };
      const setItems = (ids) => { lines.value = lines.value.filter(l => ids.includes(l.id)); ids.forEach(id => { if (!lines.value.find(l => l.id === id)) addItem(id); }); };
      const step = (l, d) => { const v = n3((+l.qty || 0) + d); if (v <= 0) { if (confirm('移除 ' + l.name + '？')) lines.value.splice(lines.value.indexOf(l), 1); } else l.qty = v; };
      const onCode = async (code) => {
        try {
          const r = await api.get('/api/products/by-barcode/' + encodeURIComponent(code));
          const m = r.matches.map(x => x.product.skus.find(s => s.id === x.sku_id)).find(s => s && s.stock_item_id);
          if (!m) return props.ctx.tip('这个条码的商品没有绑定库存品');
          const l = addItem(m.stock_item_id, +m.deduct_qty || 1); props.ctx.tip('已加入 ' + l.name);
        } catch (e) { props.ctx.tip(e.message); }
      };
      const leave = () => { if (lines.value.length && !confirm('还没提交，确定离开？填的内容不会保存。')) return; emit('back'); };
      const submit = async () => {
        if (props.kind !== 'in' && !from.value) return props.ctx.tip('请选择' + (props.kind === 'out' ? '出库地点' : '调出地点'));
        if (props.kind !== 'out' && !to.value) return props.ctx.tip('请选择' + (props.kind === 'in' ? '入库地点' : '调入地点'));
        if (props.kind === 'transfer' && from.value === to.value) return props.ctx.tip('调出和调入不能是同一个地点');
        if (props.kind === 'out' && !reason.value) return props.ctx.tip('请选择出库原因');
        for (const l of lines.value) {
          if (!/^\d+(\.\d{1,3})?$/.test(String(l.qty).trim()) || !(+l.qty > 0)) return props.ctx.tip(l.name + ' 的数量请填大于 0 的数字');
          if (props.kind === 'in' && l.price !== '' && money(l.price) === null) return props.ctx.tip(l.name + ' 的进价请填数字');
          if (props.kind === 'in' && l.production_date && l.expiry_date && l.expiry_date < l.production_date) return props.ctx.tip(l.name + '：有效期至不能早于生产日期');
        }
        const where = { in: '入库到 ' + locName(to.value), out: '从 ' + locName(from.value) + ' 出库（' + reason.value + '）', transfer: '从 ' + locName(from.value) + ' 调拨到 ' + locName(to.value) }[props.kind];
        if (!confirm(where + '：共 ' + lines.value.length + ' 种，合计 ' + n3(totalQty.value) + (props.kind === 'in' && totalAmt.value ? '，金额 ¥' + yuan(totalAmt.value) : '') + '。提交后库存立即变化，确定吗？')) return;
        busy.value = true;
        try {
          const d = await api.post('/api/stock-docs', { kind: props.kind, from_location_id: props.kind === 'in' ? null : from.value, to_location_id: props.kind === 'out' ? null : to.value,
            supplier_id: props.kind === 'in' || reason.value === '退供应商' ? supplier.value : null, supply_mode: props.kind === 'in' && supplier.value ? mode.value : null,
            reason: props.kind === 'out' ? reason.value : '', remark: remark.value, request_id: requestId,
            lines: lines.value.map(l => ({ stock_item_id: l.id, qty: +l.qty, unit_cost: props.kind === 'in' && l.price !== '' ? money(l.price) : null,
              ...(props.kind === 'in' ? { batch_no: l.batch_no, production_date: l.production_date || null, expiry_date: l.expiry_date || null } : {}) })) });
          props.ctx.tip('已提交 ' + d.no); requestId = rid(); lines.value = []; emit('back');
        } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(async () => {
        try {
          const [l, i] = await Promise.all([getLocations(), api.get('/api/stock-items')]);
          locations.value = l; items.value = [...i.filter(x => x.active), ...i.filter(x => !x.active)];
          if (props.kind === 'transfer') { from.value = from.value || (l.find(x => x.kind === 'warehouse') || {}).id || null; if (to.value === from.value) to.value = null; to.value = to.value || (l.find(x => x.kind === 'store') || {}).id || null; }
          loadStock();
        } catch (e) { props.ctx.tip(e.message); }
        try { sups.value = await api.get('/api/suppliers'); } catch (e) {}
      });
      return { KIND, OUT_REASONS, locations, lines, pick, edit, busy, from, to, reason, supplier, mode, remark, locName, locOptions, supOptions, supName, modeText,
        itemOptions, totalQty, totalAmt, lineMeta, setItems, step, onCode, leave, submit, ico, n3, yuan, cam: !!(window.BarcodeDetector && navigator.mediaDevices) };
    },
  };
  // ================= 单据列表（入库出库 / 单据台账） =================
  const MDocs = {
    components: stockCommon,
    props: { ctx: Object, mode: { type: String, default: 'io' }, active: Boolean },
    emits: ['back', 'open'],
    template: `<div class="mp-page">
      <m-head :title="mode === 'io' ? '入库出库' : '单据台账'" @back="$emit('back')"></m-head>
      <div class="mp-bar">
        <div v-if="mode !== 'io'" class="mp-tabs"><button type="button" :class="{on: view === 'docs'}" @click="view = 'docs'">单据</button>
          <button type="button" :class="{on: view === 'ledger'}" @click="view = 'ledger'; loadLedger()">库存台账</button></div>
        <div class="mp-filter"><m-loc v-model="loc" :locations="locations" :all="view === 'docs' ? '全部地点' : ''" @update:modelValue="reload"></m-loc>
          <button v-for="p in periods" :key="p[0]" type="button" class="mp-pill" :class="{on: period === p[0]}" @click="period = p[0]; reload()">{{p[1]}}</button></div>
        <div v-if="view === 'docs'" class="mp-tabs small"><button v-for="k in kinds" :key="k[0]" type="button" :class="{on: kind === k[0]}" @click="kind = k[0]; load()">{{k[1]}}</button></div>
        <m-search v-else v-model.trim="kw" placeholder="搜索库存品"></m-search>
      </div>
      <main v-if="view === 'docs'" class="mp-list">
        <div v-if="loading && !docs.length" class="m-skel"><i v-for="k in 5" :key="k"></i></div>
        <div v-else-if="!docs.length" class="m-empty">这段时间没有单据</div>
        <button v-for="d in docs" :key="d.id" type="button" class="mp-row tall" :class="{void: d.voided}" @click="cur = d">
          <span class="mp-kind" :class="d.kind">{{d.kind_text}}</span>
          <span class="mp-rmain"><span class="mp-rt">{{where(d)}}</span><small>{{d.no}} · {{short(d.created_at)}} · {{d.created_by_name}}</small></span>
          <span class="mp-qty"><b>{{d.voided ? '已作废' : (d.kind === 'adjust' ? (d.total_qty > 0 ? '+' : '') + d.total_qty : d.total_qty)}}</b><small v-if="d.total_amount != null && !d.voided">¥{{yuan(d.total_amount)}}</small></span></button>
      </main>
      <main v-else class="mp-list">
        <div v-if="ledgerLoading" class="m-skel"><i v-for="k in 5" :key="k"></i></div>
        <div v-else-if="!ledgerShown.length" class="m-empty">这段时间没有进出</div>
        <div v-for="r in ledgerShown.slice(0, limit)" :key="r.stock_item_id" class="mp-row tall mp-ledger">
          <span class="mp-rmain"><span class="mp-rt">{{r.name}}</span><small>{{moves(r)}}</small></span>
          <span class="mp-qty"><b>{{r.closing}}<small>{{r.unit}}</small></b><small>期初 {{r.opening}}</small></span></div>
        <button v-if="ledgerShown.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, ledgerShown.length - limit)}} 个</button>
      </main>
      <div v-if="mode === 'io'" class="mp-foot"><button type="button" class="mp-b2 wide" @click="$emit('open', 'stockDoc', {kind: 'out', loc})">出库</button>
        <button type="button" class="mp-b1" @click="$emit('open', 'stockDoc', {kind: 'in', loc})">入库</button></div>
      <div v-if="cur" class="m-mask" @click.self="cur = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{cur.kind_text}}单 {{cur.no}}</b><span v-if="cur.voided" class="mp-tag gray">已作废</span></div>
        <div class="mp-group">
          <div class="mp-row"><span class="mp-rl">地点</span><span class="mp-rv">{{where(cur)}}</span></div>
          <div v-if="cur.supplier_name" class="mp-row"><span class="mp-rl">供应商</span><span class="mp-rv">{{cur.supplier_name}}</span></div>
          <div v-if="cur.reason" class="mp-row"><span class="mp-rl">出库原因</span><span class="mp-rv">{{cur.reason}}</span></div>
          <div class="mp-row"><span class="mp-rl">制单</span><span class="mp-rv">{{cur.created_by_name}} · {{short(cur.created_at)}}</span></div>
          <div v-if="cur.remark" class="mp-row"><span class="mp-rl">备注</span><span class="mp-rv">{{cur.remark}}</span></div>
          <div v-if="cur.voided" class="mp-row"><span class="mp-rl">作废原因</span><span class="mp-rv">{{cur.void_reason}}（{{cur.voided_by_name}}）</span></div>
        </div>
        <div class="mp-group">
          <div v-for="(l, i) in cur.lines" :key="i" class="mp-row tall"><span class="mp-rmain"><span class="mp-rt">{{l.name}}</span>
            <small>{{[cur.kind === 'adjust' ? '账面 ' + l.book_qty + ' → 实盘 ' + l.qty : '', l.unit_cost != null ? '单价 ¥' + yuan(l.unit_cost) : '', l.batch_no ? '批号 ' + l.batch_no : '', l.expiry_date ? '效期 ' + l.expiry_date : ''].filter(Boolean).join(' · ')}}</small></span>
            <span class="mp-qty"><b>{{cur.kind === 'adjust' ? ((l.diff > 0 ? '+' : '') + l.diff) : l.qty}}<small>{{l.unit}}</small></b><small v-if="l.amount != null">¥{{yuan(l.amount)}}</small></span></div>
        </div>
        <div class="mp-sheet-btns"><button v-if="!cur.voided" type="button" class="mp-b2 dng" :disabled="busy" @click="voidDoc">作废</button>
          <button type="button" class="mp-b1" @click="cur = null">关闭</button></div>
      </section></div>
    </div>`,
    setup(props) {
      const locations = ref([]), loc = ref(null), docs = ref([]), loading = ref(true), cur = ref(null), busy = ref(false), view = ref('docs'), kw = ref(''), limit = ref(60);
      const ledger = ref([]), ledgerLoading = ref(false);
      const periods = [['7', '近 7 天'], ['30', '近 30 天'], ['month', '本月']];
      const period = ref('7');
      const kinds = computed(() => props.mode === 'io' ? [['', '全部'], ['in', '入库'], ['out', '出库']] : [['', '全部'], ['in', '入库'], ['out', '出库'], ['transfer', '调拨'], ['adjust', '盘点']]);
      const kind = ref('');
      const range = () => period.value === 'month' ? [today().slice(0, 8) + '01', today()] : [daysAgo(+period.value - 1), today()];
      const where = (d) => d.kind === 'in' ? '入库到 ' + d.to_location : d.kind === 'out' ? d.from_location + ' 出库' + (d.reason ? '（' + d.reason + '）' : '') : d.kind === 'transfer' ? d.from_location + ' → ' + d.to_location : '盘点 ' + d.to_location;
      const LC = { in: '入库', out: '出库', transfer_in: '调入', transfer_out: '调出', sale: '销售', sale_return: '退货回补', exchange_out: '换货出', exchange_in: '换货入', adjust: '盘点' };
      const moves = (r) => Object.keys(LC).filter(k => +r[k]).map(k => LC[k] + ' ' + r[k]).join(' · ');
      const ledgerShown = computed(() => { const k = kw.value.toLowerCase(); return ledger.value.filter(r => Object.keys(LC).some(c => +r[c]) && (!k || (r.name + (r.code || '')).toLowerCase().includes(k))); });
      let seq = 0;
      const load = async () => {
        const n = ++seq; loading.value = true; const [b, e] = range();
        try {
          let r = await api.get('/api/stock-docs', { location_id: loc.value || undefined, kind: kind.value || undefined, begin: b, end: e, size: 200 });
          if (props.mode === 'io' && !kind.value) r = r.filter(d => d.kind === 'in' || d.kind === 'out');
          if (n === seq) docs.value = r;
        } catch (err) { props.ctx.tip(err.message); } finally { if (n === seq) loading.value = false; }
      };
      const loadLedger = async () => {
        if (!loc.value) loc.value = (locations.value.find(l => l.kind === 'store') || locations.value[0] || {}).id || null;
        if (!loc.value) return;
        ledgerLoading.value = true; const [b, e] = range();
        try { ledger.value = await api.get('/api/stock-ledger', { location_id: loc.value, begin: b, end: e }); } catch (err) { props.ctx.tip(err.message); } finally { ledgerLoading.value = false; }
      };
      const reload = () => (view.value === 'docs' ? load() : loadLedger());
      const voidDoc = async () => {
        const reason = prompt('作废原因（库存会按原单冲回）：'); if (!reason || !reason.trim()) return;
        busy.value = true;
        try { cur.value = await api.post('/api/stock-docs/' + cur.value.id + '/void', { reason: reason.trim() }); props.ctx.tip('已作废，库存已冲回'); load(); }
        catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(async () => { try { locations.value = await getLocations(); } catch (e) {} load(); });
      watch(() => props.active, (a, was) => { if (a && was === false) reload(); });
      return { locations, loc, docs, loading, cur, busy, view, kw, limit, ledgerShown, ledgerLoading, periods, period, kinds, kind, where, moves, load, loadLedger, reload, voidDoc, short, yuan };
    },
  };

  // ================= 按表盘点 =================
  const MStockCount = {
    components: stockCommon,
    props: { ctx: Object, loc: Number },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="按表盘点" @back="leave"></m-head>
      <div class="mp-bar">
        <div class="mp-filter"><m-loc v-model="locId" :locations="locations" @update:modelValue="changeLoc"></m-loc></div>
        <m-search v-model.trim="kw" placeholder="搜索名称或编码"></m-search>
        <div class="mp-tabs small"><button v-for="t in tabs" :key="t[0]" type="button" :class="{on: tab === t[0]}" @click="tab = t[0]">{{t[1]}}</button></div>
      </div>
      <main class="mp-list" style="margin-top:8px">
        <div v-if="loading" class="m-skel"><i v-for="k in 6" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">{{tab === 'todo' ? '都盘完了' : '没有符合条件的库存品'}}</div>
        <div v-for="r in shown.slice(0, limit)" :key="r.stock_item_id" class="mp-row tall mp-line">
          <span class="mp-rmain"><span class="mp-rt">{{r.name}}</span><small>账面 {{r.qty}} {{r.unit}}<template v-if="filled(r)"> · <span :class="diff(r) > 0 ? 'pos' : (diff(r) < 0 ? 'neg' : '')">{{diff(r) === 0 ? '无差异' : (diff(r) > 0 ? '盘盈 +' : '盘亏 ') + diff(r)}}</span></template></small></span>
          <input v-model="r.real" class="mp-count-in" inputmode="decimal" placeholder="实盘" :aria-label="r.name + ' 实盘数'">
        </div>
        <button v-if="shown.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, shown.length - limit)}} 个</button>
      </main>
      <div class="mp-foot"><span class="mp-count"><small>已盘 {{counted.length}} / {{rows.length}}</small><b>盈 {{gain}} · 亏 {{loss}}</b></span>
        <button type="button" class="mp-b1 fit" :disabled="busy || !counted.length" @click="submit">{{busy ? '正在提交…' : '提交盘点'}}</button></div>
    </div>`,
    setup(props, { emit }) {
      const locations = ref([]), locId = ref(props.loc || null), rows = ref([]), loading = ref(true), kw = ref(''), tab = ref('all'), limit = ref(60), busy = ref(false);
      let requestId = rid();
      const filled = (r) => r.real != null && String(r.real).trim() !== '';
      const diff = (r) => n3(+r.real - +r.qty);
      const counted = computed(() => rows.value.filter(filled));
      const gain = computed(() => counted.value.filter(r => diff(r) > 0).length), loss = computed(() => counted.value.filter(r => diff(r) < 0).length);
      const tabs = computed(() => [['all', '全部 ' + rows.value.length], ['todo', '未盘 ' + (rows.value.length - counted.value.length)], ['done', '已盘 ' + counted.value.length], ['diff', '有差异 ' + (gain.value + loss.value)]]);
      const shown = computed(() => { const k = kw.value.toLowerCase(); return rows.value.filter(r => (tab.value !== 'todo' || !filled(r)) && (tab.value !== 'done' || filled(r)) && (tab.value !== 'diff' || (filled(r) && diff(r) !== 0))
        && (!k || (r.name + ' ' + (r.code || '')).toLowerCase().includes(k))); });
      const load = async () => {
        loading.value = true; rows.value = [];
        try { if (locId.value) rows.value = (await api.get('/api/stock', { location_id: locId.value })).map(r => ({ ...r, real: '' })); } catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; }
      };
      const changeLoc = (v) => { if (counted.value.length && !confirm('换地点会清空已填的实盘数，确定吗？')) return; locId.value = v; load(); };
      const leave = () => { if (counted.value.length && !confirm('还没提交，确定离开？已填的实盘数不会保存。')) return; emit('back'); };
      const submit = async () => {
        const bad = counted.value.find(r => !/^\d+(\.\d{1,3})?$/.test(String(r.real).trim()));
        if (bad) return props.ctx.tip(bad.name + ' 的实盘数请填数字');
        const reason = (gain.value + loss.value) ? prompt('有 ' + (gain.value + loss.value) + ' 项差异，请填差异原因：') : '';
        if (reason === null || ((gain.value + loss.value) && !reason.trim())) return;
        if (!confirm('盘点 ' + counted.value.length + ' 项，盘盈 ' + gain.value + ' 项、盘亏 ' + loss.value + ' 项，未填的不调整。确认更新库存？')) return;
        busy.value = true;
        try {
          const d = await api.post('/api/stock-docs', { kind: 'adjust', to_location_id: locId.value, request_id: requestId, remark: (reason || '').trim(),
            lines: counted.value.map(r => ({ stock_item_id: r.stock_item_id, qty: +r.real, expected_qty: r.qty })) });
          props.ctx.tip('已盘点 ' + d.no); requestId = rid(); emit('back');
        } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(async () => {
        try { locations.value = await getLocations(); if (!locId.value) locId.value = (locations.value.find(l => l.kind === 'store') || locations.value[0] || {}).id || null; } catch (e) {}
        load();
      });
      return { locations, locId, rows, loading, kw, tab, tabs, limit, busy, filled, diff, counted, gain, loss, shown, changeLoc, leave, submit };
    },
  };

  // ================= 要货调拨 =================
  const MRequests = {
    components: stockCommon,
    props: { ctx: Object, active: Boolean },
    emits: ['back', 'open'],
    template: `<div class="mp-page">
      <m-head title="要货调拨" @back="$emit('back')"></m-head>
      <div class="mp-bar"><div class="mp-tabs"><button v-for="s in segs" :key="s[0]" type="button" :class="{on: seg === s[0]}" @click="seg = s[0]">{{s[1]}}</button></div></div>
      <main class="mp-list card" style="margin-top:12px">
        <div v-if="loading && !rows.length" class="m-skel"><i v-for="k in 4" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">{{seg === 'done' ? '还没有处理过的要货单' : '没有要货单'}}</div>
        <button v-for="r in shown" :key="r.id" type="button" class="mp-row tall" @click="open(r)">
          <span class="mp-rmain"><span class="mp-rt">{{r.store_name}} · {{r.lines.length}} 种</span>
            <small>{{r.lines.map(l => l.name + ' ' + l.qty).join('、')}}</small><small>{{r.no}} · {{short(r.created_at)}} · {{r.created_by_name}}</small></span>
          <span class="mp-tag" :class="tagCls(r)">{{r.status_text}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
      </main>
      <div class="mp-foot"><button type="button" class="mp-b1" @click="$emit('open', 'stockDoc', {kind: 'transfer'})">直接调拨（不按要货单）</button></div>
      <div v-if="cur" class="m-mask" @click.self="cur = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{cur.store_name}} 要货 {{cur.no}}</b><span class="mp-tag" :class="tagCls(cur)">{{cur.status_text}}</span></div>
        <div v-if="cur.remark || cur.handle_note" class="mp-note" style="padding:0 4px">{{cur.remark}}<template v-if="cur.handle_note"> 处理说明：{{cur.handle_note}}</template></div>
        <div class="mp-group">
          <button v-if="pending" type="button" class="mp-row" @click="pickFrom = true"><span class="mp-rl">从哪调出</span><span class="mp-rv" :class="{ph: !from}">{{locName(from) || '请选择'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <div v-for="l in lines" :key="l.stock_item_id" class="mp-row tall mp-line">
            <span class="mp-rmain"><span class="mp-rt">{{l.name}}</span><small>要 {{l.qty}} {{l.unit}}<template v-if="pending && stock[l.stock_item_id] != null"> · 调出地现有 {{stock[l.stock_item_id]}}</template><template v-if="!pending && l.sent_qty != null"> · 实发 {{l.sent_qty}}</template></small></span>
            <input v-if="pending" v-model="l.send" class="mp-count-in" inputmode="decimal" :aria-label="l.name + ' 实发数量'"></div>
        </div>
        <div v-if="!pending && cur.transfer_doc_no" class="mp-note" style="padding:0 4px">调拨单 {{cur.transfer_doc_no}} · {{cur.handled_by_name}} {{short(cur.handled_at)}}</div>
        <div v-if="pending" class="mp-sheet-btns">
          <button type="button" class="mp-b2 dng" :disabled="busy" @click="reject">驳回</button>
          <button v-if="!cur.started_at" type="button" class="mp-b2" :disabled="busy" @click="start">开始备货</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="fulfill">调拨发货</button></div>
        <div v-else class="mp-sheet-btns"><button type="button" class="mp-b1" @click="cur = null">关闭</button></div>
      </section></div>
      <m-pick v-if="pickFrom" title="从哪调出" :options="locOptions" v-model="from" @close="pickFrom = false"></m-pick>
    </div>`,
    setup(props) {
      const rows = ref([]), loading = ref(true), seg = ref('todo'), cur = ref(null), lines = ref([]), from = ref(null), pickFrom = ref(false), busy = ref(false), locations = ref([]), stock = ref({});
      let requestId = rid();
      const segs = computed(() => [['todo', '待处理 ' + rows.value.filter(r => r.stage === 'todo').length], ['doing', '备货中 ' + rows.value.filter(r => r.stage === 'doing').length], ['done', '已完成']]);
      const shown = computed(() => rows.value.filter(r => r.stage === seg.value));
      const pending = computed(() => cur.value && cur.value.status === 'pending');
      const tagCls = (r) => r.status === 'pending' ? (r.started_at ? '' : 'warn') : 'gray';
      const locName = (id) => (locations.value.find(l => l.id === id) || {}).name || '';
      const locOptions = computed(() => locations.value.map(l => ({ value: l.id, label: l.name, sub: l.kind === 'warehouse' ? '仓库' : '门店' })));
      const load = async () => {
        try { rows.value = (await api.get('/api/requisitions', { size: 200 })).items; } catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; }
      };
      watch(from, async (v) => { stock.value = {}; if (!v) return; try { stock.value = Object.fromEntries((await api.get('/api/stock', { location_id: v })).map(x => [x.stock_item_id, x.qty])); } catch (e) {} });
      const open = (r) => {
        cur.value = r; requestId = rid();
        lines.value = r.lines.map(l => ({ ...l, send: String(l.qty) }));
        if (r.status === 'pending' && !from.value) from.value = (locations.value.find(l => l.kind === 'warehouse') || {}).id || null;
      };
      const act = async (fn, okText) => {
        busy.value = true;
        try { await fn(); props.ctx.tip(okText); cur.value = null; await load(); } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      const start = () => act(() => api.post('/api/requisitions/' + cur.value.id + '/start'), '已开始备货');
      const reject = () => { const r = prompt('驳回原因：'); if (!r || !r.trim()) return; act(() => api.post('/api/requisitions/' + cur.value.id + '/reject', { reason: r.trim() }), '已驳回'); };
      const fulfill = () => {
        if (!from.value) return props.ctx.tip('请选择从哪调出');
        const bad = lines.value.find(l => !/^\d+(\.\d{1,3})?$/.test(String(l.send).trim())); if (bad) return props.ctx.tip(bad.name + ' 的实发数量请填数字（不发填 0）');
        if (!lines.value.some(l => +l.send > 0)) return props.ctx.tip('至少发一项');
        if (!confirm('从 ' + locName(from.value) + ' 调拨到 ' + cur.value.store_name + '，共 ' + lines.value.filter(l => +l.send > 0).length + ' 种。确定发货？')) return;
        act(() => api.post('/api/requisitions/' + cur.value.id + '/fulfill', { from_location_id: from.value, request_id: requestId, note: '',
          lines: lines.value.map(l => ({ stock_item_id: l.stock_item_id, qty: +l.send })) }), '已调拨发货');
      };
      onMounted(async () => { try { locations.value = await getLocations(); } catch (e) {} load(); });
      watch(() => props.active, (a, was) => { if (a && was === false) load(); });
      return { rows, loading, seg, segs, shown, cur, lines, from, pickFrom, busy, stock, pending, tagCls, locName, locOptions, open, start, reject, fulfill, short, ico };
    },
  };

  // ================= 批次效期 =================
  const MBatches = {
    components: stockCommon,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="批次效期" @back="$emit('back')"></m-head>
      <div class="mp-bar">
        <div class="mp-filter"><m-loc v-model="loc" :locations="locations" all="全部地点" @update:modelValue="load"></m-loc></div>
        <m-search v-model.trim="kw" placeholder="搜索名称或批号"></m-search>
        <div class="mp-tabs small"><button v-for="t in tabs" :key="t[0]" type="button" :class="{on: tab === t[0]}" @click="tab = t[0]">{{t[1]}}</button></div>
      </div>
      <main class="mp-list" style="margin-top:8px">
        <div v-if="loading && !rows.length" class="m-skel"><i v-for="k in 5" :key="k"></i></div>
        <div v-else-if="!shown.length" class="m-empty">{{tab === 'expired' ? '没有过期的批次' : (tab === 'soon' ? '没有临期的批次' : '没有批次')}}</div>
        <div v-for="b in shown.slice(0, limit)" :key="b.id" class="mp-row tall mp-batch">
          <span class="mp-rmain"><span class="mp-rt">{{b.name}}</span><small>批号 {{b.batch_no || '无'}} · {{b.location_name}} · 剩 {{b.qty}} {{b.unit}}</small>
            <small v-if="b.production_date">生产 {{b.production_date}}</small></span>
          <span class="mp-qty"><span class="mp-tag" :class="b.expired ? 'bad' : (soon(b) ? 'warn' : 'gray')">{{b.expiry_date ? (b.expired ? '已过期 ' + (-b.days_left) + ' 天' : '剩 ' + b.days_left + ' 天') : '无效期'}}</span><small>{{b.expiry_date || ''}}</small></span>
          <span v-if="b.expired" class="mp-batch-act"><button type="button" class="mp-b2 sm" @click="redate = {b, production_date: b.production_date || '', expiry_date: ''}">换新日期</button>
            <button type="button" class="mp-b2 sm dng" @click="writeOff(b)">从库存扣除</button></span>
        </div>
        <button v-if="shown.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, shown.length - limit)}} 个</button>
      </main>
      <div v-if="redate" class="m-mask" @click.self="redate = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>换新日期 · {{redate.b.name}}</b></div>
        <div class="mp-note" style="padding:0 4px">数量 {{redate.b.qty}} {{redate.b.unit}} 不变，只改生产日期和有效期。</div>
        <div class="mp-group">
          <label class="mp-row"><span class="mp-rl">生产日期</span><input v-model="redate.production_date" type="date" class="mp-rin"></label>
          <label class="mp-row"><span class="mp-rl">有效期至</span><input v-model="redate.expiry_date" type="date" class="mp-rin"></label></div>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="redate = null">取消</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="saveRedate">保存</button></div>
      </section></div>
    </div>`,
    setup(props) {
      const locations = ref([]), loc = ref(null), rows = ref([]), loading = ref(true), kw = ref(''), tab = ref('expired'), limit = ref(60), redate = ref(null), busy = ref(false), alertDays = ref(30);
      const soon = (b) => b.days_left != null && b.days_left >= 0 && b.days_left <= alertDays.value;
      const tabs = computed(() => [['expired', '已过期 ' + rows.value.filter(b => b.expired).length], ['soon', '临期 ' + rows.value.filter(soon).length], ['all', '全部 ' + rows.value.length]]);
      const shown = computed(() => { const k = kw.value.toLowerCase(); return rows.value.filter(b => (tab.value !== 'expired' || b.expired) && (tab.value !== 'soon' || soon(b))
        && (!k || (b.name + ' ' + (b.batch_no || '')).toLowerCase().includes(k))); });
      const load = async () => { loading.value = true; try { rows.value = await api.get('/api/stock-batches', { location_id: loc.value || undefined }); } catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; } };
      const snap = (b) => ({ expected_qty: b.qty, expected_expiry_date: b.expiry_date, expected_production_date: b.production_date || null });
      const writeOff = async (b) => {
        if (!confirm(b.name + ' 批号 ' + (b.batch_no || '无') + '（' + b.location_name + '）已过期的 ' + b.qty + ' ' + b.unit + ' 将报损出库，从库存扣除。确定吗？')) return;
        busy.value = true;
        try { const d = await api.post('/api/stock-batches/' + b.id + '/write-off', { ...snap(b), request_id: rid() }); props.ctx.tip('已扣除，报损单 ' + d.no); load(); }
        catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      const saveRedate = async () => {
        const r = redate.value;
        if (!r.expiry_date) return props.ctx.tip('请填新的有效期至');
        if (r.expiry_date < today()) return props.ctx.tip('新的有效期至不能早于今天');
        if (r.production_date && r.production_date > r.expiry_date) return props.ctx.tip('有效期至不能早于生产日期');
        busy.value = true;
        try { await api.post('/api/stock-batches/' + r.b.id + '/redate', { ...snap(r.b), production_date: r.production_date || null, expiry_date: r.expiry_date }); props.ctx.tip('已换新日期'); redate.value = null; load(); }
        catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(async () => {
        try { locations.value = await getLocations(); } catch (e) {}
        try { alertDays.value = (await api.get('/api/settings/rules')).expiry_alert_days ?? 30; } catch (e) {}
        await load(); if (!rows.value.some(b => b.expired)) tab.value = rows.value.some(soon) ? 'soon' : 'all';
      });
      return { locations, loc, rows, loading, kw, tab, tabs, limit, redate, busy, soon, shown, load, writeOff, saveRedate };
    },
  };

  Object.assign(M.pages, { inventory: MInventory, stockDoc: MStockDoc, stockIO: { ...MDocs, props: { ...MDocs.props, mode: { type: String, default: 'io' } } },
    docs: { ...MDocs, props: { ...MDocs.props, mode: { type: String, default: 'all' } } }, stockCount: MStockCount, requests: MRequests, batches: MBatches });
})();
