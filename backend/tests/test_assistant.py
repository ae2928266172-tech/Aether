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
