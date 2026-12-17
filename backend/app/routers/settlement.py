"""按销售规格对账，按库存品基本单位的净销售数量计价。"""
from collections import defaultdict
from datetime import datetime
from typing import Literal
from decimal import Decimal, ROUND_HALF_UP

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select, func
from sqlalchemy.orm import Session

from .. import audit
from fastapi.encoders import jsonable_encoder
from ..db import get_db, now
from ..models import MonthClose
from ..models import (Order, OrderItem, Refund, RefundLine, StockItem, StockMove, StockDoc,
                      Supplier, MonthlyPrice, User)
from ..security import has_perm
from ..services.orders import supply_slice
from ..services.inventory import _insert, LEDGER_COLUMNS
from .finance import manager
from .reports import _xlsx

router = APIRouter(prefix="/api/finance", tags=["供应商月结"])


def bounds(month):
    try:
        start = datetime.strptime(month + "-01", "%Y-%m-%d")
        if month != start.strftime("%Y-%m") or start.year > 9998:
            raise ValueError
    except ValueError:
        raise HTTPException(400, "月份请使用 YYYY-MM")
    return start, datetime(start.year + (start.month == 12), start.month % 12 + 1, 1)


def month_guard(db, month):
    db.execute(_insert(db)(MonthClose).values(month=month).on_conflict_do_nothing(index_elements=["month"]))
    return db.get(MonthClose, month, with_for_update=True, populate_existing=True)


@router.post("/month/{month}/close")
def close_month(month: str, user: User = Depends(manager), db: Session = Depends(get_db)):
    if not has_perm(user, "catalog"):
        raise HTTPException(403, "需商品管理权限")
    if bounds(month)[1] > now():
        raise HTTPException(409, "仅可锁定已结束的月份")
    row = month_guard(db, month)
    if not row.closed_at:
        report = calculate(month, db)
        if report["missing"]:
            raise HTTPException(409, "还有未确认的规格，请先完成全月定价")
        row.snapshot = jsonable_encoder(report)
        row.closed_at, row.operator = now(), user.display_name or user.username
        audit.record(db, user, "供应商月结锁账", month, summary=f"全月锁定，应付 {report['priced_total']/100:.2f}")
        db.commit()
    return {"locked": True, "closed_at": row.closed_at, "operator": row.operator}


class Rate(BaseModel):
    price: int = Field(ge=0, le=10**9)
    supplier_id: int
    mode: Literal["consignment", "owned"] = "consignment"


@router.put("/month/{month}/prices/{sid}")
def set_price(month: str, sid: int, body: Rate, user: User = Depends(manager), db: Session = Depends(get_db)):
    bounds(month)
    if not has_perm(user, "catalog"):
        raise HTTPException(403, "需商品管理权限")
    if month_guard(db, month).closed_at:
        raise HTTPException(409, "本月已锁账，不能修改结算设置")
    if not db.get(StockItem, sid) or not db.get(Supplier, body.supplier_id):
        raise HTTPException(400, "请选择库存品和供应商")
    key = f"{month}-{body.supplier_id}-{sid}"
    if body.mode == "owned" and body.price:
        raise HTTPException(400, "自购不重复结算，单价应为零")
    db.execute(_insert(db)(MonthlyPrice).values(key=key, price=body.price, mode=body.mode)
               .on_conflict_do_nothing(index_elements=["key"]))
    row = db.get(MonthlyPrice, key, with_for_update=True)
    audit.record(db, user, "月结设置", key, {"price": row.price, "mode": row.mode},
                 {"price": body.price, "mode": body.mode}, summary="自购不结算" if body.mode == "owned" else f"代销单价 {body.price/100:.2f}")
    row.price, row.mode = body.price, body.mode
    db.commit()
    return {"price": row.price}


@router.get("/month/{month}")
def monthly(month: str, supplier_id: int | None = None, export: bool = False,
            user: User = Depends(manager), db: Session = Depends(get_db)):
    bounds(month)
    lock = db.get(MonthClose, month)
    locked = bool(lock and lock.closed_at)
    report = lock.snapshot if locked else calculate(month, db)
    rows, stock, suppliers, docs = (report[k] for k in ("rows", "stock", "suppliers", "docs"))
    if supplier_id:
        rows = [r for r in rows if r["supplier_id"] == supplier_id]
        suppliers = [r for r in suppliers if r["supplier_id"] == supplier_id]
        sold = defaultdict(Decimal)
        for r in rows:
            if r["sid"]:
                sold[r["sid"]] += Decimal(str(r["qty"]))
        stock = [dict(r, net_sold=sold[r["sid"]]) for r in stock
                 if r["supplier_id"] == supplier_id or r["sid"] in sold]
        docs = [r for r in docs if supplier_id in (r["source_id"], r["current_id"]) or r["sid"] in sold]
    if export:
        return export_month(month, rows, stock, suppliers, docs)
    return {"rows": rows, "stock": stock, "suppliers": suppliers, "docs": docs, "priced_total": sum(r["due"] or 0 for r in rows),
            "missing": sum(r["due"] is None for r in rows), "locked": locked,
            "operator": lock.operator if locked else None, "closed_at": lock.closed_at if locked else None}


def calculate(month, db):
    start, stop = bounds(month)
    items = {i.id: i for i in db.scalars(select(StockItem))}
    names = dict(db.execute(select(Supplier.id, Supplier.name)).all())
    rates = {r.key: r for r in db.scalars(select(MonthlyPrice).where(MonthlyPrice.key.startswith(month + "-")))}
    at = func.coalesce(OrderItem.added_at, Order.paid_at)
    sales = select(OrderItem, Order.no).join(Order, Order.id == OrderItem.order_id).where(
        Order.paid_at.is_not(None), at >= start, at < stop)
    previous = select(RefundLine.order_item_id, func.sum(RefundLine.qty).label("qty")).join(
        Refund, Refund.id == RefundLine.refund_id).where(Refund.created_at < start).group_by(
        RefundLine.order_item_id).subquery()
    returns = select(OrderItem, Order.no, RefundLine.qty, Refund.kind, previous.c.qty).select_from(RefundLine).join(
        OrderItem, OrderItem.id == RefundLine.order_item_id).join(Refund, Refund.id == RefundLine.refund_id).join(
        Order, Order.id == Refund.order_id).outerjoin(previous, previous.c.order_item_id == OrderItem.id).where(
        Refund.created_at >= start, Refund.created_at < stop).order_by(Refund.id, RefundLine.id)
    groups = {}
    totals = defaultdict(lambda: defaultdict(Decimal))
    # 不随供应商筛选缩减公司库存口径。旧供应商的销量仍由销售时的快照归属。
    company_sold = defaultdict(Decimal)
    sale_suppliers = defaultdict(set)

    def record(line, no, col, qty, returned=0):
        if line.supply_parts and line.deduct_qty:
            for part, units in supply_slice(line, qty, returned):
                add(line, no, col, units / line.deduct_qty, units, part)
        else:
            add(line, no, col, qty, qty * line.deduct_qty, {})

    def add(line, no, col, qty, units, part):
        item = items.get(line.stock_item_id)
        supplier = part.get("supplier_id") or line.sale_supplier_id or (item.supplier_id if item else None)
        if item:
            sign = -1 if col in ("returned", "ex_in") else 1
            company_sold[item.id] += sign * units
            sale_suppliers[item.id].add(supplier)
        key = (supplier, part.get("mode"), line.stock_item_id, line.sku_id, line.deduct_qty, line.sku_name, line.product_name)
        r = groups.setdefault(key, {"supplier_id": supplier, "supplier": names.get(supplier, "待定"),
            "sid": line.stock_item_id, "stock": item.name if item else "未绑定库存品", "unit": item.unit if item else "",
            "product": line.product_name, "sku": line.sku_name, "factor": line.deduct_qty,
            "sold": 0, "returned": 0, "ex_in": 0, "ex_out": 0, "orders": set()})
        r["batch_mode"] = part.get("mode")
        if item:
            r["qty"] = r.get("qty", Decimal(0)) + sign * units
        else:
            r["qty"] = None
        r[col] += qty
        r["orders"].add(no)
    for line, no in db.execute(sales):
        record(line, no, "ex_out" if line.added_at else "sold", line.qty)
    returned = {}
    for line, no, qty, kind, prior in db.execute(returns):
        count = returned.get(line.id, prior or 0)
        record(line, no, "ex_in" if kind == "exchange" else "returned", qty, count)
        returned[line.id] = count + qty
    summary = {}
    for r in groups.values():
        r["orders"] = sorted(r["orders"])
        r["net"] = r["sold"] + r["ex_out"] - r["returned"] - r["ex_in"]
        rate = rates.get(f"{month}-{r['supplier_id']}-{r['sid']}")
        if r["batch_mode"] == "owned":
            r["mode"], r["price"] = "自购", 0
        elif r["batch_mode"] == "consignment":
            r["mode"] = "代销"
            r["price"] = rate.price if rate and rate.mode == "consignment" else None
        else:
            r["mode"] = "待确认" if not rate else "自购" if rate.mode == "owned" else "代销"
            r["price"] = rate.price if rate else None
        r["due"] = None if r["price"] is None else int((r["qty"] * r["price"]).quantize(Decimal(1), rounding=ROUND_HALF_UP))
        r["note"] = "缺库存品" if not r["sid"] else "缺供应商" if not r["supplier_id"] else "待定价" if r["price"] is None else ""
        agg = summary.setdefault(r["supplier_id"], {"supplier_id": r["supplier_id"], "supplier": r["supplier"], "due": 0, "missing": 0,
                                                      "owned": 0, "consigned": 0})
        agg["due"] += r["due"] or 0
        agg["missing" if r["price"] is None else "owned" if r["mode"] == "自购" else "consigned"] += 1
        if r["sid"]:
            totals[r["sid"]]["net_sold"] += r["qty"]

    # 库存独立按品种汇总。跨门店调拨不改变全公司结余，未付款占用不作为销量。
    q = select(StockMove.stock_item_id, StockMove.kind, StockDoc.reason, StockDoc.supplier_id,
               (StockMove.created_at < start).label("previous"), func.sum(StockMove.qty)).outerjoin(
               StockDoc, StockMove.doc_id == StockDoc.id).where(StockMove.created_at < stop).group_by(
               StockMove.stock_item_id, StockMove.kind, StockDoc.reason, StockDoc.supplier_id, "previous")
    for sid, kind, reason, supplier, previous, qty in db.execute(q):
        item = items[sid]
        row = totals[sid]
        row["closing"] += qty
        if previous:
            row["opening"] += qty
            continue
        if supplier and supplier != item.supplier_id:
            row["mixed"] = True
        row["returned_supplier" if kind == "out" and reason == "退供应商" else kind] += qty
    stock = []
    for sid, r in totals.items():
        i = items[sid]
        if sale_suppliers[sid] - {i.supplier_id}:
            r["mixed"] = True
        r["company_sold"] = company_sold[sid]
        r.setdefault("net_sold", Decimal(0))
        r["transfer"] = r["transfer_in"] + r["transfer_out"]
        r["net_move"] = -(r["sale"] + r["sale_return"] + r["exchange_out"] + r["exchange_in"])
        r["delta"] = r["net_move"] - r["company_sold"]
        stock.append(dict(r, sid=sid, supplier_id=i.supplier_id, stock=i.name, unit=i.unit, supplier=names.get(i.supplier_id, "待定")))
    rows = sorted(groups.values(), key=lambda r: (r["supplier"], r["stock"], r["product"], r["sku"]))
    suppliers = sorted(summary.values(), key=lambda r: r["supplier"])
    docs = []
    moves = select(StockMove, StockDoc.no, StockDoc.supplier_id).join(StockDoc, StockMove.doc_id == StockDoc.id).where(
        StockMove.created_at >= start, StockMove.created_at < stop).order_by(StockMove.id)
    for move, no, source_id in db.execute(moves):
        item = items[move.stock_item_id]
        docs.append({"supplier": names.get(source_id or item.supplier_id, "待定"), "stock": item.name,
                     "no": no, "time": str(move.created_at), "action": LEDGER_COLUMNS.get(move.kind, move.kind),
                     "qty": move.qty, "unit": item.unit, "location": move.location_id, "source_id": source_id,
                     "current_id": item.supplier_id, "sid": item.id})
    return {"rows": rows, "stock": stock, "suppliers": suppliers, "docs": docs, "priced_total": sum(r["due"] or 0 for r in rows),
            "missing": sum(r["due"] is None for r in rows)}


def export_month(month, rows, stock, suppliers, docs):
    data = [[r["supplier"], r["stock"], r["product"], r["sku"], r["sold"], r["returned"], r["ex_out"],
             r["ex_in"], r["net"], r["factor"], r["qty"], r["unit"], None if r["price"] is None else r["price"]/100,
             None if r["due"] is None else r["due"]/100, r["note"], "、".join(r["orders"]), r["mode"]] for r in rows]
    data += [[], ["库存核对", "库存品", "单位", "公司期初", "入库", "退供", "其他出库", "调入", "调出", "盘点",
                  "公司销售净出库", "筛选结算数量", "公司结算数量", "公司差异", "公司结余", "备注"]]
    data += [[r["supplier"], r["stock"], r["unit"], *[r.get(k, 0) for k in
              ("opening","in","returned_supplier","out","transfer_in","transfer_out","adjust","net_move","net_sold","company_sold","delta","closing")],
              "多供应商或改绑，首列为当前绑定，库存按公司总数核对" if r.get("mixed") else ""] for r in stock]
    data += [[], ["供应商汇总", "自购规格数", "代销规格数", "待确认规格数", "已定价结算额"]]
    data += [[r["supplier"], r["owned"], r["consigned"], r["missing"], r["due"]/100] for r in suppliers]
    data += [[], ["库存单据", "库存品", "单号", "时间", "业务", "变动", "单位", "地点ID"]]
    data += [[r[k] for k in ("supplier","stock","no","time","action","qty","unit","location")] for r in docs]
    return _xlsx("供应商月结", ["供应商","库存品","商品","规格","销售","退货","换出","换回","净销量","扣减量","结算数量",
                 "单位","单价","结算金额","待核对","原单号","结算方式"], data, f"供应商月结_{month}")
