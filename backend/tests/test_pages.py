"""浏览器只访问测试应用，所有请求经 TestClient 转发。"""
import os
from urllib.parse import urlsplit

import pytest


@pytest.mark.skipif(not os.getenv("RUN_POS_UI"), reason="需安装 Playwright 与 Chromium")
def test_pages(client, admin, world):
    from playwright.sync_api import sync_playwright

    errors = []
    lost = set()
    from datetime import timedelta
    from app.db import now
    gone = (now().date() - timedelta(days=2)).isoformat()
    for loc in (world["wh"]["id"], world["s1"]["location_id"]):  # 过期批次，验证“从库存扣除”按钮
        admin.post("/api/stock-docs", {"kind": "in", "to_location_id": loc, "lines": [
            {"stock_item_id": world["pad"]["id"], "qty": 3, "batch_no": "EXP-UI", "expiry_date": gone}]})

    def send(route):
        req = route.request
        url = urlsplit(req.url)
        if url.hostname != "testserver":
            return route.abort()
        headers = {k: v for k, v in req.headers.items() if k in ("authorization", "content-type")}
        res = client.request(req.method, url.path + "?" + url.query, headers=headers, content=req.post_data_buffer)
        if url.path in lost and res.status_code == 200:
            lost.remove(url.path)
            return route.abort()
        if res.status_code >= 400 and url.path.startswith("/api/"):
            errors.append((url.path, res.status_code))
        route.fulfill(status=res.status_code, content_type=res.headers.get("content-type"), body=res.content)

    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=os.getenv("POS_UI_CHANNEL"))
        page = browser.new_page(viewport={"width": 1440, "height": 960})
        page.route("**/*", send)
        page.on("pageerror", lambda exc: errors.append(str(exc)[:120]))
        page.set_default_timeout(5000)

        def visit(path, user):
            if page.url == "about:blank":
                page.goto("http://testserver/web/admin/index.html")
            page.evaluate("t => localStorage.setItem('shouyin_token_staff',t)", user.token)
            page.goto("http://testserver/web/" + path, wait_until="networkidle")
            assert not errors

        visit("admin/", admin)
        for menu, label in [("异常中心", "待核查"), ("收款对账", "下载商户账单"), ("供应商月结", "已定价结算额")]:
            page.get_by_text(menu, exact=True).first.click()
            page.get_by_text(label, exact=True).first.wait_for()
        page.get_by_text("批次 / 有效期", exact=True).first.click()
        page.get_by_placeholder("输入完整批号").fill("DEMO")
        page.get_by_role("button", name="追溯批号").click()
        page.get_by_text("批号追溯 · DEMO").wait_for()
        page.keyboard.press("Escape")
        page.get_by_role("button", name="换新日期").first.wait_for()
        page.get_by_role("button", name="从库存扣除").first.click()
        page.locator(".el-message-box").get_by_role("button", name="确定").click()
        page.get_by_text("已扣除，报损单", exact=False).wait_for()
        # 入库 / 出库：先列单据，点“新建入库”进开单页；扫码（商品条码）把绑定的库存品加进来
        page.get_by_text("入库 / 出库", exact=True).first.click()
        page.get_by_role("button", name="新建入库").click()
        page.get_by_text("新建入库单").wait_for()
        box = page.get_by_placeholder("扫码，或输入名称、编码添加")
        box.fill("690001")
        box.press("Enter")
        page.locator(".io-lines .el-table__row", has_text="纸杯").wait_for()
        box.click()
        box.fill("护理")
        page.locator(".el-autocomplete-suggestion li", has_text="护理垫").click()
        page.locator(".io-lines .el-table__row", has_text="护理垫").locator(".qty-in input").fill("5")
        page.locator(".io-lines .el-table__row", has_text="纸杯").get_by_role("button", name="删除").click()
        page.get_by_role("button", name="提交").click()
        page.locator(".el-message-box").get_by_text("共 1 项", exact=False).wait_for()
        page.locator(".el-message-box").get_by_role("button", name="确定").click()
        page.get_by_text("已提交", exact=True).wait_for()
        page.get_by_role("button", name="新建出库").wait_for()
        page.locator(".io-recent .el-table__row", has_text="入库").first.wait_for()
        if os.getenv("SHOT_DIR"):
            page.screenshot(path=os.getenv("SHOT_DIR") + "/1-list.png")
            page.get_by_role("button", name="新建入库").click()
            box.fill("690001"); box.press("Enter")
            box.click(); box.fill("护理"); page.locator(".el-autocomplete-suggestion li", has_text="护理垫").click()
            page.screenshot(path=os.getenv("SHOT_DIR") + "/2-in.png")
            page.get_by_role("button", name="取消").click()
            page.locator(".el-message-box").get_by_role("button", name="返回").click()
            page.get_by_role("button", name="新建出库").click()
            box.fill("690001"); box.press("Enter")
            page.locator(".qty-in input").first.fill("3")
            page.screenshot(path=os.getenv("SHOT_DIR") + "/3-out.png")
            page.get_by_role("button", name="取消").click()
            page.locator(".el-message-box").get_by_role("button", name="返回").click()
            page.get_by_text("单据与台账", exact=True).first.click()
            page.locator(".ledger-table .el-table__row").first.wait_for()
            page.screenshot(path=os.getenv("SHOT_DIR") + "/4-ledger.png")
        # 要货看板：拖到“进行中”记开始备货，拖到“已完成”弹出调拨单；顶栏搜索单号直达
        rq = world["clerk"].post(f"/api/stores/{world['s1']['id']}/requisitions",
                                 {"lines": [{"stock_item_id": world["cup"]["id"], "qty": 2}]})
        page.evaluate("localStorage.setItem('admin.reqMode', 'board')")
        page.locator(".aside").get_by_text("要货与调拨", exact=True).click()
        page.locator(".who .gs-box").wait_for()
        page.locator(".topbar .crumb").get_by_text("要货与调拨").wait_for()

        def drag_to(rid, col):
            box = page.locator(f'.kb-card[data-id="{rid}"]:not(.kb-leave-active)').bounding_box()
            tgt = page.locator(f".kb-{col} .kb-list").bounding_box()
            page.mouse.move(box["x"] + 40, box["y"] + 15)
            page.mouse.down()
            page.mouse.move(box["x"] + 50, box["y"] + 25, steps=2)
            page.mouse.move(tgt["x"] + 60, tgt["y"] + 20, steps=8)
            page.locator(f".kb-{col}.over").wait_for()  # 确认已经拖进目标列再松手
            page.mouse.up()
        page.locator(f'.kb-todo .kb-card[data-id="{rq["id"]}"]:not(.kb-leave-active)').wait_for()
        page.wait_for_timeout(300)
        with page.expect_response("**/start"):
            drag_to(rq["id"], "doing")
        page.locator(f'.kb-doing .kb-card[data-id="{rq["id"]}"]:not(.kb-leave-active)').wait_for()
        page.wait_for_load_state("networkidle")  # 等看板按服务器结果刷新完再拖第二次
        page.wait_for_timeout(300)
        mine = [r for r in admin.get("/api/requisitions", status="pending")["items"] if r["id"] == rq["id"]]
        assert mine[0]["stage"] == "doing" and mine[0]["started_by_name"]
        drag_to(rq["id"], "done")
        page.get_by_text("处理要货单：", exact=False).wait_for()
        page.keyboard.press("Escape")
        page.get_by_text("时间轴", exact=True).click()
        page.locator(f'.tl-row[data-id="{rq["id"]}"] .tl-node[aria-label="开始备货"]').hover()
        page.locator(".tl-pop").get_by_text("经手人").wait_for()
        page.locator(".aside").get_by_text("库存总览", exact=True).click()
        page.locator(".gs-box input").fill(rq["no"])
        page.locator(".gs-i").first.wait_for()
        page.keyboard.press("Enter")
        page.wait_for_url("**/web/admin/#requests")
        page.locator(f'.tl-row[data-id="{rq["id"]}"]').wait_for()
        page.set_viewport_size({"width": 390, "height": 844})
        visit("m/", admin)
        page.locator(".m-tab", has_text="全部功能").click()
        page.get_by_text("扫码盘点", exact=True).first.click()
        scan = page.get_by_placeholder("扫条码或输入货号")
        scan.fill("690001")
        scan.press("Enter")
        page.get_by_text("累计至实盘").wait_for()
        # 手机功能页：商品档案 → 编辑商品改价保存；线上商品里下线；返回键一页页退回
        pid = world["padp"]["id"]
        visit("m/", admin)
        page.locator(".m-tab", has_text="全部功能").click()
        page.get_by_text("商品档案", exact=True).first.click()
        page.locator(".mp-prow:visible", has_text="一次性护理垫").click()
        page.locator(".mp-row.tall:visible", has_text="10片装").click()
        page.locator(".m-sheet .mp-row", has_text="售价").locator("input").fill("32")
        page.get_by_text("确定", exact=True).click()
        with page.expect_response(f"**/api/products/{pid}") as saved:
            page.locator(".mp-foot:visible .mp-b1").click()
        assert saved.value.ok
        page.locator(".mp-head:visible", has_text="商品档案").wait_for()
        assert admin.get(f"/api/products/{pid}")["skus"][0]["price"] == 3200
        page.go_back()
        page.get_by_text("线上商品", exact=True).first.click()
        page.locator(".mp-prow:visible", has_text="一次性护理垫").click()
        with page.expect_response(f"**/api/products/{pid}"):
            page.locator(".mp-foot:visible .mp-b1", has_text="下线").click()
        page.get_by_text("未上线 1", exact=True).wait_for()
        assert admin.get(f"/api/products/{pid}")["online_visible"] is False
        page.go_back()
        page.get_by_text("库存品", exact=True).first.click()
        page.locator(".mp-row.tall:visible", has_text="护理垫").click()
        page.locator(".m-sheet .mp-row", has_text="预警量").locator("input").fill("5")
        page.locator(".m-sheet").get_by_text("保存", exact=True).click()
        page.locator(".mp-row.tall:visible", has_text="预警 5 片").wait_for()
        page.go_back()
        page.locator(".m-tab", has_text="全部功能").wait_for()
        # 库存功能页：入库出库 → 开入库单提交；要货调拨按单发货
        page.get_by_text("入库出库", exact=True).first.click()
        page.locator(".mp-foot:visible .mp-b1", has_text="入库").click()
        page.locator(".mp-row:visible", has_text="入库到").click()
        page.locator(".mp-opt", has_text=world["wh"]["name"]).click()
        page.get_by_text("＋ 选择库存品", exact=True).click()
        page.locator(".mp-opt", has_text="护理垫").first.click()
        page.get_by_text("完成", exact=True).click()
        page.locator(".mp-step input").fill("7")
        page.once("dialog", lambda d: d.accept())
        with page.expect_response("**/api/stock-docs") as made:
            page.locator(".mp-foot:visible .mp-b1", has_text="提交入库").click()
        assert made.value.ok and made.value.json()["lines"][0]["qty"] == 7
        page.locator(".mp-row:visible", has_text=made.value.json()["no"]).wait_for()
        page.go_back()
        rq2 = world["clerk"].post(f"/api/stores/{world['s1']['id']}/requisitions",
                                  {"lines": [{"stock_item_id": world["pad"]["id"], "qty": 2}]})
        page.get_by_text("要货调拨", exact=True).first.click()
        page.locator(".mp-row:visible", has_text=rq2["no"]).click()
        page.once("dialog", lambda d: d.accept())
        with page.expect_response(f"**/api/requisitions/{rq2['id']}/fulfill") as sent:
            page.locator(".m-sheet").get_by_text("调拨发货", exact=True).click()
        assert sent.value.ok and sent.value.json()["status"] == "done"
        page.go_back()
        # 手机 / 电脑自动切换：窄屏打开后台进手机版；“更多”里打开后台页面用手机排版，菜单在抽屉里
        visit("admin/", admin)
        assert page.url.endswith("/web/m/")
        page.locator(".m-tab", has_text="全部功能").click()
        assert page.locator(".m-pc").count() == 0  # 全部功能都有手机页面，不再跳电脑版
        page.get_by_text("异常中心", exact=True).first.click()
        page.locator(".mp-chips button", has_text="待核查").wait_for()
        page.go_back()
        page.get_by_text("业务规则", exact=True).first.click()
        alert_days = page.locator(".mp-row", has_text="临期提醒").locator("input")
        alert_days.fill("45")
        with page.expect_response(lambda r: r.url.endswith("/api/settings/rules") and r.request.method == "PUT") as saved:
            page.locator(".mp-foot").get_by_text("保存", exact=True).click()
        assert saved.value.ok and admin.get("/api/settings/rules")["expiry_alert_days"] == 45
        page.go_back()
        page.get_by_text("门店与区域", exact=True).first.click()
        page.locator(".mp-page .mp-row", has_text=world["s1"]["name"]).first.click()
        page.locator(".m-sheet").get_by_text("编辑门店", exact=True).wait_for()
        page.locator(".m-sheet").get_by_text("取消", exact=True).click()
        page.go_back()
        # 电脑版后台在窄屏下仍是抽屉菜单
        visit("admin/?ui=pc#stores", admin)
        page.get_by_text("新增门店", exact=True).first.wait_for()
        assert not page.locator(".aside").is_visible() or page.locator(".aside").bounding_box()["x"] < 0
        page.locator(".nav-btn").click()
        page.locator(".aside").get_by_text("供应商", exact=True).click()
        page.wait_for_url("**/web/admin/#suppliers")
        page.get_by_role("button", name="新增供应商").wait_for()
        page.set_viewport_size({"width": 1440, "height": 960})
        visit("m/", admin)
        assert page.url.endswith("/web/admin/")
        visit("m/?ui=m", admin)  # 主动切到手机版后记住选择
        assert page.url.endswith("/web/m/")
        visit("m/", admin)
        assert page.url.endswith("/web/m/")
        visit("admin/?ui=pc", admin)
        assert page.url.endswith("/web/admin/")
        visit("store/", world["clerk"])
        page.get_by_text("冰水", exact=True).first.click()
        page.locator(".paybtn").click()
        with page.expect_response("**/api/pos/checkout") as result:
            page.locator(".pay-ok").click()
        assert result.value.ok
        # 后端已入账，但浏览器没收到回包。刷新后自动查原单，不能再发起支付。
        from app import db as dbmod
        from app.models import Order, PayTxn
        from app.services import pay
        from app.services.pay.mock import MockGateway
        from test_pay_pos import WX_OK
        pay.set_gateway("wechat", MockGateway("wechat"))
        try:
            for path in ("/api/pos/checkout", "/api/pay/pos/start"):
                page.reload(wait_until="networkidle")
                page.get_by_text("冰水", exact=True).first.click()
                page.locator(".paybtn").click()
                lost.add(path)
                if path.endswith("checkout"):
                    page.locator(".pay-ok").click()
                else:
                    page.keyboard.press("F2")
                    code = page.get_by_placeholder("用扫码枪扫顾客手机上的付款码")
                    code.fill(WX_OK)
                    code.press("Enter")
                page.get_by_text("查询原交易", exact=True).first.wait_for()
                assert not lost
                with page.expect_response("**/api/pay/pos/recover") as recovered:
                    page.reload(wait_until="networkidle")
                assert recovered.value.json()["status"] == "paid"
                page.get_by_text("已找回原单", exact=False).first.wait_for()
                assert not page.locator(".paybox").is_visible()
            with dbmod.SessionLocal() as db:
                assert db.query(Order).count() == 3
                assert db.query(PayTxn).count() == 1
            # 同一个已找回的订单在渠道异步退款失败后，由管理员登记已补付的现金。
            from app.models import PayRefundTxn
            from app.services.pay.service import check_refund
            order = recovered.value.json()["order"]
            gw = pay.gateway("wechat")
            gw.refund = lambda *args: pay.RefundResult("processing")
            gw.query_refund = lambda *args: pay.RefundResult("failed")
            url = f"/api/orders/{order['id']}"
            world["clerk"].post(url + "/refund", {"request_id": "ui-failed",
                "lines": [{"order_item_id": order["items"][0]["id"], "qty": 1}]})
            with dbmod.SessionLocal() as db:
                check_refund(db, db.query(PayRefundTxn).one().id)
                db.commit()
            for operator in (world["clerk"], admin):
                visit("store/", operator)
                page.locator(".tab").filter(has_text="订单").first.click()
                page.locator(".ocard").filter(has_text=order["no"]).click()
                page.get_by_text("原路退款失败 ·", exact=False).first.wait_for()
                # 三栏：左列表、中商品、右操作；状态筛选按钮全部显示，不横向截断
                assert page.locator(".oside").get_by_text("原路退款失败 ·", exact=False).count()
                assert page.evaluate("[...document.querySelectorAll('.olist-pane .chip')].every(c => { const r = c.getBoundingClientRect(), p = c.parentElement.getBoundingClientRect(); return r.right <= p.right + 1 && c.scrollWidth <= c.clientWidth + 1; })")
                assert page.evaluate("(() => { const t = document.querySelector('.od-items'); return t.scrollWidth <= t.clientWidth + 1; })()")
                page.locator(".od-meta").get_by_text("实收", exact=True).wait_for()
                page.locator(".od-pays").get_by_text("收退款记录", exact=True).wait_for()
                action = page.get_by_text("登记已现金补退", exact=True)
                if operator is not admin:
                    assert action.count() == 0
                    continue
                action.click()
                box = page.locator(".el-message-box")
                box.locator("input").fill("模拟现金签收")
                with page.expect_response("**/record-cash") as cash:
                    box.get_by_text("已核实并登记", exact=True).click()
                assert cash.value.ok
                action.wait_for(state="detached")
                assert admin.get(url)["pay_status"] == "refunded"
        finally:
            pay.reset()
        page.set_viewport_size({"width": 1440, "height": 960})
        visit("store/", world["clerk"])
        page.get_by_text("冰水", exact=True).first.click()
        page.evaluate("Object.defineProperty(navigator,'onLine',{value:false,configurable:true});window.dispatchEvent(new Event('offline'))")
        page.get_by_text("离线现金", exact=True).click()
        page.get_by_text("现金已收，暂存", exact=True).click()
        page.get_by_text("待补传 1", exact=True).wait_for()
        lost.add("/api/pos/offline-cash")
        page.evaluate("delete navigator.onLine;window.dispatchEvent(new Event('online'))")
        page.get_by_text("待补传 1", exact=True).click()
        page.get_by_text("补传未完成", exact=False).first.wait_for()
        with page.expect_response("**/api/pos/offline-cash") as synced:
            page.get_by_text("按原号补传", exact=True).click()
        assert synced.value.ok
        synced_no = synced.value.json()["no"]
        with dbmod.SessionLocal() as db:
            assert db.query(Order).filter(Order.offline_at.is_not(None)).count() == 1
        visit("store/", world["clerk"])
        page.get_by_text("找回交易", exact=True).click()
        page.get_by_text(synced_no, exact=True).wait_for()
        with page.expect_response("**/api/pay/pos/recover") as recent:
            page.locator("tr").filter(has_text=synced_no).get_by_text("找回", exact=True).click()
        assert recent.value.json()["order"]["no"] == synced_no
        page.set_viewport_size({"width": 390, "height": 844})
        visit("h5/?area=" + world["a1"]["code"], admin)
        page.get_by_text("杯装水", exact=True).first.wait_for()
        page.get_by_role("button", name="增加").first.click()
        page.get_by_text("去结算").click()
        page.locator(".field input").first.fill("12")
        page.get_by_role("checkbox").check()
        with page.expect_response("**/api/customer/orders") as placed:
            page.get_by_text("提交订单", exact=True).click()
        assert placed.value.ok
        page.locator(".ord").first.wait_for()
        page.reload(wait_until="networkidle")
        page.get_by_role("button", name="增加").first.click()
        page.get_by_text("去结算").click()
        assert page.locator(".field input").first.input_value() == "12"
        page.get_by_text("清除", exact=True).last.click()
        assert not page.locator(".field input").first.input_value()
        browser.close()
    assert not errors


def test_store_entry_loads_modules_in_order(client):
    page = client.get("/web/store/").text
    modules = ["shared", "pay-dialog", "offline", "handler", "checkout", "orders", "shift", "store"]
    starts = [page.index('src="'+name+'.js?v=') for name in modules]
    assert starts == sorted(starts)
    for name in modules:
        assert client.get("/web/store/"+name+".js").status_code == 200
