"""网站底部备案信息：后台登录页、门店登录页、扫码点单页都要挂 ICP 号和公安备案号。"""
from pathlib import Path

WEB = Path(__file__).resolve().parents[2] / "web"
ICP = '<a href="https://beian.miit.gov.cn/" rel="noreferrer" target="_blank">苏ICP备2026094475号</a>'
MPS_HREF = '<a href="https://beian.mps.gov.cn/#/query/webSearch?code=32010402002778" rel="noreferrer" target="_blank">'
MPS_TEXT = "苏公网安备32010402002778号</a>"


def test_beian_on_all_public_pages():
    for f in ["admin/admin.js", "store/store.js", "h5/index.html"]:
        s = (WEB / f).read_text(encoding="utf-8")
        assert s.count(ICP) == 1, f
        assert s.count(MPS_HREF) == 1, f
        assert MPS_TEXT in s.split(MPS_HREF, 1)[1].split("</a>", 1)[0] + "</a>", f
        assert '<img src="../common/beian.png"' in s, f


def test_beian_icon_served(client):
    r = client.get("/web/common/beian.png")
    assert r.status_code == 200
    assert r.content[:8] == b"\x89PNG\r\n\x1a\n"
