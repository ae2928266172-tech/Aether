// 后台经营报表。金额从接口取得时为分，展示和录入用元。
const FinancePage = (monthly) => ({
  props: ['meta'],
  template: `
    <section class="panel">
      <div class="toolbar fin-bar">
        <el-date-picker v-model="period" :type="monthly?'month':'date'" :value-format="monthly?'YYYY-MM':'YYYY-MM-DD'" :clearable="false" @change="load" />
        <el-select v-if="monthly" v-model="supplier" clearable placeholder="全部供应商" style="width:200px" @change="load">
          <el-option v-for="s in meta.suppliers" :key="s.id" :value="s.id" :label="s.name"/>
        </el-select>
        <el-button type="primary" @click="load">查询</el-button>
        <el-button @click="load">刷新</el-button>
        <span class="grow"></span>
        <div class="tb-right">
          <template v-if="!monthly">
            <el-select v-model="channel" style="width:120px"><el-option value="wechat" label="微信支付"/><el-option value="alipay" label="支付宝"/></el-select>
            <el-button @click="sync()">下载商户账单</el-button>
            <el-button @click="$refs.bill.click()">导入明细</el-button>
            <input hidden ref="bill" type="file" accept=".zip,.csv" @change="sync($event.target)">
          </template>
          <el-tag v-if="monthly && data?.locked" type="success">全月已锁账 · {{data.operator}} · {{data.closed_at.replace('T',' ')}}</el-tag>
          <el-button v-else-if="monthly && data && !supplier" type="warning" plain class="lock-btn" :disabled="!!data.missing || period>=today().slice(0,7)" @click="closeMonth">锁定全月</el-button>
          <el-button @click="download">导出 Excel</el-button>
        </div>
      </div>
      <el-alert v-if="message" :title="message" type="error" :closable="false"/>
      <div v-if="busy && !data" class="data-box" v-loading="true"></div>
      <div v-if="data" class="data-box" v-loading="busy">
        <div v-if="monthly" class="panel-head">
          <div><div class="muted">已定价结算额</div><h2>¥{{yuan(data.priced_total)}}</h2></div>
          <div>待核对 {{data.missing}} 项 · 净销量 × 扣减量 × 库存单位结算价</div>
        </div>
        <div v-else class="metric-strip">
          <div v-for="c in data.channels" :key="c.provider" class="ms">
            <span>{{method(c.provider)}} · {{c.source}}<template v-if="c.count!=null"> · {{c.count}} 笔</template></span><b>{{cash(c.net)}}</b>
          </div>
          <div class="ms" :class="{warn: data.issues.length}"><span>待核对</span><b>{{data.issues.length}} 项</b></div>
        </div>
        <p v-if="data.last_auto" class="muted">上次自动核对 {{data.last_auto.checked_at}} · 当时 {{data.last_auto.issues}} 项异常
          <span v-if="data.last_auto.missing.length"> · 账单未取得 {{data.last_auto.missing.map(method).join('、')}}</span> · 下表为实时核对</p>
        <el-tabs v-model="tab" @tab-change="page=1">
          <el-tab-pane v-for="(spec,k) in views" :key="k" :name="k" :label="spec[0]"/>
        </el-tabs>
        <div class="wide-table"><el-table :data="visible" stripe :key="tab" empty-text="当前条件没有记录">
          <el-table-column v-for="([key,label,width], i) in views[tab][1]" :key="key" :label="label" :min-width="width||105" :fixed="monthly && i < 2 && views[tab][1].length > 8 ? 'left' : false" show-overflow-tooltip>
            <template #default="{row}">
              <el-button v-if="!data.locked && !row.batch_mode && key==='mode' && row.supplier_id && row.sid" link type="primary" @click="owned(row)">{{row.mode==='自购'?'自购':row.mode+' · 设自购'}}</el-button>
              <el-button v-else-if="!data.locked && row.batch_mode!=='owned' && key==='price' && row.supplier_id && row.sid" link type="primary" @click="price(row)">{{row.mode==='自购'?'改为代销':row.price==null?'填写单价':cash(row.price)}}</el-button>
              <el-button v-else-if="key==='memo'" link type="primary" @click="annotate(row)">记录处理</el-button>
              <span v-else :style="warn(key,row[key])?{color:'#b54708',fontWeight:600}:{}">{{format(key,row[key])}}</span>
            </template>
          </el-table-column>
        </el-table></div>
        <div v-if="data[tab].length" style="display:flex;justify-content:flex-end;margin-top:16px"><el-pagination v-model:current-page="page" :total="data[tab].length" :page-size="50" layout="total, prev, pager, next"/></div>
        <p class="muted" v-if="monthly">退供、调出按负数列示。优先按实际扣减批次分摊，已指定自购的批次不计应付。未指定供应商沿用销售时归属。筛选仅改变品种和筛选结算数量，库存始终按公司合计核对，跨供应商报表不可重复相加。公司差异为公司销售净出库减公司结算数量，含未付款占用和不回库退货的影响。填价即设为代销，按月、供应商和库存品共用。自购只核数量，未定价不计入结算额。</p>
        <p class="muted" v-else>按营业日核对。账单未取得时不判断为一致。人工记账请核实实际收付，异常记录请先查原交易。</p>
      </div>
    </section>`,
  setup(props) {
    const period = ref(monthly ? today().slice(0,7) : daysAgo(1)), supplier = ref(null), channel = ref('wechat');
    const busy = ref(false), message = ref(''), data = ref(null), page = ref(1), tab = ref(monthly?'rows':'issues');
    const views = monthly ? {
      rows: ['销量与结算', [['supplier','供应商',145],['product','商品',150],['sku','规格'],['net','净销量'],['qty','结算数量'],['unit','单位'],['mode','结算方式',135],['price','结算单价'],['due','结算额'],['note','待核对'],['sold','销售'],['returned','退货'],['ex_out','换出'],['ex_in','换回'],['factor','扣减量'],['stock','库存品'],['orders','原单号',230]]],
      suppliers: ['供应商汇总', [['supplier','供应商',170],['owned','自购规格数'],['consigned','代销规格数'],['missing','待确认规格数'],['due','已定价结算额']]],
      docs: ['库存单据', [['supplier','供应商',145],['stock','库存品',150],['no','单号',215],['time','时间',180],['action','业务'],['qty','变动'],['unit','单位'],['location','地点ID']]],
      stock: ['库存核对', [['supplier','当前绑定供应商',155],['stock','库存品',150],['unit','单位'],['opening','期初'],['in','入库'],['returned_supplier','退供'],['out','其他出库'],['transfer_in','调入'],['transfer_out','调出'],['adjust','盘点'],['net_move','公司销售净出库',145],['net_sold','筛选结算数量',135],['company_sold','公司结算数量',135],['delta','公司差异'],['closing','公司结余'],['mixed','归属提示',200]]]
    } : {
      issues: ['异常核查', [['store_id','门店'],['no','单号',235],['reason','待核对原因',230],['amount','金额或差额'],['provider','渠道'],['memo','操作'],['note','处理记录',260]]],
      rows: ['渠道明细', [['store_id','门店'],['provider','渠道'],['kind','类型'],['no','单号',225],['order_no','原单号',205],['amount','系统'],['channel','账单'],['status','核对结果']]],
      totals: ['门店汇总', [['store_id','门店'],['method','收款方式'],['amount','收款减退款']]]
    };
    const visible = computed(() => (data.value?.[tab.value] || []).slice((page.value-1)*50,page.value*50));
    const method = k => ({cash:'现金',wechat:'微信支付',alipay:'支付宝',other:'其他'}[k] || k);
    const cash = value => value == null ? '—' : '¥'+yuan(value);
    const warn = (k,v) => k==='status' ? v !== '一致' : ['note','delta','mixed'].includes(k) && !!v;
    const format = (k,v) => {
      if (['amount','channel','price','due'].includes(k)) return cash(v);
      if (k==='method' || k==='provider') return method(v);
      if (k==='store_id') return props.meta.stores.find(s=>s.id===v)?.name || v || '—';
      if (k==='kind') return v==='pay'?'收款':'退款';
      if (k==='mixed') return v?'多供应商或改绑，请复核':'';
      if (Array.isArray(v)) return v.join('、');
      return v ?? (tab.value==='stock'?0:'—');
    };
    const query = () => monthly ? ['/api/finance/month/'+period.value,{supplier_id:supplier.value}] : ['/api/finance/daily',{day:period.value}];
    let serial=0;
    async function load() {
      const n=++serial;
      data.value=null; message.value=''; busy.value=true; page.value=1;
      try { const v=await api.get(...query()); if(n===serial) data.value=v; }
      catch(e){ if(n===serial) message.value=e.message; }
      finally { if(n===serial) busy.value=false; }
    }
    async function annotate(r) {
      const day=period.value;
      try {
        const {value}=await ElMessageBox.prompt(r.no+' · '+r.reason+'。此记录仅供核查，不会更改收付款。','记录处理',
          {inputType:'textarea', inputValidator:v=>!!v?.trim() && v.length<=300 || '请填写 1 至 300 字'});
        await api.put('/api/finance/daily/'+day+'/notes/'+r.key,{note:value});
        await load();
      } catch(e){ if(e?.message) err(e); }
    }
    async function closeMonth() {
      const month=period.value;
      try {
        await ElMessageBox.confirm(month+' 全部供应商将按当前结果永久锁账，后续补单和改价不会改变该月报表。请确认已核对。','锁定全月');
        await api.post('/api/finance/month/'+month+'/close');
        await load();
      } catch(e) { if(e?.message) err(e); }
    }
    async function owned(r) {
      if(r.mode==='自购') return;
      const month=period.value;
      try {
        await ElMessageBox.confirm(month+' · '+r.supplier+' · '+r.stock+' 的未指定结算方式的规格标为自购，保留数量，不再计入应付。','确认自购');
        await api.put('/api/finance/month/'+month+'/prices/'+r.sid,{mode:'owned',price:0,supplier_id:r.supplier_id});
        await load();
      } catch(e){ if(e?.message) err(e); }
    }
    async function price(r) {
      const month=period.value;
      try {
        const {value}=await ElMessageBox.prompt(month+' · '+r.supplier+' · '+r.stock+'（元/'+r.unit+'）','设置本月代销结算单价',
          {inputValue:r.price==null?'':yuan(r.price), inputValidator:v=>money(v)!==null||'请输入非负金额，最多两位小数'});
        await api.put('/api/finance/month/'+month+'/prices/'+r.sid,{price:money(value),supplier_id:r.supplier_id});
        await load();
      } catch(e){ if(e?.message) err(e); }
    }
    async function sync(input) {
      const url='/api/finance/bills/'+channel.value+'/'+period.value;
      try {
        if(input && !input.files.length) return;
        if(data.value?.channels.find(c=>c.provider===channel.value)?.count!=null)
          await ElMessageBox.confirm('将替换此日期、此渠道原有的对账明细。确认继续？','更新账单');
        busy.value=true;
        if(input) { const f=new FormData(); f.append('file',input.files[0]); await api.request('POST',url+'/import',f); }
        else await api.post(url);
        await load();
      } catch(e){ if(e?.message) err(e); }
      finally { if(input) input.value=''; busy.value=false; }
    }
    onMounted(load);
    return { today,closeMonth,monthly,period,supplier,channel,data,tab,page,busy,views,visible,message,format,warn,cash,method,yuan,load,sync,price,owned,annotate,
      download:()=>api.download(...query()).catch(err) };
  }
});
