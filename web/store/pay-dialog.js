// 优惠（打折 / 调低应收）+ 收款，收银和订单收款共用
const PayDialog = {
  // storeId + onOnline：收银时传，微信 / 支付宝开通后走在线收款（付成功才开单），onOnline 收到开好的订单
  props: ['modelValue', 'user', 'lines', 'title', 'onPay', 'storeId', 'onOnline', 'remark', 'checkoutId', 'saveAttempt', 'clearAttempt', 'onState'],
  emits: ['update:modelValue'],
  template: `
  <el-dialog :model-value="modelValue" :before-close="closeDlg" :close-on-click-modal="false" :close-on-press-escape="!locked" :title="title || '收款'" width="min(900px, 96vw)" class="paybox" @open="reset" @opened="focusReceived">
    <div class="pay-grid">
      <div class="pay-l" :inert="locked || undefined">
        <div class="total">
          <div class="k">本次应收</div>
          <div class="v money">¥{{yuan(q.payable_amount)}}</div>
          <div class="s">商品金额 ¥{{yuan(q.original_amount)}}<span v-if="q.discount_amount"> · 优惠 −¥{{yuan(q.discount_amount)}}</span></div>
        </div>
        <div v-if="canDiscount" class="opt"><div class="ol">打折</div>
          <div class="chips"><button v-for="r in [95,90,88,85,80]" :key="r" type="button" class="chip" :class="{on: rate===r}" @click="rate = rate===r ? null : r">{{r/10}} 折</button>
            <span class="field sm" :class="{on: field==='rate'}" @click="pickField('rate')"><el-input ref="rateRef" v-model="rateInput" data-no-osk inputmode="decimal" placeholder="自定" @focus="field='rate'" @change="applyRate" /><i>折</i></span></div></div>
        <div v-if="canAdjust" class="opt"><div class="ol">改应收</div>
          <div class="chips"><button type="button" class="chip" @click="roundDown(100)">抹零头</button><button type="button" class="chip" @click="roundDown(1000)">抹到十元</button>
            <span class="field sm" :class="{on: field==='payable'}" @click="pickField('payable')"><el-input ref="payableRef" v-model="payableInput" data-no-osk inputmode="decimal" placeholder="不改" @focus="field='payable'" @change="quote" /><i>元</i></span></div></div>
        <div v-if="limitText" class="pay-note">{{limitText}}；只影响本单，不改商品价格</div>
        <div class="opt"><div class="ol">收款方式</div>
          <div class="methods"><button v-for="(t,k) in methods" :key="k" type="button" class="m" :class="{on: method===k}" :disabled="locked" @click="method=k; field='received'"><span>{{t}}</span></button></div>
        </div>
      </div>
      <div class="pay-r">
        <template v-if="method==='cash'">
          <div class="field big" :class="{on: field==='received'}" @click="pickField('received')"><span class="fl">实收现金</span>
            <el-input ref="receivedRef" v-model="received" data-no-osk inputmode="decimal" :placeholder="yuan(q.payable_amount)" @focus="field='received'" /><i>元</i></div>
          <div class="quickcash"><button v-for="v in quick" :key="v" type="button" class="chip" :class="{on: received===v}" @click="received = v; field = 'received'">¥{{v}}</button></div>
          <div class="change"><span>找零</span><b class="money">¥{{change}}</b></div>
        </template>
        <div v-else-if="online" class="olpay">
          <template v-if="ol.unknown">
            <div class="ol-err">{{ol.msg}}</div>
            <el-button size="large" type="primary" :loading="ol.busy" @click="recover">查询原交易</el-button>
          </template>
          <template v-else-if="!ol.txn">
            <div class="ol-t">扫顾客付款码</div>
            <el-input ref="codeRef" v-model="ol.code" data-no-osk size="large" placeholder="用扫码枪扫顾客手机上的付款码" @keydown.enter.prevent.stop="startOnline('code')" />
            <div class="ol-or">或</div>
            <el-button size="large" :loading="ol.busy" @click="startOnline('qr')">出{{methods[method]}}收款码，顾客扫码付</el-button>
            <div v-if="ol.msg" class="ol-err">{{ol.msg}}</div>
          </template>
          <template v-else>
            <img v-if="ol.qr" :src="ol.qr" class="ol-qr" alt="收款码">
            <div class="ol-t">{{ol.qr ? '请顾客用' + methods[ol.txn.provider] + '扫码付款' : '等待顾客在手机上确认付款'}}</div>
            <div class="ol-s"><span class="spin"></span>¥{{yuan(ol.txn.amount)}}　正在等待付款结果</div>
            <div v-if="ol.msg" class="ol-err">{{ol.msg}}</div>
            <el-button size="large" @click="cancelOnline">不收了</el-button>
            <el-button v-if="chan[ol.txn.provider] && chan[ol.txn.provider].mode === 'mock'" size="large" text @click="mockPay">模拟顾客付款</el-button>
          </template>
        </div>
        <div v-else class="nocash">请确认顾客已通过<b>{{methods[method]}}</b>付款，再点“确认收款”。<br>目前是店员确认后记账，不是在线支付。</div>
        <div v-if="!online" class="pad">
          <button v-for="k in PAD" :key="k" type="button" tabindex="-1" class="pk" :class="'pk-' + ({back: 'fn', clear: 'fn', ok: 'ok'}[k] || 'n')" :data-k="k" @pointerdown.prevent @mousedown.prevent @click="padPress(k)">{{ {back: '⌫', clear: '清空', ok: field === 'received' ? '收款' : '确定'}[k] || k }}</button>
        </div>
      </div>
    </div>
    <template #footer><span class="muted keyhint"><kbd>Enter</kbd> 确认收款　<kbd>Esc</kbd> 取消</span><el-button size="large" class="pay-cancel" @click="closeDlg">取消</el-button>
      <el-button v-if="!online" size="large" type="primary" class="pay-ok" :loading="busy || quoting > 0" :disabled="!!qErr" @click="submit">确认收款 ¥{{yuan(q.payable_amount)}}</el-button></template>
  </el-dialog>`,
  setup(props, { emit }) {
    const q = reactive({ original_amount: 0, payable_amount: 0, discount_amount: 0 }), qErr = ref('');
    const rate = ref(null), rateInput = ref(''), payableInput = ref(''), method = ref('cash'), received = ref(''), busy = ref(false);
    const receivedRef = ref(null), rateRef = ref(null), payableRef = ref(null), codeRef = ref(null);
    // ----- 在线收款 -----
    const chan = ref({});
    if (props.storeId !== undefined) api.get('/api/pay/channels').then(r => { chan.value = r; }).catch(() => {});
    const online = computed(() => !!props.onOnline && ['wechat', 'alipay'].includes(method.value)
      && Object.values(chan.value).some(c => c.mode !== 'off' && c.scenes.includes('micropay')));
    const ol = reactive({ unknown: false, txn: null, code: '', qr: '', msg: '', busy: false });
    const locked = computed(() => !!ol.txn || ol.unknown || ol.busy || busy.value);
    let attempt = '', polling = 0;
    const olReset = () => { attempt = ''; polling++; Object.assign(ol, { unknown: false, txn: null, code: '', qr: '', msg: '', busy: false }); };
    const focusCode = () => setTimeout(() => { if (codeRef.value) codeRef.value.focus(); }, 30);
    const olDone = async (t) => {
      polling++;
      attempt = '';
      if (t.status === 'paid') {
        if (!t.order) { olReset(); return props.onOnline(null, t); }
        const p = { payments: [{ method: t.provider, amount: t.amount }], change: 0, received: t.amount };
        olReset();
        return props.onOnline(t.order, p);
      }
      props.clearAttempt();
      ol.msg = (t.status === 'closed' ? '交易已关闭' : '付款失败') + (t.message ? '：' + t.message : '') + '，可以重扫或换方式';
      ol.txn = null; ol.qr = ''; ol.code = ''; focusCode();
    };
    const poll = async (my) => {
      const until = Date.now() + 180000;
      while (my === polling && ol.txn && Date.now() < until) {
        await new Promise(r => setTimeout(r, 2000));
        if (my !== polling || !ol.txn) return;
        try { const t = await api.get('/api/pay/pos/txns/' + ol.txn.id); if (my === polling && t.status !== 'pending') return olDone(t); } catch (e) { /* 网络抖一下接着查 */ }
      }
      if (my === polling && ol.txn) ol.msg = '顾客一直没有付款，可以点“不收了”';
    };
    const resumeTxn = async t => {
      ol.unknown=false;
      if (t.status !== 'pending') return olDone(t);
      ol.txn=t;
      poll(++polling);
      if (t.code_url) {
        const qr=qrcode(0,'M'); qr.addData(t.code_url); qr.make(); ol.qr=qr.createDataURL(6,8);
      }
    };
    const recover = async () => {
      if (!attempt || ol.busy) return;
      ol.busy=true;
      try {
        await resumeTxn(await api.post('/api/pay/pos/recover', {store_id:props.storeId, request_id:attempt, checkout_id:props.checkoutId}));
      } catch(e) { ol.msg='结果未知，请联网查原交易，勿重复收款。'+e.message; }
      finally { ol.busy=false; }
    };
    const startOnline = async (kind) => {
      if (locked.value) return;
      const code = String(ol.code || '').trim();
      if (kind === 'code' && !code) return focusCode();
      ol.busy = true; ol.msg = '';
      try {
        if (!(await settle())) { ol.msg = qErr.value || '金额还没算好，请稍等'; return; }
        if (!attempt) {
          const id = rid();
          props.saveAttempt(id, false);
          attempt = id;
        }
        const t = await api.post('/api/pay/pos/start', { store_id: props.storeId, lines: props.lines, discount_rate: q.discount_rate, payable: q.payable_amount, remark: props.remark || '',
          auth_code: kind === 'code' ? code : '', provider: kind === 'qr' ? method.value : '', request_id: attempt, checkout_id: props.checkoutId });
        await resumeTxn(t);
      } catch (e) {
        ol.code='';
        ol.unknown=!!attempt && !ol.txn;
        ol.msg=(ol.unknown ? '请先查原交易，勿重复收款。' : '') + e.message;
      }
      finally { ol.busy = false; }
    };
    const cancelOnline = async () => {
      if (ol.busy || ol.unknown || busy.value) return false;
      if (!ol.txn) return true;
      ol.busy = true;
      polling++;
      try {
        const t = await api.post('/api/pay/pos/txns/' + ol.txn.id + '/close');
        if (t.status === 'paid') { await olDone(t); return false; }
        props.clearAttempt(); olReset(); focusCode(); return true;
      } catch (e) { err(e); poll(++polling); return false; } finally { ol.busy = false; }
    };
    const mockPay = () => api.post('/api/pay/mock/' + ol.txn.out_no + '/pay').catch(err);
    const closeDlg = async () => { if (await cancelOnline()) { olReset(); emit('update:modelValue', false); } };
    watch(method, () => { olReset(); if (online.value) focusCode(); });
    const field = ref('received');  // 数字键盘当前输入到哪个框
    const focusReceived = () => setTimeout(() => { field.value = 'received'; if (method.value === 'cash' && receivedRef.value) receivedRef.value.focus(); }, 30);
    const pickField = (f) => { field.value = f; const r = { received: receivedRef, rate: rateRef, payable: payableRef }[f]; if (r && r.value) r.value.focus(); };
    const perms = computed(() => (props.user && props.user.permissions) || []);
    const canDiscount = computed(() => perms.value.includes('discount'));
    const canAdjust = computed(() => perms.value.includes('adjust_amount'));
    const limitText = computed(() => {
      const u = props.user || {}; const r = u.min_discount_rate || u.role_min_discount_rate; const a = u.max_adjust_amount != null ? u.max_adjust_amount : u.role_max_adjust_amount;
      const parts = []; if (r > 1) parts.push('最低 ' + r / 10 + ' 折'); if (a != null) parts.push('单笔最多调低 ' + yuan(a) + ' 元');
      return parts.length ? '你的权限：' + parts.join('，') : '';
    });
    // 算价：每次都记下用的是哪组折扣 / 应收，只采用最后一次的结果；收款前必须等算价完成且和当前输入一致
    let seq = 0, quotedKey = null;
    const inflight = new Set();  // 还没回来的算价请求
    const quoting = ref(0);
    const inputKey = () => JSON.stringify([rate.value, String(payableInput.value == null ? '' : payableInput.value).trim(), props.lines]);
    const quote = () => {
      const my = ++seq, key = inputKey();
      quoting.value++;
      const job = (async () => {
        try {
          let payable = null;
          if (String(payableInput.value == null ? '' : payableInput.value).trim() !== '') {
            payable = Shouyin.parseMoney(payableInput.value);
            if (payable === null) throw new Error('本次应收请填数字，例如 95 或 95.5');
          }
          if (rate.value !== null && !isFinite(rate.value)) throw new Error('折扣请填数字，例如 8.5');
          const r = await api.post('/api/pos/quote', { lines: props.lines, discount_rate: rate.value, payable });
          if (my === seq) { Object.assign(q, r); qErr.value = ''; quotedKey = key; }
        } catch (e) { if (my === seq) { qErr.value = e.message; quotedKey = null; err(e); } }
        finally { quoting.value--; inflight.delete(job); }
      })();
      inflight.add(job);
      return job;
    };
    // 收款前把还没生效的输入（打了自定折扣没按“确定”、改应收框还没离开）先算进去，等算价结束
    const settle = async () => {
      const a = document.activeElement;
      if (a && a.closest && a.closest('.paybox') && a.tagName === 'INPUT') a.blur();  // 触发输入框的 change
      await Vue.nextTick();
      const typed = String(rateInput.value == null ? '' : rateInput.value).trim();
      if (typed && Math.round(parseFloat(typed) * 10) !== rate.value) { applyRate(typed); await Vue.nextTick(); }
      if (quotedKey !== inputKey()) quote();
      // 等所有还没回来的算价都结束（只等最后一个不行：旧请求更慢时会原地空转，把页面卡死）
      while (inflight.size) await Promise.all([...inflight]);
      return !qErr.value && quotedKey === inputKey();
    };
    watch(rate, () => { rateInput.value = rate.value && ![95, 90, 88, 85, 80].includes(rate.value) ? rate.value / 10 : ''; payableInput.value = ''; quote(); });
    const applyRate = (v) => { rate.value = String(v == null ? '' : v).trim() ? Math.round(parseFloat(v) * 10) : null; };
    // 收款框内置数字键盘（触摸屏用）：输入到当前选中的框；“确定”应用折扣 / 改应收，“收款”直接确认收款
    const models = { received, rate: rateInput, payable: payableInput };
    const padPress = (k) => {
      const f = field.value, m = models[f];
      if (k === 'ok') {
        if (f === 'rate') applyRate(rateInput.value);
        else if (f === 'payable') quote();
        else return submit();
        return focusReceived();
      }
      m.value = padNext(m.value, k);
    };
    const reset = () => { olReset(); field.value = 'received'; rate.value = null; rateInput.value = ''; payableInput.value = ''; method.value = 'cash'; received.value = ''; quote(); };
    const roundDown = async (unit) => { payableInput.value = yuan(Math.floor(q.payable_amount / unit) * unit + (payableInput.value === '' ? 0 : 0)); await quote(); };
    const change = computed(() => { const r = Shouyin.parseMoney(received.value); return r !== null && r >= q.payable_amount ? yuan(r - q.payable_amount) : '0.00'; });
    const quick = computed(() => { const p = q.payable_amount / 100; return [...new Set([p, Math.ceil(p / 10) * 10, Math.ceil(p / 50) * 50, Math.ceil(p / 100) * 100])].map(v => v.toFixed(2)).slice(0, 4); });
    const submit = async () => {
      if (locked.value || online.value) return;
      busy.value = true;
      try { await doSubmit(); } finally { busy.value = false; }
    };
    const doSubmit = async () => {
      if (!(await settle())) return ElMessage.warning(qErr.value || '金额还没算好，请稍等再确认');
      const pay = { method: method.value, amount: q.payable_amount };
      if (method.value === 'cash') {
        const blank = String(received.value == null ? '' : received.value).trim() === '';
        const r = blank ? q.payable_amount : Shouyin.parseMoney(received.value);
        if (r === null) return ElMessage.warning('实收现金请填数字，例如 50 或 50.5');
        if (r < q.payable_amount) return ElMessage.warning('实收不足');
        pay.received = r;
      }
      // 等收款请求真正结束再放开按钮（emit 不会等处理函数，所以这里直接调用 onPay）
      if (props.onPay) await props.onPay({ payments: [pay], discount_rate: q.discount_rate, payable: q.payable_amount, change: pay.received ? pay.received - pay.amount : 0, received: pay.received || pay.amount });
    };
    // 键盘：F1 现金 F2 微信 F3 支付宝 F4 其他，回车确认收款（在折扣、改应收输入框里回车只是算价）
    const onKey = (e) => {
      if (!props.modelValue || e.isComposing || msgBoxOpen()) return;
      const c = K.combo(e);
      const m = { F1: 'cash', F2: 'wechat', F3: 'alipay', F4: 'other' }[c];
      if (m) { e.preventDefault(); if (locked.value) return; method.value = m; focusReceived(); return; }
      if (c === 'Escape' && ol.txn) { e.preventDefault(); e.stopPropagation(); cancelOnline(); return; }
      if (c === 'Enter' && online.value) return;
      if (c === 'Enter') {
        const own = (r) => r.value && r.value.input === e.target;
        if (own(rateRef) || own(payableRef)) return;
        e.preventDefault(); submit();
      }
    };
    // 顾客副屏：收款框开着时把应付、优惠、实收报给收银页
    watch(() => [props.modelValue, q.payable_amount, q.discount_amount, method.value, received.value], () => {
      if (!props.onState) return;
      if (!props.modelValue) return props.onState(null);
      const r = method.value === 'cash' ? Shouyin.parseMoney(received.value) : null;
      props.onState({ payable: q.payable_amount, discount: q.discount_amount, method: method.value, received: r });
    });
    onMounted(() => window.addEventListener('keydown', onKey, true));
    onUnmounted(() => { polling++; window.removeEventListener('keydown', onKey, true); });
    return { q, qErr, rate, rateInput, payableInput, method, received, busy, canDiscount, canAdjust, limitText, quote, reset, roundDown, change, quick, submit, yuan, methods: METHODS,
      receivedRef, rateRef, payableRef, focusReceived, quoting, field, pickField, applyRate, PAD, padPress,
      locked, recover, chan, online, ol, codeRef, startOnline, cancelOnline, mockPay, closeDlg };
  },
};
