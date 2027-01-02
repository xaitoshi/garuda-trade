# Garuda admin Telegram bot (@Garudaknightbot)

Закритий бот для команди, зроблений за зразком stats-бота Nuke TD: алерти, щоденний дайджест, команди та
Telegram Mini App дашборд. **Нічого не змінює, крім кодів на челендж** (`/codes`, через адмін-API): читає адмін-API з серверним `GARUDA_ADMIN_TOKEN` (токен не
покидає процес) і Postgres у read-only сесії (`default_transaction_read_only=on`).

## Що вміє

| | |
|---|---|
| Алерти | 💰 продаж (тир, сума, код знижки) · ⚠️ потрібне повернення (`refund_pending/failed/due`) · ⚔️ пройшов оцінку · 💀 злив (6% DD; funded окремо) · 🔒 funded у денному локу · 🏆 funded відкрито · 🎟 челендж за кодом / revive · 📝 заявка на funded · 🔔 виплата чекає схвалення · ✅ виплата відправлена · ❌ виплата не пройшла · 🎉 мілстоуни гаманців · 📝 вейтліст · 🔴/🟢 API · 🟠 фід застарів / halt |
| Дайджест | щодня о `DIGEST_HOUR` (`TZ_NAME`, за замовч. 9:00 Київ): зведення за 24 год |
| Команди | `/stats [day\|week\|month\|all]` `/today` `/week` `/month` `/all` `/money` `/funnel` `/landing` `/risk` `/accounts` `/a <id>` `/payouts` `/codes` `/code` `/refs` `/health` `/dash` `/mute` `/unmute` `/help` |
| Mini App | вкладки Огляд (KPI зі стрілками до попереднього періоду, графіки 30 днів), Акаунти (сортування: біля зливу, денний ліміт, PnL…), Виплати + винні повернення, Трафік (воронка, джерела, сторінки), Події (стрічка алертів) |

Демо-акаунти не алертять (`ALERT_DEMO=1` вмикає). Доступ: `/start <START_CODE>` або chat id в `ALLOW`.
Mini App перевіряє підпис `initData` (HMAC токеном бота, не старше 24 год) і що юзер підписаний.

## Конфіг

`packages/tgbot/.env` (gitignored), далі кореневий `.env` (там уже є `DATABASE_URL`, `GARUDA_ADMIN_TOKEN`, `PORT`):

```
TG_BOT_TOKEN=...
START_CODE=...            # секрет для /start
ALLOW=                    # chat id через кому (необов'язково)
TZ_NAME=Europe/Kyiv
DIGEST_HOUR=9
DASH_PORT=8798
DASH_URL=https://garuda.markets/tgdash/
# API_URL=http://127.0.0.1:4500   (за замовч. 127.0.0.1:$PORT)
```

## Перший запуск на VPS (garuda.markets)

1. Задеплоїти код як завжди (`scripts/ops/deploy-vps.sh`), він приносить `packages/tgbot`.
2. На сервері: покласти `/opt/garuda/packages/tgbot/.env` (токен + START_CODE), переконатися що в `/opt/garuda/.env` є `GARUDA_ADMIN_TOKEN`.
3. `cd /opt/garuda && pm2 start packages/tgbot/src/bot.js --name garuda-tgbot --cwd /opt/garuda/packages/tgbot && pm2 save`
4. nginx, у server-блок garuda.markets:
   ```nginx
   location /tgdash/ { proxy_pass http://127.0.0.1:8798/; proxy_set_header X-Real-IP $remote_addr; }
   ```
   `nginx -t && systemctl reload nginx`
5. У Telegram: `/start <START_CODE>` у @Garudaknightbot. Кнопка «Дашборд» з'явиться в меню чату.

Далі `deploy-vps.sh` сам перезапускає `garuda-tgbot`. Лише один процес може тримати long-polling на токені.

## Перевірка без Telegram

```
node src/bot.js --now stats week     # друкує замість відправки, стан не пишеться
node src/bot.js --json day           # JSON для дашборда
pnpm vitest run packages/tgbot       # тести агрегацій і перевірки initData
```

## Codes

`/codes` (or the Codes button) shows how many codes are unused, used and revoked, the latest ones, and makes new ones. A free
single-use Squire code is two taps: Free Squire, Create code. `$ off` and `% off` take a quick value or a typed one, then uses
(1 to 1000) and expiry (never, 24 hours, 7 days). One line works too: `/code free`, `/code 10usd`, `/code 25% 5` (5 uses),
`/code 25% 5 7d`. `/code free` still asks before it creates, because it gives away a real account; the discount lines create
at once. A fully free code exists only for Squire: the API refuses a $0 paid order.

Codes are made and revoked only through `POST /admin/claim-codes` and `/admin/claim-codes/:code/revoke`, labelled
"Telegram bot" in Admin. This needs `GARUDA_ADMIN_TOKEN`: the bot takes it from the environment, then `packages/tgbot/.env`,
then the repo `.env` (`/opt/garuda/.env` on the server, where the API keeps it). There is nothing new to set. Everyone who has
unlocked the bot can create codes, and in an unlocked group so can every member.

## Landing

`/landing [week|month] [pc|phone]` (or the Landing button) shows, for each block of the home page, how many unique people
reached it, how many left the site there and the median time on it, plus the pages people went on to. Each visitor lists
people one by one: how far they got, how long they stayed and where they left. A trader's card has the same line when that
person visited the home page in the last 90 days. The dashboard has it under Paths. Data: `GET /admin/landing`.

## Traders

A trader is a wallet. `/traders` lists everyone, `/t <name or part of the wallet>` shows one person (live accounts,
positions, open orders, last trades, money), `/positions` shows every open position on paid accounts, and `/watch_<id>`
sends a message on each trade of that person (`/unwatch_<id>` stops it). The dashboard has the same under Traders, with up
to 300 trades per person. Telegram messages carry a shortened wallet; the full address is only on the trader's page in the
dashboard, behind the Telegram sign-in. Demo trading is counted apart from paid volume and PnL.
