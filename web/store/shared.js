// 门店工作台：收银、订单（新订单提示音 + 自动打印）、交班、库存
const { createApp, ref, reactive, computed, onMounted, onUnmounted, watch } = Vue;
const { api, yuan, toFen, rid, today, printReceipt, beep, speak, desk, deskInfo, printOpts, canPrintHere } = Shouyin;
const K = ShouyinKeys;
const { ElMessage, ElMessageBox } = ElementPlus;
const err = (e) => ElMessage.error(e.message || String(e));

function pref(key, def) { try { const v = localStorage.getItem('shouyin_pref_' + key); return v === null ? def : JSON.parse(v); } catch (e) { return def; } }
function setPref(key, v) { try { localStorage.setItem('shouyin_pref_' + key, JSON.stringify(v)); } catch (e) {} }

// 打印小助手模式下已发到小票机队列；否则在本机出票（桌面软件直接发给小票机，网页版用浏览器打印）
async function outPrint(r) { if (r && r.queued) ElMessage.success('已发送到小票机'); else await printReceipt(r); }
const printOrder = async (id, reprint) => outPrint(await api.post('/api/orders/' + id + '/print', { reprint: !!reprint, ...printOpts() }));
// 弹钱箱（只有桌面软件能用）
async function openDrawer(quiet) {
  if (!desk) { if (!quiet) ElMessage.info('开钱箱需要在桌面收银软件里使用'); return; }
  try { await desk.openDrawer(); } catch (e) { ElMessage.warning('钱箱没打开：' + (e.message || e)); }
}
const editable = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
const msgBoxOpen = () => !!document.querySelector('.el-message-box');

// 门店页自用的几个图标（公共图标表里没有的）
const EXTRA_ICONS = {
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 8 3 8H3s3-1 3-8"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  keyboard: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M7 13h.01M12 13h.01M17 13h.01M8 16h8"/>',
};
const icon = (n) => EXTRA_ICONS[n] ? Shouyin.icon('').replace('</svg>', EXTRA_ICONS[n] + '</svg>') : Shouyin.icon(n);

const METHODS = { cash: '现金', wechat: '微信', alipay: '支付宝', other: '其他' };
// 班次时间简写：2026-11-24 14:50:28 → 11-24 14:50；同一天下班只写时分，如 11-24 14:50 – 22:30
const shortTime = (t) => (t ? String(t).slice(5, 16) : '');
const timeRange = (r) => {
  if (!r.ended_at) return shortTime(r.started_at) + ' 起 · 当班中';
  const same = String(r.ended_at).slice(0, 10) === String(r.started_at).slice(0, 10);
  return shortTime(r.started_at) + ' – ' + (same ? String(r.ended_at).slice(11, 16) : shortTime(r.ended_at));
};
const PAD = ['7', '8', '9', 'back', '4', '5', '6', 'clear', '1', '2', '3', 'ok', '00', '0', '.'];
// 数字键盘输入金额：返回按下 k 之后的值，最多两位小数（ok 由各处自己处理）
const padNext = (v, k) => {
  v = String(v == null ? '' : v);
  if (k === 'back') return v.slice(0, -1);
  if (k === 'clear') return '';
  const n = (v === '0' && k !== '.' ? '' : v || (k === '.' ? '0' : '')) + k;
  return /^\d+(\.\d{0,2})?$/.test(n) ? n : v;
};

// 收银和换货使用同一套字母数字键盘、商品搜索和规格选择。
const keys = (str) => str.split('').map(k => ({ k }));
const KB = [
  [...keys('1234567890'), { k: 'back', w: 1.5 }],
  [{ gap: 0.5 }, ...keys('qwertyuiop'), { gap: 1 }],
  [{ gap: 0.75 }, ...keys('asdfghjkl'), { k: 'enter', w: 1.75 }],
  [{ gap: 1.25 }, ...keys('zxcvbnm'), { k: 'clear', w: 2 }, { gap: 1.25 }]];
const PosKeyboard = {
  props: ['space'],
  emits: ['press'],
  template: `
    <div class="kb" @pointerdown.prevent @mousedown.prevent>
      <div v-for="(r, i) in KB" :key="i" class="kb-row">
        <template v-for="(k, j) in r" :key="j">
          <span v-if="k.gap" class="kb-gap" :style="{flexGrow: k.gap}"></span>
          <button v-else type="button" tabindex="-1" class="kb-k" :class="'kb-' + (k.k.length > 1 ? k.k : 'c')" :style="{flexGrow: k.w || 1}" :data-k="k.k" @click="$emit('press', k.k)">{{ {back: '⌫', clear: '清空', enter: '确认'}[k.k] || k.k.toUpperCase() }}</button>
        </template>
      </div>
      <button v-if="space" type="button" tabindex="-1" class="kb-k" @click="$emit('press', ' ')">空格</button>
    </div>`,
  setup: () => ({ KB }),
};

const matchKw = (p, t) => {
  const k = t.toLowerCase();
  return p.name.toLowerCase().includes(k) || (p.mnemonic || '').includes(k) || (p.code || '').toLowerCase().includes(k)
    || p.skus.some(s => (s.barcode || '').startsWith(t) || (s.name !== '默认' && s.name.toLowerCase().includes(k)));
};
const priceText = (p) => {
  const ps = p.skus.map(s => s.price), a = Math.min(...ps), b = Math.max(...ps);
  return a === b ? yuan(a) : yuan(a) + ' 起';
};
const barcodeMatches = async (code) => {
  const r = await api.get('/api/products/by-barcode/' + encodeURIComponent(code));
  return (r.matches || [r]).map(m => ({ product: m.product, sku: m.product.skus.find(s => s.id === m.sku_id) })).filter(m => m.sku);
};
const PickDialog = {
  props: ['modelValue', 'product', 'matches', 'shortcuts'],
  emits: ['update:modelValue', 'pick'],
  template: `
    <el-dialog :model-value="modelValue" @update:model-value="$emit('update:modelValue', $event)"
      :title="matches ? '这个条码对应多个规格，请选择' : undefined" :width="width" class="pick-dlg">
      <template v-if="!matches" #header><span class="pick-title">{{product && product.name}}</span></template>
      <div class="pick-grid">
        <button v-for="({product: p, sku: s}, i) in options" :key="s.id" type="button" class="pick" @click="$emit('pick', p, s); $emit('update:modelValue', false)">
          <div class="pimg" :style="bg(s.image || p.image)"><template v-if="!(s.image || p.image)"><svg class="ph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg></template></div>
          <div class="pn">{{matches ? p.name : s.name}}</div><div v-if="matches && s.name !== '默认'" class="ps">{{s.name}}</div>
          <div class="pp">¥{{yuan(s.price)}}</div>
        </button>
      </div>
    </el-dialog>`,
  setup(props) {
    const options = computed(() => props.matches || (props.product ? props.product.skus.map(sku => ({ product: props.product, sku })) : []));
    // 每格约 200px，一行最多 4 个。
    const width = computed(() => Math.min(4, Math.max(2, options.value.length)) * 196 + 72 + 'px');
    const bg = (img) => (img ? { backgroundImage: 'url(' + JSON.stringify(Shouyin.thumb(img, 200)) + ')' } : {});
    return { options, width, bg, yuan };
  },
};
