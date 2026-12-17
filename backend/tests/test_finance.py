import io
import zipfile
import hashlib
import httpx
import pytest

from app.db import now
from app.services.pay import bills, PayError
from test_pay_pos import start, WX_OK, gws


def test_daily_import_flags_difference_and_duplicate(admin, world, gws):
    t = start(world, auth_code=WX_OK)
    day = now().date()
    url = f"/api/finance/bills/wechat/{day}/import"
    report = f"/api/finance/daily?day={day}"
    world["clerk"].get(report, expect=403)
    assert admin.get(report)["rows"][0]["status"] == "未取得账单"
    for values, expected in [([20], "一致"), ([19], "金额不符"), ([10, 10], "渠道重复")]:
        csv = "交易时间,商户订单号,交易状态,订单金额\n" + "".join(
            f"{day} 08:30:00,{t['out_no']},SUCCESS,{amount}.00\n" for amount in values)
        admin.req("POST", url, files={"file": ("a.csv", csv.encode())})
        assert admin.get(report)["rows"][0]["status"] == expected
    admin.req("POST", url, 400, files={"file": ("bad.csv", b"broken")})
    assert admin.get(report)["rows"][0]["status"] == "渠道重复"
    issue = admin.get(report)["issues"][0]
    note_url = f"/api/finance/daily/{day}/notes/{issue['key']}"
    world["clerk"].put(note_url, {"note": "复核"}, expect=403)
    admin.put(note_url, {"note": "已查到重复行"})
    assert "已查到重复行" in admin.get(report)["issues"][0]["note"]
    assert admin.get(report + "&export=true").content.startswith(b"PK")


def test_alipay_zip_refund():
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr("明细.csv", "商户订单号,业务类型,完成时间,商户退款订单号,订单金额（元）\nT,退款,2026-12-01 15:00:00,R,-2.50".encode("gbk"))
    assert bills.parse(buf.getvalue(), "alipay", "2026-12-01") == [{"no": "R", "kind": "refund", "amount": 250}]


def test_bill_download_checks_digest():
    class GW:
        provider = "wechat"
        client = httpx.Client(base_url="https://api.mch.weixin.qq.com", transport=httpx.MockTransport(
            lambda req: httpx.Response(200, content=b"bill")))
        digest = hashlib.sha1(b"bill").hexdigest()

        def _auth(self, *args):
            return "test"

        def _v3(self, *args):
            return 200, {"hash_type": "SHA1", "hash_value": self.digest,
                         "download_url": "https://api.mch.weixin.qq.com/v3/billdownload/file"}

    gw = GW()
    assert bills.download(gw, "2026-12-01") == b"bill"
    gw.digest = "invalid"
    with pytest.raises(PayError):
        bills.download(gw, "2026-12-01")


def test_month_uses_net_sales_and_stock_factor(admin, world):
    w = world
    month = now().strftime("%Y-%m")
    url = "/api/finance/month/" + month
    w["clerk"].get(url, expect=403)
    o = w["clerk"].post("/api/pos/checkout", {"store_id": w["s1"]["id"],
        "lines": [{"sku_id": w["big"]["id"], "qty": 3}], "payments": [{"method": "cash", "amount": 5400}]})
    w["clerk"].post(f"/api/orders/{o['id']}/refund", {"lines": [{"order_item_id": o["items"][0]["id"], "qty": 1}]})
    result = admin.get(url)
    assert result["missing"] == 1 and result["rows"][0]["due"] is None
    admin.put(url + "/prices/" + str(w["cup"]["id"]), {"supplier_id": w["cup"]["supplier_id"], "price": 55})
    result = admin.get(url)
    r = result["rows"][0]
    assert (r["sold"], r["returned"], r["net"], r["qty"], result["priced_total"]) == (3, 1, 2, 4, 220)
    stock = next(s for s in result["stock"] if s["sid"] == w["cup"]["id"])
    assert stock["closing"] == 996 and stock["delta"] == 0 and stock["transfer"] == 0
    assert admin.get(url, export=True).content.startswith(b"PK")


def test_scheduled_download_and_retry(admin, monkeypatch, gws):
    from datetime import datetime
    from app import startup_check
    from app.routers import finance
    calls = []
    monkeypatch.setenv("BILL_AUTO_SYNC", "1")
    monkeypatch.setattr(startup_check, "is_production", lambda: True)
    monkeypatch.setattr(finance, "now", lambda: datetime(2026, 12, 5, 10, 15))
    monkeypatch.setattr(finance.pay, "mode", lambda p: "live")

    def download(gw, day):
        calls.append((gw.provider, str(day)))
        if gw.provider == "alipay" and len(calls) <= 6:
            raise PayError("未生成")
        if gw.provider == "alipay":
            return f"完成时间,商户订单号,业务类型,订单金额\n{day},A,交易,5.00".encode()
        return f"交易时间,商户订单号,交易状态,订单金额\n{day},W,SUCCESS,2.00".encode()

    monkeypatch.setattr(bills, "download", download)
    url = "/api/finance/daily?day=2026-12-04"
    finance.scheduled_sync()
    assert len(calls) == 6 and admin.get(url)["last_auto"]["missing"] == ["alipay"]
    finance.scheduled_sync()
    finance.scheduled_sync()
    assert len(calls) == 9 and admin.get(url)["last_auto"]["issues"] == 2
    assert admin.get(url)["last_auto"]["missing"] == []


def test_alipay_download(monkeypatch):
    class Ali:
        provider = "alipay"

        def _call(self, method, params):
            assert method == "alipay.data.dataservice.bill.downloadurl.query"
            assert params == {"bill_type": "trade", "bill_date": "2026-12-04"}
            return {"code": "10000", "bill_download_url": "https://download.alipay.com/test"}

    monkeypatch.setattr(bills, "read_bytes", lambda client, url: b"csv")
    assert bills.download(Ali(), "2026-12-04") == b"csv"


def test_consignment_and_owned_are_separate(admin, world):
    w = world
    url = "/api/finance/month/" + now().strftime("%Y-%m")
    w["clerk"].post("/api/pos/checkout", {"store_id": w["s1"]["id"],
        "lines": [{"sku_id": w["small"]["id"], "qty": 1}], "payments": [{"method": "cash", "amount": 1000}]})
    path = url + "/prices/" + str(w["cup"]["id"])
    admin.put(path, {"supplier_id": w["sup"]["id"], "price": 0, "mode": "owned"})
    report = admin.get(url, supplier_id=w["sup"]["id"])
    assert report["rows"][0]["qty"] == 1 and report["rows"][0]["mode"] == "自购"
    assert report["suppliers"][0]["owned"] == 1 and report["missing"] == report["priced_total"] == 0
    assert report["docs"][0]["no"]
    admin.put(path, {"supplier_id": w["sup"]["id"], "price": 25})
    assert admin.get(url)["suppliers"][0]["due"] == 25


def test_month_after_supplier_change_preserves_both_views(admin, world):
    from openpyxl import load_workbook
    w = world
    old = w["sup"]["id"]
    new = admin.post("/api/suppliers", {"name": "新供应商"})["id"]
    def sell(qty):
        w["clerk"].post("/api/pos/checkout", {"store_id": w["s1"]["id"],
            "lines": [{"sku_id": w["big"]["id"], "qty": qty}],
            "payments": [{"method": "cash", "amount": 1800 * qty}]})
    sell(2)
    sid = w["cup"]["id"]
    admin.put(f"/api/stock-items/{sid}", {**w["cup"], "supplier_id": new})
    url = "/api/finance/month/" + now().strftime("%Y-%m")
    for supplier in (old, new):
        data = admin.get(url, supplier_id=supplier)
        s = next(r for r in data["stock"] if r["sid"] == sid)
        assert s["net_sold"] == (4 if supplier == old else 0)
        assert s["mixed"] and s["delta"] == 0 and s["company_sold"] == 4
        assert s["closing"] == 996
    sell(1)
    for supplier, price in [(old, 25), (new, 40)]:
        admin.put(f"{url}/prices/{sid}", {"supplier_id": supplier, "price": price})
    for query, qty, due in [({"supplier_id": old}, 4, 100), ({"supplier_id": new}, 2, 80), ({}, 6, 180)]:
        data = admin.get(url, **query)
        stock = next(r for r in data["stock"] if r["sid"] == sid)
        assert (stock["net_sold"], stock["company_sold"], stock["delta"]) == (qty, 6, 0)
        assert data["priced_total"] == due and stock["closing"] == 994
    buf = admin.get(url, supplier_id=old, export=True).content
    sheet = list(load_workbook(io.BytesIO(buf)).active.values)
    idx = next(i for i, r in enumerate(sheet) if r[0] == "库存核对")
    assert sheet[idx+1][11:14] == (4, 6, 0)


def test_wechat_refund_never_uses_order_amount(admin):
    day = now().date()
    url = f"/api/finance/bills/wechat/{day}/import"
    header = "交易时间,商户订单号,交易状态,订单金额,商户退款单号,申请退款金额,退款金额,退款状态\n"
    def upload(value, status):
        line = f"{day} 12:00:00,T1,REFUND,20.00,R1,{value},SUCCESS"
        admin.req("POST", url, status, files={"file": ("bill.csv", (header+line).encode())})
    upload("3.00,2.90", 200)
    upload(",", 400)
    assert admin.get("/api/finance/daily", day=day)["rows"][0]["channel"] == 300
    upload(",2.90", 200)
    assert admin.get("/api/finance/daily", day=day)["rows"][0]["channel"] == 290


def test_month_lock_freezes_filtered_and_export(admin, world, monkeypatch):
    from app.routers import settlement
    from datetime import datetime
    w = world
    url = "/api/finance/month/" + now().strftime("%Y-%m")
    rate = url + "/prices/" + str(w["cup"]["id"])
    sup = w["cup"]["supplier_id"]
    w["clerk"].post("/api/pos/checkout", {"store_id": w["s1"]["id"],
        "lines": [{"sku_id": w["big"]["id"], "qty": 1}], "payments": [{"method":"cash", "amount":1800}]})
    w["clerk"].post(url+"/close", {}, expect=403)
    admin.post(url+"/close", {}, expect=409)
    monkeypatch.setattr(settlement, "now", lambda: datetime(2099, 1, 1))
    admin.post(url+"/close", {}, expect=409)
    admin.put(rate, {"supplier_id":sup, "price":55})
    assert admin.post(url+"/close", {}) == admin.post(url+"/close", {})
    admin.put(rate, {"supplier_id":sup, "price":1}, expect=409)
    monkeypatch.setattr(settlement, "calculate", lambda *a: pytest.fail("锁账后重算"))
    assert admin.get(url)["locked"]
    assert admin.get(url, supplier_id=sup)["priced_total"] == 110
    assert admin.get(url, supplier_id=sup+1000)["priced_total"] == 0
    assert admin.get(url, export=True).content.startswith(b"PK")


def test_exception_center(admin, world):
    w, day = world, now().date().isoformat()
    url = "/api/finance/exceptions"
    w["clerk"].get(url, day=day, expect=403)
    for _ in range(2):
        w["clerk"].post("/api/pos/checkout", {"store_id": w["s1"]["id"],
            "lines": [{"sku_id": w["big"]["id"], "qty": 1}], "payments": [{"method":"cash", "amount":1800}]})
    admin.post("/api/stock-docs", {"kind":"adjust", "to_location_id":w["s1"]["location_id"],
               "lines":[{"stock_item_id": w["cup"]["id"], "qty": 93}]})
    issues = admin.get(url, day=day)
    assert any("库存差异" in i["reason"] for i in issues)
    row, = [i for i in issues if "疑似重复" in i["reason"]]
    admin.put(f"/api/finance/daily/{day}/notes/{row['key']}", {"note":"两笔销售已核对"})
    assert any("已核对" in i["note"] for i in admin.get(url, day=day))


def test_mixed_supplier_batches_transfer_and_refund(admin, world):
    w = world
    sid, first = w["cup"]["id"], w["sup"]["id"]
    other = admin.post("/api/suppliers", {"name":"批次供货方"})["id"]
    store = w["s1"]["location_id"]
    for supplier, mode, qty in [(first,"owned",1),(other,"consignment",2),(other,"owned",1)]:
        admin.post("/api/stock-docs", {"kind":"in", "to_location_id":w["wh"]["id"],
            "supplier_id":supplier, "supply_mode":mode,
            "lines":[{"stock_item_id":sid, "qty":qty, "batch_no":"A"}]})
    admin.post("/api/stock-docs", {"kind":"transfer", "from_location_id":w["wh"]["id"],
        "to_location_id":store, "lines":[{"stock_item_id":sid, "qty":4}]})
    def batches():
        return admin.get("/api/stock-batches", location_id=store, stock_item_id=sid)
    assert len(batches()) == 3
    o = w["clerk"].post("/api/pos/checkout", {"store_id":w["s1"]["id"],
        "lines":[{"sku_id":w["big"]["id"], "qty":2}], "payments":[{"method":"cash","amount":3600}]})
    url = "/api/finance/month/"+now().strftime("%Y-%m")
    admin.put(url+"/prices/"+str(sid), {"supplier_id":other, "price":75})
    result = admin.get(url)
    assert result["missing"] == 0 and result["priced_total"] == 150
    assert sorted(r["qty"] for r in result["rows"]) == [1,1,2]
    assert admin.get(url, supplier_id=first)["priced_total"] == 0
    for total in [75,0]:
        w["clerk"].post(f"/api/orders/{o['id']}/refund", {"lines":[{"order_item_id":o["items"][0]["id"],"qty":1}]})
        assert admin.get(url, supplier_id=other)["priced_total"] == total
    assert sorted(b["qty"] for b in batches()) == [1,1,2]


def test_locked_month_and_partial_refund_next_month(admin, world):
    from datetime import timedelta
    from app.db import SessionLocal
    from app.models import Order, Refund
    from sqlalchemy import select

    w = world
    sid, sup = w["cup"]["id"], w["sup"]["id"]
    other = admin.post("/api/suppliers", {"name":"跨月代销"})["id"]
    for supplier in (sup, other):
        admin.post("/api/stock-docs", {"kind":"in", "to_location_id":w["s1"]["location_id"],
            "supplier_id":supplier, "supply_mode":"consignment",
            "lines":[{"stock_item_id":sid, "qty":2, "batch_no":"SAME"}]})
    o = w["clerk"].post("/api/pos/checkout", {"store_id":w["s1"]["id"],
        "lines":[{"sku_id":w["big"]["id"], "qty":2}], "payments":[{"method":"cash","amount":3600}]})

    def partial(operator):
        operator.post(f"/api/orders/{o['id']}/refund",
            {"lines":[{"order_item_id":o["items"][0]["id"], "qty":1}]})

    partial(w["clerk"])
    prior = now().replace(day=1) - timedelta(days=1)
    with SessionLocal() as db:
        db.get(Order, o["id"]).paid_at = prior
        db.scalar(select(Refund).where(Refund.order_id == o["id"])).created_at = prior
        db.commit()
    old, current = ["/api/finance/month/"+t.strftime("%Y-%m") for t in (prior, now())]
    for supplier, price in [(sup, 35),(other, 65)]:
        admin.put(f"{old}/prices/{sid}", {"supplier_id":supplier, "price":price})
    admin.post(old+"/close", {})
    frozen = admin.get(old)
    assert frozen["priced_total"] == 70 and frozen["locked"]
    # 超过门店退款时限的老订单，需后台管理员办理。
    partial(admin)
    admin.put(f"{current}/prices/{sid}", {"supplier_id":sup, "price":35})
    assert admin.get(old) == frozen
    assert admin.get(current, supplier_id=sup)["priced_total"] == -70
    assert admin.get(current, supplier_id=other)["rows"] == []
