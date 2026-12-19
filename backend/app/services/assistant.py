"""智能助手：员工用中文提问，服务器调用 DeepSeek 回答。

2026-12-17 Aether 确认的规则：
- 只给后台和门店员工用（权限点 assistant），扫码点单顾客不能用。
- DeepSeek 只能调用下面写好的只读查询，每个查询按提问人账号权限过滤：店员看不到营收、成本和别的门店。
- 发给 DeepSeek 的内容不含顾客手机号、床号、备注。
- 每人每天提问次数、全站每月费用上限在“业务规则”里设置；问答记录保留 90 天。
- 2026-12-17 Aether 加：后台管理员可以让它代办新增商品、改价、出入库等，但只生成待确认单，
  点“确认执行”后才执行并记操作日志，见 services/assistant_actions.py。

密钥放服务器环境变量 DEEPSEEK_API_KEY（/etc/shouyin/shouyin.env），不进代码和数据库。
"""
from __future__ import annotations

import json
import os
from datetime import date, datetime, timedelta

import httpx
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from ..db import now
from ..models import AssistantLog, Location, Order, Store, User
from ..security import has_perm
from ..settings_store import get_setting

MAX_QUESTION = 500
MAX_ROUNDS = 5          # 最多几轮“调查询 → 再想”
KEEP_DAYS = 90
TIMEOUT = 60

# DeepSeek 价格（元 / 百万 tokens，高峰价；空闲时段半价）。2026-12 价格页：
# https://api-docs.deepseek.com/zh-cn/quick_start/pricing/
PRICE_HIT, PRICE_MISS, PRICE_OUT = 0.04, 2.0, 8.0


class AssistantError(Exception):
    """给员工看的错误（未配置、超限、网络问题）。partial：出错前已经产生的用量。"""
    partial: dict | None = None


def api_key() -> str:
    return os.environ.get("DEEPSEEK_API_KEY", "").strip()


def model_name() -> str:
    return os.environ.get("DEEPSEEK_MODEL", "deepseek-flash").strip() or "deepseek-flash"


def base_url() -> str:
    return os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com").rstrip("/")


def peak(t: datetime) -> bool:
    """北京时间工作日 9–12 点、14–18 点为高峰价。法定节假日也按高峰算（多估不少估）。"""
    return t.weekday() < 5 and (9 <= t.hour < 12 or 14 <= t.hour < 18)


def cost_of(usage: dict, t: datetime) -> int:
    """一次调用的费用，单位 0.0001 元。"""
    hit = int(usage.get("prompt_cache_hit_tokens") or 0)
    miss = int(usage.get("prompt_cache_miss_tokens") or max(0, int(usage.get("prompt_tokens") or 0) - hit))
    out = int(usage.get("completion_tokens") or 0)
    yuan = (hit * PRICE_HIT + miss * PRICE_MISS + out * PRICE_OUT) / 1_000_000
    if not peak(t):
        yuan /= 2
    return int(round(yuan * 10000 + 0.4999))


def month_cost(db: Session) -> int:
    t = now()
    start = datetime(t.year, t.month, 1)
    return int(db.scalar(select(func.coalesce(func.sum(AssistantLog.cost), 0)).where(AssistantLog.at >= start)) or 0)


def today_count(db: Session, user_id: int) -> int:
    start = datetime.combine(now().date(), datetime.min.time())
    return int(db.scalar(select(func.count()).select_from(AssistantLog)
                         .where(AssistantLog.user_id == user_id, AssistantLog.at >= start)) or 0)


def status(db: Session, user: User) -> dict:
    rules = get_setting(db, "rules")
    limit = int(rules.get("assistant_daily_limit", 100))
    used = today_count(db, user.id)
    budget = int(rules.get("assistant_monthly_budget", 50))
    spent = month_cost(db)
    d = {"configured": bool(api_key()), "enabled": bool(rules.get("assistant_enabled", True)),
         "allowed": has_perm(user, "assistant"), "daily_limit": limit, "used_today": used,
         "over_budget": budget > 0 and spent >= budget * 10000, "suggestions": suggestions(db, user)}
    if user.role.is_admin:
        d.update(month_cost=round(spent / 10000, 2), monthly_budget=budget)
    return d


def check_can_ask(db: Session, user: User) -> None:
    if not has_perm(user, "assistant"):
        raise AssistantError("你的账号没有开通智能助手")
    rules = get_setting(db, "rules")
    if not rules.get("assistant_enabled", True):
        raise AssistantError("智能助手已在业务规则里关闭")
    if not api_key():
        raise AssistantError("智能助手还没有配置，请管理员在服务器上填写 DeepSeek 密钥")
    limit = int(rules.get("assistant_daily_limit", 100))
    if limit <= 0 or today_count(db, user.id) >= limit:
        raise AssistantError(f"今天的提问次数已用完（每人每天 {limit} 次），明天再来")
    budget = int(rules.get("assistant_monthly_budget", 50))
    if budget > 0 and month_cost(db) >= budget * 10000:
        raise AssistantError(f"本月智能助手费用已到上限 {budget} 元，已暂停使用，可在业务规则里调整")


def suggestions(db: Session, user: User) -> list[str]:
    s = []
    if has_perm(user, "reports"):
        s += ["今天各门店卖了多少？", "本月卖得最好的 10 个商品"]
    if stock_locations(db, user):
        s += ["哪些商品 30 天内过期？", "哪些商品库存不够了？"]
    if has_perm(user, "pos"):
        s += ["我这个班收了多少钱？"]
    from ..models import Product
    name = db.scalar(select(Product.name).where(Product.active.is_(True)).order_by(Product.sort, Product.id).limit(1))
    s += ([f"{name}多少钱？"] if name else []) + ["换货怎么操作？"]
    return s[:4]


# ---------------- 可见范围 ----------------

def visible_stores(db: Session, user: User) -> list[Store]:
    if user.role.is_admin:
        return list(db.scalars(select(Store).order_by(Store.id)))
    return sorted(user.stores, key=lambda s: s.id)


def stock_locations(db: Session, user: User) -> list[Location]:
    """能查库存的地点：后台库存权限看全部仓库和门店；店员只看后台允许查看库存的本店。"""
    if has_perm(user, "inventory"):
        return list(db.scalars(select(Location).where(Location.active.is_(True)).order_by(Location.kind.desc(), Location.id)))
    if not has_perm(user, "stock_view"):
        return []
    ids = [s.location_id for s in user.stores if s.staff_can_view_stock and s.location_id]
    return list(db.scalars(select(Location).where(Location.id.in_(ids)))) if ids else []


class Denied(Exception):
    pass


def _pick(items, name: str | None, label: str):
    """按名称挑门店 / 地点：完全相同优先，其次包含。没填名称返回 None。"""
    name = (name or "").strip()
    if not name:
        return None
    exact = [x for x in items if x.name == name]
    if exact:
        return exact[0]
    part = [x for x in items if name in x.name or x.name in name]
    if len(part) == 1:
        return part[0]
    raise Denied(f"找不到{label}“{name}”，或你没有它的权限。可选：" + "、".join(x.name for x in items))


def _day(v, default: date) -> date:
    if not v:
        return default
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        raise Denied(f"日期格式不对：{v}，请用 YYYY-MM-DD")


def _range(args: dict, days: int = 0):
    today = now().date()
    b = _day(args.get("begin"), today - timedelta(days=days))
    e = _day(args.get("end"), today)
    if e < b:
        b, e = e, b
    if (e - b).days > 366:
        raise Denied("一次最多查 366 天")
    return b, e


def y(fen) -> float:
    return round((fen or 0) / 100, 2)


def _num(q):
    try:
        f = float(q)
    except (TypeError, ValueError):
        return q
    return int(f) if f == int(f) else round(f, 3)


# ---------------- 查询（只读） ----------------

def t_revenue(db: Session, user: User, args: dict, ctx: dict):
    if not has_perm(user, "reports"):
        raise Denied("你的账号没有营收报表权限，不能查营收")
    from ..routers.reports import revenue
    from .orders import PAY_METHODS
    store = _pick(visible_stores(db, user), args.get("store"), "门店")
    group = args.get("group") or "day"
    if group not in ("day", "week", "month"):
        group = "day"
    b, e = _range(args)
    r = revenue(begin=b, end=e, store_id=store.id if store else None, group=group, export=False, db=db, _=user)

    def conv(x):
        return {"单数": x["orders"], "门店收银单数": x["pos_orders"], "扫码点单单数": x["online_orders"],
                "商品原价": y(x["original"]), "优惠": y(x["discount"]), "收款": y(x["received"]),
                "退款": y(x["refunded"]), "实收": y(x["net"]), "销售件数": _num(x["qty"]),
                "退货件数": _num(x["refund_qty"]), "成本": y(x["cost"]), "毛利": y(x["profit"]),
                "各支付方式净收": {PAY_METHODS[m]: y(a) for m, a in x["methods"].items() if a}}
    rows = [{"期间": x["period"], "门店": x["store_name"], **conv(x)} for x in r["rows"]]
    out = {"开始": r["begin"], "结束": r["end"], "门店": store.name if store else "全部门店",
           "说明": "金额单位元；按收款时间统计，未收款和已取消不计；实收=收款-退款",
           "合计": conv(r["total"])}
    out["明细"] = rows[:40]
    if len(rows) > 40:
        out["提示"] = f"明细共 {len(rows)} 行，只列出前 40 行，可改按周或按月汇总"
    return out, f"营收 {out['开始']}~{out['结束']} {out['门店']}"


def t_products(db: Session, user: User, args: dict, ctx: dict):
    if not has_perm(user, "reports"):
        raise Denied("你的账号没有营收报表权限，不能查商品销量")
    from ..routers.reports import product_sales
    store = _pick(visible_stores(db, user), args.get("store"), "门店")
    b, e = _range(args)
    r = product_sales(begin=b, end=e, store_id=store.id if store else None, keyword=str(args.get("keyword") or "")[:50],
                      category_id=None, export=False, db=db, _=user)
    rows = r["rows"]
    if args.get("order_by") == "amount":
        rows = sorted(rows, key=lambda x: -x["net"])
    limit = max(1, min(int(args.get("limit") or 10), 50))
    items = [{"商品": x["product_name"], "规格": x["sku_name"], "销售件数": _num(x["sold_qty"]),
              "退货件数": _num(x["refund_qty"]), "净件数": _num(x["net_qty"]), "净收": y(x["net"]),
              "成本": y(x["cost"]), "单数": x["order_count"]} for x in rows[:limit]]
    return ({"开始": r["begin"], "结束": r["end"], "门店": store.name if store else "全部门店",
             "共有规格数": len(rows), "排行": items, "说明": "金额单位元"},
            f"商品销量 {r['begin']}~{r['end']} {store.name if store else '全部门店'}")


def _locations(db: Session, user: User, name: str | None):
    locs = stock_locations(db, user)
    if not locs:
        raise Denied("你的账号不能查看库存（需要库存权限，门店还需后台允许本店查看库存）")
    loc = _pick(locs, name, "仓库或门店")
    return [loc] if loc else locs


def t_stock(db: Session, user: User, args: dict, ctx: dict):
    from ..routers.stores import _balances
    keyword = str(args.get("keyword") or "").strip()[:50]
    locs = _locations(db, user, args.get("location"))
    out = []
    for loc in locs:
        rows = _balances(db, loc.id, keyword)
        if not keyword:
            rows = [r for r in rows if r["qty"] or r["low"]]
        for r in rows:
            out.append({"地点": loc.name, "库存品": r["name"], "单位": r["unit"], "库存": _num(r["qty"]),
                        "其中已过期": _num(r["expired_qty"]), "可用": _num(r["available_qty"]),
                        "预警量": r["alert_qty"], "低于预警": r["low"], "最早到期": r["earliest_expiry"]})
    res = {"结果数": len(out), "库存": out[:80]}
    if len(out) > 80:
        res["提示"] = "结果较多，只列出前 80 行，可指定商品名或地点缩小范围"
    if not out:
        res["提示"] = "没有找到。库存按“库存品”名称查，可换个更短的关键词"
    return res, "库存 " + (keyword or "全部") + " " + ("、".join(l.name for l in locs) if len(locs) <= 3 else "全部地点")


def t_expiry(db: Session, user: User, args: dict, ctx: dict):
    from ..routers.stores import _batch_out, _doc_ctx
    from . import inventory as inv
    locs = _locations(db, user, args.get("location"))
    ids = {l.id for l in locs}
    days = args.get("days")
    if days is None:
        days = int(get_setting(db, "rules").get("expiry_alert_days", 30))
    days = max(-3650, min(int(days), 3650))
    today = now().date()
    limit = today + timedelta(days=days)
    c = _doc_ctx(db)
    rows = [_batch_out(b, c["names"], c["locs"], today) for b in inv.batches_at(db, None)
            if b.location_id in ids and b.expiry_date and b.expiry_date <= limit]
    out = [{"地点": r["location_name"], "库存品": r["name"], "批号": r["batch_no"], "有效期至": r["expiry_date"],
            "剩余天数": r["days_left"], "已过期": r["expired"], "数量": _num(r["qty"]), "单位": r["unit"]} for r in rows]
    res = {"范围": f"{days} 天内到期（含已过期）", "结果数": len(out), "批次": out[:80]}
    if len(out) > 80:
        res["提示"] = "结果较多，只列出前 80 条"
    return res, f"批次效期 {days} 天内"


def t_low(db: Session, user: User, args: dict, ctx: dict):
    from . import inventory as inv
    locs = _locations(db, user, args.get("location"))
    ids = {l.id for l in locs}
    rows = [r for r in inv.low_stock(db) if r["location_id"] in ids]
    out = [{"地点": r["location_name"], "库存品": r["name"], "库存": _num(r["qty"]), "预警量": _num(r["alert_qty"]),
            "差": _num(r["short"]), "单位": r["unit"]} for r in rows]
    return {"结果数": len(out), "低库存": out[:80]}, "低库存"


def t_orders(db: Session, user: User, args: dict, ctx: dict):
    from .orders import PAY_STATUS_TEXT, STATUS_TEXT
    if not (has_perm(user, "orders") or has_perm(user, "pos") or has_perm(user, "reports")):
        raise Denied("你的账号没有订单权限")
    stores = visible_stores(db, user)
    store = _pick(stores, args.get("store"), "门店")
    q = select(Order).where(Order.status != "awaiting_pay")
    q = q.where(Order.store_id == store.id) if store else q.where(Order.store_id.in_([s.id for s in stores]))
    no = str(args.get("order_no") or "").strip()[:40]
    if no:
        q = q.where(Order.no.contains(no))
    else:
        b, e = _range(args, days=0)
        q = q.where(Order.created_at >= datetime.combine(b, datetime.min.time()),
                    Order.created_at < datetime.combine(e + timedelta(days=1), datetime.min.time()))
    st = args.get("status")
    if st in STATUS_TEXT:
        q = q.where(Order.status == st)
    if args.get("refunded"):
        q = q.where(Order.pay_status.in_(["partial_refunded", "refunded", "refunding", "refund_failed"]))
    if args.get("source") in ("pos", "online"):
        q = q.where(Order.source == args["source"])
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    limit = max(1, min(int(args.get("limit") or 10), 30))
    rows = db.scalars(q.order_by(Order.id.desc()).limit(limit)).all()
    out = []
    for o in rows:
        # 不发顾客手机号、床号、备注
        out.append({"单号": o.no, "门店": o.store.name, "来源": "门店收银" if o.source == "pos" else "扫码点单",
                    "区域": o.area_name or "", "状态": STATUS_TEXT[o.status], "付款": PAY_STATUS_TEXT[o.pay_status],
                    "应收": y(o.payable_amount), "已收": y(o.paid_amount), "已退": y(o.refunded_amount),
                    "下单时间": o.created_at.strftime("%Y-%m-%d %H:%M") if o.created_at else "",
                    "商品": [f"{i.product_name}/{i.sku_name}×{_num(i.qty)}" + (f"（退{_num(i.refunded_qty)}）" if i.refunded_qty else "")
                           for i in o.items]})
    return {"共找到": total, "列出": len(out), "订单": out, "说明": "金额单位元"}, "订单 " + (no or "按日期")


def t_requisitions(db: Session, user: User, args: dict, ctx: dict):
    from ..routers.requisitions import list_reqs
    from ..routers.requisitions import STATUS_TEXT
    status = args.get("status")
    if status == "fulfilled":  # 兼容旧工具名称
        status = "done"
    if status and status not in STATUS_TEXT:
        raise ValueError("未知要货状态")
    stores = visible_stores(db, user)
    store = _pick(stores, args.get("store"), "门店")
    if has_perm(user, "inventory"):
        targets = [store.id if store else None]
    elif has_perm(user, "requisition"):
        targets = [store.id] if store else [s.id for s in stores]
    else:
        raise Denied("你的账号没有要货权限")
    out = []
    for sid in targets:
        r = list_reqs(store_id=sid, status=status, page=1, size=20, db=db, user=user)
        for x in r["items"]:
            out.append({"单号": x["no"], "门店": x["store_name"], "状态": x["status_text"], "申请时间": x["created_at"],
                        "申请人": x["created_by_name"], "处理时间": x["handled_at"], "处理说明": x["handle_note"],
                        "明细": [f"{l['name']} {l['qty']}{l['unit']}" + ("" if l["sent_qty"] is None else f"（发 {l['sent_qty']}）")
                               for l in x["lines"]]})
    return {"要货单": out[:20]}, "要货单"


def t_shift(db: Session, user: User, args: dict, ctx: dict):
    if not has_perm(user, "pos"):
        raise Denied("你的账号没有收银权限")
    from ..routers.shifts import _current, shift_out
    from .orders import PAY_METHODS
    stores = visible_stores(db, user)
    store = _pick(stores, args.get("store"), "门店") or next((s for s in stores if s.id == ctx.get("store_id")), None) \
        or (stores[0] if len(stores) == 1 else None)
    if not store:
        raise Denied("请说明是哪家门店：" + "、".join(s.name for s in stores))
    s = _current(db, store.id, user.id)
    if not s:
        return {"当班": False, "门店": store.name, "说明": "你在这家门店没有正在进行的班次"}, "本班"
    d = shift_out(db, s)
    methods = {PAY_METHODS.get(k, k): {"收款": y(v["pay"]), "退款": y(v["refund"])}
               for k, v in (d["methods"] or {}).items() if v.get("pay") or v.get("refund")}
    return {"当班": True, "门店": d["store_name"], "收银员": d["cashier"], "开班时间": d["started_at"],
            "备用金": y(d["opening_cash"]), "单数": d["orders"], "净收": y(d["net"]), "各支付方式": methods,
            "钱箱应有现金": y(d["expected_cash"]), "说明": "金额单位元，统计到现在"}, "本班交班数据"


def t_product(db: Session, user: User, args: dict, ctx: dict):
    """商品资料：售价、规格、条码、分类、单位、扣哪个库存品。所有能用助手的人都能查；成本、供应商只给商品资料权限。"""
    from ..models import Category, Product, ProductCategory, Sku, StockItem
    from ..serialize import product_out
    admin = has_perm(user, "catalog")
    kw = str(args.get("keyword") or "").strip()[:50]
    q = select(Product).order_by(Product.sort, Product.id)
    if not (admin and args.get("include_inactive")):
        q = q.where(Product.active.is_(True))
    if kw:
        # 名称、货号、助记码、条码，或规格扣的库存品名称里含关键词都算
        q = q.where(Product.name.contains(kw) | Product.code.contains(kw) | Product.mnemonic.contains(kw.lower())
                    | Product.id.in_(select(Sku.product_id).where(Sku.barcode == kw))
                    | Product.id.in_(select(Sku.product_id).join(StockItem, StockItem.id == Sku.stock_item_id)
                                     .where(StockItem.name.contains(kw))))
    cat = str(args.get("category") or "").strip()
    if cat:
        cats = [c for c in db.scalars(select(Category)) if cat in c.name]
        if not cats:
            raise Denied(f"找不到分类“{cat}”")
        ids = {c.id for c in cats} | {c.id for c in db.scalars(select(Category).where(Category.parent_id.in_([c.id for c in cats])))}
        q = q.where(Product.category_id.in_(ids)
                    | Product.id.in_(select(ProductCategory.product_id).where(ProductCategory.category_id.in_(ids))))
    if not kw and not cat:
        raise Denied("请给出商品名称、条码或分类")
    rows = db.scalars(q).all()
    limit = max(1, min(int(args.get("limit") or 20), 50))
    out = []
    for p in rows[:limit]:
        d = product_out(p, admin=admin)
        item = {"商品": d["name"], "分类": d["category_name"] or "", "单位": d["unit"],
                "扫码点单显示": d["online_visible"], "规格": []}
        if d["code"]:
            item["货号"] = d["code"]
        if not d["active"]:
            item["已停用"] = True
        if p.is_device and d.get("reg_cert_no"):
            item["注册证号"] = d["reg_cert_no"]
        if admin and d.get("supplier_name"):
            item["供应商"] = d["supplier_name"]
        for sk in d["skus"]:
            r = {"规格": sk["name"], "售价": y(sk["price"]), "条码": sk["barcode"] or "",
                 "扣库存品": sk["stock_item_name"] or "", "每份扣": sk["deduct_qty"]}
            if not sk["active"]:
                r["已停用"] = True
            if admin:
                o = next((x for x in p.skus if x.id == sk["id"]), None)
                cost = sk.get("cost")
                if cost is None and o is not None and o.stock_item is not None:
                    cost = round((o.stock_item.cost or 0) * float(o.deduct_qty or 1))  # 规格没单独填成本：按库存品成本 × 扣减量
                if cost is not None:
                    r["成本"] = y(cost)
            item["规格"].append(r)
        out.append(item)
    res = {"共找到": len(rows), "商品": out, "说明": "售价单位元，各门店售价相同"}
    if len(rows) > limit:
        res["提示"] = f"只列出前 {limit} 个"
    if not rows:
        res["提示"] = "没有找到。可换更短的关键词、拼音首字母或条码"
    return res, "商品资料 " + (kw or cat)


def t_categories(db: Session, user: User, args: dict, ctx: dict):
    from ..models import Category, Product
    cats = list(db.scalars(select(Category).where(Category.active.is_(True)).order_by(Category.sort, Category.id)))
    counts = {}
    for p in db.scalars(select(Product).where(Product.active.is_(True))):
        ids = {c.id for c in p.categories} | ({p.category_id} if p.category_id else set())
        for i in ids:
            counts[i] = counts.get(i, 0) + 1
    names = {c.id: c.name for c in cats}
    out = [{"分类": c.name, "上级": names.get(c.parent_id, "") if c.parent_id else "", "商品数": counts.get(c.id, 0)} for c in cats]
    return {"分类": out}, "商品分类"


TOOLS = {
    "revenue_summary": (t_revenue, "营收汇总：收款、退款、实收、优惠、件数、成本、毛利，可按日/周/月分组。需要营收报表权限。", {
        "begin": {"type": "string", "description": "开始日期 YYYY-MM-DD，默认今天"},
        "end": {"type": "string", "description": "结束日期 YYYY-MM-DD，默认今天"},
        "store": {"type": "string", "description": "门店名称，不填为全部门店"},
        "group": {"type": "string", "enum": ["day", "week", "month"], "description": "明细分组"}}),
    "product_sales": (t_products, "商品销量排行（按规格）。需要营收报表权限。", {
        "begin": {"type": "string", "description": "开始日期 YYYY-MM-DD，默认今天"},
        "end": {"type": "string", "description": "结束日期 YYYY-MM-DD，默认今天"},
        "store": {"type": "string", "description": "门店名称，不填为全部门店"},
        "keyword": {"type": "string", "description": "商品名关键词"},
        "order_by": {"type": "string", "enum": ["qty", "amount"], "description": "按件数或金额排序，默认件数"},
        "limit": {"type": "integer", "description": "列出几个，默认 10，最多 50"}}),
    "product_info": (t_product, "查商品资料：各规格售价、条码、单位、分类、扣哪个库存品；问价格、条码、有哪些规格时用。", {
        "keyword": {"type": "string", "description": "商品名称、拼音首字母、货号、条码或库存品名称的关键词"},
        "category": {"type": "string", "description": "分类名称，列出这个分类下的商品"},
        "limit": {"type": "integer", "description": "最多列几个，默认 20，最多 50"}}),
    "list_categories": (t_categories, "列出商品分类和每类商品数。", {}),
    "stock_query": (t_stock, "查仓库、门店的实时库存（按库存品）。", {
        "keyword": {"type": "string", "description": "库存品名称或编码关键词，不填列出有库存的全部"},
        "location": {"type": "string", "description": "仓库或门店名称，不填为能看的全部地点"}}),
    "expiring_batches": (t_expiry, "查快过期和已过期的批次。", {
        "days": {"type": "integer", "description": "多少天内到期，默认用业务规则的临期提醒天数；0 表示只看已过期和今天到期"},
        "location": {"type": "string", "description": "仓库或门店名称，不填为能看的全部地点"}}),
    "low_stock": (t_low, "查低于预警量的库存品。", {
        "location": {"type": "string", "description": "仓库或门店名称，不填为能看的全部地点"}}),
    "find_orders": (t_orders, "按单号或日期查订单的状态、金额、商品和退款情况。", {
        "order_no": {"type": "string", "description": "单号或单号的一部分"},
        "begin": {"type": "string", "description": "开始日期 YYYY-MM-DD，默认今天（填了单号时忽略）"},
        "end": {"type": "string", "description": "结束日期 YYYY-MM-DD，默认今天"},
        "store": {"type": "string", "description": "门店名称"},
        "status": {"type": "string", "enum": ["pending", "accepted", "completed", "cancelled"]},
        "source": {"type": "string", "enum": ["pos", "online"], "description": "pos 门店收银，online 扫码点单"},
        "refunded": {"type": "boolean", "description": "只看有退款的"},
        "limit": {"type": "integer", "description": "列出几单，默认 10，最多 30"}}),
    "requisitions": (t_requisitions, "查门店要货申请及处理情况。", {
        "status": {"type": "string", "enum": ["pending", "done", "rejected", "cancelled"]},
        "store": {"type": "string", "description": "门店名称"}}),
    "my_shift": (t_shift, "查提问人自己当前班次的收款和钱箱现金。", {
        "store": {"type": "string", "description": "门店名称，不填为当前门店"}}),
}


def tool_specs(user: User | None = None) -> list[dict]:
    from .assistant_actions import write_specs
    return [{"type": "function", "function": {"name": k, "description": v[1],
                                              "parameters": {"type": "object", "properties": v[2]}}}
            for k, v in TOOLS.items()] + (write_specs(user) if user is not None else [])


def run_tool(db: Session, user: User, name: str, raw_args: str, ctx: dict) -> tuple[str, str]:
    """执行一个查询，返回（给模型看的 JSON，给员工看的数据来源说明）。查完回滚，不留事务。"""
    try:
        args = json.loads(raw_args or "{}")
        if not isinstance(args, dict):
            args = {}
    except ValueError:
        args = {}
    from .assistant_actions import WRITE_TOOLS, propose
    if name in WRITE_TOOLS:
        try:
            result = propose(db, user, name, args, ctx)
        finally:
            db.rollback()
        return json.dumps(result, ensure_ascii=False, default=str), ""
    if name not in TOOLS:
        return json.dumps({"错误": "没有这个查询"}, ensure_ascii=False), ""
    try:
        result, label = TOOLS[name][0](db, user, args, ctx)
    except Denied as e:
        result, label = {"错误": str(e)}, ""
    except (ValueError, TypeError):
        import logging
        logging.getLogger("shouyin").warning("智能助手查询 %s 参数不对：%s", name, raw_args, exc_info=True)
        result, label = {"错误": "参数不对"}, ""
    finally:
        db.rollback()
    return json.dumps(result, ensure_ascii=False, default=str), label


# ---------------- 系统提示 ----------------

WRITE_RULES = """8. 这个后台账号可以让你代办新增商品、新建库存品、改售价、入库/出库/调拨/盘点（用 propose_ 开头的工具）。
   这些工具不会直接改数据，只生成“待确认单”，管理员在界面上点“确认执行”后才生效，并记入操作日志。
   名称拿不准时先用查询工具查清楚；售价、数量、地点、出库原因等关键信息没说清楚就先问，不要猜。
   生成后用一两句话复述要做的事，提醒核对后点确认。不要说“已完成”。删除、作废、退款、改权限等不在范围内，请对方去后台页面操作。
"""

MANUAL = """系统使用说明（回答“怎么操作”类问题时参考，只按这里说的回答，不知道就说不清楚、请问管理员）：
后台（/web/admin/）菜单：
- 商品资料：商品档案（名称、规格、售价、图片、医疗器械资料）、商品分类、库存品（实际占库存的东西，多个规格可共用一个库存品，各规格按扣减量扣库存）、供应商。
- 经营：经营概览、订单、营收报表（按门店、日/周/月，可导出）、收款对账、供应商月结、交班记录、商品销售核对。
- 库存：库存总览（实时库存与预警）、入库/出库（采购到货登记入库；报损、领用走出库）、盘点、要货与调拨（处理门店要货申请，仓库调拨到门店）、批次/有效期（过期批次可“从库存扣除”或“换新日期”）、单据与台账。
- 门店：门店与区域（门店设置、区域二维码、出票方式，可设是否允许门店查看/修改库存）、小票设置、业务规则（扣库存时机、退款期限、临期提醒天数、智能助手开关与限额）。
- 系统：账号与权限（角色权限、优惠上限、门店分配）、操作日志。
门店工作台（/web/store/，触屏）：
- 收银：扫码或搜索加商品，选规格，可挂单/取单；收款前可打折或调低应收、抹零（看账号权限和优惠上限）；收款方式现金、微信、支付宝；收款后自动出小票，可补打。
- 订单：处理扫码点单（默认自动接单），收款、取消、补打小票。
- 售后：退货退款支持部分退，可勾选“不回库存”；退款期限默认收款后 14 天。“更换产品”可跨商品、跨规格换货，差价多补少退。
- 交班：结束班次时清点钱箱现金，系统算出差额。
- 盘点和要货只在后台做，收银机上没有库存页。
"""


def system_prompt(db: Session, user: User, ctx: dict) -> str:
    t = now()
    week = "一二三四五六日"[t.weekday()]
    stores = visible_stores(db, user)
    locs = stock_locations(db, user)
    can = ["商品售价、规格、条码、分类"]
    if has_perm(user, "reports"):
        can.append("营收和商品销量（含成本、毛利）")
    if locs:
        can.append("库存、批次效期、低库存")
    if has_perm(user, "orders") or has_perm(user, "pos") or has_perm(user, "reports"):
        can.append("订单")
    if has_perm(user, "inventory") or has_perm(user, "requisition"):
        can.append("要货单")
    if has_perm(user, "pos"):
        can.append("自己当前班次")
    cur = next((s.name for s in stores if s.id == ctx.get("store_id")), "")
    from .assistant_actions import write_specs
    write = bool(write_specs(user))
    rules = get_setting(db, "rules")
    return f"""你是“{get_setting(db, 'rules').get('company_name') or '本公司'}”收银与库存系统里的智能助手，回答员工关于经营数据和系统操作的问题。
现在是北京时间 {t:%Y-%m-%d %H:%M}，星期{week}。
提问人：{user.display_name or user.username}（{user.role.name}{'，后台账号' if user.role.is_admin else '，门店账号'}）。{f'当前门店：{cur}。' if cur else ''}
能看的门店：{'、'.join(s.name for s in stores) or '无'}。能查库存的地点：{'、'.join(l.name for l in locs) or '无'}。
这个账号能查：{'、'.join(can) or '只能问系统操作'}。

规则：
1. 数字必须来自查询结果，不能估算或编造；查不到就直说查不到。
2. 账号没有权限的数据（例如店员问营收、成本、毛利、别的门店），直接说“你的账号没有这个权限”，不要尝试绕开。
3. {'除第 7 条的待确认单外，你不能改任何数据' if write else '你只能查，不能改任何数据'}。其他需要动手的事（退款、作废单据、改权限等），告诉对方去哪个页面操作。
4. 只回答和本系统、本店经营有关的问题；无关的（闲聊、写文章、医疗诊断等）礼貌拒绝。
5. 用简体中文，书面、简洁，先给结论；金额写“元”，保留两位小数；数据多时用简短列表或 Markdown 表格。
6. “今天”“本周”“本月”“上月”等按上面的当前日期换算成具体日期再查询；一周从星期一开始。
7. 商品叫法和库存品叫法可能不同（如商品“毛巾”扣库存品“全棉毛巾 35*75cm*120g”）；问价格先用 product_info，查不到再换短关键词。
{WRITE_RULES if write else ''}
当前业务规则：退款期限收款后 {rules.get('refund_days')} 天（0 为不限，管理员不受限）；临期提醒 {rules.get('expiry_alert_days')} 天；
扫码点单{'自动接单' if rules.get('online_auto_accept') else '需门店接单'}；门店收银{'允许' if rules.get('pos_allow_negative') else '不允许'}库存不够时照卖；各门店售价相同。
门店：{'；'.join(f"{s.name}" + (f"，地址 {s.address}" if s.address else '') + (f"，电话 {s.phone}" if s.phone else '') for s in stores) or '无'}。
{MANUAL}"""


# ---------------- 调用 DeepSeek ----------------

def call_model(messages: list[dict], tools: list[dict]) -> dict:
    """调用一次对话接口，返回原始 JSON。测试里替换这个函数。"""
    try:
        r = httpx.post(base_url() + "/chat/completions", timeout=TIMEOUT,
                       headers={"Authorization": "Bearer " + api_key(), "Content-Type": "application/json"},
                       json={"model": model_name(), "messages": messages, "temperature": 0.2, "max_tokens": 2000,
                             **({"tools": tools} if tools else {})})
    except httpx.HTTPError:
        raise AssistantError("连接 DeepSeek 失败，请稍后再试")
    if r.status_code == 401:
        raise AssistantError("DeepSeek 密钥无效，请管理员检查服务器配置")
    if r.status_code == 402:
        raise AssistantError("DeepSeek 账户余额不足，请管理员充值")
    if r.status_code == 429:
        raise AssistantError("DeepSeek 繁忙，请稍后再试")
    if r.status_code >= 400:
        raise AssistantError(f"DeepSeek 返回错误（{r.status_code}），请稍后再试")
    return r.json()


def _history(history: list | None) -> list[dict]:
    out = []
    for h in (history or [])[-6:]:
        if not isinstance(h, dict) or h.get("role") not in ("user", "assistant"):
            continue
        text = str(h.get("content") or "")[:2000]
        if text:
            out.append({"role": h["role"], "content": text})
    return out


def ask(db: Session, user: User, question: str, store_id: int | None = None, history: list | None = None) -> dict:
    """回答一个问题。db 只用来读；记录由调用方写。返回 answer、sources、tools、用量和费用。"""
    question = (question or "").strip()
    if not question:
        raise AssistantError("请输入问题")
    if len(question) > MAX_QUESTION:
        raise AssistantError(f"问题最多 {MAX_QUESTION} 字")
    ctx = {"store_id": store_id}
    messages = [{"role": "system", "content": system_prompt(db, user, ctx)}] + _history(history) + \
               [{"role": "user", "content": question}]
    specs = tool_specs(user)
    db.rollback()  # 先读权限，等待模型时释放数据库连接
    used, sources = [], []
    usage = {"in": 0, "out": 0, "cost": 0}
    t = now()
    answer = ""
    for i in range(MAX_ROUNDS + 1):
        try:
            resp = call_model(messages, specs if i < MAX_ROUNDS else [])
        except AssistantError as e:
            e.partial = {"tools": used, "tokens_in": usage["in"], "tokens_out": usage["out"], "cost": usage["cost"]}
            raise
        u = resp.get("usage") or {}
        usage["in"] += int(u.get("prompt_tokens") or 0)
        usage["out"] += int(u.get("completion_tokens") or 0)
        usage["cost"] += cost_of(u, t)
        msg = ((resp.get("choices") or [{}])[0]).get("message") or {}
        calls = msg.get("tool_calls") or []
        if not calls:
            answer = (msg.get("content") or "").strip()
            break
        messages.append({"role": "assistant", "content": msg.get("content") or "", "tool_calls": calls})
        for c in calls[:6]:
            fn = c.get("function") or {}
            name, raw = fn.get("name", ""), fn.get("arguments") or "{}"
            result, label = run_tool(db, user, name, raw, ctx)
            try:
                a = json.loads(raw)
            except ValueError:
                a = {}
            used.append({"name": name, "args": a if isinstance(a, dict) else {}})
            if label and label not in sources:
                sources.append(label)
            messages.append({"role": "tool", "tool_call_id": c.get("id", ""), "content": result[:30000]})
        for c in calls[6:]:
            messages.append({"role": "tool", "tool_call_id": c.get("id", ""), "content": '{"错误": "一次最多 6 个查询"}'})
    if not answer:
        answer = "没能得出答案，请换个问法或缩小范围再试。"
    return {"answer": answer, "sources": sources, "tools": used, "tokens_in": usage["in"],
            "tokens_out": usage["out"], "cost": usage["cost"], "actions": ctx.get("actions", [])}


def save_log(db: Session, user: User, store_id: int | None, question: str, result: dict | None, error: str = "") -> int:
    row = AssistantLog(user_id=user.id, user_name=user.display_name or user.username, store_id=store_id,
                        question=question[:600], answer=error or (result or {}).get("answer", ""),
                        tools=(result or {}).get("tools", []), ok=not error,
                        tokens_in=(result or {}).get("tokens_in", 0), tokens_out=(result or {}).get("tokens_out", 0),
                        cost=(result or {}).get("cost", 0))
    db.add(row)
    db.execute(delete(AssistantLog).where(AssistantLog.at < now() - timedelta(days=KEEP_DAYS)))
    db.flush()
    return row.id
