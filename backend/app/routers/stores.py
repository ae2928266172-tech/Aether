"""门店、区域（二维码）、仓库、库存与出入库。"""
import secrets
from decimal import Decimal
from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit
from ..db import get_db, now
from ..models import (Area, BatchMove, Location, StockBalance, StockBatch, StockDoc, StockItem,
                      StockMove, Store, Supplier, User)
from ..security import check_store_access, current_user, has_perm, require, store_stock_access
from ..serialize import area_out, dt, num, store_out
from ..services import inventory as inv
from ..services import orders as svc_orders
from .reports import _xlsx

router = APIRouter(prefix="/api", tags=["门店与库存"])


# ---------------- 门店 ----------------

class StoreIn(BaseModel):
    name: str = Field(min_length=1)
    address: str = ""
    phone: str = ""
    active: bool = True
    staff_can_view_stock: bool = False
    staff_can_edit_stock: bool = False
    accept_online_orders: bool = True
    print_mode: str = Field("browser", pattern="^(browser|agent)$")
    auto_print_online: bool = True
    auto_print_pos: bool = True


@router.get("/stores")
def list_stores(db: Session = Depends(get_db), user: User = Depends(current_user)):
    stores = db.scalars(select(Store).order_by(Store.id)).all()
    if not user.role.is_admin:
        mine = {s.id for s in user.stores}
        stores = [s for s in stores if s.id in mine]
    return [store_out(s) for s in stores]


@router.post("/stores")
def create_store(body: StoreIn, db: Session = Depends(get_db), _: User = Depends(require("stores"))):
    if db.scalar(select(Store).where(Store.name == body.name)) or \
            db.scalar(select(Location).where(Location.name == body.name)):
        raise HTTPException(400, "门店名称已存在")
    loc = Location(name=body.name, kind="store", active=body.active)
    db.add(loc)
    db.flush()
    s = Store(location_id=loc.id, **body.model_dump())
    db.add(s)
    db.commit()
    db.refresh(s)
    return store_out(s)


@router.put("/stores/{sid}")
def update_store(sid: int, body: StoreIn, db: Session = Depends(get_db), user: User = Depends(require("stores"))):
    s = db.get(Store, sid)
    if not s:
        raise HTTPException(404, "门店不存在")
    before = audit.snap(s, audit.STORE_FIELDS)
    for k, v in body.model_dump().items():
        setattr(s, k, v)
    audit.record(db, user, "门店设置", s.name, before, audit.snap(s, audit.STORE_FIELDS))
    s.location.name = body.name
    s.location.active = body.active
    db.commit()
    return store_out(s)


# ---------------- 区域与二维码 ----------------

class AreaIn(BaseModel):
    store_id: int
    name: str = Field(min_length=1)
    sort: int = 0
    active: bool = True
    no_qty_limit: bool = False  # 本区域不限点单数量


@router.get("/areas")
def list_areas(store_id: int | None = None, db: Session = Depends(get_db), user: User = Depends(current_user)):
    q = select(Area).order_by(Area.store_id, Area.sort, Area.id)
    if store_id:
        check_store_access(user, store_id)
        q = q.where(Area.store_id == store_id)
    elif not user.role.is_admin:
        q = q.where(Area.store_id.in_([s.id for s in user.stores]))
    return [area_out(a) for a in db.scalars(q)]


@router.post("/areas")
def create_area(body: AreaIn, db: Session = Depends(get_db), _: User = Depends(require("stores"))):
    if not db.get(Store, body.store_id):
        raise HTTPException(400, "门店不存在")
    if db.scalar(select(Area).where(Area.store_id == body.store_id, Area.name == body.name)):
        raise HTTPException(400, "该门店已有同名区域")
    a = Area(code=secrets.token_hex(8), **body.model_dump())
    db.add(a)
    db.commit()
    db.refresh(a)
    return area_out(a)


@router.put("/areas/{aid}")
def update_area(aid: int, body: AreaIn, db: Session = Depends(get_db), _: User = Depends(require("stores"))):
    a = db.get(Area, aid)
    if not a:
        raise HTTPException(404, "区域不存在")
    for k, v in body.model_dump().items():
        setattr(a, k, v)
    db.commit()
    db.refresh(a)
    return area_out(a)


@router.post("/areas/{aid}/reset-code")
def reset_area_code(aid: int, db: Session = Depends(get_db), _: User = Depends(require("stores"))):
    """二维码泄露或想作废旧码时，重新生成；旧二维码立即失效。"""
    a = db.get(Area, aid)
    if not a:
        raise HTTPException(404, "区域不存在")
    a.code = secrets.token_hex(8)
    db.commit()
    return area_out(a)


class AreaRuleIn(BaseModel):
    product_id: int
    allowed: bool = True
    min_qty: int | None = Field(None, ge=0)  # 空 = 用商品设置；0 = 本区域不限
    max_qty: int | None = Field(None, ge=0)


@router.get("/areas/{aid}/rules")
def get_area_rules(aid: int, db: Session = Depends(get_db), _: User = Depends(require("stores"))):
    """区域点单规则：列出所有小程序可见的商品，以及在这个区域的实际效果。"""
    from ..models import Product
    from ..services.area_rules import effective, load_rules
    a = db.get(Area, aid)
    if not a:
        raise HTTPException(404, "区域不存在")
    rules = load_rules(db, a)
    out = []
    for p in db.scalars(select(Product).where(Product.active.is_(True), Product.online_visible.is_(True))
                        .order_by(Product.sort, Product.id)):
        r = rules.get(p.id)
        eff = effective(p, a, rules)
        out.append({"product_id": p.id, "name": p.name, "unit": p.unit,
                    "product_min_qty": p.min_qty, "product_max_qty": p.max_qty,
                    "area_limited": p.area_limited and a.id not in {x.id for x in p.areas},
                    "allowed": r.allowed if r else True, "min_qty": r.min_qty if r else None,
                    "max_qty": r.max_qty if r else None,
                    "effective": {"allowed": eff.allowed, "min_qty": eff.min_qty, "max_qty": eff.max_qty}})
    return {"area": area_out(a), "rules": out}


@router.put("/areas/{aid}/rules")
def put_area_rules(aid: int, body: list[AreaRuleIn], db: Session = Depends(get_db), _: User = Depends(require("stores"))):
    """整体保存某个区域的规则；和商品默认一样（能点、没填数量）的行不存。"""
    from ..models import AreaProductRule, Product
    a = db.get(Area, aid)
    if not a:
        raise HTTPException(404, "区域不存在")
    for r in body:
        if not db.get(Product, r.product_id):
            raise HTTPException(400, "商品不存在")
        if r.min_qty and r.max_qty and r.min_qty > r.max_qty:
            raise HTTPException(400, "起订量不能大于限购量")
    for old in db.scalars(select(AreaProductRule).where(AreaProductRule.area_id == aid)):
        db.delete(old)
    db.flush()
    for r in body:
        if r.allowed and r.min_qty is None and r.max_qty is None:
            continue
        db.add(AreaProductRule(area_id=aid, product_id=r.product_id, allowed=r.allowed, min_qty=r.min_qty, max_qty=r.max_qty))
    db.commit()
    return get_area_rules(aid, db)


# ---------------- 库存地点（仓库） ----------------

class WarehouseIn(BaseModel):
    name: str = Field(min_length=1)
    active: bool = True


@router.get("/locations")
def list_locations(db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    stores = {s.location_id: s.id for s in db.scalars(select(Store))}
    return [{"id": l.id, "name": l.name, "kind": l.kind, "kind_text": {"warehouse": "仓库", "defective": "残次品库"}.get(l.kind, "门店"),
             "store_id": stores.get(l.id), "active": l.active}
            for l in db.scalars(select(Location).order_by(Location.kind.desc(), Location.id))]


@router.post("/warehouses")
def create_warehouse(body: WarehouseIn, db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    if db.scalar(select(Location).where(Location.name == body.name)):
        raise HTTPException(400, "名称已存在")
    loc = Location(name=body.name, kind="warehouse", active=body.active)
    db.add(loc)
    db.commit()
    return {"id": loc.id, "name": loc.name, "kind": loc.kind, "active": loc.active}


@router.put("/warehouses/{lid}")
def update_warehouse(lid: int, body: WarehouseIn, db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    loc = db.get(Location, lid)
    if not loc or loc.kind != "warehouse":
        raise HTTPException(404, "仓库不存在")
    loc.name, loc.active = body.name, body.active
    db.commit()
    return {"id": loc.id, "name": loc.name, "kind": loc.kind, "active": loc.active}


# ---------------- 库存查询与出入库 ----------------

def _balances(db: Session, location_id: int, keyword: str = ""):
    q = select(StockItem).order_by(StockItem.id)
    if keyword:
        q = q.where(StockItem.name.contains(keyword) | StockItem.code.contains(keyword))
    bal = dict(db.execute(select(StockBalance.stock_item_id, StockBalance.qty)
                          .where(StockBalance.location_id == location_id)).all())
    exp = inv.earliest_expiry(db, location_id)
    expired = inv.expired_at(db, location_id)
    return [{"stock_item_id": i.id, "name": i.name, "code": i.code, "unit": i.unit, "qty": num(bal.get(i.id)),
             "expired_qty": num(expired.get(i.id, 0)), "available_qty": num(bal.get(i.id, 0) - expired.get(i.id, 0)),
             "alert_qty": None if i.alert_qty is None else num(i.alert_qty),
             "low": inv.is_low(bal.get(i.id, 0), i.alert_qty),
             "earliest_expiry": exp[i.id].isoformat() if i.id in exp else None}
            for i in db.scalars(q) if i.active or bal.get(i.id)]


@router.get("/stock")
def stock(location_id: int, keyword: str = "", db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    return _balances(db, location_id, keyword)


@router.get("/stores/{sid}/stock")
def store_stock(sid: int, keyword: str = "", db: Session = Depends(get_db), user: User = Depends(current_user)):
    store = store_stock_access(db, user, sid, edit=False)
    return _balances(db, store.location_id, keyword)


class DocLineIn(BaseModel):
    expected_qty: float | None = None
    stock_item_id: int
    qty: float
    unit_cost: int | None = None  # 单价（分），入库填进价；不填按库存品成本
    # 入库批次（选填）
    batch_no: str = Field("", max_length=50)
    production_date: date | None = None
    expiry_date: date | None = None


class DocIn(BaseModel):
    kind: str  # in / out / transfer / adjust
    from_location_id: int | None = None
    to_location_id: int | None = None
    supplier_id: int | None = None
    supply_mode: str | None = None
    reason: str = ""  # 出库原因：领用 / 报损 / 退供应商 / 其他
    remark: str = ""
    request_id: str | None = None
    lines: list[DocLineIn]


DOC_KIND_TEXT = {"in": "入库", "out": "出库", "transfer": "调拨", "adjust": "盘点"}


def _doc_ctx(db: Session) -> dict:
    return {"names": {i.id: (i.name, i.unit) for i in db.scalars(select(StockItem))},
            "locs": {l.id: l.name for l in db.scalars(select(Location))},
            "users": {u.id: (u.display_name or u.username) for u in db.scalars(select(User))},
            "sups": {s.id: s.name for s in db.scalars(select(Supplier))}}


def _doc_out(db: Session, d: StockDoc, ctx: dict | None = None):
    ctx = ctx or _doc_ctx(db)
    names, locs, users, sups = ctx["names"], ctx["locs"], ctx["users"], ctx["sups"]
    lines = []
    for ln in d.lines:
        name, unit = names.get(ln.stock_item_id, ("", ""))
        row = {"stock_item_id": ln.stock_item_id, "name": name, "unit": unit, "qty": num(ln.qty),
               "unit_cost": ln.unit_cost, "amount": ln.amount, "batch_no": ln.batch_no or "",
               "production_date": ln.production_date.isoformat() if ln.production_date else None,
               "expiry_date": ln.expiry_date.isoformat() if ln.expiry_date else None}
        if d.kind == "adjust":  # 盘点：qty 是实盘数，diff 是盈亏数量（正为盘盈），amount 是盈亏金额
            row["book_qty"] = None if ln.book_qty is None else num(ln.book_qty)
            row["diff"] = None if ln.book_qty is None else num(ln.qty - ln.book_qty)
        lines.append(row)
    amts = [ln["amount"] for ln in lines]
    if d.kind == "adjust":
        total_qty = sum((ln.qty - ln.book_qty for ln in d.lines if ln.book_qty is not None), inv.Decimal(0))
    else:
        total_qty = sum((ln.qty for ln in d.lines), inv.Decimal(0))
    return {"id": d.id, "no": d.no, "kind": d.kind, "kind_text": DOC_KIND_TEXT[d.kind],
            "from_location_id": d.from_location_id, "to_location_id": d.to_location_id,
            "from_location": locs.get(d.from_location_id), "to_location": locs.get(d.to_location_id),
            "supply_mode": d.supply_mode, "supplier_id": d.supplier_id, "supplier_name": sups.get(d.supplier_id), "reason": d.reason or "",
            "remark": d.remark, "created_at": dt(d.created_at), "created_by_name": users.get(d.created_by, ""),
            "voided": d.voided_at is not None, "voided_at": dt(d.voided_at),
            "voided_by_name": users.get(d.voided_by, ""), "void_reason": d.void_reason or "",
            "total_qty": num(total_qty), "total_amount": None if any(a is None for a in amts) else sum(amts),
            "lines": lines}


@router.post("/stock-docs")
def create_doc(body: DocIn, db: Session = Depends(get_db), user: User = Depends(require("inventory"))):
    d = svc_orders.once(db, lambda: insert_doc(db, body, user))
    return _doc_out(db, d)


def insert_doc(db: Session, body: DocIn, user: User):
    if body.supplier_id and not db.get(Supplier, body.supplier_id):
        raise HTTPException(400, "供应商不存在")
    return inv.create_doc(
        db, kind=body.kind, lines=[ln.model_dump() for ln in body.lines], user_id=user.id,
        from_location_id=body.from_location_id, to_location_id=body.to_location_id,
        supplier_id=body.supplier_id, supply_mode=body.supply_mode, remark=body.remark, request_id=body.request_id, reason=body.reason)


class VoidIn(BaseModel):
    reason: str = Field(min_length=1, max_length=200)


@router.post("/stock-docs/{did}/void")
def void_doc(did: int, body: VoidIn, db: Session = Depends(get_db), user: User = Depends(require("inventory"))):
    """作废填错的单据：库存按原单反向冲回，单据保留并标“已作废”。"""
    d = inv.void_doc(db, did, user.id, body.reason)
    db.commit()
    return _doc_out(db, d)


class StoreAdjustIn(BaseModel):
    remark: str = ""
    request_id: str | None = None
    lines: list[DocLineIn]


@router.post("/stores/{sid}/stock-adjust")
def store_adjust(sid: int, body: StoreAdjustIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """门店盘点（填实盘数），需后台允许本店修改库存。"""
    store = store_stock_access(db, user, sid, edit=True)
    # 门店盘点不让填单价，盈亏金额按库存品成本算
    d = svc_orders.once(db, lambda: inv.create_doc(
        db, kind="adjust", lines=[ln.model_dump(exclude={"unit_cost"}) for ln in body.lines], user_id=user.id,
        to_location_id=store.location_id, remark=body.remark or "门店盘点", request_id=body.request_id))
    return _doc_out(db, d)


@router.get("/stock-docs")
def list_docs(location_id: int | None = None, kind: str | None = None, begin: date | None = None,
              end: date | None = None, keyword: str = "", page: int = 1, size: int = 100, export: bool = False,
              db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    size = max(1, min(size, 500))
    q = select(StockDoc).order_by(StockDoc.id.desc())
    if not export:
        q = q.offset((max(page, 1) - 1) * size).limit(size)
    if keyword:
        q = q.where(StockDoc.no.contains(keyword.strip()) | StockDoc.remark.contains(keyword.strip()))
    if location_id:
        q = q.where((StockDoc.from_location_id == location_id) | (StockDoc.to_location_id == location_id))
    if kind:
        q = q.where(StockDoc.kind == kind)
    if begin:
        q = q.where(StockDoc.created_at >= datetime.combine(begin, time.min))
    if end:
        q = q.where(StockDoc.created_at < datetime.combine(end + timedelta(days=1), time.min))
    ctx = _doc_ctx(db)
    docs = [_doc_out(db, d, ctx) for d in db.scalars(q)]
    if export:  # 每行一个库存品，方便在 Excel 里筛选、汇总
        yuan = lambda v: None if v is None else v / 100
        rows = []
        for d in docs:
            for ln in d["lines"]:
                rows.append([d["no"], d["kind_text"], d["created_at"], d["from_location"] or "", d["to_location"] or "",
                             d["supplier_name"] or "", d["reason"], ln["name"], ln["unit"], ln.get("book_qty"), ln["qty"],
                             ln.get("diff"), yuan(ln["unit_cost"]), yuan(ln["amount"]), d["created_by_name"], d["remark"],
                             "已作废：" + d["void_reason"] if d["voided"] else ""])
        header = ["单号", "类型", "时间", "调出 / 出库地点", "调入 / 入库地点", "供应商", "出库原因", "库存品", "单位",
                  "账面数（盘点）", "数量 / 实盘数", "盈亏数（盘点）", "单价", "金额 / 盈亏金额", "制单人", "备注", "状态"]
        return _xlsx("出入库单据", header, rows, f"出入库单据_{begin or ''}_{end or ''}")
    return docs


@router.get("/stock-ledger")
def stock_ledger(location_id: int, begin: date | None = None, end: date | None = None, keyword: str = "",
                 export: bool = False, db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    today = now().date()
    b, e = begin or today, end or today
    rows = inv.ledger(db, location_id, b, e, keyword)
    if export:
        loc = db.get(Location, location_id)
        cols = ["opening", *inv.LEDGER_COLUMNS, "closing", "current", "expired_qty", "available_qty"]
        header = ["库存品", "编码", "单位", "期初", *inv.LEDGER_COLUMNS.values(), "结余", "当前库存", "过期数量", "可售数量", "预警量", "低于预警"]
        out = [[r["name"], r["code"], r["unit"], *[num(r[c]) for c in cols],
                None if r["alert_qty"] is None else num(r["alert_qty"]), "是" if r["low"] else ""] for r in rows]
        return _xlsx("库存台账", header, out, f"库存台账_{loc.name if loc else location_id}_{b}_{e}")
    exp = inv.earliest_expiry(db, location_id)
    return [{k: (num(v) if k not in ("name", "code", "unit", "stock_item_id", "low", "alert_qty") else v)
             for k, v in r.items()} | {"alert_qty": None if r["alert_qty"] is None else num(r["alert_qty"]),
                                       "earliest_expiry": exp[r["stock_item_id"]].isoformat()
                                       if r["stock_item_id"] in exp else None}
            for r in rows]


def _batch_out(b, names: dict, locs: dict, today: date) -> dict:
    name, unit = names.get(b.stock_item_id, ("", ""))
    left = (b.expiry_date - today).days if b.expiry_date else None
    return {"id": b.id, "location_id": b.location_id, "location_name": locs.get(b.location_id, ""),
            "stock_item_id": b.stock_item_id, "name": name, "unit": unit, "batch_no": b.batch_no,
            "supplier_id": b.supplier_id, "supply_mode": b.supply_mode,
            "production_date": b.production_date.isoformat() if b.production_date else None,
            "expiry_date": b.expiry_date.isoformat() if b.expiry_date else None,
            "days_left": left, "expired": left is not None and left < 0, "qty": num(b.qty)}


@router.get("/stock-batches")
def stock_batches(location_id: int | None = None, stock_item_id: int | None = None,
                  db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    """各地点还有剩余的批次，最早到期的在前。"""
    ctx = _doc_ctx(db)
    today = now().date()
    return [_batch_out(b, ctx["names"], ctx["locs"], today) for b in inv.batches_at(db, location_id, stock_item_id)]


class BatchSnapshot(BaseModel):
    # 旧版页面不带确认时的数量和日期，留空后统一提示刷新，不显示英文校验信息。
    expected_qty: Decimal | None = Field(None, gt=0, max_digits=14, decimal_places=3)
    expected_expiry_date: date | None = None
    expected_production_date: date | None = None


class WriteOffIn(BatchSnapshot):
    request_id: str | None = Field(None, min_length=1, max_length=64, pattern=r"^[a-zA-Z0-9_-]+$")


STALE_PAGE = "页面版本已过期，请刷新页面后重新确认"


def _require_snapshot(body: BatchSnapshot):
    if body.expected_qty is None or body.expected_expiry_date is None or getattr(body, "request_id", "") is None:
        raise HTTPException(409, STALE_PAGE)


def _locked_batch(db: Session, bid: int) -> StockBatch:
    b = db.get(StockBatch, bid)
    if not b:
        raise HTTPException(404, "批次不存在")
    inv.get_balance(db, b.location_id, b.stock_item_id, lock=True)
    db.refresh(b)
    return b


def _check_expired(b: StockBatch, body: BatchSnapshot):
    if b.qty <= 0:
        raise HTTPException(404, "批次已没有剩余")
    if not b.expiry_date or b.expiry_date >= now().date():
        raise HTTPException(400, "只有已过期的批次才能这样处理")
    if (b.qty, b.production_date, b.expiry_date) != (
            body.expected_qty, body.expected_production_date, body.expected_expiry_date):
        raise HTTPException(409, "批次数量或日期已变化，请刷新后重新确认")


@router.post("/stock-batches/{bid}/write-off")
def write_off_batch(bid: int, body: WriteOffIn, db: Session = Depends(get_db),
                    user: User = Depends(require("inventory"))):
    """先锁库存再核对报损快照。已成功的请求即使该批已清空也能返回原单。"""
    _require_snapshot(body)

    def run():
        b = _locked_batch(db, bid)
        doc = db.scalar(select(StockDoc).where(StockDoc.request_id == body.request_id))
        if doc:
            line = doc.lines[0] if len(doc.lines) == 1 else None
            svc_orders.same_request(doc.created_by == user.id and doc.kind == "out" and doc.reason == "报损"
                and line is not None and line.qty == body.expected_qty
                and line.production_date == body.expected_production_date and line.expiry_date == body.expected_expiry_date
                and db.scalar(select(BatchMove.id).join(StockMove, StockMove.id == BatchMove.move_id)
                              .where(StockMove.doc_id == doc.id, BatchMove.batch_id == bid, BatchMove.qty == -line.qty)))
            return doc
        _check_expired(b, body)
        return inv.create_doc(db, kind="out", from_location_id=b.location_id, user_id=user.id, reason="报损",
                              allow_negative=True, request_id=body.request_id,
                              remark=f"过期报损：批号 {b.batch_no or '无'}，有效期至 {b.expiry_date}",
                              lines=[{"stock_item_id": b.stock_item_id, "qty": body.expected_qty, "batch_id": b.id}])
    return _doc_out(db, svc_orders.once(db, run))


class RedateIn(BatchSnapshot):
    production_date: date | None = None
    expiry_date: date


@router.post("/stock-batches/{bid}/redate")
def redate_batch(bid: int, body: RedateIn, db: Session = Depends(get_db), user: User = Depends(require("inventory"))):
    """过期批次换新日期：数量不变，直接改生产日期和有效期至，记审计日志。"""
    _require_snapshot(body)
    b = _locked_batch(db, bid)
    _check_expired(b, body)
    if body.expiry_date < now().date():
        raise HTTPException(400, "新的有效期至不能早于今天")
    if body.production_date and body.production_date > body.expiry_date:
        raise HTTPException(400, "有效期至不能早于生产日期")
    before = {"生产日期": str(b.production_date or ""), "有效期至": str(b.expiry_date), "数量": str(num(b.qty))}
    same = inv.find_batch(db, b.location_id, b.stock_item_id, b.batch_no, body.production_date, body.expiry_date,
                          supplier_id=b.supplier_id, supply_mode=b.supply_mode)
    if same and same.id != b.id:  # 已有同批号同日期的批次：数量并过去
        inv.merge_batch(db, b, same)
        before["批次ID"] = b.id
        target = same
    else:
        b.production_date, b.expiry_date = body.production_date, body.expiry_date
        target = b
    item = db.get(StockItem, b.stock_item_id)
    after = {"生产日期": str(body.production_date or ""), "有效期至": str(body.expiry_date), "数量": str(num(target.qty))}
    if target.id != b.id:
        after["批次ID"] = target.id
    audit.record(db, user, "批次改日期", f"{item.name if item else b.stock_item_id} 批号 {b.batch_no or '无'}", before, after)
    db.commit()
    ctx = _doc_ctx(db)
    return _batch_out(target, ctx["names"], ctx["locs"], now().date())


@router.get("/expiry-alerts")
def expiry_alerts(location_id: int | None = None, days: int | None = None, db: Session = Depends(get_db),
                  _: User = Depends(require("inventory"))):
    """临期提醒：有效期在提醒天数以内（含已过期）、还有剩余的批次。天数在“业务规则”里设置。"""
    from ..settings_store import get_setting
    if days is None:
        days = int(get_setting(db, "rules").get("expiry_alert_days", 30))
    ctx = _doc_ctx(db)
    today = now().date()
    limit = today + timedelta(days=days)
    return [_batch_out(b, ctx["names"], ctx["locs"], today) for b in inv.batches_at(db, location_id)
            if b.expiry_date and b.expiry_date <= limit]


@router.get("/stock-alerts")
def stock_alerts(location_id: int | None = None, db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    """库存预警：各仓库、门店里库存小于等于预警量的库存品。"""
    return [{**r, "qty": num(r["qty"]), "alert_qty": num(r["alert_qty"]), "short": num(r["short"])}
            for r in inv.low_stock(db, location_id)]


@router.get("/stock-moves")
def stock_moves(location_id: int, stock_item_id: int, begin: date | None = None, end: date | None = None,
                db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    today = now().date()
    b, e = begin or today, end or today
    q = (select(StockMove).where(StockMove.location_id == location_id, StockMove.stock_item_id == stock_item_id,
                                 StockMove.created_at >= datetime.combine(b, time.min),
                                 StockMove.created_at < datetime.combine(e + timedelta(days=1), time.min))
         .order_by(StockMove.id))
    from ..models import Order
    out = []
    for m in db.scalars(q):
        ref = ""
        if m.doc_id:
            d = db.get(StockDoc, m.doc_id)
            ref = d.no + (f"（{d.remark}）" if d.remark else "") + (f" · {m.note}" if m.note else "")
        elif m.order_id:
            ref = db.get(Order, m.order_id).no
        out.append({"id": m.id, "kind": m.kind, "kind_text": inv.LEDGER_COLUMNS[m.kind], "qty": num(m.qty),
                    "balance_after": num(m.balance_after), "ref": ref, "created_at": dt(m.created_at)})
    return out


@router.get("/batch-trace")
def batch_trace(batch_no: str, stock_item_id: int | None = None, export: bool = False,
                db: Session = Depends(get_db), _: User = Depends(require("inventory"))):
    from ..models import BatchMove, StockBatch, Order
    if not batch_no.strip():
        raise HTTPException(400, "请填写完整批号")
    q = select(StockBatch).where(StockBatch.batch_no == batch_no.strip())
    if stock_item_id:
        q = q.where(StockBatch.stock_item_id == stock_item_id)
    batches = {b.id: b for b in db.scalars(q)}
    ctx = _doc_ctx(db)
    balances = [_batch_out(b, ctx["names"], ctx["locs"], now().date()) for b in batches.values()]
    moves = []
    for bm, mv, doc, order in db.execute(select(BatchMove, StockMove, StockDoc.no, Order.no)
            .join(StockMove, StockMove.id == BatchMove.move_id)
            .outerjoin(StockDoc, StockMove.doc_id == StockDoc.id).outerjoin(Order, StockMove.order_id == Order.id)
            .where(BatchMove.batch_id.in_(batches.keys())).order_by(StockMove.id)):
        b = batches[bm.batch_id]
        moves.append({"time": dt(mv.created_at), "location": ctx["locs"][b.location_id],
                      "name": ctx["names"][b.stock_item_id][0], "batch": b.batch_no,
                      "kind": inv.LEDGER_COLUMNS.get(mv.kind, mv.kind), "qty": num(bm.qty),
                      "no": doc or order, "note": mv.note})
    if export:
        return _xlsx("批号追溯", ["时间","地点","商品","批号","业务","变动","单号","备注"],
                     [list(r.values()) for r in moves], "批号追溯")
    return {"balances": balances, "moves": moves}
