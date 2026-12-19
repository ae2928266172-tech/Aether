"""门店工作台：收银、订单处理、退货退款、小票打印。"""
from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..db import CN_TZ, get_db, now
from ..models import Order, Payment, PayRefundTxn, Refund, RefundIntent, Store, User
from .. import audit
from ..security import check_store_access, current_user, has_perm, require
from ..serialize import order_out, refund_out
from ..services import orders as svc
from ..services.pay import service as pay_service
from ..services.receipt import build_receipt

router = APIRouter(prefix="/api", tags=["收银与订单"])


class LineIn(BaseModel):
    sku_id: int
    qty: int = Field(gt=0)


class PayIn(BaseModel):
    method: str
    amount: int
    received: int | None = None


class CheckoutIn(BaseModel):
    store_id: int
    lines: list[LineIn]
    payments: list[PayIn]
    discount_rate: int | None = None
    payable: int | None = None
    remark: str = ""
    request_id: str | None = None


class LocalLine(LineIn):
    unit_price: int = Field(ge=0)
    model_config = {"extra": "forbid"}


class OfflineCash(BaseModel):
    model_config = {"extra": "forbid"}
    store_id: int
    operator_id: int
    request_id: str = Field(min_length=1, max_length=64)
    offline_at: datetime
    lines: list[LocalLine] = Field(min_length=1)
    amount: int = Field(gt=0)
    remark: str = Field(default="", max_length=200)


@router.post("/pos/offline-cash")
def offline_cash(body: OfflineCash, db: Session = Depends(get_db), user: User = Depends(require("pos"))):
    from ..services.pay.pos import guard
    check_store_access(user, body.store_id)
    if user.id != body.operator_id:
        raise HTTPException(403, "请由离线收款的原账号补传")
    if not body.offline_at.tzinfo:
        raise HTTPException(400, "请保留原收款时间和时区")
    at = body.offline_at.astimezone(CN_TZ).replace(tzinfo=None, microsecond=0)
    if at > now() + timedelta(minutes=5):
        raise HTTPException(409, "设备时间异常，请核查")
    prices = {l.sku_id: l.unit_price for l in body.lines}
    if len(prices) != len(body.lines) or sum(l.qty*l.unit_price for l in body.lines) != body.amount:
        raise HTTPException(409, "现金明细与实收不符，请核查")
    lines = [dict(sku_id=l.sku_id, qty=l.qty) for l in body.lines]

    def post():
        guard(db, body.request_id)
        store = db.get(Store, body.store_id)
        if not store or not store.active:
            raise HTTPException(409, "门店已停用，请核查")
        existing = db.scalar(select(Order).where(Order.request_id == body.request_id))
        if existing and existing.offline_at != at:
            raise HTTPException(409, "收款编号冲突，请核对原单")
        order = svc.pos_checkout(db, user, store, lines, [{"method":"cash", "amount":body.amount}],
                                 remark=body.remark, request_id=body.request_id)
        if any(i.unit_price != prices.get(i.sku_id) for i in order.items if i.exchange_id is None):
            raise HTTPException(409, "商品单价已变化，暂未入账，请人工核查")
        if not existing:
            order.offline_at = at
            svc.log(db, order, "离线现金补传", f"本机记录 {at}，按补传时间入账", user)
        return order

    return order_out(svc.once(db, post))


class QuoteIn(BaseModel):
    lines: list[LineIn]
    discount_rate: int | None = None
    payable: int | None = None


@router.post("/pos/quote")
def quote(body: QuoteIn, db: Session = Depends(get_db), user: User = Depends(require("pos"))):
    """试算：返回原价、折后、应收，不落库。"""
    o = Order()
    o.items = svc.build_items(db, [l.model_dump() for l in body.lines], online=False)
    svc.apply_pricing(o, user, body.discount_rate, body.payable)
    out = {"original_amount": o.original_amount, "payable_amount": o.payable_amount,
           "discount_amount": o.original_amount - o.payable_amount, "discount_rate": o.discount_rate}
    db.rollback()
    return out


@router.post("/pos/checkout")
def checkout(body: CheckoutIn, db: Session = Depends(get_db), user: User = Depends(require("pos"))):
    check_store_access(user, body.store_id)
    store = db.get(Store, body.store_id)
    if not store or not store.active:
        raise HTTPException(400, "门店不存在或已停用")
    from ..services.pay.pos import guard
    guard(db, body.request_id)
    o = svc.once(db, lambda: svc.pos_checkout(
        db, user, db.get(Store, body.store_id), [l.model_dump() for l in body.lines], [p.model_dump() for p in body.payments],
        body.discount_rate, body.payable, body.remark, body.request_id))
    return order_out(o)


def _load(db: Session, oid: int, user: User, lock: bool = False) -> Order:
    o = svc.get_order(db, oid, lock=lock)
    check_store_access(user, o.store_id)
    return o


def _can_see_orders(user: User):
    if not (has_perm(user, "orders") or has_perm(user, "pos") or has_perm(user, "reports")):
        raise HTTPException(403, "没有订单权限")


@router.get("/orders")
def list_orders(store_id: int | None = None, status: str | None = None, source: str | None = None,
                pay_status: str | None = None, begin: date | None = None, end: date | None = None,
                keyword: str = "", area_id: int | None = None, handler: str | None = None, page: int = 1, size: int = 50,
                db: Session = Depends(get_db), user: User = Depends(current_user)):
    """handler：经办人账号 id；none 表示完成后还没选经办人的单。"""
    _can_see_orders(user)
    q = select(Order)
    if store_id:
        check_store_access(user, store_id)
        q = q.where(Order.store_id == store_id)
    elif not user.role.is_admin:
        q = q.where(Order.store_id.in_([s.id for s in user.stores]))
    if source:
        q = q.where(Order.source == source)
    if area_id:
        q = q.where(Order.area_id == area_id)
    if begin:
        q = q.where(Order.created_at >= datetime.combine(begin, time.min))
    if end:
        q = q.where(Order.created_at < datetime.combine(end + timedelta(days=1), time.min))
    if keyword:
        q = q.where(Order.no.contains(keyword) | Order.location_note.contains(keyword)
                    | Order.contact_phone.contains(keyword) | Order.handler_name.contains(keyword))
    # 待付款的扫码单还不算订单，门店看不到；明确按“待付款”筛选时才列出
    if not (status and "awaiting_pay" in status.split(",")):
        q = q.where(Order.status != "awaiting_pay")
    # 未选经办人的数量；各数量都不受状态和经办人筛选影响
    no_handler = db.scalar(select(func.count()).select_from(q.where(svc.unassigned_filter()).subquery()))
    # 各状态数量（不受状态筛选影响，用于页面上的快捷筛选）
    base = q.subquery()
    counts = {"all": 0, "pending": 0, "unpaid": 0, "completed": 0, "cancelled": 0, "refund": 0}
    for st, ps, n in db.execute(select(base.c.status, base.c.pay_status, func.count()).group_by(base.c.status, base.c.pay_status)):
        counts["all"] += n
        if st == "pending":
            counts["pending"] += n
        if st == "accepted" and ps == "unpaid":
            counts["unpaid"] += n
        if st == "completed":
            counts["completed"] += n
        if st == "cancelled":
            counts["cancelled"] += n
        if ps in ("partial_refunded", "refunded", "refunding", "refund_failed"):
            counts["refund"] += n
    counts["no_handler"] = no_handler
    if handler == "none":
        q = q.where(svc.unassigned_filter())
    elif handler:
        try:
            q = q.where(Order.handler_id == int(handler))
        except ValueError:
            raise HTTPException(400, "经办人参数不对")
    if status:
        q = q.where(Order.status.in_(status.split(",")))
    if pay_status:
        q = q.where(Order.pay_status.in_(pay_status.split(",")))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    sum_payable = db.scalar(select(func.coalesce(func.sum(q.subquery().c.payable_amount), 0)))
    size = max(1, min(size, 200))
    rows = db.scalars(q.order_by(Order.id.desc()).offset((page - 1) * size).limit(size)).all()
    return {"total": total, "counts": counts, "sum_payable": int(sum_payable or 0),
            "items": [order_out(o, detail=True) for o in rows]}


@router.get("/orders/new")
def new_orders(store_id: int, after_id: int = 0, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    """门店工作台轮询：返回 after_id 之后到达的小程序订单，用于提示音和自动打印。"""
    check_store_access(user, store_id)
    # 按门店可见先后号取：待付款的单付成功时才编号，晚付的单也不会漏提醒。老订单没有编号，按 id
    vis = func.coalesce(Order.seq, Order.id)
    rows = db.scalars(select(Order).where(Order.store_id == store_id, Order.source == "online",
                                          Order.status != "awaiting_pay", vis > after_id).order_by(vis)).all()
    pending = db.scalar(select(func.count()).where(Order.store_id == store_id, Order.status == "pending"))
    last = max((o.seq or o.id for o in rows), default=after_id)  # 只推进到实际读到的订单
    return {"orders": [order_out(o) for o in rows], "pending_count": pending, "last_id": max(last, after_id)}


def _can_handle(user: User):
    if not (has_perm(user, "orders") or has_perm(user, "pos")):
        raise HTTPException(403, "没有订单权限")


@router.get("/orders/handlers")
def handlers(store_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """可选的经办人：全部在用账号，本店员工排前面。"""
    _can_handle(user)
    check_store_access(user, store_id)
    return svc.handler_candidates(db, store_id)


@router.get("/orders/handler-todo")
def handler_todo(store_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """门店完成后还没选经办人的订单（收银台按钮上的红点数字）。最多列最近 200 单。"""
    _can_handle(user)
    check_store_access(user, store_id)
    cond = (Order.store_id == store_id) & svc.unassigned_filter()
    count = db.scalar(select(func.count()).where(cond))
    rows = db.scalars(select(Order).where(cond).order_by(Order.id.desc()).limit(200)).all()
    return {"count": count, "items": [order_out(o) for o in rows]}


class HandlerIn(BaseModel):
    order_ids: list[int] = Field(min_length=1, max_length=200)
    user_id: int


@router.post("/orders/handler")
def set_handler(body: HandlerIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """给一单或多单选定 / 更换经办人。"""
    _can_handle(user)
    handler = db.get(User, body.user_id)
    if not handler or not handler.active:
        raise HTTPException(409, "这个账号已停用，请选别人")
    out = []
    for oid in dict.fromkeys(body.order_ids):
        o = _load(db, oid, user, lock=True)
        old = o.handler_name
        if svc.set_handler(db, o, handler, user) and old:
            audit.record(db, user, "更换经办人", o.no, summary=f"{o.no} 经办人 {old} → {o.handler_name}",
                         changes={"经办人": [old, o.handler_name]})
        out.append(o)
    db.commit()
    return [order_out(o) for o in out]


@router.get("/orders/{oid}")
def get_order(oid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    _can_see_orders(user)
    o = _load(db, oid, user)
    d = order_out(o)
    intent = db.get(RefundIntent, oid)
    if intent and has_perm(user, "refund"):
        d["pending_refund"] = {"no": intent.out_no, "amount": intent.amount,
                               "can_resume": (intent.resume or {}).get("uid") == user.id}
    d["refunds"] = [refund_out(r) for r in db.scalars(select(Refund).where(Refund.order_id == o.id))]
    from ..models import Exchange
    d["exchanges"] = [exchange_out(x) for x in db.scalars(select(Exchange).where(Exchange.order_id == o.id).order_by(Exchange.id))]
    from ..models import OrderLog
    d["logs"] = [{"action": l.action, "detail": l.detail, "created_at": l.created_at.strftime("%Y-%m-%d %H:%M:%S")}
                 for l in db.scalars(select(OrderLog).where(OrderLog.order_id == o.id).order_by(OrderLog.id))]
    return d


@router.post("/orders/{oid}/complete")
def complete(oid: int, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    order = _load(db, oid, user, lock=True)
    if order.status == "completed":
        return order_out(order)
    if order.source != "online" or order.status != "accepted" or order.pay_status not in ("paid", "partial_refunded"):
        raise HTTPException(409, "只能完成已接单且已付款的线上订单")
    order.status, order.completed_at = "completed", now()
    order.handler_required = True
    svc.log(db, order, "完成", "已交付", user)
    db.commit()
    return order_out(order)


@router.post("/orders/{oid}/accept")
def accept(oid: int, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    o = _load(db, oid, user, lock=True)
    svc.accept(db, o, user)
    db.commit()
    return order_out(o)


class CollectIn(BaseModel):
    payments: list[PayIn]
    discount_rate: int | None = None
    payable: int | None = None
    request_id: str | None = None


@router.post("/orders/{oid}/collect")
def collect(oid: int, body: CollectIn, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    o = _load(db, oid, user, lock=True)
    if body.request_id and o.collect_request_id == body.request_id and o.pay_status != "unpaid":
        # 上一次其实已经收款成功（网络抖动导致前端没拿到响应），同一个请求号重发直接返回原单。
        # 之后退过款（部分退款 / 已退款）、换过货也一样认，返回的订单照实反映售后状态。
        # 但必须核对内容没变：换了付款方式 / 金额 / 操作人，不能把这笔账当成重复请求
        svc.same_request(svc.collect_replay_ok(db, o, user, [p.model_dump() for p in body.payments],
                                               body.discount_rate, body.payable))
        return order_out(o)
    svc.collect(db, o, user, [p.model_dump() for p in body.payments], body.discount_rate, body.payable, body.request_id)
    db.commit()
    return order_out(o)


class CancelIn(BaseModel):
    reason: str = ""


@router.post("/orders/{oid}/cancel")
def cancel(oid: int, body: CancelIn, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    o = _load(db, oid, user, lock=True)
    svc.cancel(db, o, user, body.reason)
    db.commit()
    return order_out(o)


class ModifyIn(BaseModel):
    lines: list[LineIn]
    reason: str = ""


@router.post("/orders/{oid}/modify")
def modify(oid: int, body: ModifyIn, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    o = _load(db, oid, user, lock=True)
    svc.modify(db, o, user, [l.model_dump() for l in body.lines], body.reason)
    db.commit()
    db.refresh(o)
    return order_out(o)


class ExReturnIn(BaseModel):
    order_item_id: int
    qty: int = Field(gt=0)


class ExItemIn(BaseModel):
    sku_id: int
    qty: int = Field(gt=0)


class ExchangeIn(BaseModel):
    confirmed_diff: int | None = None
    returns: list[ExReturnIn]
    items: list[ExItemIn]
    new_amount: int | None = None  # 换出商品成交金额（分），不填按现价
    condition: str = "good"  # good 完好回可售库存 / defective 拆封破损进残次品库
    method: str | None = None
    reason: str = ""
    request_id: str | None = None
    escpos: bool = False


def exchange_out(ex) -> dict:
    return {"id": ex.id, "no": ex.no, "order_id": ex.order_id, "old_amount": ex.old_amount,
            "new_original": ex.new_original, "new_amount": ex.new_amount, "diff": ex.diff, "method": ex.method,
            "condition": ex.condition, "reason": ex.reason, "created_at": ex.created_at.strftime("%Y-%m-%d %H:%M:%S"),
            "print_count": ex.print_count}


def _exchange_receipt(db: Session, ex, user: User, reprint: bool, escpos: bool) -> dict:
    from ..services.receipt import build_exchange_receipt
    ex.print_count += 1
    r = build_exchange_receipt(db, ex, user, reprint=reprint)
    if escpos:
        import base64
        from ..services import escpos as esc
        r = {**r, "escpos": base64.b64encode(esc.build(r)).decode()}
    return r


@router.post("/orders/{oid}/exchange/quote")
def exchange_quote(oid: int, body: ExchangeIn, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    """换货前先算：退回商品按原实收、换出商品按现价（或调低后的金额），差价多退少补。不改数据。"""
    return svc.exchange_quote(db, _load(db, oid, user), user, [r.model_dump() for r in body.returns],
                              [i.model_dump() for i in body.items], body.new_amount)


@router.post("/orders/{oid}/exchange")
def exchange(oid: int, body: ExchangeIn, db: Session = Depends(get_db), user: User = Depends(require("orders"))):
    """售后换货：可跨商品、部分换、一换多；必须带 request_id，重复提交返回第一次的结果。"""
    def run():
        from ..models import Exchange
        o = _load(db, oid, user, lock=True)
        back, items = [r.model_dump() for r in body.returns], [i.model_dump() for i in body.items]
        if not db.scalar(select(Exchange.id).where(Exchange.request_id == body.request_id)):
            diff = svc.exchange_quote(db, o, user, back, items, body.new_amount)["diff"]
            # 有在线原单时，不能让旧客户端误以为补差会自动扣款。
            if diff and any(p.pay_txn_id for p in o.payments if p.kind == "pay"):
                original = diff < 0 and any(p.pay_txn_id and p.method == body.method for p in o.payments if p.kind == "pay")
                if not original and body.confirmed_diff != diff:
                    raise HTTPException(409, "请核对实际收退的差价后确认，未自动收付")
        return svc.exchange(db, o, user, back, items, body.condition, body.method, body.new_amount,
                            body.reason, body.request_id)
    ex = pay_service.after_sale(db, oid, user, body, run)
    o = _load(db, oid, user)
    db.refresh(o)
    out = {"exchange": exchange_out(ex), "order": order_out(o), "settlement": db.get(Refund, ex.refund_id).settlement}
    if o.store.print_mode == "agent":
        out["receipt"] = {"queued": True, "order_no": o.no}
    elif ex.print_count == 0:  # 换货凭证：浏览器 / 桌面软件直接打印（重试的请求不再重复出票）
        out["receipt"] = _exchange_receipt(db, ex, user, False, body.escpos)
        db.commit()
    return out


class RefundLineIn(BaseModel):
    order_item_id: int
    qty: int


class RefundIn(BaseModel):
    lines: list[RefundLineIn]
    restock: bool = True
    method: str | None = None
    reason: str = ""
    amount: int | None = None
    request_id: str | None = None


@router.post("/orders/{oid}/refund")
def refund(oid: int, body: RefundIn, db: Session = Depends(get_db), user: User = Depends(require("refund"))):
    def run():
        o = _load(db, oid, user, lock=True)
        rf = svc.refund(db, o, user, [l.model_dump() for l in body.lines], body.restock, body.method,
                        body.reason, body.amount, body.request_id)
        # 当初是微信 / 支付宝在线收的，选同一方式退款就原路退回（重发的请求不再退第二次）
        method = db.scalar(select(Payment.method).where(Payment.refund_id == rf.id).limit(1))
        if method in pay_service.PROVIDERS and not db.scalar(
                select(PayRefundTxn.id).where(PayRefundTxn.refund_id == rf.id).limit(1)):
            pay_service.refund_order(db, o, method, rf.amount, body.reason, user, rf.id)
        return rf
    rf = pay_service.after_sale(db, oid, user, body, run)
    o = _load(db, oid, user)
    db.refresh(o)
    return {"refund": refund_out(rf), "order": order_out(o)}


@router.post("/orders/{oid}/resume-refund/{no}")
def resume_refund(oid: int, no: str, db: Session = Depends(get_db), user: User = Depends(require("refund"))):
    _load(db, oid, user, lock=True)
    intent = db.get(RefundIntent, oid)
    saved = intent.resume if intent and intent.out_no == no else None
    if not saved or saved.get("uid") != user.id:
        raise HTTPException(409, "请刷新原单并由原操作员核对，勿另行退款")
    if saved["kind"] == "ExchangeIn" and has_perm(user, "orders"):
        return exchange(oid, ExchangeIn.model_validate(saved["body"]), db, user)
    if saved["kind"] == "RefundIn":
        return refund(oid, RefundIn.model_validate(saved["body"]), db, user)
    raise HTTPException(403, "请核对原售后类型和权限")


class CashResolution(BaseModel):
    amount: int = Field(gt=0)
    note: str = Field(min_length=1, max_length=200)


@router.post("/orders/{oid}/refunds/{rid}/record-cash")
def record_cash(oid: int, rid: int, body: CashResolution, db: Session = Depends(get_db),
                user: User = Depends(require("refund"))):
    """管理员登记已实际支付的现金。仅处理通道已明确失败的售后退款。"""
    from .. import audit
    if not user.role.is_admin:
        raise HTTPException(403, "仅允许有退款权限的管理员登记现金补退")
    order = _load(db, oid, user, lock=True)
    rf = db.get(Refund, rid)
    if not rf or rf.order_id != oid or rf.amount != body.amount or not body.note.strip():
        raise HTTPException(409, "请核对退货单号、金额和补退说明")
    txns = db.scalars(select(PayRefundTxn).where(PayRefundTxn.refund_id == rid)).all()
    if len(txns) != 1 or txns[0].status != "failed" or txns[0].amount != rf.amount:
        raise HTTPException(409, "原路退款尚未明确失败，不可补退")
    posted = db.scalar(select(Payment).where(Payment.refund_id == rid))
    if posted and posted.method == "cash" and posted.amount == rf.amount and rf.settlement == "success":
        return {"ok": True}
    if (posted or rf.settlement != "failed" or order.pay_status != "refund_failed"
            or db.get(RefundIntent, oid) or order.refunded_amount + rf.amount > order.paid_amount):
        raise HTTPException(409, "退款状态或可退金额已变化，请刷新后核对")
    pay_service.post_refund(db, order, rf, "cash", user.id)
    detail = f"{rf.no} 原路失败 {txns[0].out_refund_no}，现金补退 {rf.amount/100:.2f} 元，{body.note.strip()}"
    svc.log(db, order, "现金补退", detail, user)
    audit.record(db, user, "现金补退", order.no, summary=detail)
    db.commit()
    return {"ok": True}


class PrintIn(BaseModel):
    reprint: bool = False
    escpos: bool = False  # 桌面收银软件：同时返回 ESC/POS 指令（base64），由软件直接发给本机小票机


@router.post("/orders/{oid}/print")
def print_receipt(oid: int, body: PrintIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """取小票内容。首次自动打印需要收银或订单权限；补打需要补打权限。小票内容始终来自该订单本身。"""
    o = _load(db, oid, user, lock=True)
    if body.reprint or o.print_count > 0:
        if not has_perm(user, "reprint"):
            raise HTTPException(403, "没有补打小票权限")
    elif not (has_perm(user, "pos") or has_perm(user, "orders")):
        raise HTTPException(403, "没有打印权限")
    if o.store.print_mode == "agent":
        # 小票机接在别的电脑上：放进打印队列，由打印小助手取走打印（计数和日志在出票时记）
        from ..services.printq import enqueue
        enqueue(db, o.store, o, "reprint" if (body.reprint or o.print_count > 0) else "pos", user)
        db.commit()
        return {"queued": True, "order_no": o.no}
    o.print_count += 1
    svc.log(db, o, "补打小票" if o.print_count > 1 else "打印小票", "", user)
    receipt = build_receipt(db, o, user, reprint=o.print_count > 1)
    db.commit()
    if body.escpos:
        import base64
        from ..services import escpos
        receipt = {**receipt, "escpos": base64.b64encode(escpos.build(receipt)).decode()}
    return receipt


@router.get("/pos/summary")
def shift_summary(store_id: int, day: date | None = None, db: Session = Depends(get_db),
                  user: User = Depends(require("pos"))):
    """交班汇总：当前收银员当天各收款方式金额（只看自己的，不是营收报表）。"""
    check_store_access(user, store_id)
    from ..models import Payment
    d = day or now().date()
    rows = db.execute(
        select(Payment.kind, Payment.method, func.count(), func.sum(Payment.amount))
        .join(Order, Order.id == Payment.order_id)
        .where(Order.store_id == store_id, Payment.created_by == user.id,
               Payment.created_at >= datetime.combine(d, time.min),
               Payment.created_at < datetime.combine(d + timedelta(days=1), time.min))
        .group_by(Payment.kind, Payment.method)).all()
    out = {m: {"method_text": t, "pay_count": 0, "pay": 0, "refund_count": 0, "refund": 0}
           for m, t in svc.PAY_METHODS.items()}
    for kind, method, cnt, amt in rows:
        out[method][kind + "_count"] += cnt
        out[method][kind] += int(amt or 0)
    total = sum(v["pay"] - v["refund"] for v in out.values())
    return {"date": d.isoformat(), "cashier": user.display_name or user.username, "methods": out, "net": total}


@router.post("/exchanges/{eid}/print")
def print_exchange(eid: int, body: PrintIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """补打售后换货凭证。"""
    from ..models import Exchange
    ex = db.get(Exchange, eid)
    if not ex:
        raise HTTPException(404, "换货单不存在")
    o = _load(db, ex.order_id, user)
    if not has_perm(user, "reprint"):
        raise HTTPException(403, "没有补打小票权限")
    if o.store.print_mode == "agent":
        from ..services.printq import enqueue
        enqueue(db, o.store, o, "exchange", user, exchange=ex)
        db.commit()
        return {"queued": True, "order_no": o.no}
    r = _exchange_receipt(db, ex, user, True, body.escpos)
    db.commit()
    return r
