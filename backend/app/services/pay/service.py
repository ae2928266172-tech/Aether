"""在线收款的交易记账：建交易、调通道、按结果改状态、回调、原路退款。

规则：
- 钱以支付平台为准。只有通道返回“已付”（付款码同步结果、验签通过的通知、主动查单）才把交易改成 paid，
  并核对金额；金额不符不算付款，记下原因等人工处理。
- 改成 paid 只发生一次，之后再来的通知 / 查单结果直接忽略（支付平台会重复通知）。
- 调支付平台前先提交交易记录，服务器中途断掉也能凭商户单号查回来。
- 交易付成功后依次调用 PAID_HOOKS，由收银 / 扫码点单各自把订单记成已收款。
"""
import logging
import hashlib
from datetime import timedelta
import secrets
from collections.abc import Callable

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ...db import now
from ...models import Exchange, Order, Payment, PayRefundTxn, PayTxn, Refund, RefundIntent, User
from . import CLOSED, FAILED, PAID, PAYING, PROVIDERS, PayError, TradeResult, detect_provider, gateway

log = logging.getLogger("shouyin")
PAID_HOOKS: list[Callable[[Session, PayTxn], None]] = []
STATUS_TEXT = {"pending": "等待付款", PAID: "已付款", FAILED: "付款失败", CLOSED: "已关闭"}


def new_no(prefix: str) -> str:
    """商户单号：前缀 + 年月日时分秒 + 6 位随机，共 21 位，两家都接受。"""
    return f"{prefix}{now():%Y%m%d%H%M%S}{secrets.token_hex(3).upper()}"


def _gw(provider: str, scene: str):
    gw = gateway(provider)
    if gw is None:
        raise HTTPException(400, f"{PROVIDERS.get(provider, provider)}尚未开通")
    if scene not in gw.scenes:
        raise HTTPException(400, f"{PROVIDERS[provider]}不支持这种收款方式")
    return gw


def _new_txn(db: Session, provider: str, scene: str, order: Order | None, amount: int, subject: str,
             user: User | None, request_id: str | None = None, context: dict | None = None) -> PayTxn:
    if amount <= 0:
        raise HTTPException(400, "收款金额必须大于 0")
    txn = PayTxn(out_no=new_no("P"), provider=provider, scene=scene, order_id=order.id if order else None,
                 amount=amount, subject=subject[:100], status="pending", created_by=user.id if user else None,
                 request_id=request_id, context=context)
    db.add(txn)
    db.commit()  # 先落库再调支付平台
    return txn


def apply_result(db: Session, txn: PayTxn, r: TradeResult) -> PayTxn:
    """按通道返回结果改交易状态。已付的交易不再变。"""
    if txn.status == PAID:
        return txn
    if r.status == PAID:
        if r.amount is not None and r.amount != txn.amount:
            txn.status, txn.message = FAILED, f"金额不符：平台 {r.amount} 分，应收 {txn.amount} 分，请人工核对"
            log.error("收款金额不符 %s %s", txn.out_no, txn.message)
            return txn
        late_pos = txn.status in (CLOSED, FAILED) and (txn.context or {}).get("kind") == "pos"
        txn.status, txn.paid_at = PAID, now()
        txn.trade_no, txn.payer, txn.message = r.trade_no or txn.trade_no, r.payer or txn.payer, ""
        db.flush()
        if late_pos:
            # 已允许收银员切换支付方式，迟到的付款不能再开第二张单。
            try:
                rt = refund(db, txn, txn.amount, "撤销后迟到付款", None, inline=True)
                txn.message = "迟到付款已退回" if rt.status == "success" else "迟到付款退款处理中"
            except HTTPException:
                txn.message = "迟到付款退款失败，请人工核对"
            return txn
        for hook in PAID_HOOKS:
            hook(db, txn)
    elif r.status in (FAILED, CLOSED):
        txn.status, txn.message = r.status, (r.message or "")[:200]
    else:
        txn.message = (r.message or "")[:200]
    return txn


def micropay(db: Session, order: Order | None, amount: int, auth_code: str, subject: str, user: User | None,
             client_ip: str = "", request_id: str | None = None, context: dict | None = None) -> PayTxn:
    """扫顾客付款码。返回的交易可能是 pending（顾客在输密码），要接着 refresh。"""
    auth_code = (auth_code or "").strip()
    provider = detect_provider(auth_code)
    if not provider:
        raise HTTPException(400, "无法识别的付款码，请让顾客刷新后重扫")
    gw = _gw(provider, "micropay")
    txn = _new_txn(db, provider, "micropay", order, amount, subject, user, request_id, context)
    try:
        r = gw.micropay(txn.out_no, amount, auth_code, subject, client_ip)
    except PayError as e:
        # 请求发出去了但结果不明，留在 pending 由查单决定
        txn.message = str(e)[:200]
        db.commit()
        return txn
    apply_result(db, txn, r)
    db.commit()
    return txn


def precreate(db: Session, provider: str, order: Order | None, amount: int, subject: str, notify_url: str,
              user: User | None, request_id: str | None = None, context: dict | None = None) -> tuple[PayTxn, str]:
    """出收款码，返回（交易，二维码内容）。"""
    gw = _gw(provider, "native")
    txn = _new_txn(db, provider, "native", order, amount, subject, user, request_id, context)
    try:
        code_url = gw.precreate(txn.out_no, amount, subject, notify_url)
    except PayError as e:
        txn.status, txn.message = FAILED, str(e)[:200]
        db.commit()
        raise HTTPException(502, str(e)) from e
    return txn, code_url


def refresh(db: Session, txn: PayTxn) -> PayTxn:
    """主动查单。"""
    if txn.status != "pending":
        return txn
    try:
        r = gateway(txn.provider).query(txn.out_no)
    except (PayError, AttributeError) as e:
        txn.message = str(e)[:200]
        return txn
    return apply_result(db, txn, r)


def close(db: Session, txn: PayTxn) -> PayTxn:
    """不收了：关单 / 撤销。关之前先查一次，已经付了就不关。"""
    refresh(db, txn)
    if txn.status != "pending":
        return txn
    try:
        gateway(txn.provider).close(txn.out_no)
    except PayError as e:
        refresh(db, txn)
        if txn.status == "pending":
            raise HTTPException(502, f"关闭交易失败：{e}") from e
        return txn
    txn.status, txn.message = CLOSED, "已关闭"
    return txn


def handle_notify(db: Session, provider: str, headers: dict, body: bytes) -> PayTxn | None:
    gw = gateway(provider)
    if gw is None:
        raise PayError("通道未开通")
    r = gw.parse_notify(headers, body)
    txn = db.scalar(select(PayTxn).where(PayTxn.out_no == r.out_no, PayTxn.provider == provider).with_for_update())
    if txn is None:
        log.error("收到未知交易的付款通知 %s %s", provider, r.out_no)
        return None
    apply_result(db, txn, r)
    return txn


def refundable(db: Session, txn: PayTxn) -> int:
    """还能退多少：已付金额减去已退和退款中的。"""
    used = db.scalar(select(func.coalesce(func.sum(PayRefundTxn.amount), 0))
                     .where(PayRefundTxn.txn_id == txn.id, PayRefundTxn.status.in_(("processing", "success"))))
    return txn.amount - int(used or 0) if txn.status == PAID else 0


class PrepareRefund(Exception):
    def __init__(self, txn_id, amount):
        self.txn_id, self.amount = txn_id, amount


def after_sale(db, oid, user, body, run):
    """先在事务中校验。确需渠道退款才预留单号，再锁单复核、原号发起。
    本地写入与预留号清除同时提交。网络回包后意外退出时预留号仍然存在。
    """
    from ..orders import get_order, once
    from ...security import check_store_access
    fingerprint = hashlib.sha256(f"{user.id}:{type(body).__name__}:{body.model_dump_json()}".encode()).hexdigest()

    def lock():
        order = get_order(db, oid, lock=True)
        check_store_access(user, order.store_id)
        intent = db.get(RefundIntent, oid, populate_existing=True)
        if intent and intent.fingerprint != fingerprint:
            raise HTTPException(409, "此单另有一笔原路退款待确认，请查对账记录，勿重复退款")
        return intent

    def apply():
        intent = lock()
        result = run()
        if intent:
            db.delete(intent)
        return result

    try:
        return once(db, apply)
    except PrepareRefund as request:
        db.rollback()
        if not lock():
            db.add(RefundIntent(order_id=oid, fingerprint=fingerprint, out_no=new_no("R"),
                                txn_id=request.txn_id, amount=request.amount,
                                resume={"uid": user.id, "kind": type(body).__name__,
                                        "body": body.model_dump(mode="json")}))
            db.commit()
            db.expire_all()
    try:
        return once(db, apply)
    except HTTPException as error:
        # 仅明确拒绝或未发起的校验失败能释放预留，未知异常保留待核查。
        db.rollback()
        intent = lock()
        if intent and error.status_code in (400, 403, 409, 502):
            db.delete(intent)
            db.commit()
        raise


def refund(db: Session, txn: PayTxn, amount: int, reason: str, user: User | None,
           refund_id: int | None = None, inline: bool = False) -> PayRefundTxn:
    """原路退款。

    inline=False：单独一笔退款，调支付平台前先提交退款记录。
    inline=True：和退货退款单在同一个事务里，不提前提交；支付平台明确拒绝时抛错，整笔退货一起撤销，
    店员可以改用现金退。结果不明（网络断）时记成“退款中”，照常提交，之后用同一退款单号重发是安全的。
    """
    if amount <= 0:
        raise HTTPException(400, "退款金额必须大于 0")
    if amount > refundable(db, txn):
        raise HTTPException(400, f"原路最多还能退 {refundable(db, txn) / 100:.2f} 元")
    gw = gateway(txn.provider)
    if gw is None:
        raise HTTPException(400, f"{PROVIDERS[txn.provider]}尚未开通，无法原路退款")
    if refund_id:
        intent = db.get(RefundIntent, txn.order_id)
        if not intent:
            raise PrepareRefund(txn.id, amount)
        if intent.txn_id != txn.id or intent.amount != amount:
            raise HTTPException(409, "退款交易或金额已变化，请重新核对")
        no = intent.out_no
    elif inline:
        no = "R" + hashlib.sha256(f"{txn.out_no}:auto".encode()).hexdigest()[:30]
    else:
        no = new_no("R")
    rt = PayRefundTxn(out_refund_no=no, txn_id=txn.id, refund_id=refund_id, amount=amount,
                      created_by=user.id if user else None)
    db.add(rt)
    db.flush() if inline else db.commit()
    try:
        r = gw.refund(txn.out_no, rt.out_refund_no, amount, txn.amount, reason or "退货退款")
    except PayError as e:
        rt.message = str(e)[:200]
        if not inline:
            db.commit()
        return rt
    if r.status == "failed" and inline:
        raise HTTPException(502, f"{PROVIDERS[txn.provider]}原路退款失败：{r.message}。可以改用现金退款")
    rt.status, rt.refund_no, rt.message = r.status, r.refund_no, r.message[:200]
    if r.status == "success":
        rt.finished_at = now()
        txn.refunded = (txn.refunded or 0) + amount
    elif r.status == "failed":
        rt.finished_at = now()
    if not inline:
        db.commit()
    return rt


def refund_order(db: Session, order: Order, method: str, amount: int, reason: str, user: User | None,
                 refund_id: int | None) -> list[PayRefundTxn]:
    """退货退款选了微信 / 支付宝、且这单当初是在线收的：从这单的在线交易里原路退。
    这单没有该方式的在线交易（例如以前是记账收的），返回空列表，照旧记账。"""
    txns = list(db.scalars(select(PayTxn).where(PayTxn.order_id == order.id, PayTxn.provider == method,
                                                PayTxn.status == PAID).order_by(PayTxn.id)))
    if not txns:
        return []
    # 每笔售后仅允许一笔足额的原交易，避免多个外部请求部分成功。
    if amount == 0:
        return []
    txn = next((t for t in txns if refundable(db, t) >= amount), None)
    if txn is None:
        raise HTTPException(400, "单笔原路可退金额不足，请拆分退款或改用其他方式")
    rt = refund(db, txn, amount, reason, user, refund_id, inline=True)
    payment = db.scalar(select(Payment).where(Payment.refund_id == refund_id))
    if rt.status == "success":
        payment.pay_txn_id = txn.id
    else:
        # 退货已收回，库存只回补一次。通道确认前不计入资金报表。
        db.delete(payment)
        db.get(Refund, refund_id).settlement = "processing"
        order.refunded_amount -= amount
        order.pay_status = "refunding"
        from ..orders import log as record
        record(db, order, "退款处理中", f"等待通道确认 {amount / 100:.2f} 元", user)
    db.flush()
    return [rt]


def check_refund(db: Session, rid: int):
    rt = db.scalar(select(PayRefundTxn).where(PayRefundTxn.id == rid).with_for_update())
    if not rt or rt.status != "processing":
        return
    txn = db.get(PayTxn, rt.txn_id, with_for_update=True)
    gw = gateway(txn.provider)
    rt.checked_at = now()
    if not gw:
        rt.message = "通道未配置"
        return
    try:
        result = gw.query_refund(txn.out_no, rt.out_refund_no, rt.amount)
    except PayError as e:
        rt.message = str(e)[:200]
        return
    rt.message = (result.message or "")[:200]
    if result.status not in ("success", "failed"):
        return
    rt.status, rt.finished_at = result.status, now()
    rt.refund_no = result.refund_no or rt.refund_no
    if rt.status == "success":
        txn.refunded += rt.amount
    if not rt.refund_id:
        return
    rf = db.get(Refund, rt.refund_id)
    if rf.settlement != "processing":  # 旧版本已记过现金流，不能重记
        return
    from ..orders import get_order, log as record
    order = get_order(db, rf.order_id, lock=True)
    rf.settlement = rt.status
    if rt.status == "failed":
        order.pay_status = "refund_failed"
        record(db, order, "退款异常", "渠道退款未成功，请核对原单")
        return
    post_refund(db, order, rf, txn.provider, rt.created_by, txn.id)
    record(db, order, "退款成功", f"通道已确认 {rt.amount / 100:.2f} 元")


def post_refund(db, order, rf, method, uid, txn_id=None):
    """调用方锁定订单并核验退款状态。仅补记资金，原退货行、库存和换货单不再变更。"""
    from ..orders import payment_shift
    xid = db.scalar(select(Exchange.id).where(Exchange.refund_id == rf.id))
    db.add(Payment(order_id=order.id, kind="refund", method=method, amount=rf.amount, received=rf.amount,
                   created_by=uid, refund_id=rf.id, exchange_id=xid, pay_txn_id=txn_id,
                   shift_id=payment_shift(db, order, uid)))
    rf.settlement = "success"
    order.refunded_amount += rf.amount
    order.pay_status = ("refunded" if all(i.refunded_qty == i.qty for i in order.items)
                        else "partial_refunded" if not xid else "paid")


def check_pending(db: Session):
    ids = db.scalars(select(PayRefundTxn.id).where(PayRefundTxn.status == "processing",
        (PayRefundTxn.checked_at.is_(None)) | (PayRefundTxn.checked_at <= now() - timedelta(minutes=1)))
        .order_by(PayRefundTxn.checked_at.asc().nulls_first(), PayRefundTxn.id).limit(50)).all()
    db.rollback()
    for rid in ids:
        try:
            check_refund(db, rid)
            db.commit()
        except Exception:
            db.rollback()
            log.exception("退款查单失败 id=%s", rid)


def txn_out(t: PayTxn) -> dict:
    return {"id": t.id, "out_no": t.out_no, "provider": t.provider, "provider_text": PROVIDERS[t.provider],
            "scene": t.scene, "order_id": t.order_id, "amount": t.amount, "status": t.status,
            "status_text": STATUS_TEXT.get(t.status, t.status), "message": t.message, "trade_no": t.trade_no,
            "refunded": t.refunded, "paid_at": t.paid_at.isoformat() if t.paid_at else None}
