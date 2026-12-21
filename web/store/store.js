// ---------------- 主框架 ----------------
const App = {
  components: { Pos, Orders, Shift },
  template: `
  <div v-if="!user" class="login-wrap">
    <div class="login-hero">
      <div class="logo"><span class="mark">收</span>收银系统 · 门店工作台</div>
      <div><h2>收银、接单、出票<br>一个页面全搞定</h2>
        <ul><li>扫码枪扫条码直接加入</li><li>小程序新订单响铃并自动打印</li><li>打折、抹零按权限开放</li><li>退货退款、补打小票</li></ul></div>
      <div class="foot">{{desk ? '桌面版 ' + desk.version : '建议在收银电脑上设为浏览器首页'}}</div>
    </div>
    <div class="login-side"><div class="login-card">
      <h1>门店登录</h1>
      <el-input v-model="lf.username" placeholder="账号" size="large" />
      <el-input v-model="lf.password" type="password" placeholder="密码" size="large" show-password @keyup.enter="login" />
      <el-button type="primary" size="large" style="width:100%;margin-top:6px" :loading="busy" @click="login">登录</el-button>
      <div class="switch"><a href="javascript:;" @mousedown.prevent @click="toggleOsk">打开屏幕键盘</a></div>
      <div class="switch">管理员请使用 <a href="/web/admin/" target="_blank">后台管理</a></div>
      <div v-if="desk" class="switch">服务器 {{desk.server}} · <a href="javascript:;" @click="openDeskSettings">桌面软件设置</a></div>
    </div><div class="beian"><a href="https://beian.miit.gov.cn/" rel="noreferrer" target="_blank">苏ICP备2026094475号</a><a href="https://beian.mps.gov.cn/#/query/webSearch?code=32010402002778" rel="noreferrer" target="_blank"><img src="../common/beian.png" alt="">苏公网安备32010402002778号</a></div></div>
  </div>
  <div v-else class="ws">
    <div class="ws-top">
      <div class="store">
        <span v-if="stores.length <= 1" class="sn">{{storeName}}</span>
        <el-select v-else v-model="storeId" @change="switchStore"><el-option v-for="s in stores" :key="s.id" :label="s.name" :value="s.id" /></el-select></div>
      <nav class="tabs" aria-label="门店页面">
        <div v-if="can('pos')" class="tab" :class="{on: tab==='pos'}" @click="tab='pos'"><span class="ico" v-html="icon('cart')"></span>收银</div>
        <div v-if="can('orders') || can('pos')" class="tab" :class="{on: tab==='orders'}" @click="tab='orders'"><span class="ico" v-html="icon('list')"></span>订单<span v-if="pending" class="badge">{{pending}}</span></div>
        <div v-if="can('pos')" class="tab" :class="{on: tab==='shift'}" @click="tab='shift'"><span class="ico" v-html="icon('clock')"></span>交班</div>
      </nav>
      <span class="grow"></span>
      <div class="tools">
        <span class="clock"><span class="ico" v-html="icon('clock')"></span>{{clock}}</span>
        <span class="tb-sep"></span>
        <button v-if="aiOn" type="button" class="tb" @click="openAi"><span class="ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/><path d="M8.5 11h.01M12 11h.01M15.5 11h.01"/></svg></span>智能助手</button>
        <button type="button" class="tb" :class="{busy: syncing}" :disabled="syncing" title="从服务器获取最新的商品、价格及门店设置" @click="sync"><span class="ico" v-html="icon('refresh')"></span>同步</button>
      <el-popover placement="bottom" :width="340" trigger="click" popper-class="setpop">
        <template #reference><button type="button" class="tb"><span class="ico" v-html="icon('settings')"></span>本机设置</button></template>
        <div><el-checkbox v-model="settings.sound">提示音和语音播报</el-checkbox></div>
        <div class="osk-set"><span>屏幕键盘</span><el-radio-group v-model="settings.osk">
          <el-radio-button value="auto">触摸时弹出</el-radio-button><el-radio-button value="always">总是弹出</el-radio-button><el-radio-button value="off">关闭</el-radio-button></el-radio-group></div>
        <div v-if="cur.print_mode === 'agent'" class="hint" style="margin:0 0 6px">本店由“打印小助手”出票，下面两项在本机不起作用。</div>
        <div v-else-if="desk && desk.printMode === 'off'" class="hint" style="margin:0 0 6px">这台电脑设置为不出票，下面两项不起作用。</div>
        <div><el-checkbox v-model="settings.autoPrintOnline">新订单自动打印小票</el-checkbox></div>
        <div><el-checkbox v-model="settings.autoPrintPos">收银后自动打印小票</el-checkbox></div>
        <template v-if="desk">
          <div class="desk-box">
            <div>小票机：<b>{{desk.printer || '未选择'}}</b><span class="muted">　{{ {raw: '直接出票', driver: '驱动出票', off: '不出票'}[desk.printMode] }}</span></div>
            <div class="desk-btns"><el-button @click="deskTest">打印测试页</el-button><el-button @click="deskDrawer">开钱箱</el-button><el-button type="primary" plain @click="openDeskSettings">桌面软件设置</el-button></div>
            <div class="muted" style="font-size:12px;margin-top:6px">桌面版 {{desk.version}}<template v-if="settings.keyHints"> · <kbd>F11</kbd> 全屏 · <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>S</kbd> 设置 · <kbd>Ctrl</kbd>+<kbd>+</kbd>/<kbd>−</kbd> 缩放</template></div>
          </div>
        </template>
        <div v-else class="desk-box"><el-button @click="openDisplay">打开顾客副屏</el-button><div class="muted" style="font-size:12px;margin-top:6px">在新窗口打开，拖到顾客那块屏上按 F11 全屏</div></div>
        <div v-if="settings.keyHints" class="muted" style="font-size:12px;margin-top:6px">切换页面：<span v-for="k in tabKeys" :key="k[0]" style="margin-right:6px"><kbd>{{k[0]}}</kbd>{{k[1]}}</span></div>
      </el-popover>
        <a v-if="user.is_admin" class="tb" href="/web/admin/" target="_blank"><span class="ico" v-html="icon('sliders')"></span>后台管理</a>
        <span class="tb-sep"></span>
        <el-popover v-model:visible="meOpen" placement="bottom-end" :width="200" trigger="click" popper-class="mepop">
          <template #reference><button type="button" class="who"><span class="avatar">{{(user.display_name || user.username).slice(0,1)}}</span><span class="nm">{{user.display_name || user.username}}</span><span class="ico caret" v-html="icon('chevronDown')"></span></button></template>
          <div class="me-menu">
            <button type="button" @click="meOpen = false; changePw()"><span class="ico" v-html="icon('lock')"></span>修改密码</button>
            <button type="button" class="dng" @click="meOpen = false; logout()"><span class="ico" v-html="icon('logout')"></span>退出登录</button>
          </div>
        </el-popover>
      </div>
    </div>
    <el-empty v-if="!storeId" description="账号还没有分配门店，请联系后台" />
    <template v-else>
      <pos v-if="tab==='pos'" :key="'p'+storeId" :user="user" :store-id="storeId" :settings="settings" :agent="cur.print_mode === 'agent'" :sync="syncN" />
      <orders v-if="tab==='orders'" :key="'o'+storeId" :user="user" :store="cur" :store-id="storeId" :settings="settings" :pending-count="pending" :tick="tick" :agent="cur.print_mode === 'agent'" />
      <shift v-if="tab==='shift'" :key="'s'+storeId" :store-id="storeId" :user="user" :sync="syncN" />
    </template>
    <el-dialog v-model="pw.show" title="修改密码" width="min(460px,96vw)" @closed="pw.old=pw.next=pw.again=''">
      <el-form label-position="top" size="large">
        <el-form-item label="当前密码"><el-input type="password" v-model="pw.old" /></el-form-item>
        <el-form-item label="新密码"><el-input type="password" v-model="pw.next" /></el-form-item>
        <el-form-item label="再次输入新密码" :error="pw.again && pw.again!==pw.next?'两次密码不一致':''"><el-input type="password" v-model="pw.again"/></el-form-item>
      </el-form>
      <template #footer><el-button size="large" @click="pw.show=false">取消</el-button><el-button type="primary" size="large" :loading="pw.busy" @click="savePw">确认修改</el-button></template>
    </el-dialog>
    <div v-if="toasts.length" class="toast-stack">
      <div v-for="t in toasts" :key="t.id" class="new-toast" role="alert">
        <span class="nt-ico"><span class="ico" v-html="icon('bell')"></span></span>
        <span class="nt-txt"><b>{{toastTitle(t)}}</b><span class="muted" :class="{bad: t.failed}">{{toastSub(t)}}</span></span>
        <button v-if="!otherStore(t)" type="button" class="nt-go" @click="goOrders">去接单</button>
        <button type="button" class="nt-x" aria-label="关闭" @click="closeToast(t)"><span class="ico" v-html="icon('x')"></span></button>
      </div>
    </div>
  </div>`,
  setup() {
    const user = ref(null), lf = reactive({ username: '', password: '' }), busy = ref(false), stores = ref([]), storeId = ref(null), tab = ref('pos');
    const pending = ref(0), tick = ref(0), clock = ref('');
    const tickClock = () => { const d = new Date(); clock.value = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
    tickClock(); const clockTimer = setInterval(tickClock, 15000);
    const settings = reactive({ sound: pref('sound', true), autoPrintOnline: pref('autoPrintOnline', true), autoPrintPos: pref('autoPrintPos', true), osk: pref('osk', 'auto'), keyHints: pref('keyHints', false) });
    // 屏幕键盘（触摸屏用）：auto 手指点输入框时弹出，always 一点输入框就弹，off 不用
    const osk = ShouyinOSK.create({ mode: () => settings.osk });
    const toggleOsk = () => osk.toggle(() => document.querySelector('.login-card input'));  // 登录页“打开屏幕键盘”
    watch(() => settings.osk, (v) => { if (v === 'off') osk.hide(); });
    // 触摸屏收银默认不显示键盘快捷键提示（F1、F2……），接了键盘的电脑可以在本机设置里打开
    watch(() => settings.keyHints, (v) => document.body.classList.toggle('show-keys', !!v), { immediate: true });
    watch(settings, () => Object.entries(settings).forEach(([k, v]) => setPref(k, v)), { deep: true });
    const can = (p) => user.value && user.value.permissions.includes(p);
    const cur = computed(() => stores.value.find(s => s.id === storeId.value) || {});
    const storeName = computed(() => cur.value.name || '门店工作台');
    // 顾客副屏显示门店名；退出登录后副屏回到欢迎画面
    watch(() => user.value ? [cur.value.name || '', cur.value.address || ''] : ['', ''], ([n, a]) => { if (!window.ShouyinDisplay) return; ShouyinDisplay.sender.setStore(n, a); if (!n) ShouyinDisplay.sender.send({ mode: 'idle' }); }, { immediate: true });
    let lastId = 0, timer = null, printing = Promise.resolve(), polling = false, primed = false, pollStore = null;
    // 会话号：session 在登录、切店、退出、登录失效时加一，在途的轮询发现变了就作废，不再弹提醒。
    // authSes 只在登录、退出、登录失效时加一：已排队的小票切店后照常打完，退出后不再用旧登录打印
    let session = 0, authSes = 0;

    const poll = async () => {
      if (!storeId.value || !can('orders')) return;
      if (polling) return;  // 上一次还没返回就不再发，避免同一批订单响铃、打印两次
      polling = true;
      const sid = storeId.value, ses = session, aus = authSes;
      try {
        const r = await api.get('/api/orders/new', { store_id: sid, after_id: lastId });
        if (ses !== session || !user.value || sid !== storeId.value || sid !== pollStore) return;  // 中途退出或切换了门店，丢弃这次结果
        pending.value = r.pending_count;
        // 第一次只记下当前最新单号（打开页面之前的订单不重复响铃打印，在“待接单”里处理）
        const fresh = primed ? r.orders.filter(o => o.status !== 'cancelled') : [];
        primed = true;
        lastId = r.last_id;
        if (fresh.length) {
          tick.value++;
          if (settings.sound) { beep(3); speak('您有' + fresh.length + '个新订单'); }
          const autoPrint = settings.autoPrintOnline && cur.value.print_mode !== 'agent' && canPrintHere();
          const t = showNewToast(fresh, autoPrint);
          if (autoPrint) {
            for (const o of fresh) printing = printing.then(async () => {
              if (aus !== authSes || !user.value) return;  // 已退出，不再用旧登录打印
              try { await printOrder(o.id, false); markPrinted(t, true); } catch (e) { markPrinted(t, false); }
            });
          }
        }
      } catch (e) {} finally { polling = false; }
    };
    // 新扫码订单提醒：右上角卡片，点“去接单”到订单页。新订单另起一张，最新的在最上面。
    // 要自动打印的，打印结果出来后才开始 15 秒倒计时。正在打印和打印失败的卡片一直留着：
    // 不会被新订单挤掉，“去接单”、切店也不清，只有店员点 × 或退出登录才关。
    // 桌面软件直接出票，能知道打印成功；网页版只能打开浏览器打印对话框，看不出店员点的是打印还是取消
    const toasts = ref([]); let toastSeq = 0;
    const timers = new Map();
    const where = (o) => ((o.area_name || '') + ' ' + (o.location_note || '')).trim();
    const busyToast = (t) => t.failed > 0 || (t.toPrint > 0 && t.printed + t.failed < t.toPrint);
    const closeToast = (t) => { clearTimeout(timers.get(t.id)); timers.delete(t.id); toasts.value = toasts.value.filter(x => x.id !== t.id); };
    const hideToast = () => { timers.forEach(clearTimeout); timers.clear(); toasts.value = []; };
    const closePlainToasts = (pred) => toasts.value.filter(t => !busyToast(t) && (!pred || pred(t))).forEach(closeToast);
    const countdown = (id) => { clearTimeout(timers.get(id)); timers.set(id, setTimeout(() => closeToast({ id }), 15000)); };
    const MAX_PLAIN = 4;  // 普通提醒最多叠 4 张，多了挤掉最早的普通提醒；打印中、打印失败的不计、不挤
    const showNewToast = (list, printing) => {
      const n = list.reduce((a, o) => a + (o.item_count || 0), 0), amt = list.reduce((a, o) => a + o.payable_amount, 0);
      const t = list.length === 1
        ? { id: ++toastSeq, title: '新扫码订单' + (where(list[0]) ? ' · ' + where(list[0]) : ''), base: n + ' 件 · ¥' + yuan(amt) }
        : { id: ++toastSeq, title: list.length + ' 个新扫码订单', base: list.map(where).filter(Boolean).join('、') + ' · 共 ¥' + yuan(amt) };
      Object.assign(t, { toPrint: printing ? list.length : 0, printed: 0, failed: 0, browser: !deskInfo, storeId: storeId.value, storeName: cur.value.name || '' });
      let plain = 0;
      const all = [t, ...toasts.value].filter(x => busyToast(x) || ++plain <= MAX_PLAIN);
      toasts.value.filter(x => !all.includes(x)).forEach(x => { clearTimeout(timers.get(x.id)); timers.delete(x.id); });
      toasts.value = all;
      if (!t.toPrint) countdown(t.id);
      return t.id;
    };
    const markPrinted = (id, ok) => {
      const t = toasts.value.find(x => x.id === id);
      if (!t) return;  // 卡片已关掉
      if (ok) t.printed++; else t.failed++;
      if (t.printed + t.failed < t.toPrint) return;  // 这批还没打完
      if (t.failed) clearTimeout(timers.get(id)); else countdown(id);  // 打印失败不自动消失
    };
    const otherStore = (t) => t.storeId !== storeId.value;
    const toastTitle = (t) => t.title + (otherStore(t) && t.storeName ? '（' + t.storeName + '）' : '');
    const toastSub = (t) => {
      if (!t.toPrint) return t.base;
      if (t.failed) return t.base + ' · ' + (t.failed < t.toPrint ? t.failed + ' 张' : '') + '小票打印失败，请到' + (otherStore(t) && t.storeName ? t.storeName : '') + '订单页补打';
      if (t.printed < t.toPrint) return t.base + ' · 正在打印小票…';
      return t.base + (t.browser ? ' · 已打开打印对话框' : ' · 小票已打印');
    };
    // 收款框等弹窗开着时不切页，免得把收银界面卸掉、打断收款
    const dialogOpen = () => [...document.querySelectorAll('.el-overlay')].some(e => getComputedStyle(e).display !== 'none');
    const goOrders = () => {
      if (dialogOpen()) return ElMessage.warning('请先完成或取消当前操作，再去接单');
      closePlainToasts((t) => !otherStore(t)); tab.value = 'orders';  // 正在打印、打印失败的留着
    };
    const meOpen = ref(false);
    // 切店：上一家店的普通提醒关掉；正在打印、打印失败的留着，并标明原门店
    const startPoll = () => { session++; closePlainToasts(); clearInterval(timer); lastId = 0; primed = false; pollStore = storeId.value; poll(); timer = setInterval(poll, 5000); };
    const afterLogin = async () => {
      authSes++; hideToast();
      stores.value = await api.get('/api/stores');
      const saved = pref('store', null);
      storeId.value = stores.value.find(s => s.id === saved) ? saved : (stores.value[0] || {}).id || null;
      tab.value = can('pos') ? 'pos' : 'orders';
      startPoll();
      aiOn.value = !!(window.ShouyinAssistant && await ShouyinAssistant.mount({ storeId: () => storeId.value, touch: true, fab: false }));
    };
    // 智能助手：顶栏按钮打开右侧面板（不放右下角浮动按钮，免得挡住收款按钮）
    const aiOn = ref(false);
    const openAi = () => ShouyinAssistant.open();
    const aiOff = () => { aiOn.value = false; window.ShouyinAssistant && ShouyinAssistant.unmount(); };
    const switchStore = () => { setPref('store', storeId.value); startPoll(); };
    // 手动同步：重新拿门店设置、账号权限，并让当前页面重新拉商品 / 订单 / 库存（不清购物车、不退出登录）
    const syncN = ref(0), syncing = ref(false);
    // 页面引用的 js/css 版本号（如 store.js?v=32）；服务器上的版本号变了，说明收银页有更新
    const assetVers = (html) => (html.match(/[\w.-]+\.(?:js|css)\?v=\d+/g) || []).sort().join(',');
    const sync = async () => {
      syncing.value = true;
      try {
        // 收银页本身有新版本：直接刷新页面（购物车、登录都会保留），不用重开软件或按 Ctrl+R
        try {
          const html = await (await fetch('/web/store/?_=' + Date.now(), { cache: 'no-store' })).text();
          if (assetVers(html) && assetVers(html) !== assetVers(document.documentElement.innerHTML)) {
            try { sessionStorage.setItem('shouyin_synced', '1'); } catch (e) {}
            location.reload();
            return;
          }
        } catch (e) {}  // 拿不到页面就只同步数据
        const [st, me] = await Promise.all([api.get('/api/stores'), api.get('/api/auth/me')]);
        stores.value = st; user.value = me;
        syncN.value++; tick.value++; poll();
        ElMessage.success('已同步');
      } catch (e) { err(e); } finally { syncing.value = false; }
    };
    try { if (sessionStorage.getItem('shouyin_synced')) { sessionStorage.removeItem('shouyin_synced'); setTimeout(() => ElMessage.success('已同步，收银页已更新到最新版本'), 600); } } catch (e) {}
    const login = async () => {
      busy.value = true;
      try {
        const r = await api.post('/api/auth/login', lf); api.setToken(r.token); user.value = r.user; await afterLogin();
        if (r.weak_password) ElMessage({ type: 'warning', duration: 8000, showClose: true, message: '这个账号还在用默认或过于简单的密码，请点右上角头像，选“修改密码”' });
      } catch (e) { err(e); } finally { busy.value = false; }
    };
    const logout = async () => {
      try {
        await ElMessageBox.confirm('确定退出登录吗？退出后需要重新输入账号密码。', '退出登录',
          { confirmButtonText: '退出', cancelButtonText: '取消', type: 'warning', customClass: 'big-confirm' });
      } catch (e) { return; }
      api.setToken(''); user.value = null; clearInterval(timer); session++; authSes++; hideToast(); aiOff();
    };
    // 自己改密码：旧密码 + 两次新密码。忘记密码找管理员在后台“账号与权限”里重置
    const pw = reactive({show:false, busy:false, old:'', next:'', again:''});
    const changePw = () => { pw.show=true; };
    const savePw = async () => {
      if (!pw.old || pw.next.length < 6 || pw.next !== pw.again) return ElMessage.warning('请核对当前密码和两次新密码，新密码至少 6 位');
      if (pw.busy) return;
      pw.busy=true;
      try {
        const r = await api.post('/api/auth/password',{old_password:pw.old, new_password:pw.next});
        api.setToken(r.token); pw.show=false; ElMessage.success('密码已修改');
      } catch(e){err(e);} finally {pw.busy=false;}
    };
    window.onUnauthorized = () => { user.value = null; clearInterval(timer); session++; authSes++; hideToast(); aiOff(); };
    // Alt+1~3 切换收银 / 订单 / 交班
    const tabOk = { pos: () => can('pos'), orders: () => can('orders') || can('pos'), shift: () => can('pos') };
    const onKey = (e) => {
      if (!user.value || msgBoxOpen()) return;
      const m = /^Alt\+([1-3])$/.exec(ShouyinKeys.combo(e));
      if (!m) return;
      const t = ['pos', 'orders', 'shift'][m[1] - 1];
      e.preventDefault();
      if (tabOk[t]()) tab.value = t;
    };
    window.addEventListener('keydown', onKey);
    const openDeskSettings = () => desk && desk.openSettings();
    const openDisplay = () => window.open('/web/display/', 'shouyin-display', 'popup,width=1024,height=768');
    const deskTest = async () => { try { await desk.testPrint(); ElMessage.success('测试页已发送'); } catch (e) { err(e); } };
    const deskDrawer = () => openDrawer(false);
    onMounted(async () => { if (api.token()) { try { user.value = await api.get('/api/auth/me'); await afterLogin(); } catch (e) {} } });
    onUnmounted(() => { clearInterval(timer); clearInterval(clockTimer); window.removeEventListener('keydown', onKey); });
    return { aiOn, openAi, icon, user, lf, busy, stores, storeId, storeName, cur, tab, pending, tick, clock, settings, can, pw, savePw, login, logout, changePw, switchStore, sync, syncN, syncing, meOpen, toasts, toastSub, toastTitle, otherStore, closeToast, goOrders,
      desk: deskInfo, openDeskSettings, openDisplay, deskTest, deskDrawer, tabKeys: K.TAB_KEYS, toggleOsk };
  },
};

createApp(App).use(ElementPlus, { locale: ElementPlusLocaleZhCn }).mount('#app');
