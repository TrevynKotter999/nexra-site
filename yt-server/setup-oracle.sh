#!/usr/bin/env bash
set -euo pipefail

echo "=== Installing Node.js, ffmpeg, yt-dlp, and cloudflared ==="
sudo apt-get update -y
sudo apt-get install -y curl ffmpeg python3

if ! command -v node >/dev/null 2>&1; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
  sudo apt-get install -y nodejs
fi

sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp

if ! command -v cloudflared >/dev/null 2>&1; then
  curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 -o /tmp/cloudflared || true
  ARCH=$(dpkg --print-architecture)
  if [ "$ARCH" = "arm64" ]; then
    curl -L https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-arm64 -o /tmp/cloudflared
  fi
  sudo mv /tmp/cloudflared /usr/local/bin/cloudflared
  sudo chmod +x /usr/local/bin/cloudflared
fi

APP_DIR="$HOME/nexra-yt-server"
mkdir -p "$APP_DIR"
cp -f server.js package.json "$APP_DIR/"

sudo tee /etc/systemd/system/nexra-yt.service >/dev/null <<EOF
[Unit]
Description=Nexra YouTube Downloader Server
After=network.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$APP_DIR
Environment=PORT=8787
Environment=ALLOWED_ORIGIN=https://nexra-site-628.pages.dev
ExecStart=/usr/bin/node $APP_DIR/server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
EOF

sudo systemctl daemon-reload
sudo systemctl enable --now nexra-yt

echo ""
echo "=== Done! nexra-yt is running on http://127.0.0.1:8787 ==="
echo "To expose it over free HTTPS with Cloudflare Tunnel, run:"
echo "  cloudflared tunnel --url http://localhost:8787"
echo "Then copy the https://...trycloudflare.com URL into Cloudflare Pages -> YT_SERVER_URL"
