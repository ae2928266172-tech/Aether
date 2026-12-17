# 异地备份

在独立的远端主机开设专用 SFTP 仓库，或使用 HTTPS 的 S3 兼容存储与 Restic REST 仓库。限制操作权限，在存储端开启版本保留或不可变存储。脚本不删除远端快照，需按容量制定保留策略。密钥离线另存，丢失无法恢复。

在服务器安装 restic、PostgreSQL 客户端。仅 root 可读的 /etc/shouyin/offsite.env 配置 RESTIC_REPOSITORY（例如 sftp:backup-host:/archives/shouyin）和 RESTIC_PASSWORD_FILE（独立随机密码文件的绝对路径，权限 600，存放在备份目录外）。预先核验 SSH 主机指纹并配置专用密钥。使用其他后端时在同一受限环境文件中提供对应访问配置。不要把真实配置放进 Git。

在加载上述变量的受控环境执行 restic snapshots 核实目标，仅对全新专用仓库执行一次 restic init。部署后在 /opt/shouyin/current/deploy 运行以下命令。

    install -m 644 shouyin-offsite-*.service shouyin-offsite-*.timer /etc/systemd/system/
    systemctl daemon-reload
    systemctl start shouyin-offsite-backup.service
    systemctl start shouyin-offsite-verify.service
    systemctl enable --now shouyin-offsite-backup.timer shouyin-offsite-verify.timer

每天服务器时间 01:10 重新生成整库备份与图片副本，加密上传并检查仓库。周日 03:10 下载最新快照至临时目录，校验文件与数据库归档目录。需预留一份完整恢复空间。失败每半小时重试，三小时内最多启动三次。用 systemctl --failed 和 journalctl -u shouyin-offsite-backup 检查结果。另需定期在隔离环境用 restic restore 指定快照到新目录，以 pg_restore 导入空测试库，核对订单和图片。脚本不会自动覆盖正式库。
