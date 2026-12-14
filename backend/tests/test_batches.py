"""批次与有效期：入库录批号、生产日期、有效期至；先到期先出；调拨批次跟着走；临期提醒。"""
from datetime import timedelta

from app.db import now

from conftest import stock_of


def d(n):
    return (now().date() + timedelta(days=n)).isoformat()


def batch_qty(admin, location_id, item_id):
    return {(b["batch_no"], b["expiry_date"]): b["qty"]
            for b in admin.get("/api/stock-batches", location_id=location_id, stock_item_id=item_id)}


def setup_batches(admin, world):
    wh, pad = world["wh"], world["pad"]
    # 护理垫入库两批：A 批 20 天后到期 30 片，B 批 200 天后到期 50 片（同一张单分两行）
    doc = admin.post("/api/stock-docs", {"kind": "in", "to_location_id": wh["id"], "lines": [
        {"stock_item_id": pad["id"], "qty": 50, "batch_no": "B", "production_date": d(-10), "expiry_date": d(200)},
        {"stock_item_id": pad["id"], "qty": 30, "batch_no": "A", "production_date": d(-300), "expiry_date": d(20)}]})
    return doc


def test_in_doc_batches_and_fifo_transfer(admin, world):
    wh, s1, pad = world["wh"], world["s1"], world["pad"]
    doc = setup_batches(admin, world)
    assert sorted((ln["batch_no"], ln["qty"]) for ln in doc["lines"]) == [("A", 30), ("B", 50)]
    assert batch_qty(admin, wh["id"], pad["id"]) == {("A", d(20)): 30, ("B", d(200)): 50}
    # 调拨 40 片到一号店：先出 A 批 30，再出 B 批 10，批次跟着到门店
    t = admin.post("/api/stock-docs", {"kind": "transfer", "from_location_id": wh["id"],
                                       "to_location_id": s1["location_id"],
                                       "lines": [{"stock_item_id": pad["id"], "qty": 40}]})
    assert batch_qty(admin, wh["id"], pad["id"]) == {("B", d(200)): 40}
    assert batch_qty(admin, s1["location_id"], pad["id"]) == {("A", d(20)): 30, ("B", d(200)): 10}
    # 门店库存列表带出最早有效期
    row = next(r for r in admin.get("/api/stock", location_id=s1["location_id"]) if r["stock_item_id"] == pad["id"])
    assert row["earliest_expiry"] == d(20)
    # 作废调拨：批次也原样回到仓库
    admin.post(f"/api/stock-docs/{t['id']}/void", {"reason": "调错"})
    assert batch_qty(admin, wh["id"], pad["id"]) == {("A", d(20)): 30, ("B", d(200)): 50}
    assert batch_qty(admin, s1["location_id"], pad["id"]) == {}
    # 作废入库单：两个批次都清掉
    admin.post(f"/api/stock-docs/{doc['id']}/void", {"reason": "录错"})
    assert batch_qty(admin, wh["id"], pad["id"]) == {}


def test_sale_and_refund_use_batches(admin, world):
    wh, s1, pad, clerk = world["wh"], world["s1"], world["pad"], world["clerk"]
    setup_batches(admin, world)
    admin.post("/api/stock-docs", {"kind": "transfer", "from_location_id": wh["id"],
                                   "to_location_id": s1["location_id"],
                                   "lines": [{"stock_item_id": pad["id"], "qty": 40}]})
    # 一号店原来就有 100 片无批次的护理垫；卖 2 包（每包扣 10 片）= 20 片，先扣最早到期的 A 批
    sku = world["padp"]["skus"][0]
    o = clerk.post("/api/pos/checkout", {"store_id": s1["id"], "lines": [{"sku_id": sku["id"], "qty": 2}],
                                         "payments": [{"method": "cash", "amount": 6000}]})
    assert batch_qty(admin, s1["location_id"], pad["id"]) == {("A", d(20)): 10, ("B", d(200)): 10}
    # 退 1 包回库存：回到 A 批
    item = o["items"][0]
    clerk.post(f"/api/orders/{o['id']}/refund", {"lines": [{"order_item_id": item["id"], "qty": 1}],
                                                 "method": "cash", "restock": True})
    assert batch_qty(admin, s1["location_id"], pad["id"]) == {("A", d(20)): 20, ("B", d(200)): 10}
    assert stock_of(admin, s1["location_id"], pad["id"]) == 130


def test_adjust_down_caps_batches(admin, world):
    wh, pad = world["wh"], world["pad"]
    setup_batches(admin, world)
    # 仓库护理垫：原有 400 无批次 + 80 有批次 = 480；盘成 60，批次合计不能超过 60，先清最早到期的
    admin.post("/api/stock-docs", {"kind": "adjust", "to_location_id": wh["id"],
                                   "lines": [{"stock_item_id": pad["id"], "qty": 60}]})
    assert sum(batch_qty(admin, wh["id"], pad["id"]).values()) <= 60


def test_expiry_alerts(admin, world):
    wh, pad = world["wh"], world["pad"]
    setup_batches(admin, world)
    admin.post("/api/stock-docs", {"kind": "in", "to_location_id": wh["id"], "lines": [
        {"stock_item_id": pad["id"], "qty": 5, "batch_no": "OLD", "expiry_date": d(-1)}]})
    # 默认 30 天：A 批（20 天）和已过期的 OLD 批提醒，B 批（200 天）不提醒
    alerts = admin.get("/api/expiry-alerts")
    assert [(a["batch_no"], a["expired"]) for a in alerts] == [("OLD", True), ("A", False)]
    assert alerts[1]["days_left"] == 20
    # 改成 10 天：只剩已过期的
    admin.put("/api/settings/rules", {"expiry_alert_days": 10})
    assert [a["batch_no"] for a in admin.get("/api/expiry-alerts")] == ["OLD"]
    assert [a["batch_no"] for a in admin.get("/api/expiry-alerts", days=365)] == ["OLD", "A", "B"]
    admin.put("/api/settings/rules", {"expiry_alert_days": "abc"}, expect=400)
    # 有效期早于生产日期不允许
    admin.post("/api/stock-docs", {"kind": "in", "to_location_id": wh["id"], "lines": [
        {"stock_item_id": pad["id"], "qty": 1, "production_date": d(0), "expiry_date": d(-5)}]}, expect=400)
    world["clerk"].get("/api/expiry-alerts", expect=403)


def test_sale_skips_expired_batches(admin, world):
    """医疗器械：已过期批次不能正常销售，只能报损出库；不允许负库存时，过期的不算可卖库存。"""
    s1, pad, clerk = world["s1"], world["pad"], world["clerk"]
    loc = s1["location_id"]
    admin.post("/api/stock-docs", {"kind": "in", "to_location_id": loc, "lines": [
        {"stock_item_id": pad["id"], "qty": 20, "batch_no": "OLD", "expiry_date": d(-1)},
        {"stock_item_id": pad["id"], "qty": 20, "batch_no": "NEW", "expiry_date": d(100)}]})
    sku = world["padp"]["skus"][0]  # 每包扣 10 片
    clerk.post("/api/pos/checkout", {"store_id": s1["id"], "lines": [{"sku_id": sku["id"], "qty": 2}],
                                     "payments": [{"method": "cash", "amount": 6000}]})
    assert batch_qty(admin, loc, pad["id"]) == {("OLD", d(-1)): 20}  # 扣的是没过期的 NEW 批
    # 不允许负库存：一号店 120 片里 20 片已过期，最多只能卖 100 片
    admin.put("/api/settings/rules", {"pos_allow_negative": False})
    r = clerk.req("POST", "/api/pos/checkout", expect=409, json={
        "store_id": s1["id"], "lines": [{"sku_id": sku["id"], "qty": 11}], "payments": [{"method": "cash", "amount": 33000}]})
    assert "已过期 20" in r["detail"]
    # 过期的走报损出库：先出最早到期的 OLD 批
    admin.post("/api/stock-docs", {"kind": "out", "from_location_id": loc, "reason": "报损",
                                   "lines": [{"stock_item_id": pad["id"], "qty": 20}]})
    assert batch_qty(admin, loc, pad["id"]) == {}
    assert stock_of(admin, loc, pad["id"]) == 100


def test_negative_sales_preserve_expired_batch_and_report_deficit(admin, world):
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    admin.put("/api/settings/rules", {"pos_allow_negative": True})
    admin.post("/api/stock-docs", {"kind": "in", "to_location_id": loc, "lines": [
        {"stock_item_id": sid, "qty": 20, "batch_no": "OLD", "expiry_date": d(-1)}]})
    sale = world["clerk"].post("/api/pos/checkout", {
        "store_id": world["s1"]["id"], "lines": [{"sku_id": world["padp"]["skus"][0]["id"], "qty": 11}],
        "payments": [{"method": "cash", "amount": 33000}]})
    assert batch_qty(admin, loc, sid) == {("OLD", d(-1)): 20}
    row = next(r for r in admin.get("/api/stock", location_id=loc) if r["stock_item_id"] == sid)
    assert (row["qty"], row["expired_qty"], row["available_qty"]) == (10, 20, -10)
    # 过期仍算库存：预警按账面 10 判断，过期 20 单独列出
    admin.put(f"/api/stock-items/{sid}", {**world["pad"], "alert_qty": 5})
    assert not any(r["stock_item_id"] == sid for r in admin.get("/api/stock-alerts", location_id=loc))
    entry = next(r for r in admin.get("/api/stock-ledger", location_id=loc) if r["stock_item_id"] == sid)
    assert (entry["current"], entry["expired_qty"], entry["low"]) == (10, 20, False)
    admin.put(f"/api/stock-items/{sid}", {**world["pad"], "alert_qty": 15})
    alert = next(r for r in admin.get("/api/stock-alerts", location_id=loc) if r["stock_item_id"] == sid)
    assert alert["qty"] == 10 and alert["short"] == 5
    world["clerk"].post(f"/api/orders/{sale['id']}/refund", {
        "lines": [{"order_item_id": sale["items"][0]["id"], "qty": 11}]})
    assert stock_of(admin, loc, sid) == 120
    assert batch_qty(admin, loc, sid) == {("OLD", d(-1)): 20}


def test_order_line_multi_batch_snapshot(admin, world):
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    admin.post("/api/stock-docs", {"kind":"in", "to_location_id":loc, "lines":[
        {"stock_item_id":sid, "qty":4, "batch_no":"X", "expiry_date":d(1)},
        {"stock_item_id":sid, "qty":8, "batch_no":"Y", "expiry_date":d(2)}]})
    o = world["clerk"].post("/api/pos/checkout", {"store_id":world["s1"]["id"],
        "lines":[{"sku_id":world["padp"]["skus"][0]["id"],"qty":1}],
        "payments":[{"method":"cash","amount":3000}]})
    assert [(b["batch_no"], b["qty"]) for b in o["items"][0]["medical_info"]["batches"]] == [("X","4"),("Y","6")]
    assert admin.get("/api/batch-trace",batch_no="X")["moves"][-1]["no"] == o["no"]
    assert admin.get("/api/reports/product-sales/detail")["rows"][0]["batch_no"] == "X×4、Y×6"


def _snapshot(batch):
    return {"expected_qty": batch["qty"], "expected_expiry_date": batch["expiry_date"],
            "expected_production_date": batch["production_date"]}


def _loss(batch, key="loss-1"):
    return {**_snapshot(batch), "request_id": key}


def test_expired_batch_write_off_and_redate(admin, world):
    """过期批次两个按钮：从库存扣除（报损单只扣这一批，可作废冲回），或换新日期（数量不变）。"""
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    admin.post("/api/stock-docs", {"kind": "in", "to_location_id": loc, "lines": [
        {"stock_item_id": sid, "qty": 20, "batch_no": "OLD", "expiry_date": d(-1)},
        {"stock_item_id": sid, "qty": 5, "batch_no": "OLD2", "expiry_date": d(-3)},
        {"stock_item_id": sid, "qty": 30, "batch_no": "NEW", "expiry_date": d(100)}]})
    start = stock_of(admin, loc, sid)
    batches = {b["batch_no"]: b for b in admin.get("/api/stock-batches", location_id=loc, stock_item_id=sid)}
    admin.post(f"/api/stock-batches/{batches['NEW']['id']}/write-off", _loss(batches["NEW"]), expect=400)  # 没过期的不能扣
    doc = admin.post(f"/api/stock-batches/{batches['OLD']['id']}/write-off", _loss(batches["OLD"]))
    assert doc["kind"] == "out" and doc["reason"] == "报损" and doc["lines"][0]["qty"] == 20
    assert stock_of(admin, loc, sid) == start - 20
    assert batch_qty(admin, loc, sid) == {("OLD2", d(-3)): 5, ("NEW", d(100)): 30}  # 只扣 OLD，不按先到期扣 OLD2
    admin.post(f"/api/stock-batches/{batches['OLD']['id']}/write-off", _loss(batches["OLD"], "other"), expect=404)  # 已扣完
    admin.post(f"/api/stock-docs/{doc['id']}/void", {"reason": "测试冲回"})
    assert stock_of(admin, loc, sid) == start
    assert batch_qty(admin, loc, sid)[("OLD", d(-1))] == 20
    # 换新日期：新有效期不能早于今天；数量和库存不变
    bid = batches["OLD2"]["id"]
    admin.post(f"/api/stock-batches/{bid}/redate", {**_snapshot(batches["OLD2"]), "expiry_date": d(-1)}, expect=400)
    admin.post(f"/api/stock-batches/{bid}/redate", {**_snapshot(batches["OLD2"]), "production_date": d(10), "expiry_date": d(5)}, expect=400)
    out = admin.post(f"/api/stock-batches/{bid}/redate", {**_snapshot(batches["OLD2"]), "production_date": d(0), "expiry_date": d(365)})
    assert (out["qty"], out["expiry_date"], out["expired"]) == (5, d(365), False)
    assert stock_of(admin, loc, sid) == start
    assert batch_qty(admin, loc, sid) == {("OLD", d(-1)): 20, ("OLD2", d(365)): 5, ("NEW", d(100)): 30}
    admin.post(f"/api/stock-batches/{bid}/redate", {**_snapshot(batches["OLD2"]), "expiry_date": d(400)}, expect=400)  # 已不是过期批次


def _receive(admin, loc, sid, batch_no, qty, days):
    return admin.post("/api/stock-docs", {"kind": "in", "to_location_id": loc, "lines": [
        {"stock_item_id": sid, "qty": qty, "batch_no": batch_no, "expiry_date": d(days)}]})


def _batch(admin, loc, sid, code):
    return next(b for b in admin.get("/api/stock-batches", location_id=loc, stock_item_id=sid)
                if b["batch_no"] == code)


def test_writeoff_after_oversell_only_changes_selected_batch(admin, world):
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    admin.put("/api/settings/rules", {"pos_allow_negative": True})
    _receive(admin, loc, sid, "A", 10, -2)
    _receive(admin, loc, sid, "B", 10, -1)
    world["clerk"].post("/api/pos/checkout", {"store_id": world["s1"]["id"],
        "lines": [{"sku_id": world["padp"]["skus"][0]["id"], "qty": 11}],
        "payments": [{"method": "cash", "amount": 33000}]})
    a = _batch(admin, loc, sid, "A")
    doc = admin.post(f"/api/stock-batches/{a['id']}/write-off", _loss(a))
    assert stock_of(admin, loc, sid) == 0
    assert batch_qty(admin, loc, sid) == {("B", d(-1)): 10}
    admin.post(f"/api/stock-docs/{doc['id']}/void", {"reason": "复核冲回"})
    assert stock_of(admin, loc, sid) == 10
    assert batch_qty(admin, loc, sid) == {("A", d(-2)): 10, ("B", d(-1)): 10}


def test_writeoff_rejects_stale_and_replays_exactly_once(admin, world):
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    _receive(admin, loc, sid, "A", 5, -1)
    a = _batch(admin, loc, sid, "A")
    url = f"/api/stock-batches/{a['id']}"
    _receive(admin, loc, sid, "A", 3, -1)
    admin.post(url + "/write-off", _loss(a), expect=409)
    admin.post(url + "/redate", {**_snapshot(a), "expiry_date": d(90)}, expect=409)
    assert stock_of(admin, loc, sid) == 108
    current = _batch(admin, loc, sid, "A")
    admin.post(url + "/write-off", dict(_loss(current), expected_expiry_date=d(-2)), expect=409)
    # 旧版页面不带快照：提示刷新，不是英文的字段校验信息
    stale = admin.post(url + "/write-off", expect=409)
    assert "页面版本已过期" in stale["detail"]
    assert "页面版本已过期" in admin.post(url + "/write-off", {"request_id": "old-page"}, expect=409)["detail"]
    assert "页面版本已过期" in admin.post(url + "/write-off", _snapshot(current), expect=409)["detail"]
    assert "页面版本已过期" in admin.post(url + "/redate", {"expiry_date": d(90)}, expect=409)["detail"]
    doc = admin.post(url + "/write-off", _loss(current))
    assert doc["lines"][0]["qty"] == 8 and doc["lines"][0]["batch_no"] == "A"
    assert admin.post(url + "/write-off", _loss(current))["id"] == doc["id"]
    admin.post(url + "/write-off", _loss(a), expect=409)
    _receive(admin, loc, sid, "A", 8, -1)
    assert admin.post(url + "/write-off", _loss(current))["id"] == doc["id"]
    assert stock_of(admin, loc, sid) == 108


def test_redate_merge_void_follows_original_batch(admin, world):
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    doc = _receive(admin, loc, sid, "A", 5, -1)
    old = _batch(admin, loc, sid, "A")
    _receive(admin, loc, sid, "A", 7, 60)
    _receive(admin, loc, sid, "B", 10, 20)
    admin.post(f"/api/stock-batches/{old['id']}/redate", {**_snapshot(old), "expiry_date": d(60)})
    assert batch_qty(admin, loc, sid) == {("A", d(60)): 12, ("B", d(20)): 10}
    admin.post(f"/api/stock-docs/{doc['id']}/void", {"reason": "撤销旧单"})
    assert batch_qty(admin, loc, sid) == {("A", d(60)): 7, ("B", d(20)): 10}

def test_void_cannot_take_an_unrelated_batch(admin, world):
    loc, sid = world["s1"]["location_id"], world["pad"]["id"]
    old = _receive(admin, loc, sid, "A", 5, -1)
    _receive(admin, loc, sid, "B", 10, 20)
    a = _batch(admin, loc, sid, "A")
    loss = admin.post(f"/api/stock-batches/{a['id']}/write-off", _loss(a))
    url = f"/api/stock-docs/{old['id']}/void"
    admin.post(url, {"reason": "错误次序"}, expect=409)
    assert stock_of(admin, loc, sid) == 110 and batch_qty(admin, loc, sid) == {("B", d(20)): 10}
    admin.post(f"/api/stock-docs/{loss['id']}/void", {"reason": "撤销报损"})
    admin.post(url, {"reason": "撤销原单"})
    assert stock_of(admin, loc, sid) == 110 and batch_qty(admin, loc, sid) == {("B", d(20)): 10}
