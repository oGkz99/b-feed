#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
UNIT_DIR="$HOME/.config/systemd/user"
mkdir -p "$UNIT_DIR"
cat > "$UNIT_DIR/b-feed.service" <<EOF
[Unit]
Description=B-feed personal RSS reader
After=default.target

[Service]
Type=oneshot
RemainAfterExit=yes
WorkingDirectory=$ROOT
ExecStart=$ROOT/scripts/start-services.sh
ExecStop=/usr/bin/docker compose stop bfeed miniflux db
TimeoutStartSec=330
Restart=on-failure
RestartSec=30

[Install]
WantedBy=default.target
EOF
systemctl --user daemon-reload
loginctl enable-linger "$(id -un)"
systemctl --user enable --now b-feed.service
echo "WSLのユーザーsystemdに自動起動を登録しました。Windowsのログオン時にWSLも起動するには README のWindows設定を実行してください。"
