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

## Deploy for free with Supabase and Render

The app uses local SQLite by default. When `DATABASE_URL` is set, it creates and uses the shared PostgreSQL schema in Supabase instead. Existing local SQLite data is not copied automatically.

1. Create a Supabase project and copy its PostgreSQL **Session pooler** connection string from the dashboard's **Connect** dialog. Use Session mode for Render's long-running Node server; do not use Transaction mode.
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
- Calendar views include day, week, month, quarter, and year. The Work report follows the selected date range and can be downloaded as CSV.
- Members can add or remove a profile photo from the avatar button in the top bar. Photos are resized in the browser and shared with the team.
- Schedule leave from the Calendar. It appears on the shared calendar immediately and changes the member's team status to **On leave** automatically on the planned date, using the configured company timezone.
- On the home or Team page, use **Set current work** to share project names and what you are working on. Select a member card to see their shared work details, attendance, and daily report.
- From December 1 through 26, subtle snowfall decorates the LSD workspace; the snowfall animation is disabled for users who prefer reduced motion.

## Shared and local data

- Shared in SQLite locally, or in Supabase PostgreSQL when `DATABASE_URL` is configured: accounts, live online status, today's leave status, work sessions, daily reports, group events, and each member's shared current-work status.
- Local to each member's browser: tasks, projects, personal calendar events, time entries, goals, and theme preference. Current project/task details shown on team cards are the text each member shares with **Set current work**.
- Local SQLite data is stored at `data/lsd-tracker.sqlite`; keep the `data` folder backed up. It is excluded from source control and is not copied to Supabase automatically.
- WhatsApp reminders open a pre-filled message; automatic delivery requires an official WhatsApp Business integration.
