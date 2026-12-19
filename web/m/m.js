// 手机管理系统：看板（含常用功能、营收明细）、订单（含详情与接单）、货品（库存/临期/商品改价与线上开关）、全部功能（按分类的功能图标、交班/销售核对/操作日志/账号管理）
const { createApp, ref, reactive, computed, onMounted, watch } = Vue;
const { api, yuan, today, printOpts, printReceipt } = Shouyin;

const daysAgo = (n) => {
  const d = new Date();
  d.setDate(d.getDate() - n);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 10);
};
const shortTime = (t) => (t ? String(t).slice(5, 16) : '');
const wan = (fen) => (Math.abs(fen) >= 1000000 ? (fen / 1000000).toFixed(2) + ' 万' : '¥' + yuan(fen));
const parseMoney = (v) => Shouyin.parseMoney(v);

const ICONS = {
  dash: '<path d="M4 13h4v7H4zM10 8h4v12h-4zM16 4h4v16h-4z"/>',
  orders: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2zM9 8h6M9 12h6"/>',
  goods: '<path d="M21 8l-9-5-9 5v8l9 5 9-5zM3 8l9 5 9-5M12 13v8"/>',
  more: '<circle cx="5" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.5" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.5" fill="currentColor" stroke="none"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  back: '<path d="m15 18-6-6 6-6"/>',
  chevDown: '<path d="m6 9 6 6 6-6"/>',
};
const svg = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k] || ''}</svg>`;

const App = {
  components: { MobileCount },
  template: `
  <div class="m-shell">
    <div v-if="toast" class="m-toast">{{toast}}</div>

    <!-- 登录 -->
    <div v-if="!user" class="m-login">
      <div class="m-login-card">
        <div class="m-mark">AW</div>
        <h1>手机管理系统</h1>
        <p>查看营收、处理订单、预警库存与门店设置</p>
        <input v-model="lf.username" class="m-inp" placeholder="账号" autocomplete="username" />
        <input v-model="lf.password" class="m-inp" type="password" placeholder="密码" autocomplete="current-password" @keyup.enter="login" />
        <button type="button" class="m-btn pri block" :disabled="busy" @click="login">{{busy ? '正在登录…' : '登录'}}</button>
        <div style="display:flex;justify-content:space-between;font-size:13px;color:var(--muted);margin-top:4px">
          <a href="/web/store/" style="color:var(--primary)">门店收银台</a>
          <a href="/web/admin/?ui=pc" style="color:var(--primary)">电脑版后台</a>
        </div>
      </div>
    </div>

    <!-- 无后台权限 -->
    <div v-else-if="!user.is_admin" class="m-login">
      <div class="m-login-card" style="text-align:center">
        <h1>这是门店账号</h1>
        <p>{{user.display_name || user.username}} 没有后台管理权限，请进入门店工作台。</p>
        <a class="m-btn pri block" href="/web/store/">进入门店工作台</a>
        <button type="button" class="m-btn block" @click="logout">退出登录</button>
      </div>
    </div>

    <!-- 主界面 -->
    <template v-else>
      <!-- 顶部栏 -->
      <header v-if="!sub" class="m-top">
        <div class="m-title">
          {{ {dash:'看板', orders:'订单', goods:'货品', more:'全部功能'}[tab] }}
          <small v-if="tab==='dash'">{{dateText}}</small>
        </div>
        <button v-if="tab==='dash' || tab==='orders'" type="button" class="m-store-btn" @click="storeSheet=true">
          <span>{{curStoreName}}</span><span style="display:flex" v-html="svg('chevDown')"></span>
        </button>
        <button v-else-if="tab==='goods' && goodsSeg==='stock'" type="button" class="m-store-btn" @click="locSheet=true">
          <span>{{curLocName}}</span><span style="display:flex" v-html="svg('chevDown')"></span>
        </button>
      </header>
      <header v-else class="m-top sub">
        <button type="button" class="m-back" @click="backSub"><span style="display:flex" v-html="svg('back')"></span>返回</button>
        <div class="m-title">{{subTitle}}</div>
      </header>

      <!-- ===== Tab 1：看板 ===== -->
      <main v-if="!sub && tab==='dash'" class="m-body">
        <nav v-if="dashAlerts.length" class="m-alert" aria-label="需要处理">
          <button v-for="a in dashAlerts" :key="a.key" type="button" class="m-alert-row" @click="a.go()">
            <span class="dot" :class="a.cls">{{a.badge}}</span>
            <span>{{a.text}}</span>
            <span class="m-chev">›</span>
          </button>
        </nav>

        <section class="m-hero" aria-label="今日实收">
          <span class="lbl">今日实收 · {{curStoreName}}</span>
          <span class="big">¥{{yuan(dash.today.net)}}</span>
          <div class="row">
            <span v-if="todayDelta">比昨天<b :class="todayDelta.cls">{{todayDelta.text}}</b></span>
            <span>单数<b>{{dash.today.orders || 0}}</b></span>
            <span>客单价<b>¥{{dash.today.orders ? yuan(Math.round((dash.today.net || 0) / dash.today.orders)) : '0.00'}}</b></span>
          </div>
        </section>

        <section v-if="commonApps.length" class="m-apps" aria-label="常用功能">
          <h3>常用功能<button type="button" class="m-apps-all" @click="goTab('more')">全部功能 ›</button></h3>
          <div class="m-apps-grid">
            <component :is="x.href ? 'a' : 'button'" v-for="x in commonApps" :key="x.name" class="m-app" :href="x.href" :type="x.href ? null : 'button'" @click="x.go && x.go()">
              <span class="m-app-ico" v-html="appIcon(x.icon)"></span><span class="m-app-n">{{x.name}}</span><span v-if="x.href" class="m-pc" title="在电脑版后台页面打开">PC</span>
            </component>
          </div>
        </section>

        <div class="m-tiles">
          <div class="m-tile">
            <span class="lbl">本月实收</span>
            <span class="val">{{wan(dash.month.net || 0)}}</span>
            <span class="ft">共 {{dash.month.orders || 0}} 单</span>
          </div>
          <div class="m-tile">
            <span class="lbl">本月毛利</span>
            <span class="val">{{wan(dash.month.profit || 0)}}</span>
            <span class="ft">毛利率 {{dash.month.net > 0 ? (dash.month.profit / dash.month.net * 100).toFixed(1) + '%' : '—'}}</span>
          </div>
        </div>

        <button type="button" class="m-card" style="text-align:left" @click="openRevenue">
          <div class="m-h"><span>近 14 天实收</span><span class="m-link">营收明细 ›</span></div>
          <div v-if="dash.trend.length && !dash.trend.some(d => d.val > 0)" class="m-bars-empty">近 14 天还没有收款，开单后这里会显示每天的实收</div>
          <div v-else class="m-bars">
            <i v-for="(d, i) in dash.trend" :key="d.label" :class="{on: i === dash.trend.length - 1}" :style="{height: d.h + '%'}" :title="d.label + ' ¥' + yuan(d.val)"></i>
          </div>
          <div class="m-bars-axis" v-if="dash.trend.length">
            <span>{{dash.trend[0].label}}</span>
            <span>{{dash.trend[Math.floor(dash.trend.length / 2)].label}}</span>
            <span>今天</span>
          </div>
        </button>
      </main>

      <!-- ===== 子页：营收明细 ===== -->
      <main v-if="sub==='revenue'" class="m-body">
        <div class="m-seg">
          <button v-for="p in [['today','今天'],['7d','近 7 天'],['month','本月']]" :key="p[0]" type="button" :class="{on: revPeriod===p[0]}" @click="revPeriod=p[0]; loadRevenue()">{{p[1]}}</button>
        </div>
        <section class="m-hero">
          <span class="lbl">实收 · {{revRangeText}}</span>
          <span class="big">¥{{yuan(rev.total.net)}}</span>
          <div class="row">
            <span>毛利<b>¥{{yuan(rev.total.profit)}}</b></span>
            <span>单数<b>{{rev.total.orders || 0}}</b></span>
            <span>优惠<b>¥{{yuan(rev.total.discount)}}</b></span>
            <span>退款<b>¥{{yuan(rev.total.refunded)}}</b></span>
          </div>
        </section>
        <div class="m-card">
          <div class="m-h">渠道占比</div>
          <div class="m-split-bar">
            <span :style="{width: posPct + '%', background: '#0A7F79'}"></span>
            <span :style="{width: (100 - posPct) + '%', background: '#00C0E8'}"></span>
          </div>
          <div class="m-line"><span>门店收银</span><b>{{rev.total.pos_orders || 0}} 单（{{posPct}}%）</b></div>
          <div class="m-line"><span>扫码点单</span><b>{{rev.total.online_orders || 0}} 单（{{100 - posPct}}%）</b></div>
        </div>
        <div class="m-card">
          <div class="m-h"><span>商品销量 Top 10</span><button type="button" class="m-link" @click="openSales">全部 ›</button></div>
          <div v-if="!rev.top.length" class="m-sub">这段时间暂无销售</div>
          <div v-for="(r, i) in rev.top" :key="i" class="m-line">
            <span style="color:var(--text);min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><b style="display:inline-block;width:20px;color:var(--muted);font-weight:500">{{i + 1}}</b>{{r.name}}</span>
            <b>{{r.qty}} 件</b>
          </div>
        </div>
      </main>

      <!-- ===== Tab 2：订单 ===== -->
      <main v-if="!sub && tab==='orders'" class="m-body">
        <div class="m-tiles m-tiles3">
          <div class="m-tile"><span class="lbl">待接单</span><span class="val warn">{{ord.counts.pending || 0}}</span></div>
          <div class="m-tile"><span class="lbl">待收款</span><span class="val">{{ord.counts.unpaid || 0}}</span></div>
          <div class="m-tile"><span class="lbl">当前列表</span><span class="val">{{ord.loading ? '–' : ord.total}}</span></div>
        </div>
        <div class="m-search-row">
          <label class="m-search">
            <span style="display:flex" v-html="svg('search')"></span>
            <input v-model.trim="ord.kw" type="search" placeholder="单号 / 床号 / 电话" @keyup.enter="loadOrders">
          </label>
          <button type="button" class="m-store-btn" @click="ord.source = ord.source === 'online' ? '' : (ord.source === 'pos' ? 'online' : 'pos'); loadOrders()">
            {{ { '': '全部来源', online: '扫码点单', pos: '门店收银' }[ord.source] }}
          </button>
        </div>
        <div class="m-seg">
          <button v-for="s in [['all','全部'],['pending','待接单'],['unpaid','待收款'],['completed','已完成'],['refund','有退款']]" :key="s[0]" type="button" :class="{on: ord.status===s[0]}" @click="ord.status=s[0]; loadOrders()">{{s[1]}}</button>
        </div>
        <button v-if="ord.counts.no_handler || ord.status === 'handler'" type="button" class="m-hdbar" :class="{on: ord.status === 'handler'}" @click="ord.status = ord.status === 'handler' ? 'all' : 'handler'; loadOrders()">
          <i class="m-dotn">{{ord.counts.no_handler || 0}}</i><span>笔订单未选经办人</span><b>{{ord.status === 'handler' ? '看全部 ›' : '只看这些 ›'}}</b></button>
        <div v-if="ord.loading" class="m-skel" aria-label="加载中"><i v-for="k in 4" :key="k"></i></div>
        <div v-else-if="!ord.rows.length" class="m-empty">暂无符合条件的订单
          <button v-if="ord.status !== 'all' || ord.kw || ord.source" type="button" class="m-btn m-empty-btn" @click="ord.status = 'all'; ord.kw = ''; ord.source = ''; loadOrders()">查看全部订单</button></div>
        <template v-else>
        <button v-for="o in ord.rows" :key="o.id" type="button" class="m-row" @click="openOrder(o)">
          <div class="main">
            <span class="m-name">{{orderTitle(o)}}</span>
            <span class="m-sub m-goods"><span class="g">{{o.items.map(i => i.product_name + ' ×' + i.qty).join('、')}}</span><span class="n">共 {{o.items.reduce((a, i) => a + (+i.qty || 0), 0)}} 件</span></span>
            <span class="m-sub num">{{shortTime(o.created_at)}}<template v-if="o.source === 'online'"> · 扫码点单</template></span>
          </div>
          <div class="side">
            <span class="amt">¥{{yuan(o.payable_amount)}}</span>
            <span v-if="o.handler_pending" class="m-tag m-tr">未选经办人</span>
            <span v-else class="m-tag" :class="ordTagCls(o)">{{o.status_text}}</span>
          </div>
          <span class="m-chev">›</span>
        </button>
        </template>
      </main>

      <!-- ===== 子页：订单详情 ===== -->
      <template v-if="sub==='orderDetail' && ordDetail">
        <main class="m-body">
          <div class="m-card">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <b style="font-size:19px;font-weight:600">{{orderTitle(ordDetail)}}</b>
              <span class="m-tag" :class="ordTagCls(ordDetail)">{{ordDetail.status_text}} · {{ordDetail.pay_status_text}}</span>
            </div>
            <div class="m-sub num">{{ordDetail.no}} · {{ordDetail.source_text}} · {{shortTime(ordDetail.created_at)}}</div>
            <div v-if="ordDetail.contact_phone" class="m-call">
              <div style="flex:1"><div class="m-sub">联系电话</div><b class="num" style="font-size:16px">{{ordDetail.contact_phone}}</b></div>
              <a :href="'tel:' + ordDetail.contact_phone">拨号</a>
            </div>
            <div v-if="ordDetail.remark" class="m-line"><span>备注</span><b style="color:var(--danger)">{{ordDetail.remark}}</b></div>
            <div v-if="ordDetail.handler_name || ordDetail.handler_pending" class="m-line"><span>经办人</span>
              <b v-if="ordDetail.handler_name">{{ordDetail.handler_name}}</b><b v-else style="color:var(--danger)">未选</b></div>
          </div>
          <div class="m-card">
            <div class="m-h">商品明细</div>
            <div v-for="it in ordDetail.items" :key="it.id" class="m-line">
              <span style="color:var(--text)">{{it.product_name}}<template v-if="it.sku_name && it.sku_name !== '默认'"> · {{it.sku_name}}</template> ×{{it.qty}}</span>
              <b>¥{{yuan(it.amount)}}</b>
            </div>
            <div style="border-top:1px solid var(--line-soft);padding-top:10px;display:flex;flex-direction:column;gap:6px">
              <div v-if="ordDetail.discount_amount" class="m-line"><span>优惠</span><b>−¥{{yuan(ordDetail.discount_amount)}}</b></div>
              <div v-if="ordDetail.refunded_amount" class="m-line"><span>已退</span><b style="color:var(--danger)">−¥{{yuan(ordDetail.refunded_amount)}}</b></div>
              <div class="m-line"><span style="color:var(--text);font-weight:600">应收</span><b style="font-size:20px">¥{{yuan(ordDetail.payable_amount)}}</b></div>
            </div>
          </div>
          <div v-if="ordDetail.logs && ordDetail.logs.length" class="m-card">
            <div class="m-h">操作记录</div>
            <div v-for="(l, i) in ordDetail.logs" :key="i" class="m-sub num" style="line-height:1.6">{{shortTime(l.created_at)}} · {{l.action}} {{l.detail}}</div>
          </div>
        </main>
        <div v-if="ordDetail.status === 'pending' || can('orders') || can('pos')" class="m-btnbar">
          <button v-if="can('reprint')" type="button" class="m-btn" @click="printOrd">补打小票</button>
          <button v-if="can('orders') && ordDetail.status === 'pending'" type="button" class="m-btn pri" @click="acceptOrd">接单</button>
          <button v-if="(can('orders') || can('pos')) && (ordDetail.handler_pending || ordDetail.handler_name)" type="button" class="m-btn" :class="{pri: ordDetail.handler_pending}" @click="openHandlers">{{ordDetail.handler_name ? '更换经办人' : '选择经办人'}}</button>
        </div>
      </template>

      <!-- ===== Tab 3：货品（库存 / 临期 / 商品） ===== -->
      <main v-if="!sub && tab==='goods'" class="m-body">
        <div class="m-seg">
          <button type="button" :class="{on: goodsSeg==='stock'}" @click="goodsSeg='stock'; loadStock()">库存</button>
          <button type="button" :class="{on: goodsSeg==='expiry'}" @click="goodsSeg='expiry'; loadExpiry()">临期<template v-if="expiryRows.length"> · {{expiryRows.length}}</template></button>
          <button type="button" :class="{on: goodsSeg==='products'}" @click="goodsSeg='products'; loadProducts()">商品</button>
        </div>

        <!-- 库存 -->
        <template v-if="goodsSeg==='stock'">
          <label class="m-search">
            <span style="display:flex" v-html="svg('search')"></span>
            <input v-model.trim="stockKw" type="search" placeholder="搜索库存品名称或编码">
          </label>
          <div class="m-chips">
            <button type="button" class="m-chip" :class="{on: stockFilter==='all'}" @click="stockFilter='all'">全部 {{stockRows.length}}</button>
            <button type="button" class="m-chip" :class="{on: stockFilter==='low'}" @click="stockFilter='low'">低于预警 {{stockLowCount}}</button>
            <button type="button" class="m-chip" :class="{on: stockFilter==='zero'}" @click="stockFilter='zero'">缺货 {{stockZeroCount}}</button>
          </div>
          <div v-if="!stockLoaded" class="m-skel" aria-label="加载中"><i v-for="k in 6" :key="k"></i></div>
          <div v-else-if="!shownStock.length" class="m-empty">{{ stockKw ? '没有匹配的库存品' : (stockFilter === 'all' ? '这个地点还没有库存品' : '没有' + (stockFilter === 'low' ? '低于预警' : '缺货') + '的库存品') }}</div>
          <div v-else class="m-list">
            <div v-for="r in shownStock.slice(0, 80)" :key="r.stock_item_id" class="m-item" style="min-height:58px">
              <div class="m-item-main">
                <span class="m-name">{{r.name}}</span>
                <span class="m-sub num"><template v-if="+r.expired_qty"><span style="color:var(--danger)">其中过期 {{r.expired_qty}}</span> · </template>预警量 <template v-if="r.alert_qty != null">{{r.alert_qty}} {{r.unit || ''}}</template><template v-else>未设置</template></span>
              </div>
              <span class="m-qty"><b class="num" :style="{color: r.current <= 0 ? 'var(--danger)' : (r.low ? 'var(--warn)' : 'var(--text)')}">{{r.current}}</b><small>{{r.unit || ''}}</small></span>
            </div>
          </div>
        </template>

        <!-- 临期 -->
        <template v-if="goodsSeg==='expiry'">
          <div v-if="!expiryLoaded" class="m-skel" aria-label="加载中"><i v-for="k in 4" :key="k"></i></div>
          <div v-else-if="!expiryRows.length" class="m-empty">当前没有临期或已过期批次</div>
          <template v-else>
            <template v-if="expiredList.length">
              <div class="m-sectitle">已过期（{{expiredList.length}}）</div>
              <div class="m-list">
                <div v-for="(b, i) in expiredList" :key="i" class="m-item" style="min-height:60px">
                  <div class="m-item-main">
                    <span class="m-name">{{b.name}}</span>
                    <span class="m-sub num">批号 {{b.batch_no || '—'}} · {{b.location_name || ''}} · 剩 {{b.qty}}</span>
                  </div>
                  <span class="m-tag m-tr">{{b.expiry_date}} 已过期</span>
                </div>
              </div>
            </template>
            <template v-if="soonList.length">
              <div class="m-sectitle">即将到期（{{soonList.length}}）</div>
              <div class="m-list">
                <div v-for="(b, i) in soonList" :key="i" class="m-item" style="min-height:60px">
                  <div class="m-item-main">
                    <span class="m-name">{{b.name}}</span>
                    <span class="m-sub num">批号 {{b.batch_no || '—'}} · {{b.location_name || ''}} · 剩 {{b.qty}}</span>
                  </div>
                  <span class="m-tag m-to">{{b.expiry_date}}</span>
                </div>
              </div>
            </template>
          </template>
          <div class="m-sub" style="text-align:center">临期天数可在电脑端“业务规则”中调整</div>
        </template>

        <!-- 商品 -->
        <template v-if="goodsSeg==='products'">
          <label class="m-search">
            <span style="display:flex" v-html="svg('search')"></span>
            <input v-model.trim="prodKw" type="search" placeholder="名称 / 助记码 / 条码" @keyup.enter="loadProducts">
          </label>
          <div v-if="!prodLoaded" class="m-skel" aria-label="加载中"><i v-for="k in 6" :key="k"></i></div>
          <div v-else-if="!prodRows.length" class="m-empty">{{ prodKw ? '没有匹配的商品' : '还没有商品' }}</div>
          <div v-else class="m-list">
            <div v-for="p in prodRows.slice(0, 80)" :key="p.id" class="m-item" style="min-height:68px">
              <div class="m-thumb" :style="p.image ? {backgroundImage:'url(' + JSON.stringify(thumb(p.image, 120)) + ')'} : {}"><template v-if="!p.image"><svg class="ph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M21 8 12 3 3 8v8l9 5 9-5z"/><path d="M3 8l9 5 9-5M12 13v8"/></svg></template></div>
              <div class="m-item-main">
                <span class="m-name">{{p.name}}</span>
                <button v-if="can('catalog')" type="button" style="text-align:left;color:var(--primary);font-size:14px;font-weight:500" class="num" @click="openPrice(p)">¥{{priceText(p)}} · 改价</button>
                <span v-else class="m-sub num">¥{{priceText(p)}}</span>
              </div>
              <div v-if="can('catalog')" style="display:flex;flex-direction:column;align-items:center;gap:2px">
                <button type="button" class="m-switch" :class="{on: p.online_visible}" role="switch" :aria-checked="p.online_visible" aria-label="线上可见" @click="toggleOnline(p)"></button>
                <span class="m-sub" style="font-size:11px">线上</span>
              </div>
            </div>
          </div>
          <div class="m-sub" style="text-align:center">新增商品、规格和库存品绑定请在电脑端操作</div>
        </template>
      </main>

      <!-- ===== Tab 4：全部功能 ===== -->
      <main v-if="sub==='count' && can('inventory')" class="m-body"><mobile-count/></main>
      <main v-if="sub==='exceptions' && can('reports')" class="m-body">
        <div class="m-card"><input type="date" class="m-inp" v-model="dayCheck" @change="exceptions">
          <p v-for="c in checkData.channels">{{c.provider==='wechat'?'微信':'支付宝'}} · {{c.source}} {{c.count??'—'}} 笔</p>
          <p v-if="checkData.issues && !checkData.issues.length">暂无待核对记录</p>
          <div v-for="r in checkData.issues" class="m-item"><div class="m-item-main"><b>{{r.reason}}</b><div class="m-sub">{{r.no}}</div></div>{{r.amount===null?'—':'¥'+yuan(r.amount)}}</div>
        </div>
      </main>
      <main v-if="!sub && tab==='more'" class="m-body">
        <div class="m-list">
          <div class="m-item" style="min-height:68px">
            <span class="m-av">{{(user.display_name || user.username).slice(0, 1)}}</span>
            <div class="m-item-main">
              <span class="m-name" style="font-size:17px;font-weight:600">{{user.display_name || user.username}}</span>
              <span class="m-sub">{{user.role_name || '管理员'}}</span>
            </div>
          </div>
        </div>

        <section v-for="g in appGroups" :key="g.name" class="m-apps">
          <h3>{{g.name}}</h3>
          <div class="m-apps-grid">
            <component :is="x.href ? 'a' : 'button'" v-for="x in g.items" :key="x.name" class="m-app" :href="x.href" :type="x.href ? null : 'button'" @click="x.go && x.go()">
              <span class="m-app-ico" v-html="appIcon(x.icon)"></span><span class="m-app-n">{{x.name}}</span><span v-if="x.href" class="m-pc" title="在电脑版后台页面打开">PC</span>
            </component>
          </div>
        </section>

        <template v-if="stores.length">
          <div class="m-sectitle">线上接单</div>
          <div class="m-list">
            <div v-for="s in stores" :key="s.id" class="m-item">
              <div class="m-item-main">
                <span class="m-name">{{s.name}}</span>
                <span class="m-sub">关闭后病人扫码不可下单</span>
              </div>
              <button type="button" class="m-switch" :class="{on: s.accept_online_orders !== false}" role="switch" :aria-checked="s.accept_online_orders !== false" @click="toggleStoreOnline(s)"></button>
            </div>
          </div>
        </template>

        <div class="m-list">
          <button type="button" class="m-item" @click="changeMyPw">
            <span class="m-item-main"><span class="m-name">修改我的密码</span></span>
            <span class="m-chev">›</span>
          </button>
          <a class="m-item" href="/web/store/">
            <span class="m-item-main"><span class="m-name">进入门店收银台</span></span>
            <span class="m-chev">›</span>
          </a>
          <a class="m-item" href="/web/admin/?ui=pc">
            <span class="m-item-main"><span class="m-name">切到电脑版后台</span></span>
            <span class="m-chev">›</span>
          </a>
        </div>

        <div class="m-list">
          <button type="button" class="m-item" style="justify-content:center;color:var(--danger);font-weight:500" @click="logout">退出登录</button>
        </div>
      </main>

      <!-- ===== 子页：交班记录 ===== -->
      <main v-if="sub==='shifts'" class="m-body">
        <div v-if="!shiftRows.length" class="m-empty">近 7 天暂无交班记录</div>
        <div v-for="r in shiftRows" :key="r.id" class="m-card">
          <div style="display:flex;justify-content:space-between;align-items:center">
            <b style="font-size:16px;font-weight:600">{{r.cashier}} · {{r.store_name || ''}}</b>
            <span v-if="!r.ended_at" class="m-tag m-tb">当班中</span>
            <span v-else-if="r.cash_diff" class="m-tag m-tr">{{r.cash_diff > 0 ? '长款' : '短款'}} ¥{{yuan(Math.abs(r.cash_diff))}}</span>
            <span v-else class="m-tag m-tg">无差额</span>
          </div>
          <span class="m-sub num">{{shortTime(r.started_at)}} {{r.ended_at ? '– ' + shortTime(r.ended_at) : '起'}} · {{r.orders}} 单 · 净收 ¥{{yuan(r.net)}}</span>
          <div class="m-line"><span>应有 / 实点现金</span><b>¥{{yuan(r.expected_cash)}} / {{r.counted_cash == null ? '—' : '¥' + yuan(r.counted_cash)}}</b></div>
          <div v-if="r.remark" class="m-sub">备注：{{r.remark}}</div>
        </div>
      </main>

      <!-- ===== 子页：商品销售核对 ===== -->
      <main v-if="sub==='sales'" class="m-body">
        <div class="m-seg">
          <button v-for="p in [['today','今天'],['7d','近 7 天'],['month','本月']]" :key="p[0]" type="button" :class="{on: salesPeriod===p[0]}" @click="salesPeriod=p[0]; loadSales()">{{p[1]}}</button>
        </div>
        <div v-if="!salesRows.length" class="m-empty">这段时间暂无商品销售</div>
        <div v-else class="m-list">
          <div v-for="(r, i) in salesRows.slice(0, 60)" :key="i" class="m-item" style="min-height:58px">
            <div class="m-item-main">
              <span class="m-name">{{r.product_name}}<template v-if="r.sku_name && r.sku_name !== '默认'"> · {{r.sku_name}}</template></span>
              <span class="m-sub num">净售 {{r.net_qty}} 件</span>
            </div>
            <b class="num" style="font-weight:600">¥{{yuan(r.net_amount || 0)}}</b>
          </div>
        </div>
      </main>

      <!-- ===== 子页：操作日志 ===== -->
      <main v-if="sub==='audit'" class="m-body">
        <div v-if="!auditRows.length" class="m-empty">近 30 天暂无操作日志</div>
        <div v-else class="m-list">
          <div v-for="(a, i) in auditRows" :key="i" class="m-item" style="min-height:62px;align-items:flex-start">
            <div class="m-item-main">
              <span class="m-name">{{a.action}} · {{a.target || ''}}</span>
              <span class="m-sub">{{a.summary || '详情请在电脑端查看'}}</span>
              <span class="m-sub num">{{a.at}} · {{a.user_name}}</span>
            </div>
          </div>
        </div>
      </main>

      <!-- ===== 子页：账号管理 ===== -->
      <main v-if="sub==='accounts'" class="m-body">
        <div class="m-list">
          <button v-for="u in userRows" :key="u.id" type="button" class="m-item" style="min-height:60px" @click="acctSel = u">
            <span class="m-av" style="width:36px;height:36px;font-size:14px;background:var(--bg);color:var(--text-2)">{{(u.display_name || u.username).slice(0, 1)}}</span>
            <div class="m-item-main">
              <span class="m-name">{{u.display_name || u.username}}</span>
              <span class="m-sub">{{u.role_name}} · {{u.stores && u.stores.length ? u.stores.map(s => s.name).join('、') : '全部/未分配'}}</span>
            </div>
            <span class="m-tag" :class="u.active ? 'm-tg' : 'm-tn'">{{u.active ? '启用' : '停用'}}</span>
          </button>
        </div>
        <div class="m-sub" style="padding:0 8px">点击账号可重置密码或停用启用；新增账号与改角色权限请在电脑端操作。</div>
      </main>

      <!-- 底部 4 Tab 导航（主视图展示） -->
      <nav v-if="!sub" class="m-tabbar" aria-label="手机后台导航">
        <button type="button" class="m-tab" :class="{on: tab==='dash'}" @click="goTab('dash')"><span class="ti" v-html="svg('dash')"></span>看板</button>
        <button type="button" class="m-tab" :class="{on: tab==='orders'}" @click="goTab('orders')"><span class="ti"><span style="display:flex" v-html="svg('orders')"></span><span v-if="ord.counts.pending" class="bdg">{{ord.counts.pending}}</span></span>订单</button>
        <button type="button" class="m-tab" :class="{on: tab==='goods'}" @click="goTab('goods')"><span class="ti"><span style="display:flex" v-html="svg('goods')"></span><span v-if="goodsAlertCount" class="bdg">{{goodsAlertCount}}</span></span>货品</button>
        <button type="button" class="m-tab" :class="{on: tab==='more'}" @click="goTab('more')"><span class="ti" v-html="svg('more')"></span>全部功能</button>
      </nav>
    </template>

    <!-- 门店选择弹窗 -->
    <div v-if="storeSheet" class="m-mask" @click.self="storeSheet=false">
      <section class="m-sheet">
        <div class="m-grab"></div>
        <div class="m-list">
          <button type="button" class="m-item m-opt" :class="{on: storeId === null}" @click="pickStore(null)"><span>全部门店</span><span class="m-check" aria-hidden="true">✓</span></button>
          <button v-for="s in stores" :key="s.id" type="button" class="m-item m-opt" :class="{on: storeId === s.id}" @click="pickStore(s.id)"><span>{{s.name}}</span><span class="m-check" aria-hidden="true">✓</span></button>
        </div>
        <div class="m-list"><button type="button" class="m-item m-cancel" @click="storeSheet=false">取消</button></div>
      </section>
    </div>

    <!-- 选经办人：订单完成后选经手的员工，本店的排前面 -->
    <div v-if="hdSheet" class="m-mask" @click.self="hdSheet=false">
      <section class="m-sheet">
        <div class="m-grab"></div>
        <div class="m-h" style="text-align:center">选择经办人</div>
        <div class="m-list">
          <div v-if="!hdList.length" class="m-empty">加载中…</div>
          <button v-for="u in hdList" :key="u.id" type="button" class="m-item" style="justify-content:space-between" :disabled="hdBusy" @click="pickHandler(u)">
            <span :style="ordDetail && ordDetail.handler_id === u.id ? 'color:var(--primary);font-weight:600' : ''">{{u.name}}</span><span class="m-sub">{{u.here ? '本店' : ''}}</span></button>
        </div>
        <div class="m-list"><button type="button" class="m-item m-cancel" @click="hdSheet=false">取消</button></div>
      </section>
    </div>

    <!-- 库存地点选择弹窗 -->
    <div v-if="locSheet" class="m-mask" @click.self="locSheet=false">
      <section class="m-sheet">
        <div class="m-grab"></div>
        <div class="m-list">
          <button v-for="l in locations" :key="l.id" type="button" class="m-item m-opt" :class="{on: locId === l.id}" @click="locId = l.id; locSheet = false; loadStock()"><span>{{l.name}}</span><span class="m-check" aria-hidden="true">✓</span></button>
        </div>
        <div class="m-list"><button type="button" class="m-item m-cancel" @click="locSheet=false">取消</button></div>
      </section>
    </div>

    <!-- 商品改价弹窗 -->
    <div v-if="priceProd" class="m-mask" @click.self="priceProd=null">
      <section class="m-sheet">
        <div class="m-grab"></div>
        <div style="text-align:center"><b style="font-size:17px">{{priceProd.name}}</b><div class="m-sub">修改售价（元）</div></div>
        <div class="m-list">
          <div v-for="s in priceSkus" :key="s.id" class="m-item">
            <span class="m-name" style="flex:1">{{s.name === '默认' ? '统一售价' : s.name}}</span>
            <input v-model="s.price_y" inputmode="decimal" class="m-inp num" style="width:120px;height:38px;text-align:right" />
          </div>
        </div>
        <button type="button" class="m-btn pri block" :disabled="saving" @click="savePrice">{{saving ? '正在保存…' : '保存售价'}}</button>
        <button type="button" class="m-btn block" @click="priceProd=null">取消</button>
      </section>
    </div>

    <!-- 账号操作弹窗 -->
    <div v-if="acctSel" class="m-mask" @click.self="acctSel=null">
      <section class="m-sheet">
        <div class="m-grab"></div>
        <div style="text-align:center"><b style="font-size:17px">{{acctSel.display_name || acctSel.username}}</b><div class="m-sub">{{acctSel.role_name}}</div></div>
        <div class="m-list">
          <button type="button" class="m-item" style="justify-content:center;color:var(--primary)" @click="resetUserPw(acctSel)">重置密码</button>
          <button type="button" class="m-item" style="justify-content:center" :style="{color: acctSel.active ? 'var(--danger)' : 'var(--success)'}" @click="toggleUserActive(acctSel)">{{acctSel.active ? '停用账号' : '启用账号'}}</button>
        </div>
        <div class="m-list"><button type="button" class="m-item m-cancel" @click="acctSel=null">取消</button></div>
      </section>
    </div>
  </div>`,
  setup() {
    const user = ref(null), lf = reactive({ username: '', password: '' }), busy = ref(false), saving = ref(false);
    const tab = ref('dash'), sub = ref(''), toast = ref('');
    let toastTimer = null;
    const tip = (m) => { toast.value = m; clearTimeout(toastTimer); toastTimer = setTimeout(() => { toast.value = ''; }, 2400); };
    const can = (p) => !!(user.value && user.value.permissions && user.value.permissions.includes(p));

    const stores = ref([]), storeId = ref(null), storeSheet = ref(false);
    const locations = ref([]), locId = ref(null), locSheet = ref(false);
    const curStoreName = computed(() => storeId.value == null ? '全部门店' : ((stores.value.find(s => s.id === storeId.value) || {}).name || '门店'));
    const curLocName = computed(() => (locations.value.find(l => l.id === locId.value) || {}).name || '加载中…');
    const dateText = (() => { const d = new Date(); return (d.getMonth() + 1) + '月' + d.getDate() + '日 星期' + '日一二三四五六'[d.getDay()]; })();

    // 看板数据
    const dash = reactive({ today: {}, yesterday: {}, month: {}, trend: [], alerts: [], expiry: [] });
    const dashAlerts = computed(() => {
      const list = [];
      const expired = dash.expiry.filter(x => x.expired);
      if (expired.length) list.push({ key: 'exp', cls: 'red', badge: '!', text: expired.length + ' 批商品已过期，请及时处理', go: () => { tab.value = 'goods'; goodsSeg.value = 'expiry'; loadExpiry(); } });
      const zero = dash.alerts.filter(x => x.qty <= 0);
      if (zero.length) list.push({ key: 'zero', cls: 'red', badge: String(zero.length), text: zero.length + ' 个库存品缺货', go: () => { tab.value = 'goods'; goodsSeg.value = 'stock'; stockFilter.value = 'zero'; loadStock(); } });
      if (ord.counts.pending) list.push({ key: 'pend', cls: 'orange', badge: String(ord.counts.pending), text: ord.counts.pending + ' 笔扫码订单待接单', go: () => { tab.value = 'orders'; ord.status = 'pending'; loadOrders(); } });
      if (ord.counts.no_handler) list.push({ key: 'hd', cls: 'red', badge: String(ord.counts.no_handler), text: ord.counts.no_handler + ' 笔订单未选经办人', go: () => { tab.value = 'orders'; ord.status = 'handler'; loadOrders(); } });
      return list;
    });
    const todayDelta = computed(() => {
      const a = +dash.today.net || 0, b = +dash.yesterday.net || 0;
      if (!a || !b) return null;
      const r = ((a - b) / b * 100).toFixed(1);
      return { cls: a >= b ? 'up' : 'down', text: (a >= b ? '+' : '') + r + '%' };
    });
    const loadDash = async () => {
      const d = today(), yd = daysAgo(1), b14 = daysAgo(13), st = storeId.value || undefined;
      try {
        const [a, y, m, tr, po] = await Promise.all([
          api.get('/api/reports/revenue', { begin: d, end: d, store_id: st }),
          api.get('/api/reports/revenue', { begin: yd, end: yd, store_id: st }),
          api.get('/api/reports/revenue', { begin: d.slice(0, 8) + '01', end: d, group: 'month', store_id: st }),
          api.get('/api/reports/revenue', { begin: b14, end: d, store_id: st }),
          api.get('/api/orders', { status: 'pending', size: 1, store_id: st }),
        ]);
        dash.today = a.total || {}; dash.yesterday = y.total || {}; dash.month = m.total || {};
        ord.counts.pending = po.total || 0; ord.counts.no_handler = (po.counts || {}).no_handler || 0;
        const map = {};
        (tr.rows || []).forEach(r => { map[r.period] = (map[r.period] || 0) + (r.net || 0); });
        const arr = [];
        for (let i = 13; i >= 0; i--) { const k = daysAgo(i); arr.push({ label: k.slice(5).replace('-', '/'), val: map[k] || 0 }); }
        const max = Math.max(1, ...arr.map(x => x.val));
        dash.trend = arr.map(x => ({ ...x, h: x.val > 0 ? Math.max(8, Math.round(x.val / max * 100)) : 4 }));
      } catch (e) { tip(e.message); }
      if (can('inventory')) {
        try {
          [dash.alerts, dash.expiry] = await Promise.all([api.get('/api/stock-alerts'), api.get('/api/expiry-alerts')]);
          expiryRows.value = dash.expiry;
        } catch (e) {}
      }
    };

    // 营收明细
    const revPeriod = ref('7d'), rev = reactive({ total: {}, top: [] });
    const revBounds = (p) => { const d = today(); return p === 'today' ? [d, d] : (p === 'month' ? [d.slice(0, 8) + '01', d] : [daysAgo(6), d]); };
    const revRangeText = computed(() => { const [b, e] = revBounds(revPeriod.value); return b === e ? b.slice(5) : b.slice(5) + ' 至 ' + e.slice(5); });
    const posPct = computed(() => { const a = rev.total.pos_orders || 0, b = rev.total.online_orders || 0; return a + b ? Math.round(a / (a + b) * 100) : 50; });
    const loadRevenue = async () => {
      const [b, e] = revBounds(revPeriod.value), st = storeId.value || undefined;
      try {
        const [r, ps] = await Promise.all([
          api.get('/api/reports/revenue', { begin: b, end: e, store_id: st }),
          api.get('/api/reports/product-sales', { begin: b, end: e, store_id: st }),
        ]);
        rev.total = r.total || {};
        rev.top = (ps.rows || []).filter(x => x.net_qty > 0).sort((a, c) => c.net_qty - a.net_qty).slice(0, 10)
          .map(x => ({ name: x.product_name + (x.sku_name && x.sku_name !== '默认' ? ' · ' + x.sku_name : ''), qty: x.net_qty }));
      } catch (e) { tip(e.message); }
    };
    const openRevenue = () => { sub.value = 'revenue'; loadRevenue(); };

    // 订单
    const ord = reactive({ status: 'all', source: '', kw: '', rows: [], total: 0, counts: {}, loading: false });
    let ordSeq = 0;
    const ordDetail = ref(null);
    const ordFilters = { handler: { handler: 'none' }, all: {}, pending: { status: 'pending' }, unpaid: { status: 'accepted', pay_status: 'unpaid' }, completed: { status: 'completed' }, refund: { pay_status: 'partial_refunded,refunded,refunding,refund_failed' } };
    const orderTitle = (o) => o.source === 'online' ? (((o.area_name || '') + ' ' + (o.location_note || '')).trim() || '扫码点单') : '门店收银';
    const ordTagCls = (o) => o.status === 'pending' ? 'm-tr' : (o.status === 'completed' ? 'm-tg' : (o.status === 'cancelled' ? 'm-tn' : 'm-to'));
    // 切筛选时先清空旧列表进入加载，只认最后一次请求的结果，不会闪上一筛选的订单和计数
    const loadOrders = async () => {
      const n = ++ordSeq; ord.loading = true; ord.rows = []; syncHash();
      try {
        const r = await api.get('/api/orders', { store_id: storeId.value || undefined, source: ord.source || undefined, keyword: ord.kw || undefined, ...ordFilters[ord.status], page: 1, size: 50 });
        if (n !== ordSeq) return;
        ord.rows = r.items || []; ord.total = r.total || 0; ord.counts = r.counts || {};
      } catch (e) { if (n === ordSeq) tip(e.message); } finally { if (n === ordSeq) ord.loading = false; }
    };
    const openOrder = async (o) => {
      try { ordDetail.value = await api.get('/api/orders/' + o.id); sub.value = 'orderDetail'; } catch (e) { tip(e.message); }
    };
    const hdSheet = ref(false), hdList = ref([]), hdBusy = ref(false);
    const openHandlers = async () => {
      hdSheet.value = true; hdList.value = [];
      try { hdList.value = await api.get('/api/orders/handlers', { store_id: ordDetail.value.store_id }); } catch (e) { hdSheet.value = false; tip(e.message); }
    };
    const pickHandler = async (u) => {
      if (hdBusy.value) return; hdBusy.value = true;
      try { await api.post('/api/orders/handler', { order_ids: [ordDetail.value.id], user_id: u.id }); tip('经办人：' + u.name);
        hdSheet.value = false; ordDetail.value = await api.get('/api/orders/' + ordDetail.value.id); loadOrders(); }
      catch (e) { tip(e.message); } finally { hdBusy.value = false; }
    };
    const acceptOrd = async () => {
      try { await api.post('/api/orders/' + ordDetail.value.id + '/accept'); tip('已接单'); ordDetail.value = await api.get('/api/orders/' + ordDetail.value.id); loadOrders(); } catch (e) { tip(e.message); }
    };
    const printOrd = async () => {
      try {
        const r = await api.post('/api/orders/' + ordDetail.value.id + '/print', { reprint: ordDetail.value.print_count > 0, ...printOpts() });
        if (r && r.queued) tip('已发送到小票机'); else await printReceipt(r);
      } catch (e) { tip(e.message); }
    };

    // 货品（库存 / 临期 / 商品）
    // 库存默认看全部：只看“低于预警”时，数据多但没有预警的店首屏会是空的
    const goodsSeg = ref('stock'), stockKw = ref(''), stockFilter = ref('all'), stockRows = ref([]), expiryRows = ref([]), prodKw = ref(''), prodRows = ref([]);
    const stockLoaded = ref(false), prodLoaded = ref(false), expiryLoaded = ref(false);
    const goodsAlertCount = computed(() => dash.expiry.filter(x => x.expired).length + dash.alerts.filter(x => x.qty <= 0).length);
    const stockLowCount = computed(() => stockRows.value.filter(r => r.low).length);
    const stockZeroCount = computed(() => stockRows.value.filter(r => r.current <= 0).length);
    const shownStock = computed(() => {
      const k = stockKw.value.toLowerCase();
      return stockRows.value.filter(r => {
        if (stockFilter.value === 'low' && !r.low) return false;
        if (stockFilter.value === 'zero' && r.current > 0) return false;
        if (k && !(r.name.toLowerCase().includes(k) || (r.code || '').toLowerCase().includes(k))) return false;
        return true;
      });
    });
    const expiredList = computed(() => expiryRows.value.filter(x => x.expired));
    const soonList = computed(() => expiryRows.value.filter(x => !x.expired));
    const loadStock = async () => {
      if (!locations.value.length && can('inventory')) {
        try { locations.value = await api.get('/api/locations'); if (locations.value.length) locId.value = locations.value[0].id; } catch (e) {}
      }
      syncHash();
      if (!locId.value) { stockLoaded.value = true; return; }
      stockLoaded.value = false;
      try { const d = today(); stockRows.value = await api.get('/api/stock-ledger', { location_id: locId.value, begin: d, end: d }); } catch (e) { tip(e.message); } finally { stockLoaded.value = true; }
    };
    const loadExpiry = async () => { syncHash(); try { expiryRows.value = await api.get('/api/expiry-alerts'); dash.expiry = expiryRows.value; } catch (e) { tip(e.message); } finally { expiryLoaded.value = true; } };
    const loadProducts = async () => { syncHash(); try { prodRows.value = await api.get('/api/products', { keyword: prodKw.value || undefined }); } catch (e) { tip(e.message); } finally { prodLoaded.value = true; } };
    const priceText = (p) => { const ps = (p.skus || []).map(s => s.price); if (!ps.length) return '0.00'; const a = Math.min(...ps), b = Math.max(...ps); return a === b ? yuan(a) : yuan(a) + ' 起'; };
    const toggleOnline = async (p) => {
      const next = !p.online_visible;
      try {
        await api.put('/api/products/' + p.id, { ...p, online_visible: next });
        p.online_visible = next; tip(next ? '已设为线上可见' : '已从线上点单下架');
      } catch (e) { tip(e.message); }
    };
    const priceProd = ref(null), priceSkus = ref([]);
    const openPrice = (p) => { priceProd.value = p; priceSkus.value = (p.skus || []).map(s => ({ ...s, price_y: yuan(s.price) })); };
    const savePrice = async () => {
      for (const s of priceSkus.value) { if (parseMoney(s.price_y) === null) return tip('售价请填合法数字，如 12 或 12.5'); }
      saving.value = true;
      try {
        const body = { ...priceProd.value, skus: priceSkus.value.map((s, i) => ({ id: s.id, name: s.name, barcode: s.barcode || '', price: parseMoney(s.price_y), cost: s.cost, stock_item_id: s.stock_item_id || null, deduct_qty: s.deduct_qty || 1, image: s.image || '', active: s.active !== false, sort: i })) };
        await api.put('/api/products/' + priceProd.value.id, body);
        tip('售价已更新'); priceProd.value = null; loadProducts();
      } catch (e) { tip(e.message); } finally { saving.value = false; }
    };

    // 全部功能：门店开关 / 交班 / 销售核对 / 日志 / 账号
    const toggleStoreOnline = async (s) => {
      const next = s.accept_online_orders === false;
      try { await api.put('/api/stores/' + s.id, { ...s, accept_online_orders: next }); s.accept_online_orders = next; tip(next ? '已开启线上接单' : '已关闭线上接单'); } catch (e) { tip(e.message); }
    };
    const shiftRows = ref([]);
    const openShifts = async () => { sub.value = 'shifts'; try { shiftRows.value = await api.get('/api/shifts', { begin: daysAgo(6), end: today() }); } catch (e) { tip(e.message); } };
    const salesPeriod = ref('7d'), salesRows = ref([]);
    const loadSales = async () => { const [b, e] = revBounds(salesPeriod.value); try { salesRows.value = (await api.get('/api/reports/product-sales', { begin: b, end: e, store_id: storeId.value || undefined })).rows || []; } catch (e) { tip(e.message); } };
    const openSales = () => { sub.value = 'sales'; loadSales(); };
    const auditRows = ref([]);
    const openAudit = async () => { sub.value = 'audit'; try { auditRows.value = (await api.get('/api/audit-logs', { begin: daysAgo(29), end: today(), page: 1 })).rows || []; } catch (e) { tip(e.message); } };
    const userRows = ref([]), acctSel = ref(null);
    const openAccounts = async () => { sub.value = 'accounts'; try { userRows.value = await api.get('/api/users'); } catch (e) { tip(e.message); } };
    const resetUserPw = async (u) => {
      const n = prompt('输入 ' + (u.display_name || u.username) + ' 的新密码（至少 6 位）：');
      if (!n) return;
      if (n.length < 6) return tip('密码至少 6 位');
      try {
        await api.put('/api/users/' + u.id, { username: u.username, display_name: u.display_name, role_id: u.role_id, store_ids: (u.stores || []).map(s => s.id), active: u.active, password: n, min_discount_rate: u.min_discount_rate, max_adjust_amount: u.max_adjust_amount });
        tip('密码已重置'); acctSel.value = null;
      } catch (e) { tip(e.message); }
    };
    const toggleUserActive = async (u) => {
      const next = !u.active;
      if (!confirm('确定' + (next ? '启用' : '停用') + '账号 ' + (u.display_name || u.username) + '？')) return;
      try {
        await api.put('/api/users/' + u.id, { username: u.username, display_name: u.display_name, role_id: u.role_id, store_ids: (u.stores || []).map(s => s.id), active: next, password: null, min_discount_rate: u.min_discount_rate, max_adjust_amount: u.max_adjust_amount });
        u.active = next; tip(next ? '已启用' : '已停用'); acctSel.value = null;
      } catch (e) { tip(e.message); }
    };
    const changeMyPw = async () => {
      const o = prompt('当前密码：'); if (o === null) return;
      const n = prompt('新密码（至少 6 位）：'); if (!n) return;
      if (n.length < 6) return tip('新密码至少 6 位');
      try { const r = await api.post('/api/auth/password', { old_password: o, new_password: n }); api.setToken(r.token); tip('密码已修改'); } catch (e) { tip(e.message); }
    };

    const dayCheck=ref(daysAgo(1)), checkData=ref({});
    const exceptions=async()=>{
      checkData.value={}; sub.value='exceptions'; const day=dayCheck.value;
      try{ const result=await api.get('/api/finance/daily',{day}); if(day===dayCheck.value) checkData.value=result; }catch(e){tip(e.message);}
    };
    const subTitle = computed(() => ({ count:'扫码盘点', exceptions:'收款核查', revenue: '营收明细', orderDetail: '订单详情', shifts: '交班记录', sales: '商品销售核对', audit: '操作日志', accounts: '账号管理' }[sub.value] || ''));
    const backSub = () => { sub.value = ''; };
    // 当前页记在网址 # 后面（#dashboard / #orders / #goods/stock …），刷新或从电脑版页面返回时回到原来的页面。
    // 第一次打开不写 #，网址保持 /web/m/
    let hashReady = false;
    const TAB_HASH = { dash: 'dashboard', orders: 'orders', goods: 'goods', more: 'more' };
    // 换主标签时新增一条历史（手机返回键回到上一个标签）；同一标签里换子标签只改当前这条
    let fromPop = false;
    const syncHash = (push) => {
      if (!hashReady || !user.value || fromPop) return;
      let h = TAB_HASH[tab.value] || 'dashboard';
      if (tab.value === 'goods') h += '/' + goodsSeg.value;
      if (tab.value === 'orders' && ord.status !== 'all') h += '/' + ord.status;
      if (location.hash.slice(1) === h) return;
      const curTab = decodeURIComponent(location.hash.slice(1)).split('/')[0];
      if (push === true && curTab !== h.split('/')[0]) history.pushState(null, '', '#' + h);
      else history.replaceState(null, '', '#' + h);
    };
    const readHash = () => {
      const [t, s2] = decodeURIComponent(location.hash.slice(1)).split('/');
      const k = Object.keys(TAB_HASH).find(x => TAB_HASH[x] === t);
      if (!k) return false;
      if (k === 'goods' && ['stock', 'expiry', 'products'].includes(s2)) goodsSeg.value = s2;
      if (k === 'orders' && s2 && ordFilters[s2]) ord.status = s2;
      goTab(k); return true;
    };
    // 返回 / 前进：按网址切回对应标签，不再写历史；回到第一次打开时（没有 #）就是看板
    window.addEventListener('popstate', () => {
      if (!user.value || !user.value.is_admin) return;
      fromPop = true;
      try { if (!readHash()) { tab.value = 'dash'; sub.value = ''; loadDash(); } } finally { fromPop = false; }
    });
    const goTab = (t) => {
      tab.value = t; sub.value = ''; hashReady = true; syncHash(true);
      if (t === 'dash') loadDash();
      else if (t === 'orders') loadOrders();
      else if (t === 'goods') { if (goodsSeg.value === 'stock') loadStock(); else if (goodsSeg.value === 'expiry') loadExpiry(); else loadProducts(); }
    };
    const pickStore = (id) => { storeId.value = id; storeSheet.value = false; if (tab.value === 'dash') loadDash(); else if (tab.value === 'orders') loadOrders(); };

    const afterLogin = async () => {
      if (!user.value || !user.value.is_admin) return;
      try { stores.value = await api.get('/api/stores'); } catch (e) {}
      loadDash();
      if (location.hash.length > 1) readHash();
      if (window.ShouyinAssistant) ShouyinAssistant.mount({ storeId: () => (stores.value.length === 1 ? stores.value[0].id : null) });
    };
    const login = async () => {
      busy.value = true;
      try { const r = await api.post('/api/auth/login', lf); api.setToken(r.token); user.value = r.user; await afterLogin(); }
      catch (e) { tip(e.message); } finally { busy.value = false; }
    };
    const logout = () => { if (!confirm('确定退出登录？')) return; api.setToken(''); user.value = null; sub.value = ''; window.ShouyinAssistant && ShouyinAssistant.unmount(); };
    window.onUnauthorized = () => { user.value = null; sub.value = ''; window.ShouyinAssistant && ShouyinAssistant.unmount(); };
    onMounted(async () => { if (api.token()) { try { user.value = await api.get('/api/auth/me'); await afterLogin(); } catch (e) {} } });
    // “全部功能”页：按分类排的功能图标。手机版已有的打开手机页面，其余打开后台对应页（手机排版）；按权限显示
    const A = (name, icon, perm, k) => ({ name, icon, perm, href: '/web/admin/#' + k });
    const APPS = [
      ['经营', [{ name: '经营概况', icon: 'home', perm: 'reports', go: () => goTab('dash') }, { name: '订单管理', icon: 'receipt', perm: 'reports', go: () => goTab('orders') },
        A('营收报表', 'chart', 'reports', 'revenue'), A('异常中心', 'alert', 'reports', 'exceptions'), A('收款对账', 'cash', 'reports', 'dailyFinance'),
        { name: '收款异常', icon: 'check', perm: 'reports', go: () => exceptions() },
        { name: '交班记录', icon: 'clock', perm: 'reports', go: () => openShifts() },
        { name: '销售核对', icon: 'bars', perm: 'reports', go: () => openSales() }, A('供应商月结', 'calendar', 'reports', 'monthlyFinance')]],
      ['库存', [{ name: '扫码盘点', icon: 'scan', perm: 'inventory', go: () => { sub.value = 'count'; } }, A('库存总览', 'warehouse', 'inventory', 'inventory'), A('入库出库', 'box', 'inventory', 'stockIn'),
        A('按表盘点', 'list', 'inventory', 'stockCount'), A('要货调拨', 'transfer', 'inventory', 'requests'),
        A('批次效期', 'hourglass', 'inventory', 'batches'), A('单据台账', 'inbox', 'inventory', 'docs')]],
      ['商品资料', [{ name: '商品档案', icon: 'package', perm: 'catalog', go: () => { goodsSeg.value = 'products'; goTab('goods'); } }, A('商品分类', 'tag', 'catalog', 'categories'),
        A('库存品', 'layers', 'catalog', 'stockItems'), A('供应商', 'truck', 'catalog', 'suppliers')]],
      ['门店设置', [A('门店与区域', 'store', 'stores', 'stores'), A('小票设置', 'printer', 'receipt_config', 'receipt'),
        A('业务规则', 'sliders', 'stores', 'rules')]],
      ['系统', [{ name: '账号管理', icon: 'users', perm: 'users', go: () => openAccounts() }, A('角色权限', 'lock', 'users', 'accounts'),
        { name: '操作日志', icon: 'history', perm: 'users', go: () => openAudit() }, A('助手记录', 'chat', 'users', 'assistantLogs')]],
    ];
    const appGroups = computed(() => APPS.map(([name, items]) => ({ name, items: items.filter(x => can(x.perm)) })).filter(g => g.items.length));
    const appIcon = (n) => Shouyin.icon(n);
    // 看板上的常用功能：每天要用的放出来，其余进“全部功能”；按权限显示，最多 8 个
    const COMMON = ['入库出库', '扫码盘点', '要货调拨', '库存总览', '商品档案', '营收报表', '收款对账', '交班记录'];
    const commonApps = computed(() => { const all = appGroups.value.flatMap(g => g.items); return COMMON.map(n => all.find(x => x.name === n)).filter(Boolean).slice(0, 8); });

    return {
      appGroups, appIcon, commonApps,
      user, lf, busy, saving, tab, sub, subTitle, toast, can, svg, yuan, wan, shortTime, thumb: Shouyin.thumb, dateText,
      stores, storeId, storeSheet, curStoreName, pickStore, locations, locId, locSheet, curLocName,
      dash, dashAlerts, todayDelta, revPeriod, rev, revRangeText, posPct, openRevenue, loadRevenue,
      ord, ordDetail, orderTitle, ordTagCls, loadOrders, openOrder, acceptOrd, printOrd,
      hdSheet, hdList, hdBusy, openHandlers, pickHandler,
      goodsSeg, goodsAlertCount, stockKw, stockFilter, stockRows, stockLowCount, stockZeroCount, shownStock, loadStock,
      expiryRows, expiredList, soonList, loadExpiry, prodKw, prodRows, loadProducts, priceText, toggleOnline, priceProd, priceSkus, openPrice, savePrice,
      toggleStoreOnline, shiftRows, openShifts, salesPeriod, salesRows, loadSales, openSales, auditRows, openAudit,
      userRows, acctSel, openAccounts, resetUserPw, toggleUserActive, changeMyPw,
      dayCheck, checkData, exceptions, goTab, backSub, login, logout, stockLoaded, prodLoaded, expiryLoaded,
    };
  },
};

createApp(App).mount('#app');
