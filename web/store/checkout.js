// ---------------- 收银 ----------------
const Pos = {
  props: ['user', 'storeId', 'settings', 'agent', 'sync'],
  components: { PayDialog, PosKeyboard, PickDialog, HandlerDialog },
  template: `
  <div class="ws-body pos">
    <div class="pos-main">
      <section class="pos-left" aria-label="商品">
        <div class="scan-bar">
          <button v-if="offline" type="button" class="kb-btn on" @click="recordCash" :disabled="!!recovery || !cart.length">离线现金</button>
          <button v-if="cashQueue.length || cashError" type="button" class="kb-btn on" @click="cashOpen=true">待补传 {{cashQueue.length}}</button>
          <button v-if="!offline" type="button" class="kb-btn" @click="showRecent" :disabled="!!recovery">找回交易</button>
          <div class="scan" data-no-osk>
            <el-input ref="scan" v-model="scanText" size="large" placeholder="扫条码，或输入名称 / 拼音首字母（如 ydfd 找引流管腹带）" clearable>
              <template #prefix><span class="ico" v-html="icon('scan')"></span></template>
              <template v-if="scanText.trim()" #suffix><span class="scan-cnt">找到 {{shown.length}} 件</span></template>
            </el-input>
          </div>
          <button v-if="settings.osk !== 'off'" type="button" class="kb-btn" :class="{on: kbOpen}" :aria-expanded="kbOpen" @click="kbOpen = !kbOpen">
            <span class="ico" v-html="icon('keyboard')"></span>{{kbOpen ? '收起键盘' : '拼音找货'}}
          </button>
        </div>
        <div class="cats" role="tablist" aria-label="分类">
          <button type="button" class="rc" :class="{on: !cat}" @click="cat=null">全部</button>
          <button v-for="c in topCats" :key="c.id" type="button" class="rc" :class="{on: cat===c.id}" @click="cat=c.id">{{c.name}}</button>
        </div>
        <div class="grid">
          <el-empty v-if="scanText.trim() && !shown.length" :image-size="72" :description="'没有找到“' + scanText.trim() + '”'" style="grid-column:1/-1" />
          <div v-for="p in visible" :key="p.id" class="card" :class="{in: inCart(p)}" @click="tap(p)">
            <span v-if="inCart(p)" class="cnt">{{inCart(p)}}</span>
            <div class="img"><img v-if="p.image" :src="thumb(p.image, 200)" loading="lazy" decoding="async" alt="" draggable="false"><template v-else><svg class="ph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg></template></div>
            <div class="n">{{p.name}}</div>
            <div class="sub">{{p.skus.length > 1 ? p.skus.length + ' 个规格' : (p.skus[0].name !== '默认' ? p.skus[0].name : p.unit)}}</div>
            <div class="p">¥{{priceText(p)}}</div>
          </div>
          <div v-if="visible.length < shown.length" ref="more" class="more">加载更多……</div>
        </div>
        <div v-if="kbOpen && settings.osk !== 'off'" class="dock">
          <pos-keyboard @press="kbPress" />
        </div>
      </section>
      <section class="pos-right" aria-label="当前订单">
        <div class="cart-head">
          <div class="ch-l"><b>当前订单</b><span v-if="cart.length" class="muted">{{cart.length}} 种 · {{count}} 件</span></div>
          <span class="cart-tag">门店收银</span>
        </div>
        <div class="cart">
          <el-empty v-if="!cart.length" :image-size="80" description="点商品或扫码加入" />
          <div v-for="(l,i) in cart" :key="l.sku_id" class="line" :class="{sel: i===sel}" @click="sel=i">
            <div class="info"><div class="ln">{{l.name}}</div><div class="muted">{{l.sku !== '默认' ? l.sku + ' · ' : ''}}¥{{yuan(l.price)}}</div></div>
            <div class="qty"><button type="button" tabindex="-1" aria-label="减少" @click.stop="dec(i)">−</button><input :ref="el => qtyEls[i] = el" v-model.number="l.qty" inputmode="numeric" @change="fix(i)" @focus="noteQty(l, i)" /><button type="button" tabindex="-1" aria-label="增加" @click.stop="l.qty++">＋</button></div>
            <div class="amt money">¥{{yuan(l.price * l.qty)}}</div>
            <button type="button" tabindex="-1" class="del" title="删除" aria-label="删除" @click.stop="remove(i)"><span class="ico" v-html="icon('x')"></span></button>
          </div>
        </div>
        <div class="pos-foot">
          <button v-if="remark" type="button" class="rmk" @click="openRemark"><span class="rmk-tag">备注</span><span class="rmk-txt">{{remark}}</span></button>
          <div class="sum">
            <div class="row"><span>合计<span v-if="cart.length" class="muted">共 {{count}} 件</span></span><span class="big money">¥{{yuan(total)}}</span></div>
            <button type="button" class="paybtn" :disabled="!cart.length" @click="payNow"><span>{{offline?"现金暂存":"收款"}}</span></button>
          </div>
          <div class="fn">
            <button type="button" class="fb" :disabled="!cart.length" @click="hold"><span class="ico" v-html="icon('pause')"></span>挂单</button>
            <button type="button" class="fb" :disabled="!held.length" @click="heldDlg=true"><span class="ico" v-html="icon('inbox')"></span>取单<em v-if="held.length" class="dot">{{held.length}}</em></button>
            <button type="button" class="fb" :class="{set: remark}" @click="openRemark"><span class="ico" v-html="icon('note')"></span>备注</button>
            <button type="button" class="fb" :disabled="!last.id" @click="reprint"><span class="ico" v-html="icon('printer')"></span>补打小票</button>
            <button type="button" class="fb" @click="drawer"><span class="ico" v-html="icon('cash')"></span>开钱箱</button>
            <button type="button" class="fb" @click="hdTodo"><span class="ico" v-html="icon('users')"></span>经办人<em v-if="hdCount" class="dot">{{hdCount}}</em></button>
            <button type="button" class="fb danger" :disabled="!cart.length" @click="clear"><span class="ico" v-html="icon('trash')"></span>清空</button>
          </div>
        </div>
      </section>
    </div>
    <el-dialog v-model="remarkDlg" title="整单备注" width="520px" @opened="remarkRef && remarkRef.focus()">
      <el-input ref="remarkRef" v-model="remark" size="large" maxlength="200" placeholder="例如：二病区 12 床，下午送" clearable />
      <div class="chips"><button v-for="t in ['送到病房', '自取', '加急', '已电话确认']" :key="t" type="button" class="chip" @click="remark = remark ? remark + '，' + t : t">{{t}}</button></div>
      <template #footer><el-button size="large" @click="remark = ''; remarkDlg = false">清除备注</el-button><el-button size="large" type="primary" @click="remarkDlg = false">完成</el-button></template>
    </el-dialog>
    <el-dialog :model-value="!!recovery" title="核对上次收款" :show-close="false" :close-on-click-modal="false" :close-on-press-escape="false" width="min(480px,95vw)">
      <p>{{recoveryMsg}}</p>
      <el-button type="primary" :loading="checking" @click="lookup(false)">查询原交易</el-button>
      <el-button v-if="pendingTid" :disabled="checking" @click="lookup(true)">撤销未付款交易</el-button>
      <el-button v-if="unposted" @click="acknowledge">已记录异常，清空购物车</el-button>
    </el-dialog>
    <handler-dialog v-model="hdDlg" :store-id="storeId" :orders="hdOrders" :me="user.id" @done="loadHd" />
    <pay-dialog v-model="payDlg" :on-state="payState" :user="user" :save-attempt="saveAttempt" :clear-attempt="clearAttempt" :lines="lines" :store-id="storeId" :remark="remark" @pay="pay" :checkout-id="checkoutId" @online="paidOnline" />
    <pick-dialog v-model="scanDlg" :matches="scanMatches" shortcuts @pick="add" />
    <el-dialog v-model="heldDlg" width="min(960px, 94vw)" class="held-dlg">
      <template #header><span class="pick-title">挂单</span><span class="muted pick-tip">共 {{held.length}} 单</span></template>
      <div class="held-grid">
        <div v-for="(h, j) in heldPage" :key="h.at" class="held-card">
          <div class="hc-head"><b>{{h.time}}</b><span class="muted">{{h.cart.reduce((a, l) => a + l.qty, 0)}} 件</span><span class="hc-amt">¥{{yuan(h.cart.reduce((a, l) => a + l.qty * l.price, 0))}}</span></div>
          <ul class="hc-lines">
            <li v-for="l in h.cart.slice(0, 4)" :key="l.sku_id"><span>{{l.name}}<em v-if="l.sku !== '默认'">（{{l.sku}}）</em></span><b>×{{l.qty}}</b></li>
            <li v-if="h.cart.length > 4" class="muted">另有 {{h.cart.length - 4}} 种商品</li>
          </ul>
          <div v-if="h.remark" class="hc-remark"><span class="rmk-tag">备注</span><span>{{h.remark}}</span></div>
          <div class="hc-btns"><el-button size="large" @click="askDropHeld(h)">删除</el-button><el-button size="large" type="primary" @click="takeHeld(held.indexOf(h))">取回</el-button></div>
        </div>
      </div>
      <template #footer v-if="heldPages > 1">
        <div class="held-pager"><el-button size="large" :disabled="heldPg === 0" @click="heldPg--">上一页</el-button><span>第 {{heldPg + 1}} / {{heldPages}} 页</span><el-button size="large" :disabled="heldPg >= heldPages - 1" @click="heldPg++">下一页</el-button></div>
      </template>
    </el-dialog>
    <el-dialog v-model="dropDlg" title="删除挂单" width="400px" append-to-body>
      <div>确定删除 {{dropTarget && dropTarget.time}} 的挂单吗？删除后无法恢复。</div>
      <template #footer><el-button size="large" @click="dropDlg = false">取消</el-button><el-button size="large" type="danger" @click="dropHeld">删除</el-button></template>
    </el-dialog>
    <el-dialog v-model="cashOpen" title="本机现金待补传" width="min(680px,95vw)" append-to-body>
      <el-alert v-if="cashError" type="warning" :title="cashError" :closable="false"/>
      <p>补传成功后自动移除。未完成前请保留本机记录，不要重复收款或另开新单。</p>
      <p v-for="r in cashQueue" :key="r.k">{{new Date(r.body.offline_at).toLocaleString()}} · {{r.body.request_id}} · ¥{{yuan(r.body.amount)}}<br>{{r.items}}</p>
      <el-button type="primary" :loading="sending" :disabled="!cashQueue.length" @click="syncCash">按原号补传</el-button>
    </el-dialog>
    <el-dialog v-model="recentOpen" title="找回交易 · 本人本店最近 24 小时" width="720px" append-to-body>
      <p>电子支付与手工收款各最多 100 笔。只查询原交易，不会再次扣款。找回后可补打小票。</p>
      <el-table :data="recent" max-height="380">
        <el-table-column label="时间" width="120"><template #default="{row}">{{row.at.slice(5,16).replace('T',' ')}}</template></el-table-column>
        <el-table-column prop="no" label="交易或订单号" min-width="190"/>
        <el-table-column label="原应收"><template #default="{row}">¥{{yuan(row.amount)}}</template></el-table-column>
        <el-table-column prop="status" label="状态" width="110"/>
        <el-table-column label="操作"><template #default="{row}"><el-button link type="primary" @click="resumeRecent(row)">找回</el-button></template></el-table-column>
      </el-table>
    </el-dialog>
    <pick-dialog v-model="skuDlg" :product="skuProduct" shortcuts @pick="add" />
    <el-dialog v-model="doneDlg" title="收款成功" width="440px" class="done-dlg">
      <div class="done"><div class="ok"><span class="ico" v-html="icon('check')"></span></div>
        <div class="k">应收 ¥{{yuan(last.payable_amount)}}<span v-if="lastReceived !== last.payable_amount">　实收 ¥{{yuan(lastReceived)}}</span></div><div v-if="lastChange" class="chg">找零 <b class="money">¥{{yuan(lastChange)}}</b></div></div>
      <template #footer><div class="done-btns"><el-button size="large" @click="reprint">补打小票</el-button><el-button size="large" type="primary" @click="doneDlg=false">继续收银</el-button></div></template>
    </el-dialog>
  </div>`,
  setup(props) {
    const products = ref([]), cats = ref([]), cat = ref(null), scanText = ref(''), cart = ref([]), remark = ref('');
    // 普通购物车按标签页保存。发起支付前另存恢复凭据，重开浏览器也能查原单，绝不保存付款码。
    const scope = props.storeId + '_' + props.user.id;
    const cartKey = 'shouyin_cart_' + scope, pendingKey = 'shouyin_pending_' + scope;
    const recovery = ref(null), checking = ref(false), pendingTid = ref(null), unposted = ref(false);
    const recoveryMsg = ref('上次收款结果尚未确认，请查询原交易，勿重复收款。');
    const checkoutId = ref(rid());
    try {
      recovery.value = JSON.parse(localStorage.getItem(pendingKey) || 'null');
      const saved = recovery.value || JSON.parse(sessionStorage.getItem(cartKey) || 'null');
      if (saved) {
        cart.value = saved.cart || []; remark.value = saved.remark || '';
        checkoutId.value = saved.checkout_id || rid();
      }
    } catch (e) { ElMessage.warning('本机无法读取上次结算，请先核对订单'); }
    const snapshot = () => ({cart: cart.value, remark: remark.value, checkout_id: checkoutId.value});
    watch([cart, remark, checkoutId], () => {
      try { sessionStorage.setItem(cartKey, JSON.stringify(snapshot())); } catch (e) {}
    }, { deep: true, flush: 'sync' });
    const saveAttempt = (id, manual) => {
      if (localStorage.getItem(pendingKey)) throw new Error('有待查交易，请刷新后先核实原单');
      localStorage.setItem(pendingKey, JSON.stringify({ ...snapshot(), request_id: id, manual }));
    };
    const clearAttempt = () => {
      const old = JSON.parse(localStorage.getItem(pendingKey) || 'null');
      if (old && old.checkout_id === checkoutId.value) localStorage.removeItem(pendingKey);
    };
    const scanDlg = ref(false), scanMatches = ref([]);
    // 经办人：hdCount 是本店完成后还没选经办人的单数
    const hdDlg = ref(false), hdOrders = ref(null), hdCount = ref(0);
    let hdSeq = 0;
    const loadHd = async () => {
      const n = ++hdSeq;
      try { const r = await api.get('/api/orders/handler-todo', { store_id: props.storeId }); if (n === hdSeq) hdCount.value = r.count; } catch (e) {}
    };
    const hdTodo = () => { hdOrders.value = null; hdDlg.value = true; };
    const hdTimer = setInterval(loadHd, 60000);
    onUnmounted(() => clearInterval(hdTimer));
    const payDlg = ref(false), skuDlg = ref(false), skuProduct = ref(null), doneDlg = ref(false), last = ref({}), lastChange = ref(0), lastReceived = ref(0), scan = ref(null);
    const topCats = computed(() => cats.value.filter(c => !c.parent_id && c.active));
    const shown = computed(() => {
      const t = scanText.value.trim();
      if (t) return products.value.filter(p => matchKw(p, t));
      if (!cat.value) return products.value;
      const ids = new Set([cat.value, ...cats.value.filter(c => c.parent_id === cat.value).map(c => c.id)]);
      return products.value.filter(p => (p.category_ids || [p.category_id]).some(id => ids.has(id)));
    });
    const load = async () => { try { [products.value, cats.value] = await Promise.all([api.get('/api/products'), api.get('/api/categories')]); products.value = products.value.filter(p => p.skus.length); } catch (e) { err(e); } };
    const sel = ref(-1), qtyEls = [], remarkRef = ref(null), remarkDlg = ref(false); let qtyBefore = 1;
    const openRemark = () => { remarkDlg.value = true; };
    const drawer = () => openDrawer(false);
    // 已在购物车里的商品再加一件：这一行（加完会被选中）闪一下深一点的蓝，再回到选中色（只是视觉提示）
    const flashLine = (i) => Vue.nextTick(() => {
      const el = document.querySelectorAll('.pos-right .line')[i];
      if (el && el.animate && !matchMedia('(prefers-reduced-motion: reduce)').matches)
        el.animate([{ backgroundColor: '#CCE6FF' }, { backgroundColor: '#E6F3FF' }], { duration: 600, easing: 'cubic-bezier(.23, 1, .32, 1)' });
    });
    // 选中行（新加的、再加一件的、上下键选的）不在可见范围内时，购物车滚到这一行
    watch(() => [sel.value, cart.value.length], () => Vue.nextTick(() => {
      const el = document.querySelectorAll('.pos-right .line')[sel.value];
      if (el) el.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    }));
    const add = (p, s) => {
      const i = cart.value.findIndex(x => x.sku_id === s.id);
      if (i >= 0) { cart.value[i].qty++; sel.value = i; flashLine(i); }
      else { cart.value.push({ sku_id: s.id, name: p.name, sku: s.name, price: s.price, qty: 1 }); sel.value = cart.value.length - 1; }
    };
    const focusScan = () => setTimeout(() => scan.value && scan.value.focus(), 0);
    // 用助记码 / 名称搜出来点选后，搜索词保留，方便接着选同一种商品的其他规格（如两种规格的纱布）。
    // 保留期间（fresh）再按字母会重新输入、回车直接收款、+ − Delete 改购物车，不用先清空
    let fresh = false;
    watch(scanText, () => { fresh = false; });
    const keepSearch = () => { if (!scanText.value) return; setTimeout(() => { fresh = true; const el = scan.value; if (el) { el.focus(); el.select(); } }, 0); };
    const tap = (p) => { pick(p); keepSearch(); };
    const pick = (p) => { if (p.skus.length === 1) add(p, p.skus[0]); else { skuProduct.value = p; skuDlg.value = true; } };
    const onScan = async () => {
      const t = scanText.value.trim(); if (!t) return;
      try {
        const ms = await barcodeMatches(t); scanText.value = '';
        if (ms.length === 1) add(ms[0].product, ms[0].sku);
        else { scanMatches.value = ms; scanDlg.value = true; }  // 一个条码对应多个规格：让店员选
      }
      catch (e) {
        // 不是条码：只剩一个商品就直接加入，多个就留在列表里让店员点
        const m = products.value.filter(p => matchKw(p, t));
        if (m.length === 1) { pick(m[0]); keepSearch(); } else if (!m.length) err(e);
      }
    };
    // 每个商品在购物车里的件数：购物车一变只算一次，不用每张卡片各自去翻购物车
    // 数量框删空还没失焦时 l.qty 是空字符串，按现有规则（fix）一律当 1 件算
    const qtyOf = (l) => Math.max(1, parseInt(l.qty, 10) || 1);
    const cartQty = computed(() => { const m = new Map(); for (const l of cart.value) m.set(l.sku_id, (m.get(l.sku_id) || 0) + qtyOf(l)); return m; });
    const inCart = (p) => { const m = cartQty.value; if (!m.size) return 0; let n = 0; for (const s of p.skus) n += m.get(s.id) || 0; return n; };
    // 商品多时先画前 36 个，滚到底再接着画，切分类、搜索时回到前 36 个
    const PAGE = 36, limit = ref(PAGE), more = ref(null);
    const visible = computed(() => shown.value.length > limit.value ? shown.value.slice(0, limit.value) : shown.value);
    watch([cat, scanText], () => { limit.value = PAGE; const g = document.querySelector('.pos .grid'); if (g) g.scrollTop = 0; });
    let io = null;
    watch(more, (el) => {
      if (io) io.disconnect();
      if (!el) return;
      io = new IntersectionObserver((es) => { if (es.some(e => e.isIntersecting)) limit.value += PAGE; }, { root: el.parentElement, rootMargin: '1500px' });
      io.observe(el);
    });
    onUnmounted(() => io && io.disconnect());
    const dec = (i) => { if (cart.value[i].qty > 1) cart.value[i].qty--; else remove(i); };
    const remove = (i) => { cart.value.splice(i, 1); sel.value = Math.min(sel.value, cart.value.length - 1); };
    const fix = (i) => { const l = cart.value[i]; l.qty = Math.max(1, parseInt(l.qty) || 1); };
    const resetCart = () => { cart.value = []; remark.value = ''; sel.value = -1; };
    const clear = async () => {
      const n = cart.value.reduce((a, l) => a + qtyOf(l), 0);
      if (n >= 2) {  // 只有 1 件时直接清，避免多一次点击；2 件以上误触代价大
        try {
          await ElMessageBox.confirm(`购物车里还有 ${n} 件商品，确定清空吗？`, '清空购物车',
            { confirmButtonText: '清空', cancelButtonText: '取消', type: 'warning', customClass: 'big-confirm' });
        } catch (e) { return; }
      }
      resetCart();
    };
    // 挂单：顾客临时去拿东西、先收下一位时，把当前购物车存起来（存在本机浏览器）
    const heldKey = 'shouyin_held_' + props.storeId, held = ref([]), heldDlg = ref(false);
    try { held.value = JSON.parse(localStorage.getItem(heldKey) || '[]'); } catch (e) { held.value = []; }
    const saveHeld = () => { try { localStorage.setItem(heldKey, JSON.stringify(held.value)); } catch (e) {} };
    const hold = () => {
      if (!cart.value.length) return;
      const d = new Date();
      held.value.push({ at: Date.now(), time: d.toTimeString().slice(0, 5), cart: JSON.parse(JSON.stringify(cart.value)), remark: remark.value });
      saveHeld(); resetCart(); ElMessage.success('已挂单，可通过“取单”取回');
    };
    const HELD_PER_PAGE = 6, heldPg = ref(0);
    const heldPages = computed(() => Math.max(1, Math.ceil(held.value.length / HELD_PER_PAGE)));
    const heldPage = computed(() => held.value.slice(heldPg.value * HELD_PER_PAGE, (heldPg.value + 1) * HELD_PER_PAGE));
    watch(heldPages, (n) => { if (heldPg.value > n - 1) heldPg.value = n - 1; });
    watch(heldDlg, (v) => { if (v) heldPg.value = 0; });
    const takeHeld = (i) => {
      const h = held.value[i];
      if (!h) return;
      if (cart.value.length) hold();  // 当前也有商品：先把当前的挂起来
      const skus = new Map(products.value.flatMap(p => p.skus.map(s => [s.id, s])));
      const lines = h.cart.filter(l => skus.has(l.sku_id)).map(l => ({ ...l, price: skus.get(l.sku_id).price }));
      if (lines.length < h.cart.length) ElMessage.warning((h.cart.length - lines.length) + ' 种商品已下架，未能取回');
      cart.value = lines; remark.value = h.remark || '';
      held.value.splice(held.value.indexOf(h), 1); saveHeld(); heldDlg.value = false;
    };
    const dropDlg = ref(false), dropTarget = ref(null);
    const askDropHeld = (h) => { dropTarget.value = h; dropDlg.value = true; };
    const dropHeld = () => {
      const i = held.value.indexOf(dropTarget.value);
      dropDlg.value = false;
      if (i < 0) return;
      held.value.splice(i, 1); saveHeld(); ElMessage.success('挂单已删除');
      if (!held.value.length) heldDlg.value = false;
    };
    const count = computed(() => cart.value.reduce((a, l) => a + qtyOf(l), 0));
    const total = computed(() => cart.value.reduce((a, l) => a + qtyOf(l) * l.price, 0));
    const lines = computed(() => cart.value.map(l => ({ sku_id: l.sku_id, qty: l.qty })));
    // 顾客副屏：购物车、收款框里的金额、收款成功，有变化就发给副屏
    const payInfo = ref(null), doneInfo = ref(null);
    const payState = (v) => { payInfo.value = v; };
    const toDisplay = () => window.ShouyinDisplay && ShouyinDisplay.sender.send(ShouyinDisplay.compose({ cart: cart.value, pay: payDlg.value ? payInfo.value : null, done: doneInfo.value }));
    watch(cart, (c) => { if (c.length) doneInfo.value = null; }, { deep: true });
    watch([cart, payInfo, payDlg, doneInfo], toDisplay, { deep: true, immediate: true });
    onUnmounted(() => window.ShouyinDisplay && ShouyinDisplay.sender.send({ mode: 'idle' }));
    let paying = false;
    const pay = async (p) => {
      if (paying || recovery.value) return;  // 连按回车不会重复收款
      paying = true;
      try { await doPay(p); } finally { paying = false; }
    };
    const doPay = async (p) => {
      let o;
      try { saveAttempt(checkoutId.value, true); } catch (e) { return err(e); }
      try {
        o = await api.post('/api/pos/checkout', { store_id: props.storeId, lines: lines.value, payments: p.payments, discount_rate: p.discount_rate,
          payable: p.payable, remark: remark.value, request_id: checkoutId.value });
        if (!o || !o.id) throw new Error('未收到订单');
      } catch (e) {
        payDlg.value = false;
        recoveryMsg.value = e.message + '，请先查询原交易。';
        recovery.value = JSON.parse(localStorage.getItem(pendingKey));
        return;
      }
      return afterPaid(o, p);
    };
    // 微信 / 支付宝在线收款成功，订单已由服务端开好
    const paidOnline = (o, p) => {
      if (o) return afterPaid(o, p);
      payDlg.value = false;
      recovery.value = JSON.parse(localStorage.getItem(pendingKey));
      return lookup();
    };
    const afterPaid = async (o, p) => {
      // 到这里收款已经成功。后面的提示音、打印出错都不能让店员误以为没收到钱
      clearAttempt();
      checkoutId.value = rid(); last.value = o; lastChange.value = p.change; lastReceived.value = p.received != null ? p.received : o.payable_amount;
      doneInfo.value = { payable: o.payable_amount, received: lastReceived.value, change: p.change, method: p.payments && p.payments[0] && p.payments[0].method };
      payDlg.value = false; resetCart();
      // 收款成功只在顶部提示，不弹框、不用点；现金有找零时提示停留久一点（要补打小票点右侧“补打小票”或按 F8）
      ElMessage({ type: 'success', duration: p.change ? 6000 : 2500, showClose: !!p.change,
        message: '收款成功　应收 ¥' + yuan(o.payable_amount) + (lastReceived.value !== o.payable_amount ? '　实收 ¥' + yuan(lastReceived.value) : '') + (p.change ? '　找零 ¥' + yuan(p.change) : '') });
      // 收款完成后选经办人；不选直接扫下一件也行，没选的计入“经办人”按钮上的红点
      hdOrders.value = [o]; hdDlg.value = true; loadHd();
      setTimeout(focusScan, 350);  // 收款框关闭动画结束后回到搜索框，接着扫下一单
      if (props.settings.sound) { beep(1); speak('收款成功，' + yuan(o.payable_amount) + '元' + (p.change ? '，找零' + yuan(p.change) + '元' : '')); }
      if (deskInfo && deskInfo.drawer && p.payments.some(x => x.method === 'cash')) openDrawer(true);
      if (props.settings.autoPrintPos && !props.agent && canPrintHere()) {
        try { await printOrder(o.id, false); }
        catch (e) { ElMessage.warning({ message: '收款已成功，但小票没打出来：' + (e.message || e) + '。可以点“补打小票”，不要重新收款。', duration: 8000 }); }
      }
    };
    const acknowledge = () => {
      clearAttempt(); recovery.value = null; pendingTid.value = null;
      unposted.value = false; resetCart(); checkoutId.value = rid();
    };
    const lookup = async (cancel = false) => {
      if (checking.value || !recovery.value) return;
      checking.value = true;
      try {
        const {request_id, checkout_id, manual} = recovery.value;
        const t = cancel && pendingTid.value
          ? await api.post('/api/pay/pos/txns/' + pendingTid.value + '/close')
          : await api.post('/api/pay/pos/recover', {store_id: props.storeId, request_id, checkout_id, manual});
        if (t.status === 'paid') {
          if (!t.order) {
            unposted.value = true;
            recoveryMsg.value = '交易 ' + t.out_no + ' 已收款未开单，请交管理员核对，勿重复收款。' + (t.message || '');
            return;
          }
          last.value = t.order;
          lastReceived.value = t.order.payable_amount;
          lastChange.value = 0;
          acknowledge();
          ElMessage.success('已找回原单 ' + t.order.no + '，请勿重复收款');
        } else if (t.status === 'closed' || t.status === 'failed') {
          clearAttempt(); recovery.value = null; pendingTid.value = null;
          checkoutId.value = rid();
          ElMessage.warning(t.message || '原交易已关闭，请核实后继续');
        } else {
          pendingTid.value = t.id;
          recoveryMsg.value = '付款待确认，请继续查询，或撤销未付款交易。';
        }
      } catch (e) { recoveryMsg.value = e.message + '，请重查原单，勿重复收款。'; }
      finally { checking.value = false; }
    };
    const reprint = async () => {
      if (!last.value.id) return ElMessage.info('这台电脑还没有收过款');
      try { await printOrder(last.value.id, true); } catch (e) { err(e); }
    };

    // ---------- 键盘收银 ----------
    // 扫码枪当键盘用：焦点不在输入框时打的字自动进搜索框；在备注、数量框里扫码也能认出来，不会把条码写进去
    const det = K.createScanDetector();
    const isEl = (r, t) => r && r.value && (r.value.input === t || r.value.textarea === t);
    const recentOpen=ref(false), recent=ref([]);
    async function showRecent() {
      try {
        recent.value=await api.get('/api/pay/pos/recent',{store_id:props.storeId});
        recentOpen.value=true;
      } catch(e){ err(e); }
    }
    async function resumeRecent(row) {
      if (cart.value.length || remark.value || paying || payDlg.value || recovery.value)
        return ElMessage.warning('请先挂单或处理当前交易');
      const original=checkoutId.value;
      try {
        checkoutId.value=row.checkout_id;
        saveAttempt(row.request_id,row.manual);
      } catch(e){ checkoutId.value=original; return err(e); }
      recentOpen.value=false;
      recovery.value=row;
      await lookup();
    }
    const localCash=offlineCash(props,scope,pendingKey,cart,remark,checkoutId,total,resetCart,
      ()=>paying || payDlg.value || !!recovery.value || recentOpen.value);
    const payNow = () => { if(localCash.offline.value) return localCash.recordCash(); if (!recovery.value && cart.value.length) payDlg.value = true; };
    const move = (d) => { if (cart.value.length) sel.value = Math.max(0, Math.min(cart.value.length - 1, (sel.value < 0 ? cart.value.length : sel.value) + d)); };
    const bump = (d) => { const l = cart.value[sel.value]; if (!l) return; if (d < 0) dec(sel.value); else l.qty++; };
    const editQty = () => { const el = qtyEls[sel.value]; if (el) { el.focus(); el.select(); } };
    const kbPress = (k) => {
      if (k === 'enter') { scanText.value.trim() && !fresh ? onScan() : payNow(); }
      else if (k === 'back') scanText.value = fresh ? '' : scanText.value.slice(0, -1);
      else if (k === 'clear') scanText.value = '';
      else scanText.value = (fresh ? '' : scanText.value) + k;
      if (!payDlg.value) focusScan();
    };
    const scanCode = (code) => { scanText.value = code; onScan(); focusScan(); };
    const keyMap = {
      F1: () => { focusScan(); scan.value && scan.value.select(); }, F2: payNow, F3: hold,
      F4: () => (held.value.length ? (heldDlg.value = true) : ElMessage.info('暂无挂单')),
      F6: editQty, F7: openRemark, F8: reprint, F9: () => openDrawer(false),
      'Ctrl+Delete': clear, ArrowUp: () => move(-1), ArrowDown: () => move(1),
    };
    const onKey = (e) => {
      if (e.isComposing || e.keyCode === 229 || msgBoxOpen() || localCash.cashOpen.value || recentOpen.value || recovery.value || payDlg.value) return;  // 输入法打字中、确认框、收款框（收款框自己处理）
      const c = K.combo(e), t = e.target, now = e.timeStamp || performance.now();
      const inScan = isEl(scan, t), inRemark = isEl(remarkRef, t), qi = qtyEls.indexOf(t);
      if (hdDlg.value) {  // 选经办人：用手点名字；Esc 稍后再选；直接扫下一件也行（这单先不选）
        if (c === 'Escape') { e.preventDefault(); hdDlg.value = false; focusScan(); return; }
        if (!K.printable(e)) return;
        hdDlg.value = false;
      }
      if (doneDlg.value) {  // 收款成功框：回车继续；直接扫下一件也行
        if (['Enter', 'Escape', 'Space'].includes(c)) { e.preventDefault(); doneDlg.value = false; focusScan(); return; }
        if (c === 'F8') { e.preventDefault(); reprint(); return; }
        if (!K.printable(e)) return;
        doneDlg.value = false;
      }
      if (dropDlg.value) return;  // 删除挂单确认框：只用按钮
      if (heldDlg.value && (c === 'PageDown' || c === 'PageUp')) {  // 挂单翻页
        e.preventDefault(); heldPg.value = Math.min(heldPages.value - 1, Math.max(0, heldPg.value + (c === 'PageDown' ? 1 : -1))); return;
      }
      // 选规格 / 选条码 / 取挂单：数字键选第几个（挂单按当前页）
      const pickList = skuDlg.value ? skuProduct.value.skus.map(s => () => { add(skuProduct.value, s); skuDlg.value = false; })
        : scanDlg.value ? scanMatches.value.map(m => () => { add(m.product, m.sku); scanDlg.value = false; })
        : heldDlg.value ? heldPage.value.map(h => () => takeHeld(held.value.indexOf(h))) : null;
      if (pickList) {
        if (/^[1-9]$/.test(c) && pickList[+c - 1]) { e.preventDefault(); pickList[+c - 1](); focusScan(); }
        return;
      }
      const free = !editable(t) || (inScan && (!scanText.value || fresh));  // 不在打字：+ − Delete 用来改购物车
      if ((c === '+' || c === '-') && free && sel.value >= 0) { e.preventDefault(); bump(c === '+' ? 1 : -1); return; }
      if (c === 'Delete' && free && sel.value >= 0) { e.preventDefault(); remove(sel.value); return; }
      if (K.printable(e)) {
        det.key(e.key, now);
        // 搜索词保留着时，在搜索框里接着打字/扫码也是重新输入（不接在旧词后面）
        if (!editable(t) || (inScan && fresh)) { e.preventDefault(); scanText.value = (fresh ? '' : scanText.value) + e.key; focusScan(); }
        return;
      }
      if (c === 'Enter') {
        const code = det.enter(now);
        if (inScan) {
          e.preventDefault();
          // 保险：扫码枪的条码万一接在了旧搜索词后面，只拿条码去查
          if (code && scanText.value !== code && scanText.value.endsWith(code)) scanText.value = code;
          scanText.value.trim() && !fresh ? onScan() : payNow(); return;
        }
        if (inRemark) {
          e.preventDefault();
          remarkDlg.value = false;
          if (code && remark.value.endsWith(code)) { remark.value = remark.value.slice(0, -code.length); scanCode(code); } else focusScan();
          return;
        }
        if (qi >= 0) {
          e.preventDefault();
          const l = cart.value[qi];
          if (code && l) { l.qty = qtyBefore; scanCode(code); } else { fix(qi); focusScan(); }
          return;
        }
        if (!editable(t)) { e.preventDefault(); scanText.value.trim() && !fresh ? onScan() : payNow(); }
        return;
      }
      if (c === 'Escape') { if (scanText.value) scanText.value = ''; focusScan(); return; }
      const fn = keyMap[c];
      if (fn) { e.preventDefault(); det.reset(); fn(); }
    };
    // 弹框关掉后回到搜索框，接着扫
    watch([payDlg, skuDlg, scanDlg, heldDlg, doneDlg, remarkDlg, dropDlg, hdDlg], (now, before) => { if (now.every(v => !v) && before.some(v => v)) focusScan(); });
    const kbOpen = ref(props.settings.osk === 'always');
    watch(() => props.settings.osk, (v) => { if (v === 'always') kbOpen.value = true; else if (v === 'off') kbOpen.value = false; });
    onMounted(() => { if (recovery.value) lookup(); load(); loadHd(); setTimeout(() => scan.value && scan.value.focus(), 300); window.addEventListener('keydown', onKey, true); });
    watch(() => props.sync, () => { load(); loadHd(); });  // 顶部“同步”：重新拉商品、价格、分类，购物车里已加的不动
    onUnmounted(() => window.removeEventListener('keydown', onKey, true));
    return { hdDlg, hdOrders, hdCount, loadHd, hdTodo, payNow, ...localCash, recentOpen, recent, showRecent, resumeRecent, recovery, checking, pendingTid, unposted, recoveryMsg, lookup, acknowledge, saveAttempt, clearAttempt,
      checkoutId, paidOnline, payState, kbOpen, products, cats, cat, topCats, shown, scanText, cart, remark, payDlg, skuDlg, skuProduct, doneDlg, last, lastChange, lastReceived, scan,
      scanDlg, scanMatches, priceText, add, pick, tap, onScan, held, heldDlg, hold, takeHeld, dropHeld, askDropHeld, dropDlg, dropTarget, heldPg, heldPages, heldPage, inCart, dec, fix, clear, count, total, lines, pay, reprint, yuan,
      visible, more, thumb: Shouyin.thumb, sel, qtyEls, remarkRef, remarkDlg, openRemark, drawer, remove, icon, posKeys: K.POS_KEYS, kbPress,
      noteQty: (l, i) => { qtyBefore = l.qty; sel.value = i; } };
  },
};
