"""智能助手：只读查询按账号权限过滤、不外发顾客信息、次数和费用上限、提问记录。DeepSeek 用假的代替。"""
import json
from datetime import timedelta

import pytest

from app import db as dbmod
from app.db import now
from app.models import AssistantLog, Order, Store
from app.services import assistant as svc


class FakeModel:
    """按顺序调用给定的查询，最后把查询结果原样当作回答。记下每次发给模型的消息。"""

    def __init__(self, calls=(), usage=None):
        self.calls, self.seen, self.tool_results = list(calls), [], []
        self.usage = usage or {"prompt_tokens": 10000, "prompt_cache_hit_tokens": 0,
                               "prompt_cache_miss_tokens": 10000, "completion_tokens": 1000}

    def __call__(self, messages, tools):
        self.seen.append(json.loads(json.dumps(messages, ensure_ascii=False)))
        if messages[-1]["role"] == "tool":
            self.tool_results.append(messages[-1]["content"])
        if self.calls:
            name, args = self.calls.pop(0)
            return {"usage": self.usage, "choices": [{"message": {"content": "", "tool_calls": [
                {"id": f"c{len(self.seen)}", "type": "function",
                 "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}}]}}]}
        return {"usage": self.usage, "choices": [{"message": {"content": "回答：" + (self.tool_results[-1] if self.tool_results else "好的")}}]}


@pytest.fixture
def fake(monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "test-key")

    def make(*calls, **kw):
        m = FakeModel(calls, **kw)
        monkeypatch.setattr(svc, "call_model", m)
        return m
    return make


def sale(clerk, w, sku, qty, amount):
    return clerk.post("/api/pos/checkout", {"store_id": w["s1"]["id"], "lines": [{"sku_id": sku, "qty": qty}],
                                            "payments": [{"method": "cash", "amount": amount}]})


def test_not_configured(client, admin, monkeypatch):
    monkeypatch.delenv("DEEPSEEK_API_KEY", raising=False)
    st = admin.get("/api/assistant/status")
    assert st["configured"] is False and st["allowed"] is True
    r = admin.post("/api/assistant/ask", {"question": "今天卖了多少"}, expect=400)
    assert "没有配置" in r["detail"]


def test_admin_revenue_and_log(client, admin, world, fake):
    w, clerk = world, world["clerk"]
    clerk.post("/api/shifts/open", {"store_id": w["s1"]["id"], "opening_cash": 0})
    sale(clerk, w, w["small"]["id"], 2, 2000)
    m = fake(("revenue_summary", {"store": "一号店"}))
    r = admin.post("/api/assistant/ask", {"question": "今天一号店卖了多少？"})
    data = json.loads(r["answer"].removeprefix("回答："))
    assert data["合计"]["实收"] == 20.0 and data["合计"]["单数"] == 1 and data["门店"] == "一号店"
    assert r["sources"] and "营收" in r["sources"][0]
    # 系统提示里带当前日期
    assert now().strftime("%Y-%m-%d") in m.seen[0][0]["content"]
    logs = admin.get("/api/assistant/logs")
    assert logs["total"] == 1
    it = logs["items"][0]
    assert it["question"] == "今天一号店卖了多少？" and it["tools"] == ["revenue_summary"] and it["ok"]
    assert it["tokens_in"] == 20000 and it["cost"] > 0
    st = admin.get("/api/assistant/status")
    assert st["used_today"] == 1 and st["month_cost"] >= 0


def test_clerk_cannot_see_revenue_or_cost(client, admin, world, fake):
    clerk = world["clerk"]
    assert clerk.get("/api/assistant/status")["allowed"] is True  # 店员默认能用
    m = fake(("revenue_summary", {}), ("product_sales", {}))
    clerk.post("/api/assistant/ask", {"question": "本月营收多少"})
    assert all("没有营收报表权限" in t for t in m.tool_results)
    assert "营收和商品销量" not in m.seen[0][0]["content"]
    clerk.get("/api/assistant/logs", expect=403)


def test_stock_scope(client, admin, world, fake):
    w, clerk = world, world["clerk"]
    # 门店未允许查看库存：店员查不到
    m = fake(("stock_query", {"keyword": "纸杯"}))
    clerk.post("/api/assistant/ask", {"question": "纸杯还有多少"})
    assert "不能查看库存" in m.tool_results[0]
    # 允许本店查看后：只能看本店，看不到二号店和仓库
    with dbmod.SessionLocal() as db:
        db.get(Store, w["s1"]["id"]).staff_can_view_stock = True
        db.commit()
    m = fake(("stock_query", {"keyword": "纸杯"}), ("stock_query", {"keyword": "纸杯", "location": "二号店"}))
    clerk.post("/api/assistant/ask", {"question": "纸杯还有多少"})
    first = json.loads(m.tool_results[0])
    assert [r["地点"] for r in first["库存"]] == ["一号店"] and first["库存"][0]["库存"] == 100
    assert "找不到" in m.tool_results[1]
    # 后台看全部地点
    m = fake(("stock_query", {"keyword": "纸杯"}))
    admin.post("/api/assistant/ask", {"question": "纸杯还有多少"})
    places = {r["地点"]: r["库存"] for r in json.loads(m.tool_results[0])["库存"]}
    assert places["一号店"] == 100 and places["二号店"] == 50 and len(places) >= 3


def test_orders_hide_customer_info_and_other_store(client, admin, world, fake):
    w, clerk = world, world["clerk"]
    clerk.post("/api/shifts/open", {"store_id": w["s1"]["id"], "opening_cash": 0})
    o = sale(clerk, w, w["small"]["id"], 1, 1000)
    with dbmod.SessionLocal() as db:
        row = db.get(Order, o["id"])
        row.contact_phone, row.location_note, row.remark = "13912345678", "12 床", "张三"
        db.commit()
    m = fake(("find_orders", {"order_no": o["no"]}), ("find_orders", {"store": "二号店"}))
    clerk.post("/api/assistant/ask", {"question": "这单退过款吗"})
    text = m.tool_results[0]
    assert o["no"] in text and "13912345678" not in text and "12 床" not in text and "张三" not in text
    assert "找不到门店" in m.tool_results[1]


def test_expiry_and_low_stock(client, admin, world, fake):
    w = world
    admin.put(f"/api/stock-items/{w['pad']['id']}", {"name": "护理垫", "unit": "片", "cost": 300, "alert_qty": 1000})
    admin.post("/api/stock-docs", {"kind": "in", "to_location_id": w["wh"]["id"], "lines": [
        {"stock_item_id": w["cup"]["id"], "qty": 5, "batch_no": "B1",
         "expiry_date": (now().date() + timedelta(days=3)).isoformat()}]})
    m = fake(("expiring_batches", {"days": 10}), ("low_stock", {}))
    admin.post("/api/assistant/ask", {"question": "哪些快过期，哪些库存不够"})
    exp = json.loads(m.tool_results[0])
    assert exp["结果数"] == 1 and exp["批次"][0]["批号"] == "B1" and exp["批次"][0]["剩余天数"] == 3
    low = json.loads(m.tool_results[1])
    assert any(r["库存品"] == "护理垫" for r in low["低库存"])


def test_my_shift(client, admin, world, fake):
    w, clerk = world, world["clerk"]
    clerk.post("/api/shifts/open", {"store_id": w["s1"]["id"], "opening_cash": 10000})
    sale(clerk, w, w["small"]["id"], 1, 1000)
    m = fake(("my_shift", {}))
    clerk.post("/api/assistant/ask", {"question": "我这个班收了多少", "store_id": w["s1"]["id"]})
    d = json.loads(m.tool_results[0])
    assert d["当班"] and d["净收"] == 10.0 and d["钱箱应有现金"] == 110.0
    assert d["各支付方式"] == {"现金": {"收款": 10.0, "退款": 0.0}}


def test_daily_limit_and_budget(client, admin, world, fake):
    clerk = world["clerk"]
    admin.put("/api/settings/rules", {"assistant_daily_limit": 1})
    fake()
    clerk.post("/api/assistant/ask", {"question": "你好"})
    r = clerk.post("/api/assistant/ask", {"question": "你好"}, expect=400)
    assert "次数已用完" in r["detail"]
    # 月度费用到上限：全站停用
    admin.put("/api/settings/rules", {"assistant_daily_limit": 100, "assistant_monthly_budget": 50})
    with dbmod.SessionLocal() as db:
        db.add(AssistantLog(user_id=None, question="x", cost=50 * 10000))
        db.commit()
    r = admin.post("/api/assistant/ask", {"question": "你好"}, expect=400)
    assert "上限 50 元" in r["detail"]
    assert admin.get("/api/assistant/status")["over_budget"] is True
    # 总开关
    admin.put("/api/settings/rules", {"assistant_monthly_budget": 0, "assistant_enabled": False})
    r = admin.post("/api/assistant/ask", {"question": "你好"}, expect=400)
    assert "关闭" in r["detail"]
    admin.put("/api/settings/rules", {"assistant_daily_limit": "abc"}, expect=400)


def test_permission_can_be_removed(client, admin, world, fake):
    role = world["store_role"]
    perms = [p for p in role["permissions"] if p != "assistant"]
    admin.put(f"/api/roles/{role['id']}", {**role, "permissions": perms})
    fake()
    r = world["clerk"].post("/api/assistant/ask", {"question": "你好"}, expect=400)
    assert "没有开通" in r["detail"]


def test_old_logs_removed_and_long_question(client, admin, fake):
    with dbmod.SessionLocal() as db:
        db.add(AssistantLog(user_id=None, question="旧", at=now() - timedelta(days=91)))
        db.commit()
    fake()
    admin.post("/api/assistant/ask", {"question": "你好"})
    assert [i["question"] for i in admin.get("/api/assistant/logs")["items"]] == ["你好"]
    r = admin.post("/api/assistant/ask", {"question": "字" * 501}, expect=400)
    assert "最多 500 字" in r["detail"]


def test_model_error_is_logged_with_cost(client, admin, fake, monkeypatch):
    m = fake(("low_stock", {}))
    n = {"i": 0}

    def flaky(messages, tools):
        n["i"] += 1
        if n["i"] == 2:
            raise svc.AssistantError("连接 DeepSeek 失败，请稍后再试")
        return m(messages, tools)
    monkeypatch.setattr(svc, "call_model", flaky)
    r = admin.post("/api/assistant/ask", {"question": "库存不够的"}, expect=400)
    assert "连接 DeepSeek 失败" in r["detail"]
    it = admin.get("/api/assistant/logs")["items"][0]
    assert it["ok"] is False and it["cost"] > 0 and it["tools"] == ["low_stock"]


def test_cost_and_peak():
    from datetime import datetime
    u = {"prompt_cache_hit_tokens": 0, "prompt_cache_miss_tokens": 1_000_000, "completion_tokens": 1_000_000}
    assert svc.cost_of(u, datetime(2026, 12, 16, 10)) == 100000   # 周三上午高峰：2+8=10 元
    assert svc.cost_of(u, datetime(2026, 12, 16, 20)) == 50000    # 晚上半价
    assert svc.cost_of(u, datetime(2026, 12, 19, 10)) == 50000    # 周六半价


# ---------------- 写操作：只生成待确认单，管理员确认后才执行 ----------------

def audit_actions(admin):
    return [r["action"] for r in admin.get("/api/audit-logs", size=200)["rows"]]


def test_stock_in_needs_confirm_and_is_logged(client, admin, world, fake):
    from conftest import stock_of
    w = world
    m = fake(("propose_stock_doc", {"kind": "in", "lines": [
        {"stock_item": "纸杯", "qty": 20, "unit_cost": 0.6, "batch_no": "B9", "expiry_date": "2027-06-30"}]}))
    r = admin.post("/api/assistant/ask", {"question": "纸杯入库 20 个，进价 0.6，批号 B9，有效期到 2027-06-30"})
    assert "已生成待确认单" in m.tool_results[0]
    [act] = r["actions"]
    assert act["status"] == "pending" and "入库" in act["title"] and "纸杯  20 个" in act["detail"][0]
    # 没确认之前库存不变
    assert stock_of(admin, w["wh"]["id"], w["cup"]["id"]) == 850
    done = admin.post(f"/api/assistant/actions/{act['id']}/confirm")
    assert done["status"] == "done" and done["result"].startswith("已生成入库单")
    assert stock_of(admin, w["wh"]["id"], w["cup"]["id"]) == 870
    # 再点一次不会重复入库
    admin.post(f"/api/assistant/actions/{act['id']}/confirm", expect=400)
    assert stock_of(admin, w["wh"]["id"], w["cup"]["id"]) == 870
    acts = audit_actions(admin)
    assert "库存单据" in acts and "智能助手操作" in acts
    # 记录页能看到这张单和结果
    it = admin.get("/api/assistant/logs")["items"][0]
    assert it["actions"][0]["status"] == "done" and it["tools"] == ["propose_stock_doc"]


def test_create_product_with_new_stock_item(client, admin, world, fake):
    fake(("propose_create_product", {"name": "棉签", "unit": "包", "category": "饮品",
                                     "skus": [{"name": "50支", "price": 3.5, "cost": 1.2}]}))
    r = admin.post("/api/assistant/ask", {"question": "新增商品棉签，一包 3.5 元"})
    [act] = r["actions"]
    assert any("新建库存品：棉签" in d for d in act["detail"])
    assert not admin.get("/api/products", keyword="棉签")
    admin.post(f"/api/assistant/actions/{act['id']}/confirm")
    [p] = admin.get("/api/products", keyword="棉签")
    assert p["skus"][0]["price"] == 350 and p["skus"][0]["stock_item_name"] == "棉签"
    items = {i["name"]: i for i in admin.get("/api/stock-items")}
    assert items["棉签"]["cost"] == 120
    acts = audit_actions(admin)
    assert "商品新增" in acts and "库存品新增" in acts and "智能助手操作" in acts


def test_set_price_and_stale_check(client, admin, world, fake):
    w = world
    fake(("propose_set_price", {"product": "杯装水", "sku": "小份", "price": 12}))
    [act] = admin.post("/api/assistant/ask", {"question": "杯装水小份改成 12 元"})["actions"]
    assert act["detail"] == ["10.00 元 → 12.00 元"]
    admin.post(f"/api/assistant/actions/{act['id']}/confirm")
    sku = next(s for s in admin.get(f"/api/products/{w['water']['id']}")["skus"] if s["name"] == "小份")
    assert sku["price"] == 1200
    assert "改价" in audit_actions(admin)
    # 生成后价格又被别人改了：执行失败，不覆盖
    fake(("propose_set_price", {"product": "杯装水", "sku": "大份", "price": 20}))
    [act] = admin.post("/api/assistant/ask", {"question": "大份改 20"})["actions"]
    from app.models import Sku
    with dbmod.SessionLocal() as db:
        db.get(Sku, w["big"]["id"]).price = 1900
        db.commit()
    res = admin.post(f"/api/assistant/actions/{act['id']}/confirm")
    assert res["status"] == "failed" and "19.00" in res["result"]


def test_bad_proposal_goes_back_to_model(client, admin, world, fake):
    m = fake(("propose_stock_doc", {"kind": "out", "from_location": "一号店", "reason": "报损",
                                    "lines": [{"stock_item": "不存在的东西", "qty": 1}]}))
    r = admin.post("/api/assistant/ask", {"question": "报损"})
    assert r["actions"] == [] and "找不到库存品" in m.tool_results[0]


def test_write_only_for_admin_and_owner(client, admin, world, fake, monkeypatch):
    clerk = world["clerk"]
    seen = {}

    def spy(messages, tools):
        seen["tools"] = [t["function"]["name"] for t in tools]
        return {"usage": {}, "choices": [{"message": {"content": "好"}}]}
    monkeypatch.setattr(svc, "call_model", spy)
    clerk.post("/api/assistant/ask", {"question": "入库"})
    assert not any(n.startswith("propose_") for n in seen["tools"])
    admin.post("/api/assistant/ask", {"question": "入库"})
    assert "propose_stock_doc" in seen["tools"] and "propose_create_product" in seen["tools"]
    # 店员即使伪造工具调用也生成不了
    m = fake(("propose_set_price", {"product": "杯装水", "sku": "小份", "price": 1}))
    r = clerk.post("/api/assistant/ask", {"question": "改价"})
    assert r["actions"] == [] and "不能通过智能助手" in m.tool_results[0]
    # 别人的待确认单不能确认；过期的不能确认；取消后不能确认
    fake(("propose_set_price", {"product": "杯装水", "sku": "小份", "price": 11}))
    [act] = admin.post("/api/assistant/ask", {"question": "改价"})["actions"]
    url = f"/api/assistant/actions/{act['id']}"
    clerk.get(url, expect=404)
    assert admin.get(url)["status"] == "pending"
    clerk.post(url + "/confirm", expect=404)
    from app.models import AssistantAction
    with dbmod.SessionLocal() as db:
        db.get(AssistantAction, act["id"]).created_at = now() - timedelta(minutes=31)
        db.commit()
    assert "已过期" in admin.post(f"/api/assistant/actions/{act['id']}/confirm", expect=400)["detail"]
    fake(("propose_set_price", {"product": "杯装水", "sku": "小份", "price": 11}))
    [act] = admin.post("/api/assistant/ask", {"question": "改价"})["actions"]
    assert admin.post(f"/api/assistant/actions/{act['id']}/cancel")["status"] == "cancelled"
    admin.post(f"/api/assistant/actions/{act['id']}/confirm", expect=400)


def test_adjust_shows_book_qty(client, admin, world, fake):
    from conftest import stock_of
    w = world
    fake(("propose_stock_doc", {"kind": "adjust", "to_location": "一号店", "lines": [{"stock_item": "纸杯", "qty": 95}]}))
    [act] = admin.post("/api/assistant/ask", {"question": "一号店纸杯盘点实数 95"})["actions"]
    assert act["detail"] == ["纸杯：账面 100 → 实盘 95 个（-5）"]
    admin.post(f"/api/assistant/actions/{act['id']}/confirm")
    assert stock_of(admin, w["s1"]["location_id"], w["cup"]["id"]) == 95


def test_adjust_stale_and_legacy_proposal(admin, world, fake):
    from conftest import stock_of
    from app.models import AssistantAction
    loc, sid = world["s1"]["location_id"], world["cup"]["id"]
    def propose():
        fake(("propose_stock_doc", {"kind": "adjust", "to_location": "一号店",
                                    "lines": [{"stock_item": "纸杯", "qty": 95}]}))
        return admin.post("/api/assistant/ask", {"question": "盘点"})["actions"][0]["id"]

    aid = propose()
    admin.post("/api/stock-docs", {"kind": "out", "from_location_id": loc, "reason": "领用",
                                   "lines": [{"stock_item_id": sid, "qty": 2}]})
    assert admin.post(f"/api/assistant/actions/{aid}/confirm")["status"] == "failed"
    aid = propose()
    with dbmod.SessionLocal() as db:
        a = db.get(AssistantAction, aid)
        a.payload = dict(a.payload, lines=[{"stock_item_id": sid, "qty": 95}])
        db.commit()
    assert admin.post(f"/api/assistant/actions/{aid}/confirm")["status"] == "failed"
    assert stock_of(admin, loc, sid) == 98


def test_assistant_rollback_product_and_stock(admin, world, fake, monkeypatch):
    from app.routers import catalog
    fake(("propose_create_product", {"name": "回滚测试", "skus": [{"price": 2}]}))
    [a] = admin.post("/api/assistant/ask", {"question": "新增商品"})["actions"]
    def fail(*args):
        raise RuntimeError("test rollback")
    monkeypatch.setattr(catalog, "_apply_product", fail)
    assert admin.post(f"/api/assistant/actions/{a['id']}/confirm")["status"] == "failed"
    assert all(i["name"] != "回滚测试" for i in admin.get("/api/stock-items"))


def test_fulfilled_request_and_no_transaction_during_model(admin, world, fake, monkeypatch):
    from app.models import User
    w = world
    lines = [{"stock_item_id": w["cup"]["id"], "qty": 2}]
    req = w["clerk"].post(f"/api/stores/{w['s1']['id']}/requisitions", {"lines": lines, "request_id": "req"})
    admin.post(f"/api/requisitions/{req['id']}/fulfill", {"lines": lines,
               "from_location_id": w["wh"]["id"], "request_id": "sent"})
    for status in ("done", "fulfilled"):
        model = fake(("requisitions", {"status": status}))
        with dbmod.SessionLocal() as db:
            user = db.query(User).order_by(User.id).first()
            def check(messages, tools):
                assert not db.in_transaction()
                return model(messages, tools)
            monkeypatch.setattr(svc, "call_model", check)
            svc.ask(db, user, "已调拨", None, [])
            assert "已调拨" in model.tool_results[0]


def test_assistant_price_and_quantity_precision(admin, world, fake):
    for price in ("0.001", "NaN", "21474836.48"):
        fake(("propose_set_price", {"product": "杯装水", "sku": "小份", "price": price}))
        assert not admin.post("/api/assistant/ask", {"question": "改价"})["actions"]
    for qty in (0, "Infinity", "0.0001"):
        fake(("propose_create_product", {"name": "错扣减", "skus": [{"price": 1, "deduct_qty": qty}]}))
        assert not admin.post("/api/assistant/ask", {"question": "新增"})["actions"]


def test_price_lock_targets_sku_only(admin, world, fake, monkeypatch):
    from sqlalchemy.dialects import postgresql
    from sqlalchemy.orm import Session
    fake(("propose_set_price", {"product": "杯装水", "sku": "小份", "price": 11}))
    [a] = admin.post("/api/assistant/ask", {"question": "改价"})["actions"]
    sql = []
    scalar = Session.scalar
    def capture(self, statement, *args, **kwargs):
        if getattr(statement, "is_select", False):
            sql.append(str(statement.compile(dialect=postgresql.dialect())))
        return scalar(self, statement, *args, **kwargs)
    monkeypatch.setattr(Session, "scalar", capture)
    assert admin.post(f"/api/assistant/actions/{a['id']}/confirm")["status"] == "done"
    assert any("FOR UPDATE OF skus" in stmt for stmt in sql)


def test_assistant_limits_at_proposal_and_confirmation(admin, world, fake, monkeypatch):
    def ask(tool, args):
        fake(("propose_"+tool, args))
        return admin.post("/api/assistant/ask", {"question":"操作测试"})["actions"]

    assert not ask("stock_doc", {"kind":"in", "lines":[{"stock_item":"纸杯","qty":501}]})
    assert not ask("stock_doc", {"kind":"in", "lines":[{"stock_item":"纸杯","qty":20,"unit_cost":600}]})
    def price(v):
        return ask("set_price", {"product":"杯装水","sku":"小份","price":v})
    assert not price(15)
    [act] = price(12)
    assert admin.post(f"/api/assistant/actions/{act['id']}/confirm")["status"] == "done"
    assert not price(14)
    [act] = price(13)
    monkeypatch.setenv("ASSISTANT_MAX_DAILY_ACTIONS","1")
    failed = admin.post(f"/api/assistant/actions/{act['id']}/confirm")
    assert failed["status"] == "failed" and "上限" in failed["result"]


def test_product_info_for_everyone_cost_hidden(client, admin, world, fake):
    clerk = world["clerk"]
    m = fake(("product_info", {"keyword": "杯装水"}), ("product_info", {"keyword": "690002"}),
             ("product_info", {"keyword": "护理垫"}), ("list_categories", {}))
    clerk.post("/api/assistant/ask", {"question": "杯装水多少钱"})
    d = json.loads(m.tool_results[0])
    [p] = d["商品"]
    assert {s["规格"]: s["售价"] for s in p["规格"]} == {"小份": 10.0, "大份": 18.0}
    assert "成本" not in m.tool_results[0] and "供应商" not in m.tool_results[0]
    assert json.loads(m.tool_results[1])["商品"][0]["商品"] == "杯装水"          # 按条码
    assert json.loads(m.tool_results[2])["商品"][0]["商品"] == "一次性护理垫"     # 按库存品名称
    cats = {c["分类"]: c["商品数"] for c in json.loads(m.tool_results[3])["分类"]}
    assert cats["饮品"] == 2
    # 后台能看到成本和供应商
    m = fake(("product_info", {"keyword": "杯装水"}))
    admin.post("/api/assistant/ask", {"question": "杯装水多少钱"})
    assert "成本" in m.tool_results[0] and "南京供应商" in m.tool_results[0]
    # 系统提示里有业务规则和门店
    assert "退款期限收款后 14 天" in m.seen[0][0]["content"] and "一号店" in m.seen[0][0]["content"]
    assert any("多少钱" in s for s in clerk.get("/api/assistant/status")["suggestions"])
