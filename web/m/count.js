const MobileCount = {
  template: `
    <section class="m-card">
      <div class="m-h">扫码盘点</div>
      <select class="m-inp" v-model="location" @change="load" :disabled="!!counted.length||busy">
        <option v-for="l in locations" :value="l.id">{{l.name}}</option>
      </select>
      <div class="m-line" style="gap:6px">
        <input class="m-inp" v-model.trim="barcode" inputmode="text" @keyup.enter="lookup" placeholder="扫条码或输入货号">
        <button class="m-btn" @click="lookup" :disabled="busy">查找</button>
        <button v-if="camera" class="m-btn" @click="startCamera">扫码</button>
      </div>
      <div v-show="scanning"><video ref="video" autoplay muted playsinline style="width:100%"></video>
        <button class="m-btn" @click="stop">停止扫码</button></div>
      <button v-for="s in choices" class="m-btn block" @click="select(s)">{{s.label}}</button>
      <div v-if="sku" style="margin:12px 0">
        <b>{{sku.label}}</b>
        <div class="m-line"><input class="m-inp" type="number" inputmode="numeric" min="0" v-model="qty">
          <span>× {{sku.deduct_qty}} = {{converted}} {{sku.unit}}</span></div>
        <button class="m-btn block" @click="accumulate">累计至实盘</button>
      </div>
      <p class="m-sub">已盘 {{counted.length}} 项 · 未盘 {{stock.length-counted.length}} 项。重复扫码会累加，空白不调整，填 0 表示盘零。</p>
      <details v-if="uncounted.length">
        <summary>查看未盘清单（{{uncounted.length}} 项）</summary>
        <div v-for="r in uncounted" :key="r.stock_item_id" class="m-line">
          <span>{{r.name}} · 账面 {{r.qty}} {{r.unit}}</span>
          <button class="m-btn" :disabled="busy" @click="r.real=0">盘零</button>
        </div>
      </details>
      <div v-for="r in counted" :key="r.stock_item_id" style="border-top:1px solid var(--line-soft);padding:12px 0">
        <b>{{r.name}}</b>
        <div class="m-sub">账面 {{r.qty}} {{r.unit}} · 差异 {{round(r.real-r.qty)}}<template v-if="+r.expired_qty"> · 其中过期 {{r.expired_qty}}</template></div>
        <div class="m-line"><input class="m-inp" inputmode="decimal" v-model="r.real" :disabled="busy">
          <button class="m-btn" @click="r.real=null" :disabled="busy">移除</button></div>
      </div>
      <input class="m-inp" v-model="reason" placeholder="差异原因 / 盘点备注" maxlength="180">
      <p role="status">{{message}}</p>
      <button class="m-btn pri block" @click="submit" :disabled="busy||!counted.length">复核盘点</button>
      <button class="m-btn block" @click="load" :disabled="busy||!!counted.length">刷新账面数</button>
    </section>`,
  setup() {
    const locations=ref([]),location=ref(null),stock=ref([]),busy=ref(false),barcode=ref(''),choices=ref([]),sku=ref(null);
    const message=ref(''),reason=ref(''),qty=ref(1),scanning=ref(false),video=ref(null),camera=!!(window.BarcodeDetector && navigator.mediaDevices);
    const counted=computed(()=>stock.value.filter(r=>r.real!=null && String(r.real).trim()!==''));
    const uncounted=computed(()=>stock.value.filter(r=>r.real==null || String(r.real).trim()===''));
    const round=x=>Math.round(x*1000)/1000;
    const converted=computed(()=>round(Number(qty.value)*Number(sku.value?.deduct_qty)));
    let requestId=Shouyin.rid(),stream=null,loading=null;
    // 账面数还在加载时扫码：等加载完再查，不丢掉这一枪
    function load(){return loading=doLoad().finally(()=>{loading=null;});}
    async function doLoad(){
      busy.value=true; choices.value=[]; sku.value=null; stock.value=[];
      try {
        if(!locations.value.length) locations.value=await api.get('/api/locations');
        if(!location.value) location.value=locations.value[0]?.id;
        if(location.value) stock.value=(await api.get('/api/stock',{location_id:location.value})).map(r=>({...r,real:null}));
      } catch(e){message.value=e.message;} finally {busy.value=false;}
    }
    function select(s){sku.value=s;choices.value=[];qty.value=1;}
    async function lookup(){
      if(loading) await loading;
      if(!barcode.value || busy.value) return;
      busy.value=true; choices.value=[]; sku.value=null; message.value='';
      try {
        const r=await api.get('/api/products/by-barcode/'+encodeURIComponent(barcode.value));
        for(const m of r.matches){
          const s=m.product.skus.find(x=>x.id===m.sku_id), item=stock.value.find(i=>i.stock_item_id===s?.stock_item_id);
          if(item) choices.value.push({...s,label:m.product.name+' · '+s.name+' → '+item.name,unit:item.unit});
        }
        if(choices.value.length===1) select(choices.value[0]);
        else if(!choices.value.length) message.value='未找到已绑定的库存品';
      }catch(e){message.value=e.message;} finally {busy.value=false;}
    }
    function accumulate(){
      if(qty.value==='' || !Number.isInteger(+qty.value) || +qty.value<0) {message.value='请填写非负整数'; return;}
      const item=stock.value.find(r=>r.stock_item_id===sku.value.stock_item_id);
      item.real=round(Number(item.real||0)+converted.value); sku.value=null;barcode.value='';
    }
    function stop(){scanning.value=false;stream?.getTracks().forEach(t=>t.stop());stream=null;}
    async function startCamera(){
      if(scanning.value) return;
      scanning.value=true;
      try {
        const detector=new BarcodeDetector();
        const media=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:'environment'}}});
        if(!scanning.value){media.getTracks().forEach(t=>t.stop());return;}
        stream=media;video.value.srcObject=stream;await video.value.play();
        while(scanning.value){
          const codes=await detector.detect(video.value);
          if(codes.length && scanning.value){barcode.value=codes[0].rawValue;stop();await lookup();return;}
          await new Promise(r=>setTimeout(r,250));
        }
      }catch(e){stop();message.value='相机不可用，可输入条码或使用扫码枪';}
    }
    async function submit(){
      const lines=counted.value.map(r=>({stock_item_id:r.stock_item_id,qty:Number(r.real),expected_qty:r.qty}));
      if(busy.value||!lines.length) return;
      if(lines.some(l=>!Number.isFinite(l.qty)||l.qty<0||l.qty!==round(l.qty))) {message.value='实盘数须为非负数，最多三位小数';return;}
      const diff=lines.filter(l=>l.qty!==l.expected_qty).length, zero=lines.filter(l=>l.qty===0).length;
      if(diff && !reason.value.trim()){message.value='请填写差异原因';return;}
      if(!window.confirm('盘点 '+lines.length+' 项，盘零 '+zero+' 项，未盘 '+uncounted.value.length+' 项，差异 '+diff+' 项。确认更新库存？')) return;
      busy.value=true;
      try {
        const doc=await api.post('/api/stock-docs',{kind:'adjust',to_location_id:location.value,request_id:requestId,remark:reason.value,lines});
        requestId=Shouyin.rid();message.value='已盘点 '+doc.no;reason.value='';await load();
      }catch(e){message.value=e.message;}finally{busy.value=false;}
    }
    onMounted(load);Vue.onUnmounted(stop);
    return {locations,location,stock,busy,barcode,choices,sku,message,reason,qty,counted,uncounted,converted,round,load,select,lookup,accumulate,submit,scanning,video,camera,startCamera,stop};
  }
};
