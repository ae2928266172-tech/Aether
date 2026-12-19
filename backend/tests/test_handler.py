"""订单经办人：完成后选，未选的计数提醒，可查可换、留痕。"""
from conftest import customer, login


def checkout(clerk, w, amount=1000):
    return clerk.post("/api/pos/checkout", {"store_id": w["s1"]["id"], "lines": [{"sku_id": w["small"]["id"], "qty": 1}],
                                            "payments": [{"method": "cash", "amount": amount}]})


def test_pos_order_needs_handler_and_badge_count(client, admin, world):
    w, clerk = world, world["clerk"]
    s1 = w["s1"]["id"]
    assert clerk.get("/api/orders/handler-todo", store_id=s1)["count"] == 0
    o1, o2 = checkout(clerk, w), checkout(clerk, w)
    assert o1["handler_pending"] and o1["handler_name"] == ""
    todo = clerk.get("/api/orders/handler-todo", store_id=s1)
    assert todo["count"] == 2 and [x["id"] for x in todo["items"]] == [o2["id"], o1["id"]]

    # 可选的人：全部在用账号，本店员工在前
    people = clerk.get("/api/orders/handlers", store_id=s1)
    assert people[0]["name"] == "店员甲" and people[0]["here"]
    assert "admin" in {p["name"] for p in people} or any(not p["here"] for p in people)

    me = people[0]["id"]
    out = clerk.post("/api/orders/handler", {"order_ids": [o1["id"], o2["id"]], "user_id": me})
    assert [x["handler_name"] for x in out] == ["店员甲", "店员甲"] and not out[0]["handler_pending"]
    assert clerk.get("/api/orders/handler-todo", store_id=s1)["count"] == 0
    detail = clerk.get(f"/api/orders/{o1['id']}")
    assert any(l["action"] == "经办人" and l["detail"] == "店员甲" for l in detail["logs"])

    # 后台按经办人查
    lst = admin.get("/api/orders", handler=str(me))
    assert {x["id"] for x in lst["items"]} == {o1["id"], o2["id"]}
    assert admin.get("/api/orders", keyword="店员甲")["total"] == 2


def test_change_handler_is_logged_and_audited(client, admin, world):
    w, clerk = world, world["clerk"]
    o = checkout(clerk, w)
    people = {p["name"]: p["id"] for p in clerk.get("/api/orders/handlers", store_id=w["s1"]["id"])}
    clerk.post("/api/orders/handler", {"order_ids": [o["id"]], "user_id": people["店员甲"]})
    # 选同一个人不重复记
    clerk.post("/api/orders/handler", {"order_ids": [o["id"]], "user_id": people["店员甲"]})
    other = next(n for n in people if n != "店员甲")
    clerk.post("/api/orders/handler", {"order_ids": [o["id"]], "user_id": people[other]})
    logs = [l for l in clerk.get(f"/api/orders/{o['id']}")["logs"] if l["action"] == "经办人"]
    assert [l["detail"] for l in logs] == ["店员甲", f"店员甲 → {other}"]
    audits = admin.get("/api/audit-logs", action="更换经办人")
    assert any(o["no"] in a["target"] for a in audits["rows"])


def test_online_order_needs_handler_after_delivery(client, admin, world):
    w, clerk = world, world["clerk"]
    c = customer(client)
    o = c.post("/api/customer/orders", {"area_code": w["a1"]["code"], "lines": [{"sku_id": w["small"]["id"], "qty": 1}],
                                        "location_note": "3床"})
    clerk.post(f"/api/orders/{o['id']}/accept")
    # 没完成前不能选、也不计数
    assert clerk.get("/api/orders/handler-todo", store_id=w["s1"]["id"])["count"] == 0
    me = clerk.get("/api/orders/handlers", store_id=w["s1"]["id"])[0]["id"]
    clerk.post("/api/orders/handler", {"order_ids": [o["id"]], "user_id": me}, expect=409)
    clerk.post(f"/api/orders/{o['id']}/collect", {"payments": [{"method": "cash", "amount": 1000}]})
    todo = clerk.get("/api/orders/handler-todo", store_id=w["s1"]["id"])
    assert [x["id"] for x in todo["items"]] == [o["id"]]
    assert clerk.get("/api/orders", store_id=w["s1"]["id"], handler="none")["counts"]["no_handler"] == 1


def test_old_orders_not_flagged_and_store_access(client, admin, world):
    from app import db as dbmod
    from app.models import Order
    w, clerk = world, world["clerk"]
    o = checkout(clerk, w)
    with dbmod.SessionLocal() as db:  # 模拟上线前的老订单
        db.get(Order, o["id"]).handler_required = False
        db.commit()
    assert clerk.get("/api/orders/handler-todo", store_id=w["s1"]["id"])["count"] == 0
    # 别的门店看不到、改不了
    clerk.get("/api/orders/handler-todo", store_id=w["s2"]["id"], expect=403)
    admin.post("/api/users", {"username": "clerk2", "display_name": "店员乙", "role_id": w["store_role"]["id"],
                              "store_ids": [w["s2"]["id"]], "password": "123456"})
    clerk2 = login(client, "clerk2", "123456")
    clerk2.post("/api/orders/handler", {"order_ids": [o["id"]], "user_id": 1}, expect=403)


def test_inactive_user_cannot_be_handler(client, admin, world):
    w, clerk = world, world["clerk"]
    o = checkout(clerk, w)
    u = admin.post("/api/users", {"username": "gone", "display_name": "已离职", "role_id": w["store_role"]["id"],
                                  "store_ids": [w["s1"]["id"]], "password": "123456"})
    admin.put(f"/api/users/{u['id']}", {**u, "active": False, "store_ids": [w["s1"]["id"]]})
    assert "已离职" not in {p["name"] for p in clerk.get("/api/orders/handlers", store_id=w["s1"]["id"])}
    clerk.post("/api/orders/handler", {"order_ids": [o["id"]], "user_id": u["id"]}, expect=409)


def test_counts_ignore_handler_filter(client, admin, world):
    w, clerk = world, world["clerk"]
    o1, o2 = checkout(clerk, w), checkout(clerk, w)
    me = clerk.get("/api/orders/handlers", store_id=w["s1"]["id"])[0]["id"]
    clerk.post("/api/orders/handler", {"order_ids": [o1["id"]], "user_id": me})
    r = admin.get("/api/orders", handler="none")
    assert [x["id"] for x in r["items"]] == [o2["id"]]
    assert r["counts"]["all"] == 2 and r["counts"]["no_handler"] == 1
    admin.get("/api/orders", handler="abc", expect=400)
