"""门店收银在线收款（模拟通道）：付成功才开单扣库存、查单 / 回调只开一次单、撤销、原路退款。"""
import json

import pytest

from app import db as dbmod
from app.models import PayRefundTxn, PayTxn
from app.services import pay
from app.services.pay.mock import MockGateway
from conftest import stock_of

WX_OK, WX_SLOW, WX_FAIL, WX_HOLD = "134567890123456780", "134567890123456787", "134567890123456788", "134567890123456789"
ALI_OK = "286543210987654320"


@pytest.fixture
def gws():
    pay.reset()
    g = {p: MockGateway(p) for p in ("wechat", "alipay")}
    for p, x in g.items():
        pay.set_gateway(p, x)
    yield g
    pay.reset()


def start(w, **kw):
    body = {"store_id": w["s1"]["id"], "lines": [{"sku_id": w["small"]["id"], "qty": 2}], **kw}
    return w["clerk"].post("/api/pay/pos/start", body)


def cups(admin, w):
    return stock_of(admin, w["s1"]["location_id"], w["cup"]["id"])


def test_micropay_creates_paid_order(admin, world, gws):
    w = world
    t = start(w, auth_code=WX_OK, request_id="r1")
    assert t["status"] == "paid" and t["amount"] == 2000 and t["provider"] == "wechat"
    o = t["order"]
    assert o["pay_status"] == "paid" and o["source"] == "pos"
    assert o["payments"][0]["method"] == "wechat" and o["payments"][0]["online"] is True
    assert cups(admin, w) == 98
    # 网络重试：同一个请求号返回同一笔，不重复扣款、不重复开单
    t2 = start(w, auth_code=WX_OK, request_id="r1")
    assert t2["id"] == t["id"] and t2["order"]["id"] == o["id"]
    assert cups(admin, w) == 98


def test_discounted_amount(admin, world, gws):
    t = start(world, auth_code=ALI_OK, payable=1800)
    assert t["amount"] == 1800 and t["order"]["payable_amount"] == 1800 and t["provider"] == "alipay"


def test_userpaying_then_query(admin, world, gws):
    w = world
    t = start(w, auth_code=WX_SLOW)
    assert t["status"] == "pending" and t["order"] is None
    assert cups(admin, w) == 100  # 没付成功不扣库存
    t = w["clerk"].get(f"/api/pay/pos/txns/{t['id']}")
    assert t["status"] == "paid" and t["order"]["pay_status"] == "paid"
    assert cups(admin, w) == 98
    t = w["clerk"].get(f"/api/pay/pos/txns/{t['id']}")
    assert cups(admin, w) == 98


def test_failed_code_no_order(admin, world, gws):
    t = start(world, auth_code=WX_FAIL)
    assert (t["status"], t["message"], t["order"]) == ("failed", "余额不足", None)
    assert cups(admin, world) == 100


def test_close_pending(admin, world, gws):
    w = world
    t = start(w, auth_code=WX_HOLD)
    t = w["clerk"].post(f"/api/pay/pos/txns/{t['id']}/close")
    assert t["status"] == "closed" and t["order"] is None
    assert cups(admin, w) == 100


def test_native_qr_paid_by_notify_once(client, admin, world, gws):
    w = world
    t = start(w, provider="alipay", request_id="q1")
    assert t["status"] == "pending" and t["code_url"].startswith("mock://alipay/")
    body = json.dumps({"out_no": t["out_no"]})
    for _ in range(2):
        assert client.post("/api/pay/notify/alipay", content=body, headers={"x-mock-sign": "ok"}).status_code == 200
    t = w["clerk"].get(f"/api/pay/pos/txns/{t['id']}")
    assert t["status"] == "paid" and t["order"]["payable_amount"] == 2000
    assert cups(admin, w) == 98
    with dbmod.SessionLocal() as db:
        assert db.query(PayTxn).count() == 1


def test_native_paid_before_close(admin, world, gws):
    """店员点“不收了”的瞬间顾客刚好付完：照常开单，不关单。"""
    w = world
    t = start(w, provider="wechat")
    w["clerk"].post(f"/api/pay/mock/{t['out_no']}/pay")
    t = w["clerk"].post(f"/api/pay/pos/txns/{t['id']}/close")
    assert t["status"] == "paid" and t["order"]


def test_other_store_cannot_see(client, admin, world, gws):
    w = world
    t = start(w, auth_code=WX_SLOW)
    role = w["store_role"]
    admin.post("/api/users", {"username": "clerk2", "display_name": "乙", "role_id": role["id"],
                              "store_ids": [w["s2"]["id"]], "password": "123456"})
    from conftest import login
    c2 = login(client, "clerk2", "123456")
    c2.get(f"/api/pay/pos/txns/{t['id']}", expect=403)


def test_checkout_fails_after_paid_is_kept(admin, world, gws):
    w = world
    t = start(w, provider="wechat")
    p = admin.get(f"/api/products/{w['water']['id']}")
    p["active"] = False
    admin.put(f"/api/products/{w['water']['id']}", p)
    w["clerk"].post(f"/api/pay/mock/{t['out_no']}/pay")
    t = w["clerk"].get(f"/api/pay/pos/txns/{t['id']}")
    assert t["status"] == "paid" and t["order"] is None and "开单失败" in t["message"]


def test_refund_original_route(admin, world, gws):
    w = world
    o = start(w, auth_code=WX_OK)["order"]
    item = o["items"][0]
    r = w["clerk"].post(f"/api/orders/{o['id']}/refund", {"lines": [{"order_item_id": item["id"], "qty": 1}],
                                                          "method": "wechat", "request_id": "rf1"})
    assert r["refund"]["amount"] == 1000
    # 重发不会再退一次
    w["clerk"].post(f"/api/orders/{o['id']}/refund", {"lines": [{"order_item_id": item["id"], "qty": 1}],
                                                     "method": "wechat", "request_id": "rf1"})
    with dbmod.SessionLocal() as db:
        rts = db.query(PayRefundTxn).all()
        assert [(x.amount, x.status) for x in rts] == [(1000, "success")]
        assert db.query(PayTxn).one().refunded == 1000
    # 剩下的改用现金退：不走原路
    w["clerk"].post(f"/api/orders/{o['id']}/refund", {"lines": [{"order_item_id": item["id"], "qty": 1}],
                                                     "method": "cash"})
    with dbmod.SessionLocal() as db:
        assert db.query(PayRefundTxn).count() == 1


def test_refund_rejected_rolls_back(admin, world, gws):
    w = world
    o = start(w, auth_code=WX_OK)["order"]
    gws["wechat"].refund = lambda *a: pay.RefundResult("failed", message="账户余额不足")
    item = o["items"][0]
    r = w["clerk"].post(f"/api/orders/{o['id']}/refund", {"lines": [{"order_item_id": item["id"], "qty": 2}],
                                                          "method": "wechat"}, expect=502)
    assert "账户余额不足" in r["detail"] and "现金" in r["detail"]
    o2 = w["clerk"].get(f"/api/orders/{o['id']}")
    assert o2["pay_status"] == "paid" and o2["refunded_amount"] == 0
    assert cups(admin, w) == 98


def test_disabled_channel(world):
    pay.reset()
    pay.set_gateway("wechat", None)
    r = world["clerk"].req("POST", "/api/pay/pos/start", 400, json={
        "store_id": world["s1"]["id"], "lines": [{"sku_id": world["small"]["id"], "qty": 1}], "auth_code": WX_OK})
    assert "尚未开通" in r["detail"]
    pay.reset()


def test_single_checkout_blocks_cash_until_closed(admin, world, gws):
    w = world
    t = start(w, provider="wechat", request_id="try1", checkout_id="cart")
    sale = {"store_id": w["s1"]["id"], "lines": [{"sku_id": w["small"]["id"], "qty": 2}],
            "payments": [{"method": "cash", "amount": 2000}], "request_id": "cart"}
    w["clerk"].post("/api/pos/checkout", sale, expect=409)
    w["clerk"].post("/api/pay/pos/start", {**sale, "checkout_id": "cart", "request_id": "try2",
                                            "provider": "alipay"}, expect=409)
    w["clerk"].post(f"/api/pay/pos/txns/{t['id']}/close")
    w["clerk"].post("/api/pos/checkout", sale)
    assert cups(admin, w) == 98
    w["clerk"].post("/api/pay/pos/start", {**sale, "checkout_id": "cart", "request_id": "try3",
                                            "provider": "wechat"}, expect=409)


def test_paid_checkout_cannot_switch(admin, world, gws):
    w = world
    t = start(w, auth_code=WX_OK, request_id="wx", checkout_id="cart")
    assert t["order"]
    w["clerk"].post("/api/pos/checkout", {"store_id": w["s1"]["id"],
        "lines": [{"sku_id": w["small"]["id"], "qty": 2}],
        "payments": [{"method": "cash", "amount": 2000}], "request_id": "cart"}, expect=409)
    assert cups(admin, w) == 98


def test_pending_refund_posts_cashflow_once(admin, world, gws):
    from app.models import Payment
    from app.services.pay.service import check_refund
    o = start(world, auth_code=WX_OK)["order"]
    gws["wechat"].refund = lambda *a: pay.RefundResult("processing")
    body = {"lines": [{"order_item_id": o["items"][0]["id"], "qty": 2}], "request_id": "slow"}
    url = f"/api/orders/{o['id']}/refund"
    for _ in range(2):
        r = world["clerk"].post(url, body)
        assert r["order"]["pay_status"] == "refunding" and r["order"]["refunded_amount"] == 0
        assert r["refund"]["settlement"] == "processing"
    world["clerk"].post(url, dict(body, method="cash"), expect=409)
    world["clerk"].post(url, dict(body, restock=False), expect=409)
    with dbmod.SessionLocal() as db:
        rid = db.query(PayRefundTxn).one().id
        assert db.query(Payment).filter_by(kind="refund").count() == 0
        gws["wechat"].query_refund = lambda *a: pay.RefundResult("success", "done")
        for _ in range(2):
            check_refund(db, rid)
            db.commit()
        assert db.query(Payment).filter_by(kind="refund").one().amount == 2000
    assert world["clerk"].get(f"/api/orders/{o['id']}")["pay_status"] == "refunded"
    assert cups(admin, world) == 100


def test_online_exchange_refunds_only_once_and_checks_manual_collection(world, gws):
    w = world
    o = start(w, auth_code=WX_OK)["order"]
    url = f"/api/orders/{o['id']}/exchange"
    body = {"returns": [{"order_item_id": o["items"][0]["id"], "qty": 1}],
            "items": [{"sku_id": w["ice"]["skus"][0]["id"], "qty": 1}], "request_id": "less", "method": "wechat"}
    for _ in range(2):
        r = w["clerk"].post(url, body)
        assert r["settlement"] == "success" and r["exchange"]["diff"] == -500
    with dbmod.SessionLocal() as db:
        assert db.query(PayRefundTxn).one().amount == 500
        assert db.query(PayTxn).one().refunded == 500
    more = {**body, "request_id": "more", "items": [{"sku_id": w["big"]["id"], "qty": 1}]}
    w["clerk"].post(url, more, expect=409)
    assert w["clerk"].post(url, {**more, "confirmed_diff": 800})["exchange"]["diff"] == 800


def test_interrupted_after_channel_success_reuses_reserved_number(admin, world, gws):
    from app.models import RefundIntent
    from app.db import now
    w = world
    o = start(w, auth_code=WX_OK)["order"]
    gw = gws["wechat"]
    original = gw.refund
    calls = []

    def interrupt(*args):
        calls.append(args[1])
        result = original(*args)
        if len(calls) == 1:
            raise RuntimeError("simulated exit")
        return result

    gw.refund = interrupt
    url = f"/api/orders/{o['id']}/refund"
    body = {"request_id": "interrupted", "method": "wechat",
            "lines": [{"order_item_id": o["items"][0]["id"], "qty": 1}]}
    with pytest.raises(RuntimeError, match="simulated exit"):
        w["clerk"].post(url, body)
    with dbmod.SessionLocal() as db:
        assert db.query(RefundIntent).one().out_no == calls[0]
    assert any(i["no"] == calls[0] for i in admin.get(f"/api/finance/daily?day={now().date()}")["issues"])
    w["clerk"].post(url, dict(body, method="cash"), expect=409)
    assert w["clerk"].post(url, body)["order"]["refunded_amount"] == 1000
    assert len(calls) == 2 and calls[0] == calls[1] and cups(admin, w) == 99
    with dbmod.SessionLocal() as db:
        assert db.query(RefundIntent).count() == 0


def test_closed_code_late_payment_refunded_without_second_sale(admin, world, gws):
    from app.services.pay.service import apply_result
    t = start(world, provider="wechat", request_id="attempt", checkout_id="cart")
    world["clerk"].post(f"/api/pay/pos/txns/{t['id']}/close")
    world["clerk"].post("/api/pos/checkout", {"store_id": world["s1"]["id"], "request_id": "cart",
        "lines": [{"sku_id": world["small"]["id"], "qty": 2}], "payments": [{"method": "cash", "amount": 2000}]})
    gws["wechat"].trades[t["out_no"]]["status"] = pay.PAID
    with dbmod.SessionLocal() as db:
        txn = db.get(PayTxn, t["id"])
        for _ in range(2):
            apply_result(db, txn, pay.TradeResult(pay.PAID, t["out_no"], amount=2000))
        db.commit()
        assert txn.order_id is None and txn.refunded == 2000 and db.query(PayRefundTxn).count() == 1
    assert cups(admin, world) == 98


def test_recover_does_not_create_second_trade(world, gws):
    w = world
    api = w["clerk"]
    data = {"checkout_id": "basket", "request_id": "lost", "store_id": w["s1"]["id"]}
    t = start(w, **data, auth_code=WX_OK)
    assert api.post("/api/pay/pos/recover", data)["order"]["id"] == t["order"]["id"]
    assert len(gws["wechat"].trades) == 1
    data.update(checkout_id="cart2", request_id="late")
    assert api.post("/api/pay/pos/recover", data)["status"] == "closed"
    api.post("/api/pay/pos/start", dict(data, auth_code=WX_OK,
        lines=[{"sku_id": w["small"]["id"], "qty": 2}]), expect=409)
    assert len(gws["wechat"].trades) == 1


def test_manual_recover_seals_missing_sale_and_returns_existing(admin, world):
    clerk = world["clerk"]
    sale = {"store_id": world["s1"]["id"], "lines": [{"sku_id": world["small"]["id"], "qty": 2}],
            "payments": [{"method": "cash", "amount": 2000}]}
    def recover(key):
        return clerk.post("/api/pay/pos/recover", {"store_id": sale["store_id"], "manual": True,
                          "request_id": key, "checkout_id": key})
    assert recover("expired")["status"] == "closed"
    clerk.post("/api/pos/checkout", dict(sale, request_id="expired"), expect=409)
    order = clerk.post("/api/pos/checkout", dict(sale, request_id="sale1"))
    assert recover("sale1")["order"]["id"] == order["id"]
    assert cups(admin, world) == 98


@pytest.mark.parametrize("exchange", [False, True])
def test_failed_refund_cash_resolution_once(admin, world, gws, exchange):
    from app.models import Payment
    from app.services.pay.service import check_refund
    from app.db import now
    clerk = world["clerk"]
    o = start(world, auth_code=WX_OK)["order"]
    gw = gws["wechat"]
    gw.refund = lambda *args: pay.RefundResult("processing")
    url = f"/api/orders/{o['id']}"
    lines = [{"order_item_id": o["items"][0]["id"], "qty": 1}]
    if exchange:
        clerk.post(url + "/exchange", {"returns": lines, "items": [{"sku_id": world["ice"]["skus"][0]["id"],
                    "qty": 1}], "method": "wechat", "request_id": "ex"})
    else:
        clerk.post(url + "/refund", {"lines": lines, "request_id": "rf"})
    before = cups(admin, world)
    rf = clerk.get(url)["refunds"][0]
    cash = url + f"/refunds/{rf['id']}/record-cash"
    body = {"amount": rf["amount"], "note": "已核实渠道关闭并当面补付"}
    assert rf["amount"] == (500 if exchange else 1000)
    admin.post(cash, body, expect=409)
    with dbmod.SessionLocal() as db:
        gw.query_refund = lambda *args: pay.RefundResult("failed")
        check_refund(db, db.query(PayRefundTxn).one().id)
        db.commit()
    assert clerk.get(url)["pay_status"] == "refund_failed"
    clerk.post(cash, body, expect=403)
    admin.post(cash, dict(body, amount=1), expect=409)
    sid = world["s1"]["id"]
    admin.post("/api/shifts/open", {"store_id": sid})
    for _ in range(2):
        assert admin.post(cash, body)["ok"]
    final = clerk.get(url)
    assert final["refunded_amount"] == rf["amount"]
    assert final["pay_status"] == ("paid" if exchange else "partial_refunded")
    assert final["refunds"][0]["settlement"] == "success"
    assert cups(admin, world) == before
    assert admin.get("/api/shifts/current", store_id=sid)["shift"]["net"] == -rf["amount"]
    assert not any(i["reason"] == "退款失败" for i in admin.get(f"/api/finance/daily?day={now().date()}")["issues"])
    with dbmod.SessionLocal() as db:
        p = db.query(Payment).filter_by(kind="refund").one()
        assert p.method == "cash" and bool(p.exchange_id) == exchange
        assert db.query(PayRefundTxn).one().status == "failed"


def test_resume_interrupted_refund_by_original_operator(admin, world, gws):
    clerk = world["clerk"]
    o = start(world, auth_code=WX_OK)["order"]
    url = f"/api/orders/{o['id']}"
    real = gws["wechat"].refund
    def interrupted(*args):
        real(*args)
        raise RuntimeError("lost response")
    gws["wechat"].refund = interrupted
    with pytest.raises(RuntimeError, match="lost response"):
        clerk.post(url + "/refund", {"request_id": "resume", "lines": [
            {"order_item_id": o["items"][0]["id"], "qty": 1}]})
    gws["wechat"].refund = real
    pending = clerk.get(url)["pending_refund"]
    assert pending["can_resume"] and pending["amount"] == 1000
    resume = url + "/resume-refund/" + pending["no"]
    admin.post(resume, expect=409)
    clerk.post(resume)
    clerk.post(resume, expect=409)
    assert not clerk.get(url).get("pending_refund")
    assert cups(admin, world) == 99
    assert len(next(iter(gws["wechat"].trades.values()))["refunds"]) == 1


def test_recent_recovers_same_operator_store_only(admin, world, gws):
    w = world
    start(w, auth_code=WX_OK, request_id="localpay", checkout_id="cart-key")
    start(w, auth_code=WX_HOLD, request_id="localwait", checkout_id="cart-wait")
    store = w["s1"]["id"]
    w["clerk"].post("/api/pos/checkout", {"store_id":store, "request_id":"cash-key",
         "lines":[{"sku_id":w["small"]["id"],"qty":1}], "payments":[{"method":"cash","amount":1000}]})
    url = "/api/pay/pos/recent"
    assert not admin.get(url, store_id=store)
    rows = w["clerk"].get(url, store_id=store)
    assert {r["request_id"] for r in rows} == {"localpay","cash-key","localwait"}
    for r in rows:
        assert set(r) == {"no","at","amount","status","request_id","checkout_id","manual"}
        if r["status"] != "待查":
            original = w["clerk"].post("/api/pay/pos/recover", dict(r, store_id=store))
            assert original["order"]["id"]
    assert cups(admin, w) == 97
