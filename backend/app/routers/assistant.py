"""智能助手接口。规则见 services/assistant.py。"""
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import db as dbmod
from ..db import get_db
from ..models import AssistantAction, AssistantLog, User
from ..security import current_user, require
from ..services import assistant as svc
from ..services import assistant_actions as acts

router = APIRouter(prefix="/api/assistant", tags=["智能助手"])


class AskIn(BaseModel):
    question: str = Field(max_length=svc.MAX_QUESTION * 2)
    store_id: int | None = None
    history: list[dict] = Field(default_factory=list, max_length=20)


@router.get("/status")
def status(db: Session = Depends(get_db), user: User = Depends(current_user)):
    return svc.status(db, user)


def _write(fn):
    """写提问记录：单独开一个写事务（SQLite 上拿写锁），不和调用 DeepSeek 的等待混在一起。"""
    token = dbmod.writing.set(True)
    try:
        with dbmod.SessionLocal() as wdb:
            fn(wdb)
    finally:
        dbmod.writing.reset(token)


@router.post("/ask")
def ask(body: AskIn, db: Session = Depends(get_db), user: User = Depends(current_user)):
    question = body.question.strip()
    uid = user.id
    store_id = body.store_id if body.store_id and (user.role.is_admin or body.store_id in {s.id for s in user.stores}) else None
    try:
        svc.check_can_ask(db, user)
        result = svc.ask(db, user, question, store_id, body.history)
    except svc.AssistantError as e:
        db.rollback()
        partial, msg = e.partial, str(e)
        if partial is not None:  # 已经调用过 DeepSeek：记下来，计入次数和费用
            def w_err(w):
                svc.save_log(w, w.get(User, uid), store_id, question, partial, msg)
                w.commit()
            _write(w_err)
        raise HTTPException(400, msg)
    db.rollback()
    saved = {}

    def w_ok(w):
        log_id = svc.save_log(w, w.get(User, uid), store_id, question, result)
        saved["actions"] = acts.save(w, uid, log_id, result["actions"])
        w.commit()
    _write(w_ok)
    return {"answer": result["answer"], "sources": result["sources"], "actions": saved["actions"]}


@router.get("/actions/{aid}")
def action_status(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    row = db.get(AssistantAction, aid)
    if not row or row.user_id != user.id:
        raise HTTPException(404, "找不到这张待确认单")
    return acts.out(row)


@router.post("/actions/{aid}/confirm")
def confirm_action(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    """管理员确认执行智能助手生成的操作。"""
    return acts.confirm(db, user, aid)


@router.post("/actions/{aid}/cancel")
def cancel_action(aid: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    return acts.cancel(db, user, aid)


@router.get("/logs")
def logs(user_id: int | None = None, begin: date | None = None, end: date | None = None, page: int = 1, size: int = 50,
         db: Session = Depends(get_db), _: User = Depends(require("users"))):
    """提问记录（保留 90 天），管理员核对谁问了什么、花了多少钱。"""
    q = select(AssistantLog)
    if user_id:
        q = q.where(AssistantLog.user_id == user_id)
    if begin:
        q = q.where(AssistantLog.at >= datetime.combine(begin, datetime.min.time()))
    if end:
        q = q.where(AssistantLog.at < datetime.combine(end + timedelta(days=1), datetime.min.time()))
    total = db.scalar(select(func.count()).select_from(q.subquery()))
    cost = db.scalar(select(func.coalesce(func.sum(q.subquery().c.cost), 0)))
    size = max(1, min(size, 200))
    rows = db.scalars(q.order_by(AssistantLog.id.desc()).offset((max(page, 1) - 1) * size).limit(size)).all()
    by_log = {}
    if rows:
        for a in db.scalars(select(AssistantAction).where(AssistantAction.log_id.in_([r.id for r in rows]))
                            .order_by(AssistantAction.id)):
            by_log.setdefault(a.log_id, []).append(acts.out(a))
    return {"total": total, "cost": round((cost or 0) / 10000, 4), "month_cost": round(svc.month_cost(db) / 10000, 2),
            "items": [{"id": r.id, "at": r.at.strftime("%Y-%m-%d %H:%M:%S"), "user_name": r.user_name,
                       "question": r.question, "answer": r.answer, "ok": r.ok,
                       "tools": [t.get("name") for t in (r.tools or [])],
                       "tokens_in": r.tokens_in, "tokens_out": r.tokens_out, "cost": round(r.cost / 10000, 4),
                       "actions": by_log.get(r.id, [])}
                      for r in rows]}
