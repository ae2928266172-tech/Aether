"""智能助手的写操作：新增商品、新增库存品、改售价、入库 / 出库 / 调拨 / 盘点。

2026-12-17 Aether 定：后台管理员可以通过智能助手新增商品、修改库存等，后台要留存好记录。
做法：DeepSeek 只能“提出”操作。服务器核对名称、数量、权限后生成一张待确认单，界面显示明细和
“确认执行”按钮；管理员点了才执行，执行走和后台页面相同的接口（同样的校验和操作日志），
另外在操作日志记一条“智能助手操作”，待确认单本身也保留（谁提的、内容、结果、时间）。
只有后台角色能用；新增商品和改价需要“商品资料”权限，出入库需要“库存”权限。
"""
from __future__ import annotations

import os
from datetime import date, timedelta
from decimal import Decimal, InvalidOperation

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..db import now
from ..models import (AssistantAction, Category, Location, Product, StockBalance, StockItem, Supplier, User)
from ..security import has_perm

EXPIRE_MINUTES = 30
KIND_TEXT = {"in": "入库", "out": "出库", "transfer": "调拨", "adjust": "盘点"}
OUT_REASONS = ("领用", "报损", "退供应商", "其他")


class Bad(Exception):
    pass


def _fen(v, label: str) -> int:
    try:
        d = Decimal(str(v))
    except (InvalidOperation, ValueError):
        raise Bad(f"{label}不是数字：{v}")
    if not d.is_finite() or d < 0 or d > Decimal("21474836.47"):
        raise Bad(f"{label}超出范围")
    if d != d.quantize(Decimal("0.01")):
        raise Bad(f"{label}最多 2 位小数，请确认金额")
    return int(d * 100)


def _qty(v, label: str, allow_zero=False) -> Decimal:
    try:
        d = Decimal(str(v))
    except (InvalidOperation, ValueError):
        raise Bad(f"{label}不是数字：{v}")
    if not d.is_finite() or d >= Decimal("100000000000"):
        raise Bad(f"{label}超出库存数量范围")
    if d < 0 or (d == 0 and not allow_zero):
        raise Bad(f"{label}要大于 0")
    if d != d.quantize(Decimal("0.001")):
        raise Bad(f"{label}最多 3 位小数")
    return d


def _n(d) -> str:
    d = Decimal(d).normalize()
    return format(d, "f")


def _date(v, label: str) -> date | None:
    if not v:
        return None
    try:
        return date.fromisoformat(str(v)[:10])
    except ValueError:
        raise Bad(f"{label}格式不对：{v}，请用 YYYY-MM-DD")


def _find(rows, name: str, label: str, attr="name"):
    name = (name or "").strip()
    if not name:
        raise Bad(f"请说明{label}")
    exact = [r for r in rows if getattr(r, attr) == name]
    if len(exact) == 1:
        return exact[0]
    part = [r for r in rows if name in getattr(r, attr)]
    if len(part) == 1:
        return part[0]
    if not part:
        raise Bad(f"找不到{label}“{name}”")
    raise Bad(f"{label}“{name}”有多个：" + "、".join(getattr(r, attr) for r in part[:8]) + "，请说完整名称")


def _locations(db: Session):
    return list(db.scalars(select(Location).where(Location.active.is_(True)).order_by(Location.kind.desc(), Location.id)))


# ---------------- 提出操作（只读，生成待确认单） ----------------

def p_stock_doc(db: Session, user: User, a: dict) -> dict:
    kind = a.get("kind")
    if kind not in KIND_TEXT:
        raise Bad("单据类型只能是 in 入库 / out 出库 / transfer 调拨 / adjust 盘点")
    locs = _locations(db)
    whs = [l for l in locs if l.kind == "warehouse"]
    frm = to = None
    if kind in ("out", "transfer"):
        frm = _find(locs, a.get("from_location") or (whs[0].name if len(whs) == 1 and kind == "transfer" else ""), "出库地点")
    if kind in ("in", "transfer", "adjust"):
        default = whs[0].name if len(whs) == 1 and kind == "in" else ""
        to = _find(locs, a.get("to_location") or default, "入库 / 盘点地点" if kind != "transfer" else "调入地点")
    if kind == "transfer" and frm.id == to.id:
        raise Bad("调出和调入不能是同一个地点")
    supplier = None
    if (kind == "in" or (kind == "out" and a.get("reason") == "退供应商")) and a.get("supplier"):
        supplier = _find(list(db.scalars(select(Supplier).where(Supplier.active.is_(True)))), a["supplier"], "供应商")
    reason = ""
    if kind == "out":
        reason = a.get("reason") or "其他"
        if reason not in OUT_REASONS:
            raise Bad("出库原因只能是：" + "、".join(OUT_REASONS))
    items = list(db.scalars(select(StockItem).where(StockItem.active.is_(True))))
    raw = a.get("lines") or []
    if not isinstance(raw, list) or not raw:
        raise Bad("请列出库存品和数量")
    if len(raw) > 50:
        raise Bad("一次最多 50 行")
    lines, detail = [], []
    for r in raw:
        if not isinstance(r, dict):
            raise Bad("明细格式不对")
        it = _find(items, r.get("stock_item"), "库存品")
        q = _qty(r.get("qty"), f"{it.name}的数量", allow_zero=(kind == "adjust"))
        ln = {"stock_item_id": it.id, "qty": float(q)}
        extra = []
        if kind == "in":
            if r.get("unit_cost") not in (None, ""):
                ln["unit_cost"] = _fen(r["unit_cost"], f"{it.name}的进价")
                extra.append(f"进价 {ln['unit_cost'] / 100:.2f} 元")
            if r.get("batch_no"):
                ln["batch_no"] = str(r["batch_no"])[:50]
                extra.append(f"批号 {ln['batch_no']}")
            for k, t in (("production_date", "生产日期"), ("expiry_date", "有效期至")):
                d = _date(r.get(k), f"{it.name}的{t}")
                if d:
                    ln[k] = d.isoformat()
                    extra.append(f"{t} {d.isoformat()}")
        if kind == "adjust":
            book = db.scalar(select(StockBalance.qty).where(StockBalance.location_id == to.id,
                                                            StockBalance.stock_item_id == it.id)) or 0
            ln["expected_qty"] = float(book)
            text = f"{it.name}：账面 {_n(book)} → 实盘 {_n(q)} {it.unit}（{'+' if q - Decimal(book) >= 0 else ''}{_n(q - Decimal(book))}）"
        else:
            text = f"{it.name}  {_n(q)} {it.unit}"
        detail.append(text + ("（" + "，".join(extra) + "）" if extra else ""))
        lines.append(ln)
    place = {"in": f"入库到 {to.name if to else ''}", "out": f"从 {frm.name if frm else ''} 出库（{reason}）",
             "transfer": f"{frm.name if frm else ''} 调拨到 {to.name if to else ''}",
             "adjust": f"盘点 {to.name if to else ''}"}[kind]
    if supplier:
        place += f"，供应商 {supplier.name}"
    remark = str(a.get("remark") or "")[:200]
    if remark:
        detail.append("备注：" + remark)
    return {"kind": "stock_doc", "title": f"{KIND_TEXT[kind]}：{place}，共 {len(lines)} 项",
            "detail": detail,
            "payload": {"kind": kind, "from_location_id": frm.id if frm else None, "to_location_id": to.id if to else None,
                        "supplier_id": supplier.id if supplier else None, "reason": reason, "remark": remark,
                        "lines": lines}}


def p_create_product(db: Session, user: User, a: dict) -> dict:
    name = str(a.get("name") or "").strip()[:100]
    if not name:
        raise Bad("请说明商品名称")
    if db.scalar(select(Product).where(Product.name == name)):
        raise Bad(f"已有同名商品“{name}”，要改它请说改价或去后台商品档案修改")
    unit = str(a.get("unit") or "件").strip()[:10] or "件"
    detail = [f"商品：{name}（单位 {unit}）"]
    cat_ids = []
    if a.get("category"):
        c = _find(list(db.scalars(select(Category).where(Category.active.is_(True)))), a["category"], "分类")
        cat_ids = [c.id]
        detail.append(f"分类：{c.name}")
    sup_id = None
    if a.get("supplier"):
        s = _find(list(db.scalars(select(Supplier).where(Supplier.active.is_(True)))), a["supplier"], "供应商")
        sup_id = s.id
        detail.append(f"供应商：{s.name}")
    items = list(db.scalars(select(StockItem).where(StockItem.active.is_(True))))
    raw = a.get("skus") or [{}]
    if not isinstance(raw, list) or len(raw) > 20:
        raise Bad("规格格式不对，最多 20 个")
    skus, new_items = [], {}
    for r in raw:
        if not isinstance(r, dict):
            raise Bad("规格格式不对")
        sname = str(r.get("name") or "默认").strip()[:50] or "默认"
        if r.get("price") in (None, ""):
            raise Bad(f"请说明规格“{sname}”的售价")
        price = _fen(r["price"], f"规格“{sname}”的售价")
        si_name = str(r.get("stock_item") or name).strip()[:100]
        deduct = _qty(1 if r.get("deduct_qty") in (None, "") else r["deduct_qty"], f"规格“{sname}”的扣减量")
        exist = [i for i in items if i.name == si_name]
        sku = {"name": sname, "price": price, "barcode": str(r.get("barcode") or "").strip()[:50],
               "deduct_qty": float(deduct)}
        if exist:
            sku["stock_item_id"] = exist[0].id
            si_text = f"扣库存品「{si_name}」"
        else:
            sku["stock_item_name"] = si_name
            if si_name not in new_items:
                cost = _fen(r["cost"], f"库存品“{si_name}”的成本") if r.get("cost") not in (None, "") else 0
                new_items[si_name] = {"name": si_name, "unit": str(r.get("stock_unit") or unit)[:10], "cost": cost}
            si_text = f"新建库存品「{si_name}」"
        skus.append(sku)
        detail.append(f"规格「{sname}」售价 {price / 100:.2f} 元" + (f"，条码 {sku['barcode']}" if sku["barcode"] else "")
                      + f"，{si_text}，每份扣 {_n(deduct)}")
    for it in new_items.values():
        detail.append(f"新建库存品：{it['name']}（单位 {it['unit']}，成本 {it['cost'] / 100:.2f} 元）")
    online = bool(a.get("online_visible", True))
    if not online:
        detail.append("扫码点单不显示")
    return {"kind": "create_product", "title": f"新增商品：{name}，{len(skus)} 个规格", "detail": detail,
            "payload": {"product": {"name": name, "unit": unit, "category_ids": cat_ids, "supplier_id": sup_id,
                                    "online_visible": online, "skus": skus},
                        "new_stock_items": list(new_items.values())}}


def p_set_price(db: Session, user: User, a: dict) -> dict:
    p = _find(list(db.scalars(select(Product).where(Product.active.is_(True)))), a.get("product"), "商品")
    skus = [s for s in p.skus if s.active]
    if a.get("sku"):
        s = _find(skus, a["sku"], f"{p.name}的规格")
    elif len(skus) == 1:
        s = skus[0]
    else:
        raise Bad(f"{p.name}有多个规格：" + "、".join(x.name for x in skus) + "，请说明改哪个")
    price = _fen(a.get("price"), "新售价")
    if price == s.price:
        raise Bad(f"{p.name}「{s.name}」现价已经是 {price / 100:.2f} 元")
    return {"kind": "set_price", "title": f"改价：{p.name}「{s.name}」",
            "detail": [f"{s.price / 100:.2f} 元 → {price / 100:.2f} 元"],
            "payload": {"product_id": p.id, "sku_id": s.id, "old_price": s.price, "price": price}}


def p_create_stock_item(db: Session, user: User, a: dict) -> dict:
    name = str(a.get("name") or "").strip()[:100]
    if not name:
        raise Bad("请说明库存品名称")
    if db.scalar(select(StockItem).where(StockItem.name == name)):
        raise Bad(f"已有库存品“{name}”")
    unit = str(a.get("unit") or "件").strip()[:10] or "件"
    cost = _fen(a["cost"], "成本") if a.get("cost") not in (None, "") else 0
    alert = None if a.get("alert_qty") in (None, "") else float(_qty(a["alert_qty"], "预警量", allow_zero=True))
    sup_id = None
    detail = [f"单位 {unit}，成本 {cost / 100:.2f} 元" + ("" if alert is None else f"，库存 ≤ {_n(Decimal(str(alert)))} 时提醒")]
    if a.get("supplier"):
        s = _find(list(db.scalars(select(Supplier).where(Supplier.active.is_(True)))), a["supplier"], "供应商")
        sup_id = s.id
        detail.append(f"供应商：{s.name}")
    return {"kind": "create_stock_item", "title": f"新建库存品：{name}", "detail": detail,
            "payload": {"name": name, "unit": unit, "cost": cost, "alert_qty": alert, "supplier_id": sup_id}}


_LINE = {"type": "object", "properties": {
    "stock_item": {"type": "string", "description": "库存品名称"},
    "qty": {"type": "number", "description": "数量；盘点时是实盘数"},
    "unit_cost": {"type": "number", "description": "入库进价（元/单位），选填"},
    "batch_no": {"type": "string", "description": "入库批号，选填"},
    "production_date": {"type": "string", "description": "生产日期 YYYY-MM-DD，选填"},
    "expiry_date": {"type": "string", "description": "有效期至 YYYY-MM-DD，选填"}}, "required": ["stock_item", "qty"]}

WRITE_TOOLS = {
    "propose_stock_doc": (p_stock_doc, "inventory", "生成入库 / 出库 / 调拨 / 盘点单，交管理员确认后执行。", {
        "kind": {"type": "string", "enum": ["in", "out", "transfer", "adjust"]},
        "from_location": {"type": "string", "description": "出库、调出地点名称"},
        "to_location": {"type": "string", "description": "入库、调入、盘点地点名称；只有一个仓库时入库可不填"},
        "supplier": {"type": "string", "description": "入库供应商名称，选填"},
        "reason": {"type": "string", "enum": list(OUT_REASONS), "description": "出库原因"},
        "remark": {"type": "string"},
        "lines": {"type": "array", "items": _LINE}}),
    "propose_create_product": (p_create_product, "catalog", "生成新增商品单（可同时新建库存品），交管理员确认后执行。", {
        "name": {"type": "string"}, "unit": {"type": "string", "description": "销售单位，如 包、个"},
        "category": {"type": "string", "description": "已有分类名称，选填"},
        "supplier": {"type": "string", "description": "已有供应商名称，选填"},
        "online_visible": {"type": "boolean", "description": "扫码点单是否显示，默认显示"},
        "skus": {"type": "array", "items": {"type": "object", "properties": {
            "name": {"type": "string", "description": "规格名，默认“默认”"},
            "price": {"type": "number", "description": "售价（元）"},
            "barcode": {"type": "string"},
            "stock_item": {"type": "string", "description": "扣哪个库存品，默认与商品同名；不存在时新建"},
            "deduct_qty": {"type": "number", "description": "卖一份扣多少库存，默认 1"},
            "cost": {"type": "number", "description": "新建库存品时的单位成本（元）"},
            "stock_unit": {"type": "string", "description": "新建库存品的单位，默认同商品单位"}},
            "required": ["price"]}}}),
    "propose_set_price": (p_set_price, "catalog", "生成改售价单，交管理员确认后执行。", {
        "product": {"type": "string"}, "sku": {"type": "string", "description": "规格名，商品只有一个规格时可不填"},
        "price": {"type": "number", "description": "新售价（元）"}}),
    "propose_create_stock_item": (p_create_stock_item, "catalog", "生成新建库存品单，交管理员确认后执行。", {
        "name": {"type": "string"}, "unit": {"type": "string"}, "cost": {"type": "number", "description": "单位成本（元）"},
        "alert_qty": {"type": "number", "description": "库存预警量，选填"}, "supplier": {"type": "string"}}),
}


def can_write(user: User, perm: str) -> bool:
    return bool(user.role.is_admin) and has_perm(user, perm)


def write_specs(user: User) -> list[dict]:
    return [{"type": "function", "function": {"name": k, "description": v[2],
                                              "parameters": {"type": "object", "properties": v[3]}}}
            for k, v in WRITE_TOOLS.items() if can_write(user, v[1])]


def check_limits(db, user, kind, p):
    def limit(name, default):
        try:
            return max(0, int(os.getenv("ASSISTANT_MAX_" + name, default)))
        except ValueError:
            raise Bad("助手限额配置错误，请联系管理员")

    today = now().replace(hour=0, minute=0, second=0, microsecond=0)
    used = list(db.scalars(select(AssistantAction).where(
        AssistantAction.user_id == user.id, AssistantAction.status == "done", AssistantAction.done_at >= today)))
    if len(used) >= limit("DAILY_ACTIONS", 30):
        raise Bad("今日助手操作已达上限，请在业务页面办理")
    unit = limit("UNIT_FEN", 1000000)
    if kind == "stock_doc":
        if len(p["lines"]) > limit("LINES", 20):
            raise Bad("单据行数超过助手限额")
        total = amount = Decimal(0)
        for line in p["lines"]:
            qty = Decimal(str(line["qty"]))
            if p["kind"] == "adjust":
                if "expected_qty" not in line:
                    raise Bad("缺少盘点快照，请重新生成")
                qty -= Decimal(str(line["expected_qty"]))
            cost = db.scalar(select(StockItem.cost).where(StockItem.id == line["stock_item_id"])) or 0
            total += abs(qty)
            amount += abs(qty) * max(cost, line.get("unit_cost") or 0)
        if total > limit("QTY", 500) or amount > limit("DOC_FEN", 1000000):
            raise Bad("库存变动数量或金额超过助手限额，请在库存页面办理")
    elif kind == "set_price":
        base = next((a.payload["old_price"] for a in sorted(used, key=lambda a: (a.done_at, a.id))
                     if a.kind == kind and a.payload["sku_id"] == p["sku_id"]), p["old_price"])
        if p["price"] > unit or any(abs(p["price"] - old) * 100 > old * limit("PRICE_PERCENT", 30)
                                    for old in (p["old_price"], base)):
            raise Bad("单价或当日累计调价幅度超过助手限额，请在商品页面办理")
    elif kind == "create_product":
        skus = p["product"]["skus"]
        if (len(skus) > limit("LINES", 20) or any(s["price"] > unit or
                Decimal(str(s["deduct_qty"])) > limit("QTY", 500) for s in skus)
                or any(i["cost"] > unit for i in p["new_stock_items"])):
            raise Bad("新增商品超过助手限额")
    elif kind == "create_stock_item" and p["cost"] > unit:
        raise Bad("单位成本超过助手限额")


def propose(db: Session, user: User, name: str, args: dict, ctx: dict) -> dict:
    fn, perm = WRITE_TOOLS[name][0], WRITE_TOOLS[name][1]
    if not can_write(user, perm):
        return {"错误": "你的账号不能通过智能助手做这个操作"}
    if len(ctx.setdefault("actions", [])) >= 3:
        return {"错误": "一次最多生成 3 张待确认单"}
    try:
        act = fn(db, user, args)
        check_limits(db, user, act["kind"], act["payload"])
    except Bad as e:
        return {"错误": str(e)}
    ctx["actions"].append(act)
    return {"结果": "已生成待确认单，界面上会显示明细和“确认执行”按钮，管理员点确认后才执行。请简要复述要做的事，提醒核对后确认。",
            "标题": act["title"], "明细": act["detail"]}


def save(db: Session, user_id: int, log_id: int | None, acts: list[dict]) -> list[dict]:
    rows = []
    for a in acts:
        r = AssistantAction(user_id=user_id, log_id=log_id, kind=a["kind"], title=a["title"][:200],
                            detail=a["detail"], payload=a["payload"])
        db.add(r)
        rows.append(r)
    db.flush()
    return [out(r) for r in rows]


STATUS_TEXT = {"pending": "待确认", "running": "执行中", "done": "已执行", "cancelled": "已取消", "failed": "执行失败", "expired": "已过期"}


def out(r: AssistantAction) -> dict:
    status = r.status
    if status == "pending" and r.created_at < now() - timedelta(minutes=EXPIRE_MINUTES):
        status = "expired"
    return {"id": r.id, "kind": r.kind, "title": r.title, "detail": r.detail or [], "status": status,
            "status_text": STATUS_TEXT[status], "result": r.result,
            "created_at": r.created_at.strftime("%Y-%m-%d %H:%M:%S"),
            "done_at": r.done_at.strftime("%Y-%m-%d %H:%M:%S") if r.done_at else None}


# ---------------- 确认执行 ----------------

def _err(e: Exception) -> str:
    if isinstance(e, HTTPException):
        return str(e.detail)
    return "操作未保存，请核对资料或联系管理员"


def execute(db: Session, user: User, r: AssistantAction) -> str:
    """执行一张待确认单，返回结果说明。走后台页面同一套接口，各自写操作日志。"""
    from .. import audit
    p = r.payload or {}
    if r.kind == "stock_doc":
        from ..routers.stores import DocIn, insert_doc
        body = DocIn(**p, request_id=f"assistant-{r.id}")
        if body.kind == "adjust" and any(line.expected_qty is None for line in body.lines):
            raise HTTPException(409, "旧盘点单缺少账面数，请重新盘点")
        d = insert_doc(db, body, user)
        res = f"已生成{KIND_TEXT[d.kind]}单 {d.no}"
    elif r.kind in ("create_stock_item", "create_product"):
        from ..routers.catalog import ProductIn, StockItemIn, insert_product, insert_stock_item
        ids = {}
        if r.kind == "create_product" and db.scalar(select(Product.id).where(Product.name == p["product"]["name"])):
            raise HTTPException(409, "商品已存在，请重新核对")
        for it in ([p] if r.kind == "create_stock_item" else p.get("new_stock_items", [])):
            si = insert_stock_item(db, StockItemIn(**it))
            audit.record(db, user, "库存品新增", si["name"], summary=f"单位 {si['unit']}，成本 {audit.yuan(it['cost'])}")
            ids[it["name"]] = si["id"]
        if r.kind == "create_stock_item":
            return f"已新建库存品 {p['name']}"
        body = dict(p["product"])
        body["skus"] = [{k: v for k, v in s.items() if k != "stock_item_name"} |
                        ({"stock_item_id": ids[s["stock_item_name"]]} if "stock_item_name" in s else {})
                        for s in body["skus"]]
        prod = insert_product(db, ProductIn(**body), user)
        res = f"已新增商品 {prod['name']}"
    elif r.kind == "set_price":
        from ..models import Sku
        prod = db.get(Product, p["product_id"])
        # SKU 默认会外连接可选库存品，PostgreSQL 仅对规格行加锁。
        s = db.scalar(select(Sku).where(Sku.id == p["sku_id"]).with_for_update(of=Sku)
                      .execution_options(populate_existing=True))
        if not prod or not prod.active or not s or not s.active or s.product_id != prod.id:
            raise HTTPException(400, "商品或规格已不存在")
        if s.price != p["old_price"]:
            raise HTTPException(400, f"售价已被改成 {s.price / 100:.2f} 元，请重新提问")
        before = audit.product_snap(prod)
        s.price = p["price"]
        db.flush()
        after = audit.product_snap(prod)
        audit.record(db, user, "改价", prod.name, summary=audit.price_summary(prod, before, after),
                     changes=audit.name_skus(prod, audit.diff(before, after)))
        res = f"已改价：{prod.name}「{s.name}」{p['old_price'] / 100:.2f} → {p['price'] / 100:.2f} 元"
    else:
        raise HTTPException(400, "未知操作")
    return res


def confirm(db: Session, user: User, aid: int) -> dict:
    from .. import audit
    r = db.get(AssistantAction, aid, with_for_update=True)
    if not r or r.user_id != user.id:
        raise HTTPException(404, "找不到这张待确认单")
    o = out(r)
    if o["status"] != "pending":
        raise HTTPException(400, f"这张单{o['status_text']}，不能再执行")
    perm = {"stock_doc": "inventory"}.get(r.kind, "catalog")
    if not can_write(user, perm):
        raise HTTPException(403, "你的账号已没有这个权限")
    # 确认和取消锁同一行。失败仅回滚业务写入，保留失败原因。
    try:
        with db.begin_nested():
            # 同一管理员的不同确认单共用每日额度。
            db.execute(select(User.id).where(User.id == user.id).with_for_update()).one()
            try:
                check_limits(db, user, r.kind, r.payload)
            except Bad as exc:
                raise HTTPException(400, str(exc))
            res = execute(db, user, r)
    except Exception as e:
        if not isinstance(e, HTTPException):
            import logging
            logging.getLogger("shouyin").exception("智能助手确认失败 id=%s", aid)
        r.status, r.result, r.done_at = "failed", _err(e)[:500], now()
        db.commit()
        return out(r)
    r.status, r.result, r.done_at = "done", res[:500], now()
    audit.record(db, user, "智能助手操作", r.title[:100], summary=f"确认执行：{r.title}；{res}；明细：" + "；".join(r.detail or [])[:300])
    db.commit()
    return out(r)


def cancel(db: Session, user: User, aid: int) -> dict:
    r = db.get(AssistantAction, aid, with_for_update=True)
    if not r or r.user_id != user.id:
        raise HTTPException(404, "找不到这张待确认单")
    if r.status != "pending":
        raise HTTPException(400, "这张单已处理")
    r.status, r.done_at = "cancelled", now()
    db.commit()
    return out(r)
