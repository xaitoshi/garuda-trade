#!/usr/bin/env bash
# Deploy the committed HEAD to our own server (garuda.markets on 31.97.72.65): web app + API/worker.
#   SSH_KEY=~/.ssh/clash_hostinger_ed25519 scripts/ops/deploy-vps.sh
# Server layout: code in /opt/garuda (secrets in /opt/garuda/.env and /opt/garuda/.keys, never overwritten here),
# the API runs from /opt/garuda/releases/<commit> as pm2 app garuda-api-4501 or -4502, nginx serves /var/www/garuda.markets
# and sends /api to the one in use. 127.0.0.1:4500 always leads to it too (the Telegram bot uses that).
set -euo pipefail
HOST="${DEPLOY_HOST:-root@31.97.72.65}"
KEY="${SSH_KEY:-$HOME/.ssh/clash_hostinger_ed25519}"
SSH=(ssh -i "$KEY" -o IdentitiesOnly=yes -o BatchMode=yes "$HOST")
ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then echo "commit or stash your changes first: this deploys HEAD" >&2; exit 1; fi
echo "deploying $(git log --oneline -1)"

# 1. web app: built here with the production settings (same-origin /api, wallet sign-in)
OUT="$(mktemp -d)"
# Public id (it ships in the bundle). Built in, so the page starts with "Sign in" instead of switching after GET /health.
PRIVY_ID="${VITE_PRIVY_APP_ID:-cmy7ejbe600d30hlambbzerys}"
# VITE_API_URL stays unset: the app defaults to same-origin /api. (Setting it to "/api" from Git Bash on Windows
# gets rewritten into C:/Program Files/Git/api by MSYS path conversion.)
(cd packages/web && env -u VITE_API_URL VITE_PRIVY_APP_ID="$PRIVY_ID" node node_modules/vite/bin/vite.js build --outDir "$OUT" --emptyOutDir >/dev/null)
if grep -rq "Program Files" "$OUT/assets"; then echo "build has a Windows path baked in, aborting" >&2; exit 1; fi
# Every text file is packed here once, at the strongest setting: nginx then sends the ready .br or .gz (brotli_static, gzip_static).
node -e '
const fs=require("fs"),z=require("zlib"),p=require("path");
const walk=(d)=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())walk(f);else if(/\.(js|css|svg|html|json|txt|wasm)$/.test(f)){const b=fs.readFileSync(f);if(b.length<700)continue;
fs.writeFileSync(f+".br",z.brotliCompressSync(b,{params:{[z.constants.BROTLI_PARAM_QUALITY]:11,[z.constants.BROTLI_PARAM_SIZE_HINT]:b.length}}));fs.writeFileSync(f+".gz",z.gzipSync(b,{level:9}))}}};walk(process.argv[1])' "$OUT"
# 2. API first (the new site may ask for things only the new API knows). WEB_ONLY=1 leaves the API and the bot as they are.
if [ -z "${WEB_ONLY:-}" ]; then
# Without downtime: the new version starts beside the old one and takes over when it is ready
#    (docs/zero-downtime-deploy.md). Each version has its own folder; migrations run while the new one starts, so they
#    must leave the old version working (add, never rename or drop in the same deploy).
SHA="$(git rev-parse --short HEAD)"
git -c core.autocrlf=false archive --format=tar HEAD | gzip | "${SSH[@]}" "set -e; R=/opt/garuda/releases/$SHA
  rm -rf \$R.new; mkdir -p \$R.new; tar xzf - -C \$R.new; cd \$R.new; ln -s /opt/garuda/.keys .keys
  COREPACK_ENABLE_DOWNLOAD_PROMPT=0 corepack pnpm@10.34.6 install --frozen-lockfile --prefer-offline >/dev/null
  # the version that is running is never replaced under its feet
  if [ -d \$R ]; then R=\$R-\$(date +%s); fi
  mv /opt/garuda/releases/$SHA.new \$R
  bash \$R/scripts/ops/server/switch-api.sh \$R
  echo $SHA > /opt/garuda/DEPLOYED_COMMIT
  # admin Telegram bot (packages/tgbot): runs from /opt/garuda, restarted only when its code changed
  if ! diff -rq -x node_modules -x state.json -x .env \$R/packages/tgbot /opt/garuda/packages/tgbot >/dev/null; then
    (cd \$R && tar cf - --exclude=node_modules packages/tgbot) | tar xf - -C /opt/garuda
    if pm2 describe garuda-tgbot >/dev/null 2>&1; then pm2 restart garuda-tgbot >/dev/null && echo 'tgbot: restarted'; fi
  fi"
fi

# 3. the site
tar czf - -C "$OUT" . | "${SSH[@]}" 'set -e; rm -rf /var/www/garuda.markets.new; mkdir -p /var/www/garuda.markets.new
  tar xzf - -C /var/www/garuda.markets.new
  # page files of the last two weeks stay, so a tab opened before this deploy can still load its other pages
  if [ -d /var/www/garuda.markets/assets ]; then find /var/www/garuda.markets/assets -type f -mtime -14 -exec cp -pn -t /var/www/garuda.markets.new/assets {} +; fi
  chown -R www-data:www-data /var/www/garuda.markets.new
  rm -rf /var/www/garuda.markets.old; mv /var/www/garuda.markets /var/www/garuda.markets.old; mv /var/www/garuda.markets.new /var/www/garuda.markets'
rm -rf "$OUT"
echo "web: deployed"
curl -fsS -m 20 https://garuda.markets/api/health >/dev/null && echo "api: healthy"
