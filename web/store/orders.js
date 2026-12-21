// ---------------- 订单 ----------------
const Orders = {
  props: ['user', 'store', 'storeId', 'settings', 'pendingCount', 'tick', 'agent'],
  components: { PayDialog, PosKeyboard, PickDialog, HandlerDialog },
  template: `
  <div class="ws-body opage">
    <div class="olist-pane">
      <div class="chips">
        <button v-for="t in statusTabs" :key="t[0]" type="button" class="chip" :class="{on: status === t[0]}" @click="status = t[0]; cur = null; load()">{{t[1]}}<em v-if="t[2]" class="cn" :class="t[3]">{{t[2]}}</em></button>
      </div>
      <div class="otool">
        <el-select v-model="source" placeholder="全部来源" clearable size="large" style="flex:1 1 120px" @change="load"><el-option label="扫码点单" value="online" /><el-option label="门店收银" value="pos" /></el-select>
        <el-date-picker v-model="day" type="date" value-format="YYYY-MM-DD" placeholder="日期" size="large" style="flex:1 1 150px" @change="load" />
        <el-input v-model="kw" placeholder="单号 / 床号 / 电话" clearable size="large" style="flex:1 1 180px" @keyup.enter="load" @clear="load" />
        <el-button size="large" @click="load">刷新</el-button>
      </div>
      <div class="orders">
        <el-empty v-if="!rows.length" description="没有订单" />
        <div v-for="o in rows" :key="o.id" class="ocard" :class="[o.source, {pending: o.status==='pending', on: cur && cur.id === o.id}]" @click="open(o)">
          <div class="h"><span class="where"><span class="src" :class="o.source">{{o.source === 'online' ? '扫码点单' : '门店收银'}}</span><span v-if="o.source === 'online'" class="loc">{{ ((o.area_name || '') + ' ' + (o.location_note || '')).trim() }}</span></span>
            <b class="money">¥{{yuan(o.payable_amount)}}</b></div>
          <div class="goods">{{o.items.map(i => i.product_name + (i.sku_name !== '默认' ? '(' + i.sku_name + ')' : '') + ' × ' + i.qty).join('，')}}</div>
          <div class="f"><span class="muted">{{o.created_at.slice(5, 16)}} · {{o.no}}</span><span class="f-r"><span v-if="o.handler_pending" class="hd-miss">未选经办人</span><el-tag :type="tagType(o)" effect="light" round>{{o.status_text}} · {{o.pay_status_text}}</el-tag></span></div>
        </div>
      </div>
    </div>
    <div class="odetail">
      <el-empty v-if="!cur" description="点左边的订单查看详情" />
      <template v-else>
        <div class="od-head">
          <h2>{{ cur.source === 'online' ? (((cur.area_name || '') + ' ' + (cur.location_note || '')).trim() || '扫码点单') : '门店收银' }}
            <el-tag :type="tagType(cur)" effect="light" round>{{cur.status_text}} · {{cur.pay_status_text}}</el-tag></h2>
          <div class="muted">订单 {{cur.no}} · {{cur.source_text}} · {{cur.created_at.slice(5, 16)}} 下单</div>
        </div>
        <div class="od-meta">
          <div><span>收款</span><b>{{ payText(cur) }}</b></div>
          <div><span>实收</span><b>¥{{yuan(cur.paid_amount)}}</b></div>
          <div><span>已退</span><b :class="{neg: cur.refunded_amount}">{{ cur.refunded_amount ? '¥' + yuan(cur.refunded_amount) : '—' }}</b></div>
          <div><span>优惠</span><b>{{ cur.discount_amount ? '−¥' + yuan(cur.discount_amount) + (cur.discount_rate ? '（' + cur.discount_rate / 10 + ' 折）' : '') : '—' }}</b></div>
          <div><span>付款时间</span><b>{{ cur.paid_at ? cur.paid_at.slice(5, 16) : '—' }}</b></div>
          <div><span>{{ cur.cancelled_at ? '取消时间' : '完成时间' }}</span><b>{{ (cur.cancelled_at || cur.completed_at || '').slice(5, 16) || '—' }}</b></div>
          <div><span>件数</span><b>{{ cur.items.reduce((n, i) => n + i.qty, 0) }} 件 / {{ cur.items.length }} 种</b></div>
          <div class="od-hd"><span>经办人</span><b v-if="cur.handler_name">{{cur.handler_name}}</b><b v-else-if="cur.handler_pending" class="hd-miss">未选</b><b v-else>—</b>
            <el-button v-if="cur.status === 'completed' && (can('orders') || can('pos'))" size="small" @click="pickHandler">{{cur.handler_name ? '更换' : '选择'}}</el-button></div>
          <div v-if="cur.source === 'online' || cur.area_name || cur.location_note"><span>区域 / 位置</span><b>{{ ((cur.area_name || '') + ' ' + (cur.location_note || '')).trim() || '—' }}</b></div>
          <div v-if="cur.source === 'online' || cur.contact_phone"><span>电话</span><b>{{cur.contact_phone || '—'}}</b></div>
          <div v-if="cur.remark" class="wide"><span>备注</span><b class="neg">{{cur.remark}}</b></div>
          <div v-if="cur.cancel_reason" class="wide"><span>取消原因</span><b class="neg">{{cur.cancel_reason}}</b></div>
        </div>
        <div class="od-items">
          <el-table :data="cur.items">
            <el-table-column label="商品" min-width="200"><template #default="{row}"><b>{{row.product_name}}</b><el-tag v-if="row.added_at" size="small" type="info" style="margin-left:6px">换货</el-tag><div v-if="row.sku_name!=='默认'" class="muted">{{row.sku_name}}</div></template></el-table-column>
            <el-table-column v-if="midCols" label="单位" width="64" align="center"><template #default="{row}">{{row.unit || '—'}}</template></el-table-column>
            <el-table-column prop="qty" label="数量" width="64" align="right" />
            <el-table-column label="单价" width="96" align="right"><template #default="{row}">¥{{yuan(row.unit_price)}}</template></el-table-column>
            <el-table-column label="金额" width="100" align="right"><template #default="{row}">¥{{yuan(row.amount)}}</template></el-table-column>
            <el-table-column v-if="midCols" label="实付" width="100" align="right"><template #default="{row}">¥{{yuan(row.paid_share != null ? row.paid_share : row.amount)}}</template></el-table-column>
            <el-table-column label="已退换" width="72" align="right"><template #default="{row}"><span v-if="row.refunded_qty" class="neg">{{row.refunded_qty}}</span><span v-else class="muted">—</span></template></el-table-column>
            <el-table-column v-if="wideCols" label="注册证 / 批号" min-width="190"><template #default="{row}"><template v-if="row.medical_info && row.medical_info.reg_cert_no"><div class="mi">{{row.medical_info.reg_cert_no}}</div><div v-if="batchText(row.medical_info.batches)" class="muted mi">{{ batchText(row.medical_info.batches) }}</div></template><span v-else class="muted">—</span></template></el-table-column>
          </el-table>
        </div>
        <div v-if="cur.payments && cur.payments.length" class="od-pays">
          <div class="os-h">收退款记录</div>
          <div v-for="p in cur.payments" :key="p.id" class="od-pay">
            <span class="k" :class="p.kind">{{p.kind === 'refund' ? '退款' : '收款'}}</span>
            <span>{{p.method_text}}</span>
            <b>{{p.kind === 'refund' ? '−' : ''}}¥{{yuan(p.amount)}}</b>
            <span class="muted"><template v-if="p.change">实收 ¥{{yuan(p.received)}} · 找零 ¥{{yuan(p.change)}}</template></span>
            <span class="muted t">{{p.created_at.slice(5, 16)}}</span>
          </div>
        </div>
        <div class="od-sum"><span class="muted">商品 ¥{{yuan(cur.original_amount)}}<template v-if="cur.discount_amount"> · 优惠 −¥{{yuan(cur.discount_amount)}}</template><template v-if="cur.exchanges && cur.exchanges.length"> · 换货差价 {{ xSum >= 0 ? '+' : '−' }}¥{{yuan(Math.abs(xSum))}}</template><template v-if="cur.refunded_amount - xRefund"> · 已退 ¥{{yuan(cur.refunded_amount - xRefund)}}</template></span>
          <span>应收 <b>¥{{yuan(cur.payable_amount)}}</b></span></div>
      </template>
    </div>
    <aside v-if="cur" class="oside" aria-label="订单操作">
      <div class="od-btns">
        <button v-if="cur.status==='accepted' && ['paid','partial_refunded'].includes(cur.pay_status) && can('orders')" type="button" class="bigbtn ok" @click="act('complete')">确认已交付</button>
        <button v-if="cur.status==='pending' && can('orders')" type="button" class="bigbtn ok" @click="act('accept')">接单</button>
        <button v-if="cur.pay_status==='unpaid' && cur.status!=='cancelled' && can('orders')" type="button" class="bigbtn pri" @click="payDlg=true">收款</button>
        <button v-if="cur.pay_status==='unpaid' && cur.status!=='cancelled' && can('orders')" type="button" class="bigbtn" @click="openModify">修改订单</button>
        <button v-if="!cur.pending_refund && ['paid','partial_refunded'].includes(cur.pay_status) && can('orders') && cur.items.some(i => i.qty > i.refunded_qty)" type="button" class="bigbtn pri" @click="openExchange">售后换货</button>
        <button v-if="!cur.pending_refund && ['paid','partial_refunded'].includes(cur.pay_status) && can('refund')" type="button" class="bigbtn dng" @click="openRefund">退货退款</button>
        <button v-if="cur.pay_status==='unpaid' && cur.status!=='cancelled' && can('orders')" type="button" class="bigbtn dng" @click="cancel">取消订单</button>
        <button type="button" class="bigbtn" @click="print">{{cur.print_count ? '补打小票' : '打印小票'}}</button>
      </div>
      <div v-if="cur.pending_refund" class="od-x warn">
        退款请求未完成 ¥{{yuan(cur.pending_refund.amount)}} · {{cur.pending_refund.no}}
        <el-button v-if="cur.pending_refund.can_resume" :loading="repairing" @click="repairRefund()">恢复原退款</el-button>
        <span v-else>请联系原操作员核实，勿重复退款</span>
      </div>
      <div v-for="rf in (cur.refunds || []).filter(r=>r.settlement==='failed')" :key="rf.id" class="od-x warn">
        原路退款失败 · {{rf.no}} · ¥{{yuan(rf.amount)}}，请管理员核对渠道和现金记录
        <el-button v-if="user.is_admin && can('refund')" :loading="repairing" @click="repairRefund(rf)">登记已现金补退</el-button>
      </div>
      <template v-if="cur.exchanges && cur.exchanges.length">
        <div class="os-sec">换货单</div>
        <div v-for="e in cur.exchanges" :key="e.id" class="x-rec">
          <div><b>{{e.no}}</b><div class="muted">{{e.created_at.slice(5, 16)}} · <template v-if="e.diff > 0">补收 ¥{{yuan(e.diff)}}</template><template v-else-if="e.diff < 0">应退 ¥{{yuan(-e.diff)}}</template><template v-else>差价 0</template> · {{e.condition === 'good' ? '完好回库' : '进残次品库'}}</div></div>
          <el-button @click="printExchange(e)">补打凭证</el-button></div>
      </template>
      <div class="os-sec">订单记录</div>
      <el-timeline class="od-log"><el-timeline-item v-for="(l,i) in cur.logs" :key="i" :timestamp="l.created_at">{{l.action}} {{l.detail}}</el-timeline-item></el-timeline>
    </aside>
    <pay-dialog v-model="payDlg" :user="user" :lines="curLines" title="订单收款" @pay="collect" />
    <handler-dialog v-model="hdDlg" :store-id="storeId" :orders="cur ? [cur] : []" :me="user.id" @done="refresh" />
    <el-dialog v-model="why.show" title="取消订单" width="min(580px,96vw)" class="touch-dialog">
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <el-button v-for="k in ['顾客不要了','病房没人','缺货','重复下单','其他']" :key="k" :type="why.choice===k?'primary':''" @click="why.choice=why.choice===k?'':k">{{k}}</el-button>
      </div>
      <el-input v-if="why.choice==='其他'" v-model="why.text" placeholder="输入原因（可选）" style="margin-top:14px"/>
      <template #footer><el-button @click="why.show=false">返回</el-button><el-button type="danger" :loading="why.busy" @click="cancelNow">确认取消订单</el-button></template>
    </el-dialog>
    <el-dialog v-model="mDlg" title="修改订单" class="touch-dialog" width="min(900px,96vw)" top="6vh">
      <el-table :data="mLines" border size="small">
        <el-table-column label="商品"><template #default="{row}">{{row.name}}</template></el-table-column>
        <el-table-column label="规格" width="190"><template #default="{row}">
          <div v-if="row.skus.length > 1"><el-button v-for="k in row.skus" :key="k.id" :type="row.sku_id===k.id?'primary':''" @click="row.sku_id=k.id">{{k.name}} ¥{{yuan(k.price)}}</el-button></div>
          <span v-else>{{row.skus.length ? (row.skus[0].name === '默认' ? '—' : row.skus[0].name) : row.sku_name}}</span></template></el-table-column>
        <el-table-column label="数量" width="170"><template #default="{row}"><el-button aria-label="减少" @click="row.qty=Math.max(0,row.qty-1)">−</el-button> {{row.qty}} <el-button aria-label="增加" @click="row.qty=row.qty+1">＋</el-button></template></el-table-column>
        <el-table-column label="小计" width="80" align="right"><template #default="{row}">{{yuan(mPrice(row) * row.qty)}}</template></el-table-column>
      </el-table>
      <div style="display:flex;gap:8px;align-items:center;margin-top:10px">
        <el-select v-model="mAdd" filterable :filter-method="v => (mKw = v)" placeholder="添加商品：输入名称或拼音首字母" style="flex:1" @change="addLine">
          <el-option v-for="o in mOptions" :key="o.id" :label="o.label" :value="o.id" />
        </el-select>
      </div>
      <el-form label-width="60px" style="margin-top:12px"><el-form-item label="原因"><el-input v-model="mReason" placeholder="可不填，如：顾客要换尺码" /></el-form-item></el-form>
      <template #footer><span style="float:left;line-height:32px">修改后应收 <b>¥{{yuan(mTotal)}}</b></span><el-button @click="mDlg=false">取消</el-button><el-button type="primary" :loading="mBusy" @click="doModify">保存修改</el-button></template>
    </el-dialog>
    <el-dialog v-model="xDlg" title="售后换货" width="min(900px, 96vw)" top="4vh" class="xd"
      :show-close="!xBusy" :close-on-press-escape="!xBusy" :close-on-click-modal="false">
      <fieldset class="x-content" :disabled="xBusy">
      <div class="x-sec">退回商品</div>
      <div v-for="row in xBack" :key="row.id" class="x-row">
        <div class="x-name">{{row.name}}<span class="muted">可退换 {{row.max}} 件</span></div>
        <div class="qty"><button type="button" aria-label="减少退回数量" @click="row.qty = Math.max(0, (parseInt(row.qty) || 0) - 1)">−</button>
          <input v-model.number="row.qty" data-no-osk aria-label="退回数量" inputmode="none" @change="row.qty = Math.min(row.max, Math.max(0, parseInt(row.qty) || 0))" />
          <button type="button" aria-label="增加退回数量" @click="row.qty = Math.min(row.max, (parseInt(row.qty) || 0) + 1)">＋</button></div>
      </div>
      <div class="x-sec">更换产品</div>
      <div v-if="xAlternatives.length" class="x-grid">
        <button v-for="({product, sku}) in xAlternatives" :key="sku.id" type="button" class="x-card" @click="xAddLine(product, sku)">
          <span class="muted">{{product.name}}</span><strong>{{sku.name}}</strong><span>¥{{yuan(sku.price)}}</span>
        </button>
      </div>
      <div v-for="row in xNew" :key="row.sku_id" class="x-row">
        <div class="x-name">{{row.name}}<span class="muted">单价 ¥{{yuan(row.price)}}</span></div>
        <div class="qty"><button type="button" aria-label="减少换出数量" @click="xSetNewQty(row, (parseInt(row.qty) || 0) - 1)">−</button>
          <input v-model.number="row.qty" data-no-osk aria-label="换出数量" inputmode="none" @change="xSetNewQty(row, row.qty)" />
          <button type="button" aria-label="增加换出数量" @click="row.qty = (parseInt(row.qty) || 0) + 1">＋</button></div>
      </div>
      <el-button size="large" class="x-add" :aria-expanded="xSearch" @click="xToggleSearch">{{xSearch ? '收起商品搜索' : '＋ 换其他商品'}}</el-button>
      <div v-if="xSearch" ref="xSearchPanel" class="x-search">
        <div class="x-search-input" data-no-osk>
          <el-input v-model="xKw" size="large" inputmode="none" aria-label="搜索商品" placeholder="输入名称或拼音首字母" clearable @keydown.enter.prevent="xConfirmSearch" />
          <p v-if="xKw.trim() && !xOptions.length" class="muted">未找到匹配的商品</p>
        </div>
        <pos-keyboard @press="xSearchKey" />
        <div v-if="xOptions.length" class="x-grid">
          <button v-for="p in xOptions" :key="p.id" type="button" class="x-card" @click="xPickProduct(p)">
            <strong>{{p.name}}</strong><span class="muted">{{p.skus.map(s => s.name).join(' / ')}}</span><span>¥{{priceText(p)}}</span>
          </button>
        </div>
      </div>
      <div class="x-sec">退回商品状态</div>
      <div class="x-opts two">
        <button type="button" class="m" :class="{on: x.condition === 'good'}" :aria-pressed="x.condition === 'good'" @click="x.condition = 'good'">完好，可再次销售</button>
        <button type="button" class="m" :class="{on: x.condition === 'defective'}" :aria-pressed="x.condition === 'defective'" @click="x.condition = 'defective'">已拆封或破损</button>
      </div>
      <template v-if="xQ && xQ.diff">
        <div class="x-sec">{{xQ.diff > 0 ? '补收方式' : '退款方式'}}</div>
        <div class="x-opts"><button v-for="(t,k) in methods" :key="k" type="button" class="m" :class="{on: x.method === k}" :aria-pressed="x.method === k" @click="x.method = k">{{t}}</button></div>
      </template>
      <template v-if="can('adjust_amount') && xBody.items.length">
        <div class="x-sec">更换产品金额</div>
        <el-button size="large" class="x-amt" aria-label="更换产品金额" :aria-expanded="xAmountOpen" @click="xToggleAmount">{{x.amount || '现价 ' + yuan(xOriginal)}} 元</el-button>
        <div v-if="xAmountOpen" ref="xPad" class="x-amount-panel">
          <el-input v-model="xAmountDraft" data-no-osk inputmode="none" size="large" aria-label="输入更换产品金额" :placeholder="'现价 ' + yuan(xOriginal)" @keydown.enter.prevent="xAmountKey('ok')"><template #append>元</template></el-input>
          <div class="pad">
            <button v-for="k in PAD" :key="k" type="button" tabindex="-1" class="pk" :class="'pk-' + ({back: 'fn', clear: 'fn', ok: 'ok'}[k] || 'n')" :data-k="k" @pointerdown.prevent @mousedown.prevent @click="xAmountKey(k)">{{ {back: '⌫', clear: '清空', ok: '确定'}[k] || k }}</button>
          </div>
        </div>
      </template>
      <div class="x-sec">原因 <span class="muted">选填</span></div>
      <div class="x-opts x-reasons"><button v-for="t in xReasons" :key="t" type="button" class="m" :class="{on: x.reason === t}" :aria-pressed="x.reason === t" @click="xPickReason(t)">{{t}}</button></div>
      <div v-if="x.reason === '其他'" ref="xReasonPanel" class="x-reason-input" data-no-osk>
        <el-input ref="xReasonInput" v-model="xReasonText" size="large" aria-label="其他换货原因" placeholder="请输入其他原因" @focus="xReasonKeys = true" @keydown.enter.prevent="xReasonKeys = false" />
        <pos-keyboard v-if="xReasonKeys" space @press="xReasonKey" />
      </div>
      </fieldset>
      <template #footer>
        <div class="x-foot">
          <span v-if="xQ" class="x-sum" aria-live="polite">
            退回 ¥{{yuan(xQ.old_amount)}}　换出 ¥{{yuan(xQ.new_amount)}}　
            <template v-if="xQ.diff > 0">需补收 <b>¥{{yuan(xQ.diff)}}</b></template>
            <template v-else-if="xQ.diff < 0">需退还 <b>¥{{yuan(-xQ.diff)}}</b></template>
            <b v-else>无需补收或退还</b>
          </span>
          <span v-else class="muted" role="status">{{xErr || (xBody.returns.length && xBody.items.length ? '正在计算差价…' : '请选择退回商品和更换产品')}}</span>
          <span class="x-btns">
            <el-button size="large" :disabled="xBusy" @click="xDlg=false">取消</el-button>
            <el-button size="large" type="primary" :loading="xBusy" :disabled="!xQ || xAmountOpen || xScanning > 0" @click="doExchange">确认换货</el-button>
          </span>
        </div>
      </template>
    </el-dialog>
    <pick-dialog v-model="xPickDlg" :product="xProduct" :matches="xMatches" class="x-picker" @pick="xAddLine" />
    <el-dialog v-model="rDlg" title="退货退款" width="min(820px,96vw)" class="touch-dialog">
      <el-table :data="rLines" border size="small">
        <el-table-column prop="name" label="商品" />
        <el-table-column label="可退" width="60"><template #default="{row}">{{row.max}}</template></el-table-column>
        <el-table-column label="退几件" width="170"><template #default="{row}"><el-button aria-label="减少" @click="row.qty=Math.max(0,row.qty-1)">−</el-button> {{row.qty}} <el-button aria-label="增加" @click="row.qty=Math.min(row.max,row.qty+1)">＋</el-button></template></el-table-column>
      </el-table>
      <el-form label-width="100px" style="margin-top:12px">
        <el-form-item label="退款方式"><el-button v-for="(t,k) in methods" :key="k" :type="rf.method===k?'primary':''" @click="rf.method=k">{{t}}</el-button></el-form-item>
        <el-form-item label="退回库存"><el-switch size="large" v-model="rf.restock" />　损坏品请关闭</el-form-item>
        <el-form-item label="原因"><el-input v-model="rf.reason" /></el-form-item>
      </el-form>
      <template #footer><el-button size="large" style="float:left" @click="refundAll">全部退</el-button><el-button @click="rDlg=false">取消</el-button><el-button type="warning" :loading="rBusy" @click="doRefund">确认退款</el-button></template>
    </el-dialog>
  </div>`,
  setup(props) {
    const status = ref(''), source = ref(null), day = ref(''), kw = ref(''), rows = ref([]), cur = ref(null), payDlg = ref(false);
    const counts = ref({});
    const rBusy = ref(false);
    const rDlg = ref(false), rLines = ref([]), rf = reactive({ method: 'cash', restock: true, reason: '', rid: '' });
    const can = (p) => props.user.permissions.includes(p);
    const tagType = (o) => o.status === 'pending' ? 'danger' : o.status === 'cancelled' ? 'info' : o.pay_status === 'unpaid' ? 'warning' : o.pay_status === 'paid' ? 'success' : 'info';
    // 开了自动接单，新单进店就是“已接单待收款”，不会有待接单的；关掉才显示这个筛选项
    const autoAccept = computed(() => !props.store || props.store.accept_online_orders !== false);
    // 两个中间态都按需出现：手上真压着这类单才显示，免得常驻空筛选项
    const showPending = computed(() => !autoAccept.value || (counts.value.pending || 0) > 0 || status.value === 'pending');
    const showUnpaid = computed(() => (counts.value.unpaid || 0) > 0 || status.value === 'accepted');
    const load = async () => {
      const q = { store_id: props.storeId, source: source.value, begin: day.value, end: day.value, keyword: kw.value };
      if (status.value === 'refund') q.pay_status = 'partial_refunded,refunded,refunding,refund_failed';
      else if (status.value === 'accepted') Object.assign(q, {status: 'accepted', pay_status: 'unpaid'});
      else if (status.value === 'ready') Object.assign(q, {status: 'accepted', pay_status: 'paid,partial_refunded'});
      else if (status.value === 'handler') q.handler = 'none';
      else if (status.value) q.status = status.value;
      try { const r = await api.get('/api/orders', q); rows.value = r.items; counts.value = r.counts || {}; } catch (e) { return err(e); }
      // 右边详情：没选中时默认打开第一单（优先待接单）
      if (!cur.value && rows.value.length) open(rows.value.find(o => o.status === 'pending') || rows.value[0]);
    };
    const statusTabs = computed(() => [['', '全部'], ...(showPending.value ? [['pending', '待接单', counts.value.pending]] : []),
      ...(showUnpaid.value ? [['accepted', '已接单待收款', counts.value.unpaid]] : []), ['ready', '已付待完成'], ['completed', '已完成'], ...(counts.value.no_handler || status.value === 'handler' ? [['handler', '未选经办人', counts.value.no_handler, 'red']] : []), ['cancelled', '已取消'], ['refund', '退款退货']]);
    watch(() => props.tick, load);
    watch(showPending, (v) => { if (!v && status.value === 'pending') { status.value = ''; load(); } });
    watch(showUnpaid, (v) => { if (!v && status.value === 'accepted') { status.value = ''; load(); } });
    const open = async (o) => { try { cur.value = await api.get('/api/orders/' + o.id); } catch (e) { err(e); } };
    const refresh = async () => { cur.value = await api.get('/api/orders/' + cur.value.id); load(); };
    const act = async (a) => { try { await api.post('/api/orders/' + cur.value.id + '/' + a); await refresh(); ElMessage.success(a === 'complete' ? '已完成' : '已接单'); afterDone(); } catch (e) { err(e); } };
    // 订单完成（交付或收款后）就选经办人；不选也行，会计入未选经办人
    const hdDlg = ref(false);
    const pickHandler = () => { hdDlg.value = true; };
    const afterDone = () => { if (cur.value && cur.value.handler_pending) hdDlg.value = true; };
    const curLines = computed(() => cur.value ? cur.value.items.map(i => ({ sku_id: i.sku_id, qty: i.qty })) : []);
    let collecting = false, collectRid = '';
    watch(payDlg, (v) => { if (v) collectRid = rid(); });  // 每次打开收款框生成新请求号；网络重试沿用同一个
    const collect = async (p) => {
      if (collecting) return;  // 连点只发一次
      collecting = true;
      try { await api.post('/api/orders/' + cur.value.id + '/collect', { payments: p.payments, discount_rate: p.discount_rate, payable: p.payable, request_id: collectRid || undefined }); payDlg.value = false; await refresh(); ElMessage.success('已收款'); afterDone(); }
      catch (e) { err(e); } finally { collecting = false; }
    };
    const why = reactive({show:false, choice:'', text:'', id:null, busy:false});
    const cancel = () => Object.assign(why,{show:true, choice:'', text:'', id:cur.value.id});
    const cancelNow = async () => {
      if (why.busy) return;
      why.busy=true;
      try {
        await api.post('/api/orders/'+why.id+'/cancel',{reason:why.choice==='其他'?why.text.trim():why.choice});
        why.show=false; await refresh(); ElMessage.success('已取消订单');
      } catch(e){err(e);} finally {why.busy=false;}
    };
    const openRefund = () => {
      rLines.value = cur.value.items.map(i => ({ id: i.id, name: i.product_name + (i.sku_name !== '默认' ? '（' + i.sku_name + '）' : ''), max: i.qty - i.refunded_qty, qty: 0 })).filter(l => l.max > 0);
      const pay = cur.value.payments.find(p => p.kind === 'pay');
      Object.assign(rf, { method: pay ? pay.method : 'cash', restock: true, reason: '', rid: rid() });
      rDlg.value = true;
    };
    // 修改订单（未收款）：改规格 / 数量、去掉或添加商品
    const mDlg = ref(false), mLines = ref([]), mReason = ref(''), mBusy = ref(false), mAdd = ref(null), mKw = ref('');
    let prods = [];
    const prodOf = (sid) => prods.find(p => p.skus.some(k => k.id === sid));
    const mPrice = (l) => { const k = l.skus.find(k => k.id === l.sku_id); return k ? k.price : l.price; };
    const mTotal = computed(() => mLines.value.reduce((a, l) => a + mPrice(l) * l.qty, 0));
    const mOptions = computed(() => {
      const k = mKw.value.trim().toLowerCase(); if (!k) return [];
      const out = [];
      for (const p of prods) {
        if (!(p.name.toLowerCase().includes(k) || (p.mnemonic || '').includes(k) || (p.code || '').toLowerCase().includes(k))) continue;
        for (const s of p.skus) out.push({ id: s.id, label: p.name + (s.name !== '默认' ? '（' + s.name + '）' : '') + '　¥' + yuan(s.price) });
        if (out.length > 50) break;
      }
      return out;
    });
    const openModify = async () => {
      try { if (!prods.length) prods = (await api.get('/api/products')).filter(p => p.skus.length); } catch (e) { return err(e); }
      mLines.value = cur.value.items.map(i => { const p = prodOf(i.sku_id);
        return { name: i.product_name, sku_name: i.sku_name, sku_id: i.sku_id, qty: i.qty, price: i.unit_price, skus: p ? p.skus : [] }; });
      mReason.value = ''; mAdd.value = null; mKw.value = ''; mDlg.value = true;
    };
    const addLine = (sid) => {
      mAdd.value = null; mKw.value = '';
      const ex = mLines.value.find(l => l.sku_id === sid); if (ex) { ex.qty++; return; }
      const p = prodOf(sid); if (!p) return;
      mLines.value.push({ name: p.name, sku_name: '', sku_id: sid, qty: 1, price: 0, skus: p.skus });
    };
    const doModify = async () => {
      const lines = mLines.value.filter(l => l.qty > 0).map(l => ({ sku_id: l.sku_id, qty: l.qty }));
      if (!lines.length) return ElMessage.warning('至少保留一件商品；全部不要了请点“取消订单”');
      if (mBusy.value) return;
      mBusy.value = true;
      try { await api.post('/api/orders/' + cur.value.id + '/modify', { lines, reason: mReason.value }); mDlg.value = false; await refresh(); ElMessage.success('订单已修改'); }
      catch (e) { err(e); } finally { mBusy.value = false; }
    };
    // 售后换货：拿已购商品换其他商品或规格（可部分、可一换多），退回按原实收、换出按现价，多退少补
    const xDlg = ref(false), xBack = ref([]), xNew = ref([]), xCatalog = ref([]), xOrderId = ref(null), xBusy = ref(false);
    const xSearch = ref(false), xKw = ref(''), xSearchPanel = ref(null), xPickDlg = ref(false), xProduct = ref(null), xMatches = ref(null), xScanning = ref(0);
    const xAmountOpen = ref(false), xAmountDraft = ref(''), xPad = ref(null);
    const xReasonInput = ref(null), xReasonPanel = ref(null), xReasonText = ref(''), xReasonKeys = ref(false);
    const xReasons = ['尺码不合适', '质量问题', '拿错商品', '顾客不需要', '其他'];
    const x = reactive({ condition: 'good', amount: '', method: 'cash', reason: '', rid: '' });
    let xSession = 0;
    const xAlternatives = computed(() => {
      const selected = xBack.value.filter(l => l.qty > 0);
      const rows = selected.length ? selected : xBack.value;
      const productIds = new Set(rows.map(l => l.product_id));
      const oldSkus = new Set(rows.map(l => l.sku_id));
      return xCatalog.value.filter(p => productIds.has(p.id)).flatMap(product =>
        product.skus.filter(sku => !oldSkus.has(sku.id)).map(sku => ({ product, sku })));
    });
    const xOptions = computed(() => {
      const k = xKw.value.trim();
      return k ? xCatalog.value.filter(p => matchKw(p, k)) : [];
    });
    const xBody = computed(() => ({
      returns: xBack.value.filter(l => Number.isInteger(l.qty) && l.qty > 0 && l.qty <= l.max).map(l => ({ order_item_id: l.id, qty: l.qty })),
      items: xNew.value.filter(l => Number.isInteger(l.qty) && l.qty > 0).map(l => ({ sku_id: l.sku_id, qty: l.qty })),
      new_amount: Shouyin.parseMoney(x.amount),
    }));
    const xQuote = ref(null), xErr = ref('');
    const xQuoteKey = computed(() => JSON.stringify([xOrderId.value, xBody.value]));
    const xQ = computed(() => xQuote.value?.key === xQuoteKey.value ? xQuote.value.result : null);
    const xOriginal = computed(() => xQ.value?.new_original ?? xNew.value.reduce((n, l) => n + (Number.isInteger(l.qty) ? l.qty * l.price : 0), 0));
    watch([xDlg, xQuoteKey], ([open, key], _, onCleanup) => {
      xQuote.value = null; xErr.value = '';
      const body = xBody.value, orderId = xOrderId.value;
      if (!open || !body.returns.length || !body.items.length) return;
      let current = true;
      const timer = setTimeout(async () => {
        try {
          const result = await api.post('/api/orders/' + orderId + '/exchange/quote', body);
          if (current) xQuote.value = { key, result };
        } catch (e) {
          if (current) xErr.value = e.message || '无法计算差价';
        }
      }, 250);
      onCleanup(() => { current = false; clearTimeout(timer); });
    });
    watch(() => xBody.value.items.length, (n) => { if (!n) xAmountOpen.value = false; });
    const xToggleAmount = async () => {
      xAmountOpen.value = !xAmountOpen.value;
      if (!xAmountOpen.value) return;
      xAmountDraft.value = x.amount;
      await Vue.nextTick();
      xPad.value?.scrollIntoView({ block: 'nearest' });
    };
    const xAmountKey = (k) => {
      const value = xAmountDraft.value;
      if (k === 'ok') {
        const amount = value.trim().replace(/\.$/, '');
        if (amount && !Number.isSafeInteger(Shouyin.parseMoney(amount))) return ElMessage.warning('请输入有效金额，最多两位小数');
        x.amount = amount;
        xAmountOpen.value = false;
      } else xAmountDraft.value = padNext(value, k);
    };
    const xPickReason = async (reason) => {
      x.reason = reason === x.reason && reason !== '其他' ? '' : reason;
      xReasonKeys.value = x.reason === '其他';
      if (xReasonKeys.value) {
        await Vue.nextTick();
        xReasonPanel.value?.scrollIntoView({ block: 'nearest' });
      }
    };
    const xReasonKey = async (k) => {
      if (k === 'enter') { xReasonKeys.value = false; return; }
      const input = xReasonInput.value?.input;
      if (!input) return;
      const { value, caret } = ShouyinOSK.applyKey(xReasonText.value, input.selectionStart, input.selectionEnd, k);
      xReasonText.value = value;
      await Vue.nextTick();
      input.setSelectionRange(caret, caret);
    };
    const xAddLine = (product, sku) => {
      const row = xNew.value.find(l => l.sku_id === sku.id);
      if (row) row.qty = (parseInt(row.qty) || 0) + 1;
      else xNew.value.push({ sku_id: sku.id, qty: 1, price: sku.price, name: product.name + (sku.name !== '默认' ? '（' + sku.name + '）' : '') });
    };
    const xSetNewQty = (row, qty) => {
      const i = xNew.value.indexOf(row);
      if (i < 0) return;
      const count = parseInt(qty) || 0;
      if (count > 0) row.qty = count;
      else {
        xNew.value.splice(i, 1);
        if (!xNew.value.length) x.amount = '';
      }
    };
    const xPickProduct = (product) => {
      if (product.skus.length === 1) xAddLine(product, product.skus[0]);
      else { xProduct.value = product; xMatches.value = null; xPickDlg.value = true; }
    };
    const xScan = async (code, fromSearch = false) => {
      const session = xSession;
      xScanning.value++;
      try {
        const matches = await barcodeMatches(code);
        if (session !== xSession || !xDlg.value || xBusy.value) return;
        if (fromSearch && xKw.value.trim() !== code) return;
        if (matches.length === 1) xAddLine(matches[0].product, matches[0].sku);
        else if (matches.length) { xMatches.value = matches; xPickDlg.value = true; }
      } catch (e) {
        if (session !== xSession || !xDlg.value || xBusy.value) return;
        if (!fromSearch) err(e);
        else if (xKw.value.trim() === code && xOptions.value.length === 1) xPickProduct(xOptions.value[0]);
      } finally {
        if (session === xSession) xScanning.value--;
      }
    };
    const xToggleSearch = async () => {
      xSearch.value = !xSearch.value;
      if (!xSearch.value) return;
      await Vue.nextTick();
      xSearchPanel.value?.scrollIntoView({ block: 'start' });
    };
    const xConfirmSearch = () => { const code = xKw.value.trim(); if (code) xScan(code, true); };
    const xSearchKey = (k) => {
      if (k === 'enter') xConfirmSearch();
      else if (k === 'back') xKw.value = xKw.value.slice(0, -1);
      else if (k === 'clear') xKw.value = '';
      else xKw.value += k;
    };
    const xDetector = K.createScanDetector();
    let xScanInput = null;
    const xScanKey = (e) => {
      if (!xDlg.value || xBusy.value || e.isComposing || e.keyCode === 229 || msgBoxOpen()) return;
      const input = e.target, now = e.timeStamp || performance.now();
      if (K.printable(e)) {
        if (!xDetector.key(e.key, now)) {
          xScanInput = input.tagName === 'INPUT' && input.closest('.xd')
            ? { input, value: input.value, start: input.selectionStart, end: input.selectionEnd } : null;
        }
      } else if (e.key === 'Enter') {
        const code = xDetector.enter(now), before = xScanInput;
        xScanInput = null;
        if (!code) return;
        e.preventDefault(); e.stopPropagation();
        // 扫码枪会向当前输入框打字。还原原文和光标，再按条码查商品。
        if (before && before.input === input && input.value !== before.value) {
          input.value = before.value;
          input.setSelectionRange(before.start, before.end);
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        xScan(code);
      } else if (['Escape', 'Backspace', 'Delete', 'Tab'].includes(e.key)) {
        xDetector.reset(); xScanInput = null;
      }
    };
    watch(xDlg, (open) => {
      if (open) return;
      xSession++; xPickDlg.value = false; xScanning.value = 0;
      xDetector.reset(); xScanInput = null;
    });
    onMounted(() => window.addEventListener('keydown', xScanKey, true));
    onUnmounted(() => window.removeEventListener('keydown', xScanKey, true));
    const openExchange = async () => {
      const order = cur.value, session = ++xSession;
      xOrderId.value = order.id;
      xBack.value = order.items.filter(i => i.qty > i.refunded_qty).map(i => ({ id: i.id, sku_id: i.sku_id, product_id: i.product_id, qty: 0, max: i.qty - i.refunded_qty,
        name: i.product_name + (i.sku_name !== '默认' ? '（' + i.sku_name + '）' : '') + (i.added_at ? '（换货）' : '') }));
      if (xBack.value.length === 1) xBack.value[0].qty = 1;
      xNew.value = []; xCatalog.value = []; xSearch.value = false; xKw.value = '';
      xAmountOpen.value = false; xReasonText.value = ''; xReasonKeys.value = false;
      const pay = order.payments.find(p => p.kind === 'pay');
      Object.assign(x, { condition: 'good', amount: '', method: pay ? pay.method : 'cash', reason: '', rid: rid() });
      xDlg.value = true;
      try {
        const products = await api.get('/api/products');
        if (session === xSession && xDlg.value) xCatalog.value = products
          .map(p => ({ ...p, skus: p.skus.filter(s => s.active !== false) })).filter(p => p.skus.length);
      } catch (e) { if (session === xSession && xDlg.value) err(e); }
    };
    const doExchange = async () => {
      if (xBusy.value || !xQ.value || xAmountOpen.value || xScanning.value) return;
      xBusy.value = true;
      let r;
      try {
        const diff = xQ.value.diff, method = x.method;
        const original = diff < 0 && cur.value.payments.some(p => p.kind === 'pay' && p.online && p.method === method);
        if (diff && !original) {
          try {
            await ElMessageBox.confirm('本次换货不会自动扣款或退款。请确认已通过' + METHODS[method] +
              (diff > 0 ? '实收' : '退还') + ' ¥' + yuan(Math.abs(diff)), '核对换货差额',
              { confirmButtonText: '已核实', cancelButtonText: '返回', customClass: 'big-confirm' });
          } catch (_) { return; }
        }
        if (xQ.value?.diff !== diff || x.method !== method) return;
        r = await api.post('/api/orders/' + xOrderId.value + '/exchange', { ...xBody.value, condition: x.condition, method, confirmed_diff: diff,
          reason: x.reason === '其他' ? xReasonText.value.trim() : x.reason, request_id: x.rid, ...printOpts() });
      } catch (e) { return err(e); } finally { xBusy.value = false; }
      xDlg.value = false;
      const exchanges = (cur.value.exchanges || []).filter(e => e.id !== r.exchange.id);
      cur.value = { ...cur.value, ...r.order, exchanges: [...exchanges, r.exchange] };
      const updated = cur.value;
      api.get('/api/orders/' + r.order.id).then(detail => { if (cur.value === updated) cur.value = detail; }).catch(() => {});
      load();
      const d = r.exchange.diff;
      if (r.settlement !== 'success') ElMessage.warning('换货完成，原路退款待确认，请勿重复退款');
      else ElMessage.success('换货完成' + (d > 0 ? '，已补收 ¥' + yuan(d) : d < 0 ? '，已退还 ¥' + yuan(-d) : ''));
      if (r.receipt) {
        try { await outPrint(r.receipt); }
        catch (e) { ElMessage.warning('换货已完成，但凭证打印失败，可在换货单中补打'); }
      }
    };
    const xSum = computed(() => ((cur.value && cur.value.exchanges) || []).reduce((a, e) => a + e.diff, 0));
    const xRefund = computed(() => ((cur.value && cur.value.exchanges) || []).reduce((a, e) => a + Math.max(0, -e.diff), 0));
    const printExchange = async (e) => { try { await outPrint(await api.post('/api/exchanges/' + e.id + '/print', { reprint: true, ...printOpts() })); } catch (er) { err(er); } };
    const repairing = ref(false);
    const repairRefund = async (failed) => {
      if (repairing.value) return;
      repairing.value = true;
      const order = cur.value, url = '/api/orders/' + order.id;
      try {
        if (failed) {
          const {value} = await ElMessageBox.prompt('仅在已核实原渠道退款失败、顾客已收到现金 ¥' + yuan(failed.amount) +
            ' 后登记。本操作只记账，不会再次退货。请填写补退凭据或原因。', '登记现金补退 · ' + failed.no,
            {confirmButtonText: '已核实并登记', inputPattern: /\S/, inputErrorMessage: '请填写说明'});
          await api.post(url + '/refunds/' + failed.id + '/record-cash', {amount:failed.amount, note:value.trim()});
        } else {
          const p = order.pending_refund;
          await ElMessageBox.confirm('按原单号继续处理 ¥' + yuan(p.amount) + '，请确认未另外退款。', '恢复原退款 · ' + p.no);
          await api.post(url + '/resume-refund/' + p.no);
        }
        ElMessage.success('已处理，请核对原订单的退款状态');
      } catch (e) {
        if (e !== 'cancel' && e !== 'close') ElMessage.warning((e.message || '结果待查') + '，请刷新核查，勿重复退款');
      } finally {
        repairing.value = false;
        if (cur.value && cur.value.id === order.id) await refresh().catch(err);
      }
    };
    const doRefund = async () => {
      const lines = rLines.value.filter(l => l.qty > 0).map(l => ({ order_item_id: l.id, qty: l.qty }));
      if (!lines.length) return ElMessage.warning('请填写退货数量');
      if (rBusy.value) return;
      rBusy.value = true;
      try { const r = await api.post('/api/orders/' + cur.value.id + '/refund', { lines, method: rf.method, restock: rf.restock, reason: rf.reason, request_id: rf.rid });
        rDlg.value = false; await refresh();
        if (r.refund.settlement !== 'success') ElMessage.warning('退款待确认，请勿重复退款');
        else ElMessage.success('已退款 ¥' + yuan(r.refund.amount)); } catch (e) { err(e); } finally { rBusy.value = false; }
    };
    const refundAll = () => rLines.value.forEach(l => { l.qty = l.max; });
    // 按屏宽加列，中栏不出横向滚动：≥1520 加单位、实付，≥1680 再加注册证 / 批号
    const mq = (w) => { const m = window.matchMedia('(min-width: ' + w + 'px)'), r = ref(m.matches); m.addEventListener('change', (e) => { r.value = e.matches; }); return r; };
    const midCols = mq(1520), wideCols = mq(1680);
    const payText = (o) => { const m = [...new Set((o.payments || []).filter(p => p.kind !== 'refund').map(p => p.method_text))]; return m.length ? m.join(' + ') : (o.pay_status_text || '—'); };
    const batchText = (bs) => { const t = (bs || []).filter(b => b.batch_no || b.expiry).map(b => (b.batch_no ? '批号 ' + b.batch_no : '') + (b.expiry ? ' 效期 ' + b.expiry : '')).join('；'); return t; };
    const print = async () => { try { await printOrder(cur.value.id, cur.value.print_count > 0); } catch (e) { err(e); } try { await refresh(); } catch (e) {} };
    onMounted(load);
    return { hdDlg, pickHandler, repairRefund, repairing, status, source, day, kw, rows, counts, statusTabs, cur, payDlg, rDlg, rLines, rf, can, tagType, load, open, act, curLines, collect, why, cancelNow, cancel, openRefund, doRefund, refundAll, rBusy, showPending, showUnpaid,
      xDlg, xBack, xNew, xAlternatives, xSearch, xKw, xOptions, xSearchPanel, xPickDlg, xProduct, xMatches, xBusy, xScanning, xQ, xErr, x, xBody, xOriginal,
      xAmountOpen, xAmountDraft, xPad, PAD, xToggleAmount, xAmountKey, xReasons, xReasonInput, xReasonPanel, xReasonText, xReasonKeys, xPickReason, xReasonKey,
      priceText, xToggleSearch, xConfirmSearch, xSearchKey, xPickProduct, openExchange, xAddLine, xSetNewQty, doExchange, printExchange, xSum, xRefund,
      mDlg, mLines, mReason, mBusy, mAdd, mKw, mPrice, mTotal, mOptions, openModify, addLine, doModify, print, payText, batchText, midCols, wideCols, yuan, methods: METHODS };
  },
};
