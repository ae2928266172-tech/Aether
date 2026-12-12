"""按本地营业日核对渠道、收银流水与现金交班。"""
import logging
from collections import defaultdict
from datetime import date, datetime, time, timedelta

from fastapi import APIRouter, Depends, HTTPException, UploadFile
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import audit
from ..db import get_db, now, SessionLocal
from ..models import ChannelBill, Order, Payment, PayRefundTxn, PayTxn, Shift, User
from ..security import require
from ..services import pay
from ..services.pay import bills
from ..services.inventory import _insert
from .reports import _xlsx

router = APIRouter(prefix="/api/finance", tags=["对账"])


def manager(user: User = Depends(require("reports"))):
    if not user.role.is_admin:
        raise HTTPException(403, "仅限后台财务人员")
    return user


def save_bill(db, day, provider, raw, user=None, manual=False):
    try:
        rows = bills.parse(raw, provider, day)
    except Exception:
        raise HTTPException(400, "账单日期、渠道或明细不匹配，请使用交易明细 CSV 或 ZIP") from None
    key = f"{day}-{provider}"
    db.execute(_insert(db)(ChannelBill).values(key=key, entries=rows).on_conflict_do_nothing(index_elements=["key"]))
    bill = db.get(ChannelBill, key, with_for_update=True)
    if user is None and bill.source == "导入":
        return
    bill.entries, bill.fetched_at, bill.source = rows, now(), "导入" if manual else "接口"
    audit.record(db, user, "渠道对账", key, summary=f"{bill.source}取得 {len(rows)} 笔")
    db.commit()


def sync(db, day, provider, user=None):
    if pay.mode(provider) != "live":
        raise HTTPException(409, "未启用正式商户接口")
    try:
        raw = bills.download(pay.gateway(provider), day)
    except Exception:
        raise HTTPException(502, "账单下载失败，请核对商户权限和账单生成时间") from None
    save_bill(db, day, provider, raw, user)


def scheduled_sync():
    from ..startup_check import is_production
    import os
    if not is_production() or os.getenv("BILL_AUTO_SYNC", "1") != "1":
        return
    today = now()
    if today.hour < 10:
        return
    for provider in pay.PROVIDERS:
        if pay.mode(provider) != "live":
            continue
        for back in (1, 2, 3):
            day = today.date() - timedelta(days=back)
            with SessionLocal() as db:
                if db.get(ChannelBill, f"{day}-{provider}"):
                    continue
                db.rollback()
                try:
                    sync(db, day, provider)
                except Exception:
                    logging.getLogger("shouyin").warning("%s %s 账单未取得，下轮重试", day, provider)


@router.post("/bills/{provider}/{day}")
def fetch(provider: str, day: date, db: Session = Depends(get_db), user: User = Depends(manager)):
    if provider not in pay.PROVIDERS or day >= now().date():
        raise HTTPException(400, "请选择渠道和已结束的营业日")
    sync(db, day, provider, user)
    return {"ok": True}


@router.post("/bills/{provider}/{day}/import")
def upload(provider: str, day: date, file: UploadFile, db: Session = Depends(get_db), user: User = Depends(manager)):
    if provider not in pay.PROVIDERS:
        raise HTTPException(400, "渠道错误")
    save_bill(db, day, provider, file.file.read(bills.LIMIT + 1), user, True)
    return {"ok": True}


@router.get("/daily")
def daily(day: date, export: bool = False, db: Session = Depends(get_db), _: User = Depends(manager)):
    start = datetime.combine(day, time.min)
    end = start + timedelta(days=1)
    def during(col):
        return (col >= start) & (col < end)
    rows, channels, issues = [], [], []
    totals = defaultdict(int)
    linked = defaultdict(int)
    for p, no, sid in db.execute(select(Payment, Order.no, Order.store_id).join(Order, Payment.order_id == Order.id)
                                  .where(during(Payment.created_at))):
        sign = 1 if p.kind == "pay" else -1
        totals[(sid, p.method)] += sign * p.amount
        if p.pay_txn_id:
            linked[(p.kind, p.pay_txn_id)] += p.amount
        elif p.method in pay.PROVIDERS:
            issues.append({"no": no, "store_id": sid, "reason": "人工记账，需核实外部收付", "amount": sign*p.amount})
    for s in db.scalars(select(Shift).where(during(Shift.ended_at), Shift.cash_diff != 0)):
        issues.append({"no": f"交班 {s.id}", "store_id": s.store_id, "reason": "实点现金与应有不符", "amount": s.cash_diff})
    local = {}
    for t in db.scalars(select(PayTxn).where(during(PayTxn.paid_at) |
            ((PayTxn.status == "pending") & during(PayTxn.created_at)))):
        sid = (t.context or {}).get("store_id")
        if t.order_id:
            sid = db.scalar(select(Order.store_id).where(Order.id == t.order_id))
        if t.status == "paid":
            local[(t.provider, "pay", t.out_no)] = (t.amount, sid)
            if not t.order_id and t.refunded < t.amount:
                issues.append({"no": t.out_no, "store_id": sid, "reason": "已收款未开单", "amount": t.amount})
            elif linked.pop(("pay", t.id), 0) != t.amount and t.refunded < t.amount:
                issues.append({"no": t.out_no, "store_id": sid, "reason": "收款流水不一致", "amount": t.amount})
        else:
            issues.append({"no": t.out_no, "store_id": sid, "reason": "付款结果待查", "amount": t.amount})
    for rt, t in db.execute(select(PayRefundTxn, PayTxn).join(PayTxn, PayTxn.id == PayRefundTxn.txn_id)
            .where(during(PayRefundTxn.finished_at) |
                   (PayRefundTxn.finished_at.is_(None) & during(PayRefundTxn.created_at)))):
        sid = (t.context or {}).get("store_id")
        if t.order_id:
            sid = db.scalar(select(Order.store_id).where(Order.id == t.order_id))
        if rt.status == "success":
            local[(t.provider, "refund", rt.out_refund_no)] = (rt.amount, sid)
            if rt.refund_id:
                linked[("refund", t.id)] -= rt.amount
        else:
            issues.append({"no": rt.out_refund_no, "store_id": sid, "reason": "退款处理中" if rt.status == "processing"
                           else "退款失败", "amount": -rt.amount})
    for (kind, tid), diff in linked.items():
        if diff:
            issues.append({"no": f"交易 {tid}", "store_id": None, "reason": "本地与通道流水差异", "amount": diff})
    for provider in pay.PROVIDERS:
        bill = db.get(ChannelBill, f"{day}-{provider}")
        expected = {(k, no): v for (p, k, no), v in local.items() if p == provider}
        actual = defaultdict(list)
        for item in bill.entries if bill else []:
            actual[(item["kind"], item["no"])].append(item["amount"])
        for kind, no in sorted(expected.keys() | actual.keys()):
            amount, sid = expected.get((kind, no), (None, None))
            values = actual.get((kind, no), [])
            status = ("未取得账单" if not bill else "渠道重复" if len(values) > 1 else
                      "仅渠道" if amount is None else "仅系统" if not values else "金额不符" if amount != values[0] else "一致")
            rows.append({"provider": provider, "no": no, "kind": kind, "amount": amount, "store_id": sid,
                         "channel": sum(values) if values else None, "status": status})
        channels.append({"provider": provider, "source": bill.source if bill else "未取得",
                         "count": len(bill.entries) if bill else None, "mode": pay.mode(provider),
                         "net": sum((1 if k == "pay" else -1) * sum(v) for (k, no), v in actual.items()) if bill else None})
    for r in rows:
        if r["status"] != "一致":
            issues.append({"no": r["no"], "store_id": r["store_id"], "reason": r["status"],
                           "amount": (r["amount"] or 0) - (r["channel"] or 0) if r["status"] != "未取得账单" else None})
    if export:
        def money(v):
            return None if v is None else v / 100
        data = [[r["store_id"], r["provider"], r["kind"], r["no"], money(r["amount"]), money(r["channel"]), r["status"]]
                for r in rows]
        data += [[r["store_id"], "", "核查", r["no"], money(r["amount"]), None, r["reason"]] for r in issues]
        data += [[sid, method, "门店净额", "", money(v), None, ""] for (sid, method), v in totals.items()]
        return _xlsx("日对账", ["门店ID", "渠道", "类型", "单号", "系统金额/差额", "账单金额", "核对结果"], data, f"日对账_{day}")
    return {"rows": rows, "channels": channels, "issues": issues, "day": day,
            "totals": [{"store_id": sid, "method": method, "amount": v} for (sid, method), v in totals.items()]}
