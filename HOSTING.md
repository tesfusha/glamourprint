# Production Hosting & Real Telegram Setup

`render.yaml` stays the **free practice demo** (`--demo`, resets on every restart, real Telegram disabled).

To use **real company data and a real Telegram account** from your phone, deploy Glamour ERP in **normal mode** (`node server/index.ts`) with persistent storage for `DATA_DIR`.

## 1. Before You Deploy
- Switch `tesfusha/glamourprint` to **Private** on GitHub (**Settings → Danger Zone → Change visibility**).
- Use the **company's own Telegram phone number** (everyone in sales, manager, and owner can read its chats inside Glamour ERP).

## 2. Deploy on Render (Phone-Friendly)
Use [`render.production.yaml`](./render.production.yaml):
1. Open https://dashboard.render.com on your phone.
2. Tap **New → Blueprint** (or **New → Web Service** and choose this repo).
   - If Render picks `render.yaml` automatically, create a **Web Service** manually with:
     - **Plan:** Starter (required for persistent disks)
     - **Build command:** `npm ci && npm run build`
     - **Start command:** `node server/index.ts` *(no `--demo`!)*
     - **Env vars:** `NODE_VERSION=24`, `HOST=0.0.0.0`, `DATA_DIR=/var/data`
     - **Disk:** mount path `/var/data` (e.g. `5 GB`)
3. Wait for the first deploy to finish, then open the service **Logs** tab.
4. Copy the printed **Setup code for the first account**.

## 3. Create Your Owner Account
1. Open your Render `https://...onrender.com` URL in your phone browser.
2. Enter the **Setup code** from the logs and create the **Owner** account with a strong password.
3. Add staff accounts under **Settings → Staff**.

## 4. Connect Real Telegram (From Your Phone)
1. Get your `api_id` and `api_hash` from https://my.telegram.org using the company phone number (**API development tools**).
2. In Glamour ERP (signed in as Owner), open **Settings → Telegram** (`/settings/telegram`).
3. Enter **API ID**, **API hash**, and **Phone** (e.g. `+251 9…`), then tap **Connect**.
4. Enter the sign-in **Code** Telegram sends to that phone and tap **Continue**.
5. If 2-step verification is on, enter your **Telegram password** (it is never saved).

> **Keep secrets private:** Never paste `api_hash`, login codes, or passwords into chats or git commits. Back up `/var/data` safely; `telegram.key` lives inside `/var/data` beside `glamour.db`, so a database backup alone cannot unlock the Telegram session.

## Alternative: Office PC or VPS
Run outside demo mode with `DATA_DIR` on a persistent folder:

```bash
npm ci
npm run build
DATA_DIR=./data npm run start:office
```

Daily SQLite backups are automatically saved in `$DATA_DIR/backups` (latest 30 kept).
