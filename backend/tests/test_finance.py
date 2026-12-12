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
