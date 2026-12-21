const ExceptionPage = {
  props: ['meta'],
  template: `
    <section class="panel">
      <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center">
        <el-date-picker v-model="day" value-format="YYYY-MM-DD" :clearable="false" @change="load"/>
        <el-select v-model="filter" style="width:135px"><el-option v-for="s in ['待核查','已记录','全部']" :value="s" :label="s" :key="s"/></el-select>
        <el-input v-model="keyword" placeholder="单号或原因" clearable style="width:200px"/>
        <el-button type="primary" @click="load">查询</el-button><el-button @click="filter='待核查'; keyword=''; day=today(); load()">重置</el-button><span class="muted">{{visible.length}} 项</span>
      </div>
      <p class="muted">疑似重复请逐笔核对渠道凭证。处理记录只作留痕，退款、回库请在原单操作。</p>
      <el-table :data="visible" v-loading="busy" :empty-text="busy ? ' ' : '本次筛选无异常'">
        <el-table-column prop="no" label="单号" min-width="170"/>
        <el-table-column label="门店"><template #default="{row}">{{meta.stores.find(s=>s.id===row.store_id)?.name || '—'}}</template></el-table-column>
        <el-table-column prop="reason" label="核查原因" min-width="240"/>
        <el-table-column label="涉及金额"><template #default="{row}">{{row.amount==null?'—':'¥'+yuan(row.amount)}}</template></el-table-column>
        <el-table-column prop="note" label="处理记录" min-width="160"/>
        <el-table-column label="操作"><template #default="{row}"><el-button link type="primary" @click="review(row)">记录处理</el-button></template></el-table-column>
      </el-table>
    </section>`,
  setup() {
    const day=ref(today()), filter=ref('待核查'), keyword=ref(''), rows=ref([]), busy=ref(false);
    const visible=computed(()=>rows.value.filter(r=>(filter.value==='全部'||!!r.note===(filter.value==='已记录')) &&
      (r.no+' '+r.reason).includes(keyword.value.trim())));
    let version=0;
    async function load() {
      const current=++version;
      busy.value=true; rows.value=[];
      try {
        const data=await api.get('/api/finance/exceptions',{day:day.value});
        if(current===version) rows.value=data;
      } catch(e){ err(e); } finally { if(current===version) busy.value=false; }
    }
    async function review(row) {
      const date=day.value;
      try {
        const {value}=await ElMessageBox.prompt(row.no+' · '+row.reason,'记录核查结果',
          {inputType:'textarea',inputValidator:v=>!!v?.trim()&&v.length<=300||'请输入 1 至 300 字'});
        await api.put('/api/finance/daily/'+date+'/notes/'+row.key,{note:value});
        await load();
      } catch(e){ if(e?.message) err(e); }
    }
    onMounted(load);
    return {day,filter,keyword,busy,visible,load,review,yuan,today};
  }
};
