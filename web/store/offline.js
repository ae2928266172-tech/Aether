// 每笔暂存使用独立键，多个标签页同时补传也使用原结算号。
function offlineKeys(scope) {
  return Object.keys(localStorage).filter(k=>k.startsWith('shouyin_cash_'+scope+'_')).sort();
}

function offlineCash(props, scope, pendingKey, cart, remark, checkoutId, total, reset, blocked) {
  const pending=ref([]), open=ref(false), sending=ref(false), offline=ref(!navigator.onLine);
  const error=ref('');
  let checking=false;
  function read() {
    pending.value=offlineKeys(scope).map(k=>{
      const entry=JSON.parse(localStorage.getItem(k));
      if (!entry?.body?.request_id || entry.body.operator_id!==props.user.id ||
          entry.body.store_id!==props.storeId || k!=='shouyin_cash_'+scope+'_'+entry.body.request_id)
        throw new Error('暂存记录异常，请保留本机数据并核查');
      return {...entry,k};
    });
  }
  function refresh() {
    try { read(); } catch(e) { error.value=e.message; }
  }
  async function record() {
    if (!offline.value || blocked() || !cart.value.length || checking) return;
    checking=true;
    try {
      const original=JSON.stringify([checkoutId.value,cart.value,remark.value]);
      const lines=cart.value.map(i=>({sku_id:i.sku_id,qty:Number(i.qty),unit_price:i.price}));
      if (!total.value || lines.some(i=>!Number.isSafeInteger(i.qty)||i.qty<=0) || remark.value.length>200)
        throw new Error('请核对商品数量、金额及备注（最多 200 字）');
      await ElMessageBox.confirm('已收足现金 ¥'+yuan(total.value)+'？按当前原价暂存，联网后入账。补传前请勿清理浏览器数据或换机。','确认离线收款',
        {confirmButtonText:'现金已收，暂存',cancelButtonText:'取消',type:'warning'});
      if (blocked() || localStorage.getItem(pendingKey) ||
          original!==JSON.stringify([checkoutId.value,cart.value,remark.value]))
        throw new Error('购物车或交易状态已变动，请重新核对');
      read();
      const body={request_id:checkoutId.value,operator_id:props.user.id,store_id:props.storeId,
        lines,amount:total.value,remark:remark.value,offline_at:new Date().toISOString()};
      const key='shouyin_cash_'+scope+'_'+body.request_id;
      if (localStorage.getItem(key)) throw new Error('本单已经暂存，请先核对');
      const data=JSON.stringify({body,items:cart.value.map(i=>i.name+' '+i.sku+' × '+i.qty).join('、')});
      localStorage.setItem(key,data);
      if (localStorage.getItem(key)!==data) throw new Error('写入后核验失败');
      reset(); checkoutId.value=rid();
      refresh();
      ElMessage.success('离线现金已暂存，待联网入账');
      if (!offline.value) sync();
    } catch(e) {
      if(e?.message) ElMessage.error('请核对现金和本机记录，勿重复收款。'+e.message);
    } finally { checking=false; }
  }
  async function sync() {
    if (sending.value || !navigator.onLine) return;
    sending.value=true; error.value='';
    try {
      read();
      const failures=[];
      for (const row of pending.value) {
        try {
          const o=await api.post('/api/pos/offline-cash',row.body);
          if (!o?.id) throw new Error('没有收到订单回执');
          localStorage.removeItem(row.k);
          ElMessage.success('现金已入账 '+o.no);
        } catch(e) {
          failures.push(row.body.request_id+' '+e.message);
          if (e instanceof TypeError || !navigator.onLine || !api.token()) break;
        }
      }
      if (failures.length) throw new Error(failures.join('；'));
    } catch(e) {
      error.value='补传未完成，保留原记录，请核查。'+e.message;
    } finally { refresh(); sending.value=false; }
  }
  let timer, active=true;
  async function probe() {
    let down=!navigator.onLine;
    if (!down) {
      const ctrl=new AbortController(), timeout=setTimeout(()=>ctrl.abort(),4000);
      try { down=!(await (await fetch('/api/health',{cache:'no-store',signal:ctrl.signal})).json()).ok; }
      catch(e) { down=true; }
      finally { clearTimeout(timeout); }
    }
    if (!active) return;
    offline.value=down || !navigator.onLine;
    refresh();
    if (!offline.value && pending.value.length && !error.value) await sync();
  }
  function disconnected() { offline.value=true; }
  function reconnect() { error.value=''; probe(); }
  refresh();
  if (pending.value.some(r=>r.body.request_id===checkoutId.value)) {
    reset(); checkoutId.value=rid();
  }
  onMounted(()=>{
    probe(); timer=setInterval(probe,20000);
    window.addEventListener('online',reconnect);
    window.addEventListener('offline',disconnected);
    window.addEventListener('storage',refresh);
  });
  onUnmounted(()=>{
    active=false; clearInterval(timer);
    window.removeEventListener('online',reconnect);
    window.removeEventListener('offline',disconnected);
    window.removeEventListener('storage',refresh);
  });
  return {cashQueue:pending,cashOpen:open,cashError:error,offline,recordCash:record,syncCash:sync,sending};
}
