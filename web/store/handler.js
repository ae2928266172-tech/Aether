// ---------------- 经办人 ----------------
// 订单完成后选经办人（经手这单的员工），出问题能直接找到人。
// orders 给了就给这几单选；不给就列出本店还没选经办人的单，勾选后一起指定。
const handlerCache = {};  // 门店 → { at, list }，可选的人 5 分钟内不重复取
async function loadHandlers(storeId, force) {
  const c = handlerCache[storeId];
  if (!force && c && Date.now() - c.at < 300000) return c.list;
  const list = await api.get('/api/orders/handlers', { store_id: storeId });
  handlerCache[storeId] = { at: Date.now(), list };
  return list;
}

const HandlerDialog = {
  props: ['modelValue', 'storeId', 'orders', 'me'],
  emits: ['update:modelValue', 'done'],
  template: `
  <el-dialog :model-value="modelValue" title="选择经办人" width="min(680px,96vw)" top="6vh" class="touch-dialog hd-dlg" @update:model-value="close" @open="init">
    <template v-if="todo">
      <div class="hd-sec"><span>未选经办人的订单</span>
        <button v-if="list.length > 1" type="button" class="hd-all" @click="toggleAll">{{allOn ? '全不选' : '全选'}}</button></div>
      <el-empty v-if="!loading && !list.length" :image-size="64" description="都已选好经办人" />
      <div v-else class="hd-list">
        <button v-for="o in list" :key="o.id" type="button" class="hd-o" :class="{on: picked.has(o.id)}" @click="toggle(o.id)">
          <span class="hd-ck" aria-hidden="true"></span>
          <span class="hd-main"><b>{{o.source === 'online' ? (((o.area_name || '') + ' ' + (o.location_note || '')).trim() || '扫码点单') : '门店收银'}}</b>
            <span class="muted">{{(o.completed_at || o.created_at).slice(5, 16)}} · {{o.no}}</span>
            <span class="hd-goods muted">{{goods(o)}}</span></span>
          <span class="money">¥{{yuan(o.payable_amount)}}</span>
        </button>
      </div>
    </template>
    <div v-else-if="orders && orders.length" class="hd-one">
      <span v-if="orders.length === 1">订单 {{orders[0].no}} · ¥{{yuan(orders[0].payable_amount)}}<template v-if="orders[0].handler_name"> · 现经办人 <b>{{orders[0].handler_name}}</b></template></span>
      <span v-else>{{orders.length}} 单</span>
    </div>
    <div class="hd-sec"><span>{{todo ? '指定为经办人' : '经办人'}}</span></div>
    <div class="hd-people">
      <button v-for="p in here" :key="p.id" type="button" class="hd-p" :class="{me: p.id === meId}" :disabled="busy || (todo && !picked.size)" @click="assign(p)">{{p.name}}</button>
    </div>
    <template v-if="others.length">
      <button type="button" class="hd-more" @click="more = !more">其他门店人员 {{others.length}}<span class="ico" v-html="icon('chevronDown')" :class="{up: more}"></span></button>
      <div v-if="more" class="hd-people">
        <button v-for="p in others" :key="p.id" type="button" class="hd-p" :disabled="busy || (todo && !picked.size)" @click="assign(p)">{{p.name}}</button>
      </div>
    </template>
    <template #footer><el-button size="large" @click="close(false)">稍后再选</el-button></template>
  </el-dialog>`,
  setup(props, { emit }) {
    const people = ref([]), list = ref([]), picked = ref(new Set()), busy = ref(false), loading = ref(false), more = ref(false);
    const meId = computed(() => props.me || null);
    const todo = computed(() => !props.orders);
    const here = computed(() => people.value.filter(p => p.here));
    const others = computed(() => people.value.filter(p => !p.here));
    const allOn = computed(() => list.value.length && picked.value.size === list.value.length);
    const goods = (o) => (o.items || []).map(i => i.product_name + (i.sku_name !== '默认' ? '(' + i.sku_name + ')' : '') + '×' + i.qty).join('，');
    const close = () => emit('update:modelValue', false);
    const toggle = (id) => { const s = new Set(picked.value); s.has(id) ? s.delete(id) : s.add(id); picked.value = s; };
    const toggleAll = () => { picked.value = allOn.value ? new Set() : new Set(list.value.map(o => o.id)); };
    const init = async () => {
      more.value = false;
      loading.value = true;
      try {
        const [ps, t] = await Promise.all([loadHandlers(props.storeId),
          todo.value ? api.get('/api/orders/handler-todo', { store_id: props.storeId }) : null]);
        people.value = ps;
        if (t) { list.value = t.items; picked.value = new Set(t.items.map(o => o.id)); }
      } catch (e) { err(e); } finally { loading.value = false; }
    };
    const assign = async (p) => {
      const ids = todo.value ? [...picked.value] : props.orders.map(o => o.id);
      if (!ids.length || busy.value) return;
      busy.value = true;
      try {
        const out = await api.post('/api/orders/handler', { order_ids: ids, user_id: p.id });
        ElMessage.success((ids.length > 1 ? ids.length + ' 单' : '') + '经办人：' + p.name);
        emit('done', out);
        if (todo.value) {
          list.value = list.value.filter(o => !picked.value.has(o.id));
          picked.value = new Set(list.value.map(o => o.id));
          if (!list.value.length) close();
        } else close();
      } catch (e) { err(e); if (/停用/.test(e.message || '')) loadHandlers(props.storeId, true).then(v => (people.value = v)); }
      finally { busy.value = false; }
    };
    return { todo, list, picked, busy, loading, more, here, others, allOn, meId, goods, close, toggle, toggleAll, init, assign, yuan, icon };
  },
};
