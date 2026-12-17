#!/usr/bin/env bash
# 在独立定时任务中运行，不阻塞发布、本地备份和收银服务。
set -euo pipefail
umask 077
case "$RESTIC_REPOSITORY" in
  sftp:?*|s3:https://?*|rest:https://?*) ;;
  *) echo "需要 SFTP 或 HTTPS 异地仓库" >&2; exit 1 ;;
esac
test -s "$RESTIC_PASSWORD_FILE" || { echo "缺少独立的备份密钥文件" >&2; exit 1; }
BK=/var/backups/shouyin
case "$1" in
  backup)
    /usr/local/bin/shouyin-backup
    latest=$(ls -1t "$BK"/shouyin-*.dump | head -1)
    test -s "$latest" && test -d "$BK/media" || exit 1
    restic backup --tag shouyin "$latest" "$BK/media"
    restic check
    ;;
  verify)
    # 验证恢复只写入新目录，不允许指向生产库。
    target=$(mktemp -d)
    trap 'rm -rf -- "$target"' EXIT
    restic restore latest --tag shouyin --verify --target "$target"
    test -d "$target$BK/media"
    for dump in "$target$BK"/shouyin-*.dump; do
      test -s "$dump"
      pg_restore -l "$dump" >/dev/null
    done
    echo "异地恢复文件校验通过"
    ;;
  *) exit 2 ;;
esac
