# LSD Team Tracker

LSD is a small team tracker with account sign-in, shared live presence, daily leave status, work start/end times, and a shared daily work report. Local development uses SQLite; hosted deployments can use Supabase PostgreSQL through the `pg` driver.

## Requirements

- Node.js 22.13 or newer

## Run locally

From this folder:

```powershell
npm start
```

Open `http://localhost:3000`, create an account, and have each team member create their own account on the same server.

## LMS status from UptimeRobot

The Overview page shows an **LMS status** panel with each UptimeRobot monitor marked as up, down, paused or checking, plus its 30-day uptime. The server reads it from the UptimeRobot API, checks at most once a minute, and keeps the API key on the server.

1. In UptimeRobot, open **Integrations & API → API** and create a **Read-Only API Key**. Do not use the Main API Key.
2. Set it on the server as `UPTIMEROBOT_API_KEY`:
   - Locally: put `UPTIMEROBOT_API_KEY=<key>` in a `.env` file in this folder (Git ignores it). `npm start` loads it.
   - Cloudflare: `npx wrangler secret put UPTIMEROBOT_API_KEY`
   - Render: add `UPTIMEROBOT_API_KEY` under the service's **Environment** settings.
3. Optional: to show only some monitors, set `UPTIMEROBOT_MONITOR_IDS` to their IDs separated by commas, for example `801234567,801234568`. The ID is the number in the monitor's UptimeRobot page address.

Never commit the API key.

## Deploy for free with Cloudflare Workers and Supabase

This option runs the Node-compatible Worker on Cloudflare and connects it to Supabase PostgreSQL through Hyperdrive. Cloudflare lists Hyperdrive as available on Free and Paid plans. The Workers Free plan has a 100,000-request daily limit and a 10 ms CPU limit; the app polls for team updates about every 15 seconds, so estimate usage for your team size. Cloudflare's public plan details do not guarantee whether account verification will ask for a payment card.

1. In Supabase, enable the `pgcrypto` extension in the `extensions` schema (Database → Extensions). Create a Cloudflare account and a Hyperdrive configuration from the dashboard. Use the Supabase PostgreSQL **Session pooler** connection details, and enter the connection string only in Cloudflare.
2. Copy the Hyperdrive configuration ID into `wrangler.jsonc`, replacing `REPLACE_WITH_HYPERDRIVE_ID`.
3. From this project folder, run `npm ci`, then `npx wrangler login`.
4. Deploy with `npm run deploy:cloudflare`. Wrangler uploads the frontend from `public` and the Worker API.
5. Add the team invite code as a Worker secret with `npx wrangler secret put REGISTRATION_CODE`. Generate it locally with the command below; do not put it in GitHub or `wrangler.jsonc`.
6. Open the Worker URL and check `/api/health`; it should return `{"ok":true}`. Register members using the invite code.

The Worker creates its required PostgreSQL tables in Supabase on the first API request. The `pgcrypto` extension must already be enabled for password hashing. This Supabase project starts empty; local SQLite data is not imported automatically. Leave the `HYPERDRIVE` ID in `wrangler.jsonc` as a non-secret identifier, but never commit the connection string or invite code.

For example, generate a registration code locally with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

## Deploy for free with Supabase and Render

The app uses local SQLite by default. When `DATABASE_URL` is set, it creates and uses the shared PostgreSQL schema in Supabase instead. Existing local SQLite data is not copied automatically.

1. Create a Supabase project and enable the `pgcrypto` extension in the `extensions` schema (Database → Extensions). Copy its PostgreSQL **Session pooler** connection string from the dashboard's **Connect** dialog. Use Session mode for Render's long-running Node server; do not use Transaction mode.
2. Push this project to a private GitHub repository. The `data` folder is ignored by Git and should stay private.
3. In Render, choose **New → Blueprint** and connect the repository. Render reads `render.yaml` to build with `npm ci` and start with `npm start`.
4. Enter the Supabase connection string as `DATABASE_URL`. Set `REGISTRATION_CODE` to a random code of at least 16 characters and share it only with team members. The production server will not start if either value is missing.
5. After deployment, open the Render URL and register each member with the invitation code.

Render's free web service can sleep after inactivity, so the first visit may take time and live presence can temporarily disconnect. Supabase's free database has a 500 MB limit and can pause after a week without activity; keep a separate backup. The app must be deployed to Render because Supabase does not run this Node.js server directly.

For example, generate a registration code locally with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))"
```

Never commit `DATABASE_URL`, the invitation code, or `.env` files.

## Reset a forgotten password

Ask the server administrator for a one-time reset code. The administrator runs this command on the server or an authorized computer configured with the target database:

```powershell
npm run reset-password -- "Member Name"
```

Send the generated code to that member privately. It expires after 15 minutes and can only be used once. The member selects **Forgot your password?** on the sign-in screen and enters their name, code, and a new password. Resetting the password signs that member out of all active sessions.

## Team access

The server listens on all network interfaces by default so teammates on the same private network can use it. Open port 3000 in the company firewall only as appropriate. Do not expose this HTTP server directly to the public internet; use HTTPS through a properly configured reverse proxy for remote access.

Set `APP_TIMEZONE` to your company's IANA timezone if it is not `Asia/Colombo`. Set `PORT` to change the listening port. If HTTPS terminates at a trusted reverse proxy, set `TRUST_PROXY=1` so the session cookie is marked secure.

## Shared calendar and reports

- Members can create a **Group event**. It is saved for the whole team; connected members receive an in-app alert, and browser notifications appear for members who enabled them with the bell button. Members who are offline can see the saved event when they return.
- Calendar views include day, week, month, quarter, and year. The Work report follows the selected date range, summarizes hours, sessions, daily reports, completed tasks, and group events, and can be downloaded as CSV.
- The **Reports** page presents daily, weekly, monthly, or yearly updates as slides. Switch between the full team presentation and your personal report, navigate the selected period, and download the selected view as CSV.
- Projects are shared with the whole team, whether or not a member has joined. Members can join or leave a project; project members can create shared tasks, assign them to project members, and update task statuses. The project card shows its members and task completion progress.
- Existing browser-saved projects and tasks are imported into the shared workspace the first time each member signs in after this update.
- Members can set their availability to **On a short break** and clear it when they return. The status is shared with the team and stays set until changed.
- Members can add or remove a profile photo from the avatar button in the top bar. Photos are resized in the browser and shared with the team.
- Schedule leave from the Calendar. It appears on the shared calendar immediately and changes the member's team status to **On leave** automatically on the planned date, using the configured company timezone.
- On the home or Team page, use **Set current work** to share project names and what you are working on. Select a member card to see their shared work details, attendance, and daily report.
- From December 1 through 26, subtle snowfall decorates the LSD workspace; the snowfall animation is disabled for users who prefer reduced motion.

## Shared and local data

- Shared in SQLite locally, or in Supabase PostgreSQL when `DATABASE_URL` is configured: accounts, live online status, leave and availability status, work sessions, daily reports, group events, projects, project memberships, shared tasks, and each member's shared current-work status.
- Local to each member's browser: personal calendar events, time entries, goals, and theme preference. Current project/task details shown on team cards are the text each member shares with **Set current work**.
- Local SQLite data is stored at `data/lsd-tracker.sqlite`; keep the `data` folder backed up. It is excluded from source control and is not copied to Supabase automatically.
- WhatsApp reminders open a pre-filled message; automatic delivery requires an official WhatsApp Business integration.

## Advertisements

- Adsterra display banners load only on the signed-in Overview page. The 468×60 desktop and 320×50 mobile units run in a sandboxed frame on a separate origin; clicking a banner can open its destination in a new tab. Popunder and Social Bar units are not used. Adsterra may collect browser/device information under its own policies when the banner loads.
- Deploy the isolated ad-frame Worker with `npx wrangler deploy --config wrangler.ads.jsonc` before deploying the tracker with `npm run deploy:cloudflare`.
