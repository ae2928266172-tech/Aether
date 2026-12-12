"""下载商户交易账单。只保存对账键和分值，不保存原始账单或下载地址。"""
import csv
import hashlib
import io
import zipfile
from decimal import Decimal
from urllib.parse import urlsplit

import httpx

from . import PayError

LIMIT = 24 * 1024 * 1024


def read_bytes(client, url, headers=None):
    buf = bytearray()
    with client.stream("GET", url, headers=headers, follow_redirects=False) as response:
        if response.status_code != 200:
            raise PayError("下载失败，请稍后重试")
        for chunk in response.iter_bytes():
            if len(buf) + len(chunk) > LIMIT:
                raise PayError("账单超过 24 MB，请分拆")
            buf.extend(chunk)
    return bytes(buf)


def download(gw, day):
    if gw.provider == "wechat":
        code, data = gw._v3("GET", f"/v3/bill/tradebill?bill_date={day}&bill_type=ALL")
        if code != 200:
            raise PayError("微信账单不可用，请核对日期和商户权限")
        url = urlsplit(data.get("download_url", ""))
        if (url.scheme, url.netloc, url.path) != ("https", "api.mch.weixin.qq.com", "/v3/billdownload/file"):
            raise PayError("微信下载地址无效")
        path = url.path + "?" + url.query
        raw = read_bytes(gw.client, path, {"Authorization": gw._auth("GET", path, "")})
        digest = {"SHA1": hashlib.sha1, "SHA256": hashlib.sha256}.get(data.get("hash_type"))
        if not digest or digest(raw).hexdigest() != str(data.get("hash_value")).lower():
            raise PayError("微信账单校验失败")
        return raw
    data = gw._call("alipay.data.dataservice.bill.downloadurl.query",
                    {"bill_type": "trade", "bill_date": str(day)})
    if data.get("code") != "10000":
        raise PayError("支付宝账单不可用，请核对日期和商户权限")
    url = urlsplit(data.get("bill_download_url", ""))
    if not url.hostname or not url.hostname.endswith((".alipay.com", ".alipayobjects.com")) or url.username:
        raise PayError("支付宝下载地址无效")
    with httpx.Client(timeout=30) as client:
        return read_bytes(client, url._replace(scheme="https").geturl())


def _csvs(raw):
    if len(raw) > LIMIT:
        raise ValueError
    if raw.startswith(b"PK"):
        with zipfile.ZipFile(io.BytesIO(raw), metadata_encoding="gbk") as z:
            if len(z.infolist()) > 40 or sum(f.file_size for f in z.infolist()) > LIMIT:
                raise ValueError
            for f in z.infolist():
                if f.filename.lower().endswith(".csv") and "汇总" not in f.filename:
                    yield z.read(f)
    else:
        yield raw


def parse(raw, provider, day):
    rows = []
    found = False
    for content in _csvs(raw):
        try:
            text = content.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = content.decode("gb18030")
        header = None
        for cells in csv.reader(io.StringIO(text)):
            cells = [s.strip().lstrip(chr(96)).strip() for s in cells]
            if not cells or not any(cells):
                continue
            if "商户订单号" in cells:
                header = cells
                found = True
                if provider == "wechat" and "交易状态" not in cells:
                    raise ValueError
                if provider == "alipay" and "业务类型" not in cells:
                    raise ValueError
                continue
            if not header or cells[0].startswith("#"):
                continue
            if cells[0].startswith(("总交易单数", "合计")):
                break
            r = dict(zip(header, cells))
            status = r.get("交易状态") if provider == "wechat" else r.get("业务类型")
            refund = status in ("REFUND", "退款")
            if not refund and status not in ("SUCCESS", "交易", "支付", "收款"):
                raise ValueError
            if refund and r.get("退款状态") not in (None, "", "SUCCESS", "退款成功"):
                raise ValueError
            stamp = r.get("交易时间") or r.get("完成时间") or r.get("创建时间")
            if not stamp or stamp[:10].replace("/", "-") != str(day):
                raise ValueError
            key = (r.get("商户退款单号") or r.get("商户退款订单号") or r.get("商户退款请求号")) if refund else r.get("商户订单号")
            if not key or key == "0" or len(key) > 100:
                raise ValueError
            # 微信退款行的订单金额是原销售额，不能作为退款额。支付宝明细允许负的订单金额。
            value = (r.get("申请退款金额") or r.get("退款金额")) if refund else None
            if refund and provider == "wechat" and not value:
                raise ValueError("微信退款行缺少退款金额")
            amount = Decimal(value or r.get("订单金额") or r.get("订单金额（元）") or r.get("订单金额(元)")
                             or r.get("交易金额") or "") * 100
            if not amount.is_finite() or abs(amount) > 10**12 or amount != int(amount) or (not refund and amount < 0):
                raise ValueError
            rows.append({"no": key, "kind": "refund" if refund else "pay", "amount": abs(int(amount))})
    if not found or not rows:
        raise ValueError
    return rows
