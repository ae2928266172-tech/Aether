"""收银系统后端入口。

启动：uvicorn app.main:app --host 0.0.0.0 --port 8000
网页：/admin 后台管理，/store 门店工作台，/h5 顾客点单（小程序上线前的网页版）
"""
import os
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from sqlalchemy.exc import IntegrityError

from . import db as dbmod
from . import media
from .routers import (assistant, auth, catalog, customer, finance, settlement, orders, pay, print_agent, reports, requisitions, settings, shifts,
                      stores)
from .seed import init_db

WEB_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(__file__))), "web")


def expire_unpaid_once():
    from .services.pay import online
    with dbmod.SessionLocal() as db:
        return online.expire(db)


def check_refunds_once():
    from .services.pay.service import check_pending
    with dbmod.SessionLocal() as db:
        check_pending(db)


async def expire_unpaid_loop():
    """每分钟取消一次超时未付款的扫码订单（回补库存）。"""
    import asyncio
    import logging
    while True:
        await asyncio.sleep(60)
        try:
            await asyncio.to_thread(expire_unpaid_once)
        except Exception:
            logging.getLogger("shouyin").exception("取消超时未付款订单失败")


@asynccontextmanager
async def lifespan(app: FastAPI):
    import asyncio
    init_db(dbmod.engine, dbmod.SessionLocal)
    async def refund_loop():
        while True:
            await asyncio.sleep(60)
            try:
                await asyncio.to_thread(check_refunds_once)
            except Exception:
                import logging
                logging.getLogger("shouyin").exception("退款轮询失败")

    async def bill_loop():
        while True:
            try:
                await asyncio.to_thread(finance.scheduled_sync)
            except Exception:
                import logging
                logging.getLogger("shouyin").warning("渠道账单同步失败")
            await asyncio.sleep(3600)

    bills = asyncio.create_task(bill_loop())
    refunds = asyncio.create_task(refund_loop())
    task = asyncio.create_task(expire_unpaid_loop())
    yield
    task.cancel()
    refunds.cancel()
    bills.cancel()


app = FastAPI(title="收银系统 API", version="0.1.0", lifespan=lifespan)
# 局域网 / 云服务器上传输更快：接口 JSON、脚本、样式压缩后发送
app.add_middleware(GZipMiddleware, minimum_size=1024)
app.middleware("http")(media.cache_headers)


class MarkWrites:
    """标记这个请求会不会写库，供 db.py 决定 SQLite 事务是否一开始就拿写锁。"""
    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        # 打印小助手的轮询是 GET，但会写“最后在线时间”、领打印任务，也按写请求处理
        # 智能助手提问是 POST，但查询只读，等 DeepSeek 时不能占着写锁；记录由接口单独开写事务
        token = dbmod.writing.set((scope["method"] not in ("GET", "HEAD", "OPTIONS")
                                   and scope["path"] != "/api/assistant/ask")
                                  or scope["path"].startswith(("/api/print-agent/", "/api/pay/pos/txns/")))
        try:
            await self.app(scope, receive, send)
        finally:
            dbmod.writing.reset(token)


app.add_middleware(MarkWrites)
app.include_router(media.router)  # 缩略图要排在 /media 静态目录前面

for r in (assistant, auth, catalog, finance, settlement, stores, orders, customer, reports, settings, print_agent, requisitions, shifts, pay):
    app.include_router(r.router)


@app.exception_handler(IntegrityError)
async def integrity(_: Request, exc: IntegrityError):
    return JSONResponse(status_code=409, content={"detail": "数据重复或关联数据不存在，请刷新后重试"})


@app.get("/api/health")
def health():
    return {"ok": True}


os.makedirs(catalog.MEDIA_DIR, exist_ok=True)
app.mount("/media", StaticFiles(directory=catalog.MEDIA_DIR), name="media")
if os.path.isdir(WEB_DIR):
    app.mount("/web", StaticFiles(directory=WEB_DIR, html=True), name="web")


@app.get("/")
def index():
    return RedirectResponse("/web/admin/")
