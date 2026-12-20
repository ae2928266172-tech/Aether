// 手机管理系统的功能页（原来要跳到电脑版后台的页面，在手机上单独做一版）。
// 每页自带顶栏（返回 + 标题 + 右侧动作）、整行列表、底部固定操作栏；表单用分组卡片、左标签右值。
// 这里先放商品资料：商品档案、编辑商品、线上商品、商品分类、库存品、供应商。
(function () {
  const { ref, reactive, computed, onMounted, onUnmounted, watch, nextTick } = Vue;
  const { api, yuan, icon } = Shouyin;
  const money = (v) => Shouyin.parseMoney(v);
  const pk = (o, keys) => Object.fromEntries(keys.map(k => [k, o[k]]));

  const I = {
    back: '<path d="m15 18-6-6 6-6"/>', chev: '<path d="m9 6 6 6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>', plus: '<path d="M12 5v14M5 12h14"/>',
    scan: '<path d="M3 7V3h4M17 3h4v4M21 17v4h-4M7 21H3v-4M7 12h10"/>', filter: '<path d="M4 6h16M7 12h10M10 18h4"/>',
    check: '<path d="m5 12 5 5 9-10"/>', pkg: '<path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>', camera: '<path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/>',
  };
  const ico = (k, cls) => `<svg class="mp-i${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true">${I[k] || ''}</svg>`;

  // 顶栏：左返回、中间标题、右侧一个动作（slot）
  const MHead = {
    props: { title: String },
    emits: ['back'],
    template: `<header class="mp-head"><button type="button" class="mp-hbtn" aria-label="返回" @click="$emit('back')" v-html="ico('back')"></button>
      <h1>{{title}}</h1><div class="mp-hright"><slot></slot></div></header>`,
    setup: () => ({ ico }),
  };

  // 搜索框 + 扫码（手机有相机且浏览器支持识别条码时才显示扫码按钮）
  const canCamera = !!(window.BarcodeDetector && navigator.mediaDevices);
  const MSearch = {
    props: { modelValue: String, placeholder: String, scan: Boolean },
    emits: ['update:modelValue', 'enter', 'code'],
    template: `<div class="mp-search">
      <label class="mp-sbox"><span v-html="ico('search')"></span><input type="search" :value="modelValue" :placeholder="placeholder"
        @input="$emit('update:modelValue', $event.target.value)" @keyup.enter="$emit('enter')"></label>
      <button v-if="scan && cam" type="button" class="mp-sbtn" aria-label="扫码" @click="open = true" v-html="ico('scan')"></button>
      <m-scanner v-if="open" @close="open = false" @code="c => { open = false; $emit('code', c); }"></m-scanner></div>`,
    setup: () => ({ ico, cam: canCamera, open: ref(false) }),
  };

  // 相机扫码（全屏），识别到条码后交回
  const MScanner = {
    emits: ['close', 'code'],
    template: `<div class="mp-scan"><video ref="v" autoplay muted playsinline></video><div class="mp-scan-box"></div>
      <p>{{msg}}</p><button type="button" class="mp-scan-x" @click="stop(); $emit('close')">取消</button></div>`,
    setup(_, { emit }) {
      const v = ref(null), msg = ref('对准商品条码'); let stream = null, on = true;
      const stop = () => { on = false; if (stream) stream.getTracks().forEach(t => t.stop()); stream = null; };
      onMounted(async () => {
        try {
          const det = new BarcodeDetector();
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } });
          if (!on) return stop();
          v.value.srcObject = stream; await v.value.play();
          while (on) {
            const codes = await det.detect(v.value);
            if (codes.length && on) { stop(); emit('code', codes[0].rawValue); return; }
            await new Promise(r => setTimeout(r, 200));
          }
        } catch (e) { msg.value = '相机不可用，请输入条码'; }
      });
      onUnmounted(stop);
      return { v, msg, stop };
    },
  };

  // 底部弹出的选择列表：单选或多选
  const MPick = {
    props: { title: String, options: Array, modelValue: [Array, Number, String, null], multi: Boolean, search: Boolean, clearable: String },
    emits: ['update:modelValue', 'close'],
    template: `<div class="m-mask" @click.self="$emit('close')"><section class="m-sheet mp-pick">
      <div class="m-grab"></div><div class="mp-pick-h"><b>{{title}}</b><button v-if="multi" type="button" class="mp-link" @click="done">完成</button></div>
      <label v-if="search" class="mp-sbox"><span v-html="ico('search')"></span><input type="search" v-model.trim="kw" placeholder="搜索"></label>
      <div class="mp-pick-list">
        <button v-if="clearable" type="button" class="mp-opt" :class="{on: !multi && (modelValue == null || modelValue === '')}" @click="pick(null)"><span>{{clearable}}</span><span class="mp-ok" v-html="ico('check')"></span></button>
        <button v-for="o in shown" :key="o.value" type="button" class="mp-opt" :class="{on: isOn(o.value)}" @click="pick(o.value)">
          <span><span class="mp-opt-n">{{o.label}}</span><small v-if="o.sub">{{o.sub}}</small></span><span class="mp-ok" v-html="ico('check')"></span></button>
        <div v-if="!shown.length" class="m-empty">没有可选的</div>
      </div></section></div>`,
    setup(props, { emit }) {
      const kw = ref(''), sel = ref(props.multi ? [...(props.modelValue || [])] : props.modelValue);
      const shown = computed(() => (props.options || []).filter(o => !kw.value || (o.label + (o.sub || '')).toLowerCase().includes(kw.value.toLowerCase())).slice(0, 200));
      const isOn = (v) => props.multi ? sel.value.includes(v) : sel.value === v;
      const pick = (v) => {
        if (!props.multi) { emit('update:modelValue', v); emit('close'); return; }
        const i = sel.value.indexOf(v); if (i >= 0) sel.value.splice(i, 1); else sel.value.push(v);
      };
      const done = () => { emit('update:modelValue', [...sel.value]); emit('close'); };
      return { kw, shown, isOn, pick, done, ico };
    },
  };

  const MSwitch = {
    props: { modelValue: Boolean, label: String, disabled: Boolean },
    emits: ['update:modelValue'],
    template: `<button type="button" class="m-switch" :class="{on: modelValue}" role="switch" :aria-checked="modelValue" :aria-label="label" :disabled="disabled" @click="$emit('update:modelValue', !modelValue)"></button>`,
  };

  const common = { MHead, MSearch, MScanner, MPick, MSwitch };
  const thumbStyle = (img) => img ? { backgroundImage: 'url(' + JSON.stringify(Shouyin.thumb(img, 160)) + ')' } : {};
  const priceText = (p) => { const ps = (p.skus || []).filter(s => s.active !== false).map(s => s.price); if (!ps.length) return '0.00'; const a = Math.min(...ps), b = Math.max(...ps); return a === b ? yuan(a) : yuan(a) + ' 起'; };
  const firstCode = (p) => { const s = (p.skus || []).find(x => x.barcode); return (s && s.barcode) || p.code || ''; };
  const specText = (p) => { const n = (p.skus || []).filter(s => s.active !== false).length; return n > 1 ? n + ' 个规格' : (((p.skus || [])[0] || {}).name === '默认' ? '标准' : ((p.skus || [])[0] || {}).name || '标准'); };

  // 商品 → 保存接口要的字段（不在手机上改的字段原样带回去）
  const PRODUCT_KEYS = ['name', 'code', 'mnemonic', 'category_ids', 'unit', 'image', 'description', 'is_device', 'reg_cert_image', 'reg_cert_no',
    'production_license_no', 'registrant', 'production_address', 'online_visible', 'active', 'sort', 'supplier_id', 'min_qty', 'max_qty', 'area_limited', 'area_ids'];
  const SKU_KEYS = ['id', 'name', 'barcode', 'price', 'cost', 'stock_item_id', 'deduct_qty', 'image', 'active', 'sort'];
  const productBody = (p, patch) => ({ ...pk(p, PRODUCT_KEYS), area_ids: p.area_ids || [], category_ids: p.category_ids || [],
    skus: (p.skus || []).map((s, i) => ({ ...pk(s, SKU_KEYS), sort: i })), ...(patch || {}) });

  // ================= 商品档案 =================
  const MProducts = {
    components: common,
    props: { ctx: Object, embedded: Boolean, active: Boolean },
    emits: ['back', 'open'],
    template: `<div class="mp-page" :class="{embedded}">
      <m-head v-if="!embedded" title="商品档案" @back="$emit('back')"><button type="button" class="mp-hbtn" aria-label="筛选" @click="sheet = true" v-html="ico('filter')"></button></m-head>
      <div class="mp-bar">
        <m-search v-model.trim="kw" placeholder="名称、条码、助记码" scan @enter="load" @code="c => { kw = c; load(); }"></m-search>
        <div class="mp-tabs" role="tablist">
          <button v-for="c in catTabs" :key="c.id" type="button" role="tab" :aria-selected="cat === c.id" :class="{on: cat === c.id}" @click="cat = c.id; load()">{{c.name}}</button>
        </div>
      </div>
      <div class="mp-meta"><span>共 {{rows.length}} 个商品<template v-if="inactive"> · 含停用</template></span>
        <span v-if="embedded" class="mp-meta-btns"><button type="button" class="mp-link" @click="sheet = true">筛选</button>
          <button v-if="ctx.can('catalog')" type="button" class="mp-link" @click="$emit('open', 'productEdit', {})">＋ 新建</button></span><span v-else>{{sortText}}</span></div>
      <main class="mp-list" :class="{pick: picking}">
        <div v-if="loading && !rows.length" class="m-skel" aria-label="加载中"><i v-for="k in 6" :key="k"></i></div>
        <div v-else-if="!rows.length" class="m-empty">{{kw ? '没有匹配的商品' : '还没有商品'}}</div>
        <button v-for="p in shown" :key="p.id" type="button" class="mp-prow" :class="{off: !p.active}" @click="tap(p)">
          <span v-if="picking" class="mp-ck" :class="{on: chosen.includes(p.id)}" v-html="ico('check')"></span>
          <span class="mp-thumb" :style="thumbStyle(p.image)"><span v-if="!p.image" v-html="ico('pkg')"></span></span>
          <span class="mp-pmain"><span class="mp-pname">{{p.name}}</span>
            <span class="mp-psub">{{[firstCode(p), specText(p)].filter(Boolean).join(' · ')}}</span>
            <span class="mp-pline"><b>¥{{priceText(p)}}</b><small>/{{p.unit}}</small>
              <span v-if="!p.active" class="mp-tag gray">已停用</span><span v-else-if="p.online_visible" class="mp-tag">线上</span></span></span>
          <span v-if="!picking" class="mp-chev" v-html="ico('chev')"></span>
        </button>
        <button v-if="rows.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, rows.length - limit)}} 个</button>
      </main>
      <div v-if="ctx.can('catalog') && !embedded" class="mp-foot">
        <template v-if="!picking"><button type="button" class="mp-b2" @click="picking = true; chosen = []">批量</button>
          <button type="button" class="mp-b1" @click="$emit('open', 'productEdit', {})">新建商品</button></template>
        <template v-else><span class="mp-count">已选 <b>{{chosen.length}}</b> 个</span>
          <button type="button" class="mp-b2" @click="picking = false">取消</button>
          <button type="button" class="mp-b2" :disabled="!chosen.length || busy" @click="catSheet = true">改分类</button>
          <button type="button" class="mp-b1" :disabled="!chosen.length || busy" @click="bulkActive">{{allOff ? '启用' : '停用'}}</button></template>
      </div>
      <div v-if="sheet" class="m-mask" @click.self="sheet = false"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>排序与筛选</b></div>
        <div class="mp-group">
          <button v-for="s in sorts" :key="s[0]" type="button" class="mp-opt" :class="{on: sort === s[0]}" @click="sort = s[0]; sheet = false"><span>{{s[1]}}</span><span class="mp-ok" v-html="ico('check')"></span></button>
        </div>
        <div class="mp-group"><div class="mp-row"><span class="mp-rl">显示已停用的商品</span><m-switch v-model="inactive" label="显示已停用" @update:modelValue="load"></m-switch></div></div>
      </section></div>
      <m-pick v-if="catSheet" title="把选中的商品放到分类" :options="catOptions" multi :model-value="[]" @update:modelValue="bulkCats" @close="catSheet = false"></m-pick>
    </div>`,
    setup(props, { emit }) {
      const kw = ref(''), cat = ref(0), rows = ref([]), cats = ref([]), loading = ref(true), limit = ref(60), sheet = ref(false), inactive = ref(false);
      const picking = ref(false), chosen = ref([]), busy = ref(false), catSheet = ref(false);
      const sorts = [['sort', '默认顺序'], ['new', '最近新增'], ['name', '按名称'], ['price', '售价从低到高']];
      const sort = ref('sort');
      const sortText = computed(() => sorts.find(s => s[0] === sort.value)[1]);
      const catTabs = computed(() => [{ id: 0, name: '全部' }, ...cats.value.filter(c => c.active && !c.parent_id)]);
      const catOptions = computed(() => cats.value.filter(c => c.active).map(c => ({ value: c.id, label: c.name, sub: c.parent_id ? '属于 ' + ((cats.value.find(x => x.id === c.parent_id) || {}).name || '') : '' })));
      const sorted = computed(() => {
        const a = [...rows.value], minP = (p) => Math.min(...(p.skus || []).map(s => s.price), 1e12);
        if (sort.value === 'new') a.sort((x, y) => y.id - x.id);
        else if (sort.value === 'name') a.sort((x, y) => x.name.localeCompare(y.name, 'zh'));
        else if (sort.value === 'price') a.sort((x, y) => minP(x) - minP(y));
        return a;
      });
      const shown = computed(() => sorted.value.slice(0, limit.value));
      const allOff = computed(() => chosen.value.length && chosen.value.every(id => !(rows.value.find(p => p.id === id) || {}).active));
      let seq = 0;
      const load = async () => {
        const n = ++seq; loading.value = true; limit.value = 60;
        try {
          const r = await api.get('/api/products', { keyword: kw.value || undefined, category_id: cat.value || undefined, include_inactive: inactive.value || undefined });
          if (n === seq) rows.value = r;
        } catch (e) { props.ctx.tip(e.message); } finally { if (n === seq) loading.value = false; }
      };
      const tap = (p) => {
        if (!picking.value) return emit('open', 'productEdit', { id: p.id });
        const i = chosen.value.indexOf(p.id); if (i >= 0) chosen.value.splice(i, 1); else chosen.value.push(p.id);
      };
      const bulk = async (patchOf, okText) => {
        busy.value = true; let ok = 0;
        try {
          for (const id of chosen.value) {
            const p = rows.value.find(x => x.id === id); if (!p) continue;
            await api.put('/api/products/' + id, productBody(p, patchOf(p))); ok++;
          }
          props.ctx.tip(okText + ' ' + ok + ' 个商品'); picking.value = false; chosen.value = []; load();
        } catch (e) { props.ctx.tip((ok ? '已处理 ' + ok + ' 个，' : '') + e.message); load(); } finally { busy.value = false; }
      };
      const bulkActive = () => { const next = allOff.value; if (!next && !confirm('停用后收银台和扫码点单都看不到这些商品，确定停用 ' + chosen.value.length + ' 个？')) return; bulk(() => ({ active: next }), next ? '已启用' : '已停用'); };
      const bulkCats = (ids) => { if (!ids.length) return; bulk(p => ({ category_ids: [...new Set([...(p.category_ids || []), ...ids])] }), '已加入分类'); };
      onMounted(async () => { load(); try { cats.value = await api.get('/api/categories'); } catch (e) {} });
      watch(() => props.active, (a, was) => { if (a && was === false) load(); });
      return { kw, cat, rows, shown, loading, limit, sheet, inactive, sorts, sort, sortText, catTabs, catOptions, picking, chosen, busy, catSheet, allOff,
        load, tap, bulkActive, bulkCats, ico, thumbStyle, priceText, firstCode, specText };
    },
  };

  // ================= 编辑商品 =================
  const blankSku = () => ({ id: null, name: '默认', barcode: '', price_y: '', cost_y: '', stock_item_id: null, deduct_qty: 1, image: '', active: true });
  const MProductEdit = {
    components: common,
    props: { ctx: Object, id: Number },
    emits: ['back', 'saved'],
    template: `<div class="mp-page">
      <m-head :title="id ? '编辑商品' : '新建商品'" @back="$emit('back')"><button type="button" class="mp-htext" :disabled="busy || !f" @click="save">保存</button></m-head>
      <main v-if="!f" class="mp-body"><div class="m-skel"><i v-for="k in 4" :key="k"></i></div></main>
      <main v-else class="mp-body has-foot">
        <section class="mp-group mp-imgs">
          <button type="button" class="mp-img" :style="thumbStyle(f.image)" @click="pickImg('main')"><span v-if="!f.image" v-html="ico('camera')"></span><small>{{f.image ? '换主图' : '主图'}}</small></button>
          <span class="mp-note">点图片可拍照或从相册选，5MB 以内</span>
          <input ref="file" type="file" accept="image/*" hidden @change="upload">
        </section>
        <div class="mp-gt">基本信息</div>
        <section class="mp-group">
          <label class="mp-row"><span class="mp-rl">名称</span><input v-model.trim="f.name" class="mp-rin" placeholder="必填"></label>
          <button type="button" class="mp-row" @click="pick = 'cat'"><span class="mp-rl">分类</span><span class="mp-rv" :class="{ph: !f.category_ids.length}">{{catNames || '未分类'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <label class="mp-row"><span class="mp-rl">单位</span><input v-model.trim="f.unit" class="mp-rin" placeholder="件、盒、片…"></label>
          <label class="mp-row"><span class="mp-rl">助记码</span><input v-model.trim="f.mnemonic" class="mp-rin" placeholder="留空按名称自动生成"></label>
          <label class="mp-row"><span class="mp-rl">货号</span><input v-model.trim="f.code" class="mp-rin" placeholder="选填"></label>
          <button type="button" class="mp-row" @click="pick = 'sup'"><span class="mp-rl">供应商</span><span class="mp-rv" :class="{ph: !f.supplier_id}">{{supName || '未选'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
        </section>
        <div class="mp-gt">规格与售价<button type="button" class="mp-link" @click="addSku">＋ 添加规格</button></div>
        <section class="mp-group">
          <button v-for="(s, i) in liveSkus" :key="i" type="button" class="mp-row tall" @click="editSku(s)">
            <span class="mp-rmain"><span class="mp-rt">{{skuLabel(s)}}</span><small>{{[s.barcode, s.stock_item_id ? '扣 ' + itemName(s.stock_item_id) + ' ×' + s.deduct_qty : '未绑定库存品'].filter(Boolean).join(' · ')}}</small></span>
            <b class="mp-num">{{s.price_y === '' ? '未填' : '¥' + s.price_y}}</b><span class="mp-chev" v-html="ico('chev')"></span></button>
        </section>
        <div class="mp-gt">扫码点单</div>
        <section class="mp-group">
          <div class="mp-row"><span class="mp-rl wide">在线上售卖</span><m-switch v-model="f.online_visible" label="在线上售卖"></m-switch></div>
          <template v-if="f.online_visible">
            <button type="button" class="mp-row" @click="pick = 'area'"><span class="mp-rl">可点区域</span><span class="mp-rv">{{areaText}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
            <label class="mp-row"><span class="mp-rl">每单起订</span><input v-model="f.min_qty" class="mp-rin" inputmode="numeric" placeholder="不限"></label>
            <label class="mp-row"><span class="mp-rl">每单限购</span><input v-model="f.max_qty" class="mp-rin" inputmode="numeric" placeholder="不限"></label>
          </template>
        </section>
        <div class="mp-gt">医疗器械</div>
        <section class="mp-group">
          <div class="mp-row"><span class="mp-rl wide">这是医疗器械</span><m-switch v-model="f.is_device" label="医疗器械"></m-switch></div>
          <template v-if="f.is_device">
            <label class="mp-row"><span class="mp-rl">注册证号</span><input v-model.trim="f.reg_cert_no" class="mp-rin" placeholder="注册证号 / 备案号"></label>
            <label class="mp-row"><span class="mp-rl">注册人</span><input v-model.trim="f.registrant" class="mp-rin" placeholder="注册人 / 备案人"></label>
            <label class="mp-row"><span class="mp-rl">生产许可证</span><input v-model.trim="f.production_license_no" class="mp-rin" placeholder="选填"></label>
            <label class="mp-row"><span class="mp-rl">生产地址</span><input v-model.trim="f.production_address" class="mp-rin" placeholder="选填"></label>
            <button type="button" class="mp-row" @click="pickImg('cert')"><span class="mp-rl">注册证图片</span><span class="mp-rv" :class="{ph: !f.reg_cert_image}">{{f.reg_cert_image ? '已上传，点此更换' : '点此上传'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          </template>
        </section>
        <div class="mp-gt">商品说明</div>
        <section class="mp-group"><textarea v-model="f.description" class="mp-area" rows="3" placeholder="选填，扫码点单商品详情里显示"></textarea></section>
      </main>
      <div v-if="f" class="mp-foot">
        <button v-if="id" type="button" class="mp-b2" :class="{dng: f.active}" :disabled="busy" @click="toggleActive">{{f.active ? '停用' : '启用'}}</button>
        <button type="button" class="mp-b1" :disabled="busy" @click="save">{{busy ? '正在保存…' : '保存'}}</button>
      </div>

      <div v-if="sku" class="m-mask" @click.self="sku = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{sku.isNew ? '添加规格' : '编辑规格'}}</b></div>
        <div class="mp-group">
          <label class="mp-row"><span class="mp-rl">规格名</span><input v-model.trim="sku.name" class="mp-rin" placeholder="如 S 码；只有一种填“默认”"></label>
          <label class="mp-row"><span class="mp-rl">售价（元）</span><input v-model.trim="sku.price_y" class="mp-rin mp-num" inputmode="decimal" placeholder="必填"></label>
          <label class="mp-row"><span class="mp-rl">成本（元）</span><input v-model.trim="sku.cost_y" class="mp-rin mp-num" inputmode="decimal" placeholder="选填"></label>
          <div class="mp-row"><span class="mp-rl">条码</span><input v-model.trim="sku.barcode" class="mp-rin mp-num" placeholder="选填">
            <button v-if="cam" type="button" class="mp-ibtn" aria-label="扫码填条码" @click="scanSku = true" v-html="ico('scan')"></button></div>
          <button type="button" class="mp-row" @click="pick = 'item'"><span class="mp-rl">扣库存品</span><span class="mp-rv" :class="{ph: !sku.stock_item_id}">{{sku.stock_item_id ? itemName(sku.stock_item_id) : '不扣库存'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
          <label v-if="sku.stock_item_id" class="mp-row"><span class="mp-rl">每卖 1 扣</span><input v-model="sku.deduct_qty" class="mp-rin mp-num" inputmode="decimal"><span class="mp-unit">{{itemUnit(sku.stock_item_id)}}</span></label>
        </div>
        <div class="mp-sheet-btns">
          <button v-if="!sku.isNew && liveSkus.length > 1" type="button" class="mp-b2 dng" @click="removeSku">删除规格</button>
          <button type="button" class="mp-b1" @click="applySku">确定</button></div>
        <m-scanner v-if="scanSku" @close="scanSku = false" @code="c => { scanSku = false; sku.barcode = c; }"></m-scanner>
      </section></div>
      <m-pick v-if="pick === 'cat'" title="选择分类（可多选）" :options="catOptions" multi v-model="f.category_ids" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'sup'" title="选择供应商" :options="supOptions" clearable="不选" v-model="f.supplier_id" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'item'" title="这个规格卖出后扣哪个库存品" :options="itemOptions" search clearable="不扣库存" v-model="sku.stock_item_id" @close="pick = ''"></m-pick>
      <m-pick v-if="pick === 'area'" title="可点区域（不选 = 全部区域）" :options="areaOptions" multi v-model="f.area_ids" @close="pick = ''"></m-pick>
    </div>`,
    setup(props, { emit }) {
      const f = ref(null), busy = ref(false), sku = ref(null), pick = ref(''), file = ref(null), scanSku = ref(false);
      const cats = ref([]), sups = ref([]), items = ref([]), areas = ref([]);
      let imgFor = 'main';
      const liveSkus = computed(() => f.value ? f.value.skus.filter(s => s.active !== false) : []);
      const catOptions = computed(() => cats.value.filter(c => c.active || (f.value && f.value.category_ids.includes(c.id))).map(c => ({ value: c.id, label: c.name })));
      const catNames = computed(() => f.value ? f.value.category_ids.map(id => (cats.value.find(c => c.id === id) || {}).name).filter(Boolean).join('、') : '');
      const supOptions = computed(() => sups.value.filter(s => s.active).map(s => ({ value: s.id, label: s.name })));
      const supName = computed(() => f.value && f.value.supplier_id ? (sups.value.find(s => s.id === f.value.supplier_id) || {}).name : '');
      const itemOptions = computed(() => items.value.filter(i => i.active).map(i => ({ value: i.id, label: i.name, sub: [i.code, i.unit].filter(Boolean).join(' · ') })));
      const itemName = (id) => (items.value.find(i => i.id === id) || {}).name || '库存品';
      const itemUnit = (id) => (items.value.find(i => i.id === id) || {}).unit || '';
      const areaOptions = computed(() => areas.value.filter(a => a.active).map(a => ({ value: a.id, label: a.name, sub: a.store_name })));
      const areaText = computed(() => { const a = f.value.area_ids || []; return a.length ? a.map(id => (areas.value.find(x => x.id === id) || {}).name).filter(Boolean).join('、') : '全部区域'; });
      const skuLabel = (s) => s.name === '默认' ? '统一规格' : s.name;
      const toForm = (p) => ({ ...productBody(p), category_ids: [...(p.category_ids || [])], area_ids: [...(p.area_ids || [])],
        min_qty: p.min_qty == null ? '' : p.min_qty, max_qty: p.max_qty == null ? '' : p.max_qty,
        skus: (p.skus || []).map(s => ({ ...pk(s, SKU_KEYS), price_y: yuan(s.price), cost_y: s.cost == null ? '' : yuan(s.cost) })) });
      const blank = () => ({ name: '', code: '', mnemonic: '', category_ids: [], unit: '件', image: '', description: '', is_device: false, reg_cert_image: '', reg_cert_no: '',
        production_license_no: '', registrant: '', production_address: '', online_visible: true, active: true, sort: 0, supplier_id: null, min_qty: '', max_qty: '',
        area_limited: false, area_ids: [], skus: [blankSku()] });
      onMounted(async () => {
        try {
          const [c, s, i, a, p] = await Promise.all([api.get('/api/categories'), api.get('/api/suppliers'), api.get('/api/stock-items'), api.get('/api/areas'),
            props.id ? api.get('/api/products/' + props.id) : null]);
          cats.value = c; sups.value = s; items.value = i; areas.value = a;
          f.value = p ? toForm(p) : blank();
        } catch (e) { props.ctx.tip(e.message); }
      });
      const editSku = (s) => { sku.value = { ...s, ref: s, isNew: false }; };
      const addSku = () => {
        const one = liveSkus.value.length === 1 && liveSkus.value[0].name === '默认';
        sku.value = { ...blankSku(), name: '', stock_item_id: null, isNew: true };
        if (one) props.ctx.tip('添加后请把原来的“统一规格”也改个名字');
      };
      const applySku = () => {
        const s = sku.value;
        if (money(s.price_y) === null) return props.ctx.tip('售价请填数字，如 12 或 12.5');
        if (s.cost_y !== '' && money(s.cost_y) === null) return props.ctx.tip('成本请填数字，或留空');
        if (s.stock_item_id && !(+s.deduct_qty > 0)) return props.ctx.tip('扣减量要大于 0');
        const name = (s.name || '').trim() || '默认';
        if (liveSkus.value.some(x => x !== s.ref && x.name === name)) return props.ctx.tip('已有同名规格');
        const data = { ...s, name, price_y: yuan(money(s.price_y)), cost_y: s.cost_y === '' ? '' : yuan(money(s.cost_y)) }; delete data.ref; delete data.isNew;
        if (s.isNew) f.value.skus.push(data); else Object.assign(s.ref, data);
        sku.value = null;
      };
      const removeSku = () => {
        if (!confirm('删除规格“' + skuLabel(sku.value.ref) + '”？历史订单不受影响。')) return;
        if (sku.value.ref.id) sku.value.ref.active = false; else f.value.skus.splice(f.value.skus.indexOf(sku.value.ref), 1);
        sku.value = null;
      };
      const pickImg = (k) => { imgFor = k; file.value.value = ''; file.value.click(); };
      const upload = async (e) => {
        const fl = e.target.files[0]; if (!fl) return;
        try { const r = await api.upload(fl); if (imgFor === 'cert') f.value.reg_cert_image = r.url; else f.value.image = r.url; props.ctx.tip('图片已上传，保存后生效'); }
        catch (err) { props.ctx.tip(err.message); }
      };
      const intOrNull = (v) => (v === '' || v == null ? null : +v);
      const save = async () => {
        const v = f.value;
        if (!v.name) return props.ctx.tip('请填写商品名称');
        if (!liveSkus.value.length) return props.ctx.tip('至少要有一个规格');
        for (const s of liveSkus.value) if (money(s.price_y) === null) return props.ctx.tip('请给“' + skuLabel(s) + '”填售价');
        for (const k of ['min_qty', 'max_qty']) if (v[k] !== '' && v[k] != null && !(Number.isInteger(+v[k]) && +v[k] >= 1)) return props.ctx.tip('起订、限购请填正整数，或留空');
        const body = { ...pk(v, PRODUCT_KEYS), min_qty: intOrNull(v.min_qty), max_qty: intOrNull(v.max_qty),
          area_limited: v.area_ids.length > 0, area_ids: v.area_ids,
          skus: v.skus.map((s, i) => ({ ...pk(s, SKU_KEYS), price: money(s.price_y) ?? 0, cost: s.cost_y === '' ? null : money(s.cost_y), deduct_qty: +s.deduct_qty || 1, sort: i })) };
        busy.value = true;
        try {
          const r = props.id ? await api.put('/api/products/' + props.id, body) : await api.post('/api/products', body);
          props.ctx.tip(props.id ? '已保存' : '已新建'); emit('saved', r); emit('back');
        } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      const toggleActive = () => {
        if (f.value.active && !confirm('停用后收银台和扫码点单都看不到这个商品，确定停用？')) return;
        f.value.active = !f.value.active; save();
      };
      return { f, busy, sku, pick, file, scanSku, cam: canCamera, liveSkus, catOptions, catNames, supOptions, supName, itemOptions, itemName, itemUnit,
        areaOptions, areaText, skuLabel, editSku, addSku, applySku, removeSku, pickImg, upload, save, toggleActive, ico, thumbStyle };
    },
  };

  // ================= 线上商品：扫码点单上不上架单独管理 =================
  const MOnline = {
    components: common,
    props: { ctx: Object },
    emits: ['back', 'open'],
    template: `<div class="mp-page">
      <m-head title="线上商品" @back="$emit('back')"></m-head>
      <div class="mp-bar plain">
        <div v-for="s in stores" :key="s.id" class="mp-card mp-row">
          <span class="mp-rmain"><span class="mp-rt">{{s.name}} · 扫码点单</span><small>{{s.accept_online_orders !== false ? '接单中' : '已暂停，病人扫码不能下单'}}</small></span>
          <m-switch :model-value="s.accept_online_orders !== false" :label="s.name + ' 接收扫码订单'" @update:modelValue="toggleStore(s)"></m-switch></div>
        <div class="m-seg"><button type="button" :class="{on: seg === 'on'}" @click="seg = 'on'; chosen = []">已上线 {{onRows.length}}</button>
          <button type="button" :class="{on: seg === 'off'}" @click="seg = 'off'; chosen = []">未上线 {{offRows.length}}</button></div>
        <m-search v-model.trim="kw" :placeholder="seg === 'on' ? '搜索已上线的商品' : '搜索未上线的商品'"></m-search>
      </div>
      <div class="mp-meta"><span>{{list.length}} 个</span><button v-if="list.length" type="button" class="mp-link" @click="toggleAll">{{allChosen ? '取消全选' : '全选'}}</button></div>
      <main class="mp-list card pick">
        <div v-if="loading" class="m-skel"><i v-for="k in 6" :key="k"></i></div>
        <div v-else-if="!list.length" class="m-empty">{{kw ? '没有匹配的商品' : (seg === 'on' ? '还没有上线的商品' : '商品都已上线')}}</div>
        <button v-for="p in list.slice(0, limit)" :key="p.id" type="button" class="mp-prow sm" @click="tog(p.id)">
          <span class="mp-ck" :class="{on: chosen.includes(p.id)}" v-html="ico('check')"></span>
          <span class="mp-thumb sm" :style="thumbStyle(p.image)"><span v-if="!p.image" v-html="ico('pkg')"></span></span>
          <span class="mp-pmain"><span class="mp-pname">{{p.name}}</span><span class="mp-psub"><b>¥{{priceText(p)}}</b> · {{ruleText(p)}}</span></span></button>
        <button v-if="list.length > limit" type="button" class="mp-more" @click="limit += 60">再显示 {{Math.min(60, list.length - limit)}} 个</button>
      </main>
      <div class="mp-foot"><span class="mp-count">已选 <b>{{chosen.length}}</b> 个</span>
        <button type="button" class="mp-b2" :disabled="!chosen.length || busy" @click="areaSheet = true">可点区域</button>
        <button type="button" class="mp-b1" :class="{dark: seg === 'on'}" :disabled="!chosen.length || busy" @click="flip">{{seg === 'on' ? '下线' : '上线'}}</button></div>
      <m-pick v-if="areaSheet" title="选中商品可在哪些区域点（不选 = 全部区域）" :options="areaOptions" multi :model-value="[]" @update:modelValue="setAreas" @close="areaSheet = false"></m-pick>
    </div>`,
    setup(props) {
      const rows = ref([]), stores = ref([]), areas = ref([]), seg = ref('on'), kw = ref(''), chosen = ref([]), busy = ref(false), loading = ref(true), limit = ref(60), areaSheet = ref(false);
      const onRows = computed(() => rows.value.filter(p => p.online_visible));
      const offRows = computed(() => rows.value.filter(p => !p.online_visible));
      const list = computed(() => { const k = kw.value.toLowerCase(); return (seg.value === 'on' ? onRows.value : offRows.value).filter(p => !k || p.name.toLowerCase().includes(k) || (p.mnemonic || '').includes(k) || (p.skus || []).some(s => s.barcode === kw.value)); });
      const allChosen = computed(() => list.value.length && list.value.every(p => chosen.value.includes(p.id)));
      const areaOptions = computed(() => areas.value.filter(a => a.active).map(a => ({ value: a.id, label: a.name, sub: a.store_name })));
      const ruleText = (p) => {
        const a = p.area_limited ? (p.area_ids || []).map(id => (areas.value.find(x => x.id === id) || {}).name).filter(Boolean).join('、') || '指定区域' : '全部区域';
        return [a, p.min_qty ? '起订 ' + p.min_qty : '', p.max_qty ? '限购 ' + p.max_qty : ''].filter(Boolean).join(' · ');
      };
      const tog = (id) => { const i = chosen.value.indexOf(id); if (i >= 0) chosen.value.splice(i, 1); else chosen.value.push(id); };
      const toggleAll = () => { chosen.value = allChosen.value ? [] : list.value.map(p => p.id); };
      const load = async () => {
        try { const [p, s, a] = await Promise.all([api.get('/api/products'), api.get('/api/stores'), api.get('/api/areas')]); rows.value = p; stores.value = s; areas.value = a; }
        catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; }
      };
      const bulk = async (patch, okText) => {
        busy.value = true; let ok = 0;
        try {
          for (const id of [...chosen.value]) {
            const p = rows.value.find(x => x.id === id); if (!p) continue;
            const r = await api.put('/api/products/' + id, productBody(p, patch));
            Object.assign(p, r); ok++;
          }
          props.ctx.tip(okText + ' ' + ok + ' 个商品'); chosen.value = [];
        } catch (e) { props.ctx.tip((ok ? '已处理 ' + ok + ' 个，' : '') + e.message); } finally { busy.value = false; }
      };
      const flip = () => bulk({ online_visible: seg.value !== 'on' }, seg.value === 'on' ? '已下线' : '已上线');
      const setAreas = (ids) => bulk({ area_limited: ids.length > 0, area_ids: ids }, '已设置可点区域');
      const toggleStore = async (s) => {
        const next = s.accept_online_orders === false;
        if (!next && !confirm('暂停后病人扫码不能下单，确定暂停 ' + s.name + ' 的扫码点单？')) return;
        try { await api.put('/api/stores/' + s.id, { ...s, accept_online_orders: next }); s.accept_online_orders = next; props.ctx.tip(next ? '已恢复接单' : '已暂停接单'); }
        catch (e) { props.ctx.tip(e.message); }
      };
      onMounted(load);
      return { rows, stores, seg, kw, chosen, busy, loading, limit, areaSheet, onRows, offRows, list, allChosen, areaOptions, ruleText, tog, toggleAll, flip, setAreas, toggleStore, ico, thumbStyle, priceText };
    },
  };

  // ================= 简单资料页：分类 / 库存品 / 供应商（列表 + 底部弹出编辑） =================
  const simplePage = (cfg) => ({
    components: common,
    props: { ctx: Object },
    emits: ['back'],
    template: `<div class="mp-page">
      <m-head title="${cfg.title}" @back="$emit('back')"><button type="button" class="mp-htext" @click="edit(null)">新增</button></m-head>
      <div class="mp-bar plain"><m-search v-model.trim="kw" placeholder="${cfg.search}"></m-search>
        <div class="mp-chips"><button type="button" :class="{on: !showOff}" @click="showOff = false">启用 {{rows.filter(r => r.active).length}}</button>
          <button type="button" :class="{on: showOff}" @click="showOff = true">已停用 {{rows.filter(r => !r.active).length}}</button></div></div>
      <main class="mp-list card">
        <div v-if="loading" class="m-skel"><i v-for="k in 5" :key="k"></i></div>
        <div v-else-if="!list.length" class="m-empty">{{kw ? '没有匹配的' : (showOff ? '没有停用的' : '还没有，点右上角新增')}}</div>
        <button v-for="r in list.slice(0, limit)" :key="r.id" type="button" class="mp-row tall" @click="edit(r)">
          <span class="mp-rmain"><span class="mp-rt">${cfg.rowTitle}</span><small v-if="sub(r)">{{sub(r)}}</small></span>
          <span v-if="side(r)" class="mp-rside">{{side(r)}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
        <button v-if="list.length > limit" type="button" class="mp-more" @click="limit += 80">再显示 {{Math.min(80, list.length - limit)}} 个</button>
      </main>
      <div v-if="f" class="m-mask" @click.self="f = null"><section class="m-sheet">
        <div class="m-grab"></div><div class="mp-pick-h"><b>{{f.id ? '编辑' : '新增'}}${cfg.noun}</b></div>
        <div class="mp-group">${cfg.form}
          <div class="mp-row"><span class="mp-rl wide">启用</span><m-switch v-model="f.active" label="启用"></m-switch></div></div>
        <div class="mp-sheet-btns"><button type="button" class="mp-b2" @click="f = null">取消</button>
          <button type="button" class="mp-b1" :disabled="busy" @click="save">{{busy ? '正在保存…' : '保存'}}</button></div>
      </section></div>
      ${cfg.picks || ''}
    </div>`,
    setup(props) {
      const rows = ref([]), kw = ref(''), showOff = ref(false), loading = ref(true), f = ref(null), busy = ref(false), limit = ref(80), pick = ref('');
      const extra = reactive({});
      const list = computed(() => { const k = kw.value.toLowerCase(); return rows.value.filter(r => !!r.active !== showOff.value && (!k || cfg.match(r, k, extra))); });
      const load = async () => {
        try { rows.value = await api.get(cfg.url); if (cfg.loadExtra) await cfg.loadExtra(extra, api); } catch (e) { props.ctx.tip(e.message); } finally { loading.value = false; }
      };
      const edit = (r) => { f.value = r ? cfg.toForm(r) : cfg.blank(); };
      const save = async () => {
        const err = cfg.check(f.value, rows.value); if (err) return props.ctx.tip(err);
        busy.value = true;
        try {
          const body = cfg.toBody(f.value);
          if (f.value.id) await api.put(cfg.url + '/' + f.value.id, body); else await api.post(cfg.url, body);
          props.ctx.tip('已保存'); f.value = null; load();
        } catch (e) { props.ctx.tip(e.message); } finally { busy.value = false; }
      };
      onMounted(load);
      return { rows, kw, showOff, loading, f, busy, limit, pick, extra, list, edit, save, ico, sub: (r) => cfg.sub(r, extra), side: (r) => cfg.side ? cfg.side(r, extra) : '',
        ...(cfg.helpers ? cfg.helpers(extra) : {}) };
    },
  });

  const MCategories = simplePage({
    title: '商品分类', noun: '分类', search: '搜索分类', url: '/api/categories', rowTitle: '{{r.name}}',
    match: (r, k) => r.name.toLowerCase().includes(k),
    sub: (r, x) => r.parent_id ? '属于 ' + ((x.cats || []).find(c => c.id === r.parent_id) || {}).name : '',
    side: (r) => r.sort ? '排序 ' + r.sort : '',
    loadExtra: async (x, a) => { x.cats = await a.get('/api/categories'); },
    form: `<label class="mp-row"><span class="mp-rl">名称</span><input v-model.trim="f.name" class="mp-rin" placeholder="必填"></label>
      <button type="button" class="mp-row" @click="pick = 'parent'"><span class="mp-rl">上级分类</span><span class="mp-rv" :class="{ph: !f.parent_id}">{{f.parent_id ? catName(f.parent_id) : '无（一级分类）'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>
      <label class="mp-row"><span class="mp-rl">排序</span><input v-model="f.sort" class="mp-rin mp-num" inputmode="numeric" placeholder="数字小的排前面"></label>`,
    picks: `<m-pick v-if="pick === 'parent' && f" title="上级分类" :options="parentOptions(f)" clearable="无（一级分类）" v-model="f.parent_id" @close="pick = ''"></m-pick>`,
    helpers: (x) => ({
      catName: (id) => ((x.cats || []).find(c => c.id === id) || {}).name || '',
      parentOptions: (f) => (x.cats || []).filter(c => !c.parent_id && c.id !== f.id && c.active).map(c => ({ value: c.id, label: c.name })),
    }),
    blank: () => ({ id: null, name: '', parent_id: null, sort: 0, active: true }),
    toForm: (r) => ({ ...r }),
    check: (f) => !f.name ? '请填写分类名称' : (!Number.isInteger(+f.sort) ? '排序请填整数' : ''),
    toBody: (f) => ({ name: f.name, parent_id: f.parent_id || null, sort: +f.sort || 0, active: f.active }),
  });

  const MSuppliers = simplePage({
    title: '供应商', noun: '供应商', search: '搜索供应商、联系人、电话', url: '/api/suppliers', rowTitle: '{{r.name}}',
    match: (r, k) => (r.name + r.contact + r.phone).toLowerCase().includes(k),
    sub: (r) => [r.contact, r.phone].filter(Boolean).join(' · '),
    form: `<label class="mp-row"><span class="mp-rl">名称</span><input v-model.trim="f.name" class="mp-rin" placeholder="必填"></label>
      <label class="mp-row"><span class="mp-rl">联系人</span><input v-model.trim="f.contact" class="mp-rin" placeholder="选填"></label>
      <div class="mp-row"><span class="mp-rl">电话</span><input v-model.trim="f.phone" class="mp-rin mp-num" inputmode="tel" placeholder="选填">
        <a v-if="f.id && f.phone" class="mp-ibtn mp-call" :href="'tel:' + f.phone">拨号</a></div>
      <label class="mp-row"><span class="mp-rl">备注</span><input v-model.trim="f.remark" class="mp-rin" placeholder="选填"></label>`,
    blank: () => ({ id: null, name: '', contact: '', phone: '', remark: '', active: true }),
    toForm: (r) => ({ ...r }),
    check: (f, rows) => !f.name ? '请填写供应商名称' : (rows.some(r => r.name === f.name && r.id !== f.id) ? '已有同名供应商' : ''),
    toBody: (f) => pk(f, ['name', 'contact', 'phone', 'remark', 'active']),
  });

  const MStockItems = simplePage({
    title: '库存品', noun: '库存品', search: '搜索名称或编码', url: '/api/stock-items', rowTitle: '{{r.name}}',
    match: (r, k) => (r.name + (r.code || '')).toLowerCase().includes(k),
    sub: (r, x) => [r.code, (x.sups || []).find(s => s.id === r.supplier_id)?.name, r.alert_qty != null ? '预警 ' + r.alert_qty + ' ' + r.unit : ''].filter(Boolean).join(' · '),
    side: (r) => r.cost != null ? '¥' + yuan(r.cost) + '/' + r.unit : r.unit,
    loadExtra: async (x, a) => { try { x.sups = await a.get('/api/suppliers'); } catch (e) { x.sups = []; } },
    form: `<label class="mp-row"><span class="mp-rl">名称</span><input v-model.trim="f.name" class="mp-rin" placeholder="必填"></label>
      <label class="mp-row"><span class="mp-rl">编码</span><input v-model.trim="f.code" class="mp-rin" placeholder="选填"></label>
      <label class="mp-row"><span class="mp-rl">单位</span><input v-model.trim="f.unit" class="mp-rin" placeholder="片、盒、个…"></label>
      <label class="mp-row"><span class="mp-rl">成本（元）</span><input v-model.trim="f.cost_y" class="mp-rin mp-num" inputmode="decimal"></label>
      <label class="mp-row"><span class="mp-rl">预警量</span><input v-model.trim="f.alert_qty" class="mp-rin mp-num" inputmode="decimal" placeholder="低于这个数提醒，留空不提醒"></label>
      <button type="button" class="mp-row" @click="pick = 'sup'"><span class="mp-rl">供应商</span><span class="mp-rv" :class="{ph: !f.supplier_id}">{{supName(f.supplier_id) || '未选'}}</span><span class="mp-chev" v-html="ico('chev')"></span></button>`,
    picks: `<m-pick v-if="pick === 'sup' && f" title="供应商" :options="supOptions()" clearable="不选" v-model="f.supplier_id" @close="pick = ''"></m-pick>`,
    helpers: (x) => ({
      supName: (id) => ((x.sups || []).find(s => s.id === id) || {}).name || '',
      supOptions: () => (x.sups || []).filter(s => s.active).map(s => ({ value: s.id, label: s.name })),
    }),
    blank: () => ({ id: null, name: '', code: '', unit: '个', cost_y: '0', alert_qty: '', supplier_id: null, active: true }),
    toForm: (r) => ({ ...r, cost_y: yuan(r.cost), alert_qty: r.alert_qty == null ? '' : String(r.alert_qty) }),
    check: (f, rows) => !f.name ? '请填写名称' : (rows.some(r => r.name === f.name && r.id !== f.id) ? '已有同名库存品'
      : (money(f.cost_y) === null ? '成本请填数字，如 1.2' : (f.alert_qty !== '' && !(+f.alert_qty >= 0) ? '预警量请填数字，或留空' : ''))),
    toBody: (f) => ({ ...pk(f, ['name', 'code', 'unit', 'supplier_id', 'active']), unit: f.unit || '个', cost: money(f.cost_y), alert_qty: f.alert_qty === '' ? null : +f.alert_qty }),
  });

  window.MPages = {
    common,
    pages: { products: MProducts, productEdit: MProductEdit, online: MOnline, categories: MCategories, suppliers: MSuppliers, stockItems: MStockItems },
    titles: { products: '商品档案', productEdit: '编辑商品', online: '线上商品', categories: '商品分类', suppliers: '供应商', stockItems: '库存品' },
    productBody,
  };
})();
