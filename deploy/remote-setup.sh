#!/usr/bin/env bash
# 在服务器上执行：部署 / 更新 OpenCodex
set -euo pipefail

APP_DIR=/var/www/OpenCodex
REPO=https://github.com/strong-to/OpenCodex.git
PORT=3020

if [ ! -d "$APP_DIR/.git" ]; then
  mkdir -p /var/www
  git clone "$REPO" "$APP_DIR"
else
  cd "$APP_DIR"
  git fetch origin
  git reset --hard origin/main
fi

cd "$APP_DIR"

if [ ! -f .env ]; then
  echo "缺少 $APP_DIR/.env，请先配置 DEEPSEEK_API_KEY"
  exit 1
fi

if command -v pnpm >/dev/null 2>&1; then
  pnpm install --frozen-lockfile || pnpm install
else
  npm install
fi

npm run build

pm2 delete opencodex-api >/dev/null 2>&1 || true
PORT="$PORT" NODE_ENV=production pm2 start dist/server.js --name opencodex-api --cwd "$APP_DIR"
pm2 save

echo "OpenCodex API 已在 127.0.0.1:$PORT 启动"
