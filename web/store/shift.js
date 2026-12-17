// ---------------- 交班汇总 ----------------
const Shift = {
  props: ['storeId', 'user', 'sync'],
  template: `
  <div class="ws-body shiftpage">
    <section class="spane grow">
      <template v-if="cur">
        <div class="sp-head"><div><h2>当班中 · {{cur.cashier}}</h2><div class="muted">{{shortTime(cur.started_at)}} 开班 · 备用金 ¥{{yuan(cur.opening_cash)}}</div></div><el-button size="large" @click="loadCur">刷新</el-button></div>
        <div class="kpis">
          <div><span>本班单数</span><b>{{cur.orders}}</b></div>
          <div><span>本班净收</span><b>¥{{yuan(cur.net)}}</b></div>
          <div><span>换货补差 / 退差</span><b class="sm">+¥{{yuan(cur.exchange_pay || 0)}} / −¥{{yuan(cur.exchange_refund || 0)}}</b></div>
        </div>
        <el-table :data="Object.values(cur.methods)">
          <el-table-column prop="method_text" label="方式" />
          <el-table-column prop="pay_count" label="收款笔数" align="right" />
          <el-table-column label="收款" align="right"><template #default="{row}">¥{{yuan(row.pay)}}</template></el-table-column>
          <el-table-column label="退款" align="right"><template #default="{row}">¥{{yuan(row.refund)}}</template></el-table-column>
          <el-table-column v-if="cur.exchange_pay || cur.exchange_refund" label="其中换货补差 / 退差" width="170" align="right"><template #default="{row}">{{yuan(row.exchange_pay)}} / {{yuan(row.exchange_refund)}}</template></el-table-column>
          <el-table-column label="净额" align="right"><template #default="{row}"><b>¥{{yuan(row.pay - row.refund)}}</b></template></el-table-column>
        </el-table>
      </template>
      <template v-else-if="last">
        <div class="sp-head"><div><h2>交班完成</h2><div class="muted">{{timeRange(last)}}</div></div></div>
        <div class="kpis">
          <div><span>单数</span><b>{{last.orders}}</b></div><div><span>净收</span><b>¥{{yuan(last.net)}}</b></div>
          <div v-if="last.exchange_pay || last.exchange_refund"><span>换货补差 / 退差</span><b class="sm">¥{{yuan(last.exchange_pay)}} / ¥{{yuan(last.exchange_refund)}}</b></div>
          <div><span>应有 / 实点现金</span><b class="sm">¥{{yuan(last.expected_cash)}} / ¥{{yuan(last.counted_cash)}}</b></div>
          <div><span>差额</span><b :style="{color: last.cash_diff ? 'var(--danger)' : 'var(--success)'}">{{ last.cash_diff === 0 ? '0' : (last.cash_diff > 0 ? '长 ' : '短 ') + yuan(Math.abs(last.cash_diff)) }}</b></div>
        </div>
      </template>
      <div class="sp-sec">我的交班记录</div>
      <el-table :data="history">
        <el-table-column label="时间" min-width="200"><template #default="{row}">{{timeRange(row)}}</template></el-table-column>
        <el-table-column prop="orders" label="单数" width="70" align="right" />
        <el-table-column label="净收" width="110" align="right"><template #default="{row}">¥{{yuan(row.net)}}</template></el-table-column>
        <el-table-column label="备用金" width="100" align="right"><template #default="{row}">¥{{yuan(row.opening_cash)}}</template></el-table-column>
        <el-table-column label="应有 / 实点" width="170" align="right"><template #default="{row}">{{yuan(row.expected_cash)}} / {{row.counted_cash == null ? '—' : yuan(row.counted_cash)}}</template></el-table-column>
        <el-table-column label="差额" width="90" align="right"><template #default="{row}"><span v-if="row.cash_diff != null" :style="{color: row.cash_diff ? 'var(--danger)' : ''}">{{ row.cash_diff > 0 ? '+' : '' }}{{yuan(row.cash_diff)}}</span></template></el-table-column>
      </el-table>
    </section>
    <section v-if="loaded" class="spane side">
      <template v-if="cur">
        <h2>交班</h2>
        <div class="calc">
          <div><span>备用金</span><span>¥{{yuan(cur.opening_cash)}}</span></div>
          <div><span>＋ 现金收款</span><span>¥{{yuan(cashOf('pay'))}}</span></div>
          <div><span>− 现金退款</span><span>¥{{yuan(cashOf('refund'))}}</span></div>
          <div class="t"><b>钱箱应有现金</b><b>¥{{yuan(cur.expected_cash)}}</b></div>
        </div>
        <label class="bigfield"><span>实点现金</span><el-input v-model="counted" data-no-osk inputmode="decimal" placeholder="点钱箱后填" /><i>元</i></label>
        <div v-if="diff !== null" class="diffbox" :class="{bad: diff !== 0}"><span>差额</span><b>{{ diff === 0 ? '¥0.00 · 刚好' : (diff > 0 ? '长款 ¥' + yuan(diff) : '短款 ¥' + yuan(-diff)) }}</b></div>
        <el-input v-model="remark" size="large" placeholder="备注：差额原因等，选填" />
        <div class="pad"><button v-for="k in PAD" :key="k" type="button" tabindex="-1" class="pk" :class="'pk-' + ({back: 'fn', clear: 'fn', ok: 'ok'}[k] || 'n')" @pointerdown.prevent @mousedown.prevent @click="k === 'ok' ? closeShift() : (counted = padNext(counted, k))">{{ {back: '⌫', clear: '清空', ok: '交班'}[k] || k }}</button></div>
      </template>
      <template v-else>
        <h2>开班</h2>
        <label class="bigfield"><span>备用金</span><el-input v-model="opening" data-no-osk inputmode="decimal" placeholder="0" /><i>元</i></label>
        <div class="pad"><button v-for="k in PAD" :key="k" type="button" tabindex="-1" class="pk" :class="'pk-' + ({back: 'fn', clear: 'fn', ok: 'ok'}[k] || 'n')" @pointerdown.prevent @mousedown.prevent @click="k === 'ok' ? openShift() : (opening = padNext(opening, k))">{{ {back: '⌫', clear: '清空', ok: '开班'}[k] || k }}</button></div>
      </template>
    </section>
  </div>`,
  setup(props) {
    const cur = ref(null), loaded = ref(false), opening = ref(''), counted = ref(''), remark = ref(''), busy = ref(false), last = ref(null), history = ref([]);
    const parse = (v) => Shouyin.parseMoney(v);
    const diff = computed(() => { if (!cur.value || String(counted.value).trim() === '') return null; const c = parse(counted.value); return c === null ? null : c - cur.value.expected_cash; });
    const loadCur = async () => { try { cur.value = (await api.get('/api/shifts/current', { store_id: props.storeId })).shift; loaded.value = true; } catch (e) { err(e); } };
    const loadHistory = async () => { try { history.value = (await api.get('/api/shifts', { store_id: props.storeId, mine: true })).slice(0, 20); } catch (e) {} };
    const openShift = async () => {
      const v = String(opening.value).trim() === '' ? 0 : parse(opening.value);
      if (v === null) return ElMessage.warning('备用金请填数字，没有填 0');
      busy.value = true;
      try { cur.value = await api.post('/api/shifts/open', { store_id: props.storeId, opening_cash: v }); last.value = null; ElMessage.success('已开班'); loadHistory(); }
      catch (e) { err(e); } finally { busy.value = false; }
    };
    const closeShift = async () => {
      try {
        if (offlineKeys(props.storeId+'_'+props.user.id).length)
          return ElMessage.warning('本机有未入账的离线现金，请先到收银页补传再交班');
      } catch(e) { return ElMessage.warning('无法核对本机离线收款，请检查浏览器存储'); }
      const c = parse(counted.value);
      if (String(counted.value).trim() === '' || c === null) return ElMessage.warning('请先点钱箱，填实点现金');
      await loadCur();
      const d = c - cur.value.expected_cash;
      try { await ElMessageBox.confirm(`应有现金 ¥${yuan(cur.value.expected_cash)}，实点 ¥${yuan(c)}，${d === 0 ? '没有差额' : (d > 0 ? '长款 ¥' + yuan(d) : '短款 ¥' + yuan(-d))}。确定交班吗？`, '交班', { type: d ? 'warning' : 'info' }); } catch (e) { return; }
      busy.value = true;
      try { last.value = await api.post('/api/shifts/' + cur.value.id + '/close', { counted_cash: c, remark: remark.value }); cur.value = null; counted.value = ''; remark.value = ''; opening.value = ''; ElMessage.success('已交班'); loadHistory(); }
      catch (e) { err(e); } finally { busy.value = false; }
    };
    onMounted(() => { loadCur(); loadHistory(); });
    watch(() => props.sync, () => { loadCur(); loadHistory(); });
    const cashOf = (k) => ((cur.value && cur.value.methods.cash) || {})[k] || 0;
    return { cur, loaded, opening, counted, remark, busy, last, history, diff, loadCur, openShift, closeShift, cashOf, shortTime, timeRange, PAD, padNext, yuan };
  },
};
