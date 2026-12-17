"""隔离运行备份脚本，仅写入测试目录，数据库命令用替身。"""
from pathlib import Path
import shutil
import subprocess

import pytest


@pytest.mark.skipif(not shutil.which("bash"), reason="需要 bash")
def test_backup_media_failure_preserves_previous_dump(tmp_path):
    script = (Path(__file__).resolve().parents[2] / "deploy/backup_pg.sh").read_text("utf8")
    script = script.replace("/var/backups/shouyin", "./bk").replace("/var/lib/shouyin", "./source")
    assert "/var/" not in script
    script = "function su() { touch \"$F.part\"; }\n" + script.replace("KEEP=${KEEP:-30}", "KEEP=1")
    target = tmp_path / "bk"
    target.mkdir()
    previous = target / "shouyin-old.dump"
    previous.touch()
    def run():
        return subprocess.run(["bash", "-s"], input=script, cwd=tmp_path, capture_output=True, encoding="utf8")
    result = run()
    assert result.returncode != 0 and "图片备份失败" in result.stderr
    assert "备份完成" not in result.stdout and previous.exists()
    src = tmp_path / "source" / "media"
    src.mkdir(parents=True)
    (src / "item.png").write_bytes(b"test")
    result = run()
    assert result.returncode == 0 and "备份完成" in result.stdout
    assert (target / "media" / "item.png").read_bytes() == b"test"


@pytest.mark.skipif(not shutil.which("bash"), reason="需要 bash")
def test_offsite_fail_closed_and_restore(tmp_path):
    src = (Path(__file__).resolve().parents[2] / "deploy/offsite.sh").read_text("utf8")
    src = src.replace("/usr/local/bin/shouyin-backup", "local_copy").replace("BK=/var/backups/shouyin", "BK=./bk")
    # 在临时目录模拟加密仓库客户端、数据库和已有备份工具。
    src = src.replace('$target$BK', '$target/$BK')
    pre = '''
    echo test > key
    RESTIC_PASSWORD_FILE=key
    RESTIC_REPOSITORY=$2
    local_copy() { mkdir -p bk/media; echo test > bk/shouyin-demo.dump; }
    restic() {
        echo "$1"
        if [ "$1" = restore ]; then cp -r bk "$7/"; fi
        if [ "$1" = backup ] && [ "$RESTIC_REPOSITORY" = sftp:down ]; then return 1; fi
    }
    pg_restore() { test -s "$2"; }
    '''
    def run(mode, remote):
        return subprocess.run(["bash","-s","--",mode,remote], input=pre+src,
                              cwd=tmp_path, capture_output=True, encoding="utf8")
    assert run("backup","./local").returncode != 0
    assert run("backup","sftp:down").returncode != 0
    result = run("backup","sftp:test")
    assert result.returncode == 0 and "check" in result.stdout
    assert run("verify","sftp:test").returncode == 0
