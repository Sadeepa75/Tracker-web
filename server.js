const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { createDatabase } = require("./database");

const ROOT = __dirname;
const STATIC_ROOT = path.join(ROOT, "public");
const DB_PATH = process.env.LSD_DB_PATH
  ? path.resolve(process.env.LSD_DB_PATH)
  : path.join(ROOT, "data", "lsd-tracker.sqlite");
const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || "0.0.0.0";
const SESSION_DAYS = 7;
const SESSION_COOKIE = "lsd_session";
const TIME_ZONE = process.env.APP_TIMEZONE || "Asia/Colombo";
if (process.env.NODE_ENV === "production" && !process.env.DATABASE_URL) {
  throw new Error("DATABASE_URL must be configured for production.");
}
if (process.env.NODE_ENV === "production" && (!process.env.REGISTRATION_CODE || process.env.REGISTRATION_CODE.length < 16 || process.env.REGISTRATION_CODE.length > 128)) {
  throw new Error("REGISTRATION_CODE must be set to 16-128 characters for production.");
}
const database = createDatabase({
  connectionString: process.env.DATABASE_URL,
  sqlitePath: DB_PATH
});
const MIME_TYPES = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".svg": "image/svg+xml"
};
const sseClients = new Set();
const liveUsers = new Map();
const loginAttempts = new Map();

function todayKey() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(new Date());
}

function validDateKey(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

function dateRange(from, to) {
  if (!validDateKey(from) || !validDateKey(to) || from > to) return null;
  const days = (Date.parse(`${to}T00:00:00.000Z`) - Date.parse(`${from}T00:00:00.000Z`)) / 86_400_000;
  return days <= 365 ? { from, to } : null;
}

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

async function postgresPasswordHash(password, database) {
  const result = await database.prepare(`
    SELECT 'pgcrypto-bcrypt$' ||
      extensions.crypt(encode(extensions.digest(?, 'sha256'), 'hex'), extensions.gen_salt('bf', 12)) AS hash
  `).get(password);
  if (!result?.hash) throw new Error("PostgreSQL password hashing is unavailable.");
  return result.hash;
}

async function hashPasswordForExistingAccount(password, salt, database) {
  return process.env.DATABASE_URL
    ? postgresPasswordHash(password, database)
    : crypto.scryptSync(password, salt, 64).toString("hex");
}

async function verifyPassword(password, salt, storedHash, database) {
  if (String(storedHash || "").startsWith("pgcrypto-bcrypt$")) {
    const hash = storedHash.slice("pgcrypto-bcrypt$".length);
    const result = await database.prepare(`
      SELECT extensions.crypt(encode(extensions.digest(?, 'sha256'), 'hex'), ?) = ? AS verified
    `).get(password, hash, hash);
    return result?.verified === true;
  }
  if (!storedHash && process.env.DATABASE_URL) {
    await postgresPasswordHash(password, database);
    return false;
  }
  const candidateHash = crypto.scryptSync(password, salt, 64);
  const expectedHash = Buffer.from(storedHash || "", "hex");
  return expectedHash.length === candidateHash.length && crypto.timingSafeEqual(candidateHash, expectedHash);
}

function parseCookies(header = "") {
  return Object.fromEntries(header.split(";").map(part => {
    const separator = part.indexOf("=");
    if (separator < 0) return ["", ""];
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try {
      return [key, decodeURIComponent(value)];
    } catch {
      return [key, ""];
    }
  }).filter(([key]) => key));
}

function sendJson(response, status, body, extraHeaders = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders
  });
  response.end(JSON.stringify(body));
}

function sendError(response, status, message) {
  sendJson(response, status, { error: message });
}

async function readJson(request, maxBytes = 16_384) {
  let input = "";
  for await (const chunk of request) {
    input += chunk;
    if (Buffer.byteLength(input, "utf8") > maxBytes) {
      const error = new Error("Request body is too large.");
      error.status = 413;
      throw error;
    }
  }
  if (!input) return {};
  try {
    return JSON.parse(input);
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.status = 400;
    throw error;
  }
}

function safeUser(user) {
  return { id: user.id, name: user.name, avatar: user.avatar || "" };
}

function validAvatarData(value) {
  if (typeof value !== "string" || value.length > 700_000) return null;
  const match = /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return null;
  const [, format, encoded] = match;
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.length > 512 * 1024 || bytes.toString("base64") !== encoded) return null;
  const validSignature = format === "png"
    ? bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : format === "jpeg"
      ? bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
  if (!validSignature) return null;
  return `data:image/${format};base64,${encoded}`;
}

function cookieHeader(token, request) {
  const trustedHttps = process.env.TRUST_PROXY === "1" && request.headers["x-forwarded-proto"] === "https";
  const secure = request.socket.encrypted || trustedHttps ? "; Secure" : "";
  return `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_DAYS * 86400}${secure}`;
}

function clearSessionCookie(request) {
  const trustedHttps = process.env.TRUST_PROXY === "1" && request.headers["x-forwarded-proto"] === "https";
  const secure = request.socket.encrypted || trustedHttps ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure}`;
}

function clientAddress(request) {
  if (process.env.TRUST_PROXY === "1" && typeof request.headers["x-forwarded-for"] === "string") {
    const forwardedAddress = request.headers["x-forwarded-for"].split(",")[0].trim();
    if (forwardedAddress) return forwardedAddress;
  }
  return request.socket.remoteAddress || "unknown";
}

async function createSession(userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + SESSION_DAYS * 86400_000;
  await database.prepare("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(token), userId, expiresAt);
  return token;
}

async function authenticate(request) {
  const token = parseCookies(request.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;
  const session = await database.prepare(`
    SELECT users.id, users.name, users.avatar, sessions.token_hash, sessions.expires_at
    FROM sessions JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(hashToken(token), Date.now());
  if (!session) return null;
  return { id: session.id, name: session.name, tokenHash: session.token_hash, expiresAt: session.expires_at };
}

async function sessionFromRequest(request) {
  const user = await authenticate(request);
  if (!user) return null;
  request.user = user;
  return user;
}

async function requireUser(request, response) {
  const user = await sessionFromRequest(request);
  if (!user) {
    sendError(response, 401, "Please sign in to continue.");
    return null;
  }
  return user;
}

function elapsedHours(startedAt, endedAt = new Date().toISOString()) {
  const milliseconds = Date.parse(endedAt) - Date.parse(startedAt);
  return Math.max(0, milliseconds / 3_600_000);
}

async function workDaySummary(userId, workDate = todayKey()) {
  const sessions = await database.prepare(`
    SELECT id, started_at AS "startedAt", ended_at AS "endedAt"
    FROM work_sessions
    WHERE user_id = ? AND work_date = ?
    ORDER BY started_at DESC
  `).all(userId, workDate);
  const hours = sessions.reduce((sum, session) => sum + elapsedHours(session.startedAt, session.endedAt || undefined), 0);
  const activeSession = sessions.find(session => !session.endedAt) || null;
  const report = await database.prepare(`
    SELECT summary, updated_at AS "updatedAt"
    FROM daily_reports WHERE user_id = ? AND work_date = ?
  `).get(userId, workDate) || null;
  return {
    sessions,
    totalHours: Math.round(hours * 100) / 100,
    activeSession,
    report
  };
}

async function teamSnapshot() {
  const workDate = todayKey();
  const members = await database.prepare("SELECT id, name, avatar FROM users ORDER BY LOWER(name)").all();
  return Promise.all(members.map(async member => {
    const [day, leave, workStatus] = await Promise.all([
      workDaySummary(member.id, workDate),
      database.prepare("SELECT note FROM leave_days WHERE user_id = ? AND work_date = ?").get(member.id, workDate),
      database.prepare('SELECT projects, current_task AS "currentTask" FROM member_work_status WHERE user_id = ?').get(member.id)
    ]);
    return {
      ...safeUser(member),
      online: liveUsers.has(member.id),
      onLeave: Boolean(leave),
      leaveNote: leave?.note || "",
      todayHours: day.totalHours,
      workStartedAt: day.activeSession?.startedAt || null,
      workSessions: day.sessions,
      report: day.report?.summary || "",
      projects: workStatus?.projects || "",
      currentTask: workStatus?.currentTask || ""
    };
  }));
}

function broadcastTeam() {
  const payload = `event: team-updated\ndata: {}\n\n`;
  for (const response of sseClients) {
    if (!response.destroyed) response.write(payload);
  }
}

function broadcastGroupEvent(event) {
  const payload = `event: group-event\ndata: ${JSON.stringify(event)}\n\n`;
  for (const response of sseClients) {
    if (!response.destroyed) response.write(payload);
  }
}

function setPresence(userId, online) {
  const currentCount = liveUsers.get(userId) || 0;
  const nextCount = online ? currentCount + 1 : Math.max(0, currentCount - 1);
  if (nextCount === 0) liveUsers.delete(userId);
  else liveUsers.set(userId, nextCount);
  if ((currentCount === 0) !== (nextCount === 0)) broadcastTeam();
}

function loginIsLimited(address) {
  const now = Date.now();
  const attempts = loginAttempts.get(address) || { count: 0, resetAt: now + 60_000 };
  if (attempts.resetAt <= now) {
    loginAttempts.delete(address);
    return false;
  }
  return attempts.count >= 10;
}

function recordLoginFailure(address) {
  const now = Date.now();
  const attempts = loginAttempts.get(address);
  if (!attempts || attempts.resetAt <= now) {
    loginAttempts.set(address, { count: 1, resetAt: now + 60_000 });
    return;
  }
  attempts.count += 1;
}

function clearLoginFailures(address) {
  loginAttempts.delete(address);
}

function validateCredentials(name, password) {
  if (typeof name !== "string" || name.trim().length < 2 || name.trim().length > 60) {
    return "Name must be between 2 and 60 characters.";
  }
  if (typeof password !== "string" || password.length < 10 || password.length > 200) {
    return "Password must be between 10 and 200 characters.";
  }
  return null;
}

function registrationCodeError(suppliedCode) {
  const expectedCode = process.env.REGISTRATION_CODE;
  if (!expectedCode) {
    return process.env.DATABASE_URL
      ? "Account registration is not configured. Ask the administrator to set the team invitation code."
      : null;
  }
  if (typeof suppliedCode !== "string" || suppliedCode.length > 128) {
    return "Enter the team invitation code.";
  }
  const supplied = Buffer.from(suppliedCode, "utf8");
  const expected = Buffer.from(expectedCode, "utf8");
  return supplied.length === expected.length && crypto.timingSafeEqual(supplied, expected)
    ? null
    : "The team invitation code is incorrect.";
}

async function issuePasswordResetCode(name) {
  const normalizedName = typeof name === "string" ? name.trim() : "";
  if (normalizedName.length < 2 || normalizedName.length > 60) {
    throw new Error('Usage: npm run reset-password -- "Member Name"');
  }
  const user = await database.prepare("SELECT id, name, password_hash FROM users WHERE LOWER(name) = LOWER(?)").get(normalizedName);
  if (!user) throw new Error(`No account exists with the name "${normalizedName}".`);

  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = Date.now() + 15 * 60_000;
  await database.prepare(`
    INSERT INTO password_reset_tokens(user_id, token_hash, expires_at) VALUES (?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET token_hash = excluded.token_hash, expires_at = excluded.expires_at
  `).run(user.id, hashToken(token), expiresAt);
  console.log(`One-time reset code for ${user.name}: ${token}`);
  console.log("This code expires in 15 minutes. Share it privately with the member.");
}

function serveStatic(request, response) {
  const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
  const requestedPath = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
  const filePath = path.resolve(STATIC_ROOT, `.${requestedPath}`);
  if (!filePath.startsWith(`${STATIC_ROOT}${path.sep}`) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    sendError(response, 404, "Not found.");
    return;
  }
  response.writeHead(200, {
    "Content-Type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream",
    "Cache-Control": "no-cache",
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'self'; frame-ancestors 'none'"
  });
  fs.createReadStream(filePath).pipe(response);
}

async function handleApi(request, response, url) {
  if (request.method === "GET" && url.pathname === "/api/health") {
    await database.prepare("SELECT 1").get();
    sendJson(response, 200, { ok: true });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/me") {
    const user = await sessionFromRequest(request);
    sendJson(response, 200, { user: user ? safeUser(user) : null });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/reset-password") {
    const address = clientAddress(request);
    if (loginIsLimited(address)) {
      sendError(response, 429, "Too many reset attempts. Try again in a minute.");
      return;
    }
    const body = await readJson(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = body.password;
    const validationError = validateCredentials(name, password);
    if (validationError) {
      sendError(response, 400, validationError);
      return;
    }

    const token = typeof body.resetToken === "string" && body.resetToken.length <= 128 ? body.resetToken.trim() : "";
    const user = await database.prepare("SELECT id FROM users WHERE LOWER(name) = LOWER(?)").get(name);
    const reset = user
      ? await database.prepare("SELECT token_hash, expires_at FROM password_reset_tokens WHERE user_id = ?").get(user.id)
      : null;
    const suppliedHash = Buffer.from(hashToken(token), "hex");
    const storedHash = reset ? Buffer.from(reset.token_hash, "hex") : Buffer.alloc(32);
    const tokenMatches = crypto.timingSafeEqual(suppliedHash, storedHash);
    if (!reset || !tokenMatches || reset.expires_at <= Date.now()) {
      recordLoginFailure(address);
      sendError(response, 400, "The reset code is invalid or expired.");
      return;
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const passwordHash = await hashPasswordForExistingAccount(password, salt, database);
    await database.transaction(async transaction => {
      await transaction.prepare("UPDATE users SET password_salt = ?, password_hash = ? WHERE id = ?")
        .run(salt, passwordHash, user.id);
      await transaction.prepare("DELETE FROM password_reset_tokens WHERE user_id = ?").run(user.id);
      await transaction.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
    });
    clearLoginFailures(address);
    for (const stream of sseClients) {
      if (stream.userId === user.id) {
        stream.write("event: session-expired\ndata: {}\n\n");
        stream.end();
      }
    }
    sendJson(response, 200, { ok: true });
    return;
  }

  if (request.method === "POST" && (url.pathname === "/api/auth/register" || url.pathname === "/api/auth/login")) {
    const address = clientAddress(request);
    if (loginIsLimited(address)) {
      sendError(response, 429, "Too many sign-in attempts. Try again in a minute.");
      return;
    }
    const body = await readJson(request);
    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = body.password;
    const validationError = validateCredentials(name, password);
    if (validationError) {
      sendError(response, 400, validationError);
      return;
    }

    if (url.pathname === "/api/auth/register") {
      const codeError = registrationCodeError(body.inviteCode);
      if (codeError) {
        sendError(response, process.env.DATABASE_URL && !process.env.REGISTRATION_CODE ? 503 : 403, codeError);
        return;
      }
      const salt = crypto.randomBytes(16).toString("hex");
      const passwordHash = process.env.DATABASE_URL
        ? await postgresPasswordHash(password, database)
        : crypto.scryptSync(password, salt, 64).toString("hex");
      try {
        const result = await database.prepare("INSERT INTO users(name, password_salt, password_hash, created_at) VALUES (?, ?, ?, ?) RETURNING id")
          .get(name, salt, passwordHash, new Date().toISOString());
        const user = { id: Number(result.id), name, avatar: "" };
        const token = await createSession(user.id);
        clearLoginFailures(address);
        sendJson(response, 201, { user }, { "Set-Cookie": cookieHeader(token, request) });
        broadcastTeam();
      } catch (error) {
        if (error.code === "23505" || error.message.includes("UNIQUE constraint failed: users.name")) {
          sendError(response, 409, "That name already has an account. Sign in instead.");
          return;
        }
        throw error;
      }
      return;
    }

    const user = await database.prepare("SELECT id, name, avatar, password_salt, password_hash FROM users WHERE LOWER(name) = LOWER(?)").get(name);
    const passwordMatches = await verifyPassword(password, user?.password_salt || "lsd-invalid-login-salt", user?.password_hash || "", database);
    if (!user || !passwordMatches) {
      recordLoginFailure(address);
      sendError(response, 401, "Name or password is incorrect.");
      return;
    }
    clearLoginFailures(address);
    const token = await createSession(user.id);
    sendJson(response, 200, { user: safeUser(user) }, { "Set-Cookie": cookieHeader(token, request) });
    return;
  }

  if (request.method === "POST" && url.pathname === "/api/auth/logout") {
    const user = await sessionFromRequest(request);
    if (user) {
      await database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(user.tokenHash);
      for (const stream of sseClients) {
        if (stream.userId === user.id) {
          stream.write("event: session-expired\ndata: {}\n\n");
          stream.end();
        }
      }
    }
    sendJson(response, 200, { ok: true }, { "Set-Cookie": clearSessionCookie(request) });
    return;
  }

  const user = await requireUser(request, response);
  if (!user) return;

  if (request.method === "POST" && url.pathname === "/api/profile/avatar") {
    const body = await readJson(request, 720_000);
    if (typeof body.avatar !== "string") {
      sendError(response, 400, "Choose a JPG, PNG, or WebP profile photo.");
      return;
    }
    const avatar = body.avatar === "" ? "" : validAvatarData(body.avatar);
    if (avatar === null) {
      sendError(response, 400, "The profile photo must be a valid JPG, PNG, or WebP image under 512 KB.");
      return;
    }
    await database.prepare("UPDATE users SET avatar = ? WHERE id = ?").run(avatar, user.id);
    const updatedUser = await database.prepare("SELECT id, name, avatar FROM users WHERE id = ?").get(user.id);
    sendJson(response, 200, { user: safeUser(updatedUser) });
    broadcastTeam();
    return;
  }

  if (request.method === "GET" && url.pathname === "/api/team") {
    sendJson(response, 200, { members: await teamSnapshot() });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/leave-days") {
    const range = dateRange(url.searchParams.get("from"), url.searchParams.get("to"));
    if (!range) {
      sendError(response, 400, "Provide a valid date range no longer than one year.");
      return;
    }
    const leaves = await database.prepare(`
      SELECT leave_days.user_id AS "userId", users.name, leave_days.work_date AS date, leave_days.note
      FROM leave_days JOIN users ON users.id = leave_days.user_id
      WHERE leave_days.work_date BETWEEN ? AND ?
      ORDER BY leave_days.work_date, LOWER(users.name)
    `).all(range.from, range.to);
    sendJson(response, 200, { leaves });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/group-events") {
    const range = dateRange(url.searchParams.get("from"), url.searchParams.get("to"));
    if (!range) {
      sendError(response, 400, "Provide a valid date range no longer than one year.");
      return;
    }
    const events = await database.prepare(`
      SELECT group_events.id, group_events.title, group_events.event_date AS date,
        group_events.event_time AS time, group_events.type, users.id AS "createdById",
        users.name AS "createdBy", group_events.created_at AS "createdAt"
      FROM group_events JOIN users ON users.id = group_events.created_by
      WHERE group_events.event_date BETWEEN ? AND ?
      ORDER BY group_events.event_date, group_events.event_time, group_events.id
    `).all(range.from, range.to);
    sendJson(response, 200, { events });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/group-events") {
    const body = await readJson(request);
    const title = typeof body.title === "string" ? body.title.trim() : "";
    const date = body.date;
    const time = body.time;
    const type = body.type;
    const allowedTypes = ["Meeting", "Deadline", "Focus time", "Out of office", "Planning", "Other"];
    if (!title || title.length > 100 || !validDateKey(date) || typeof time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !allowedTypes.includes(type)) {
      sendError(response, 400, "Enter a title, valid date and time, and event type.");
      return;
    }
    const createdAt = new Date().toISOString();
    const result = await database.prepare(`
      INSERT INTO group_events(title, event_date, event_time, type, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      RETURNING id
    `).get(title, date, time, type, user.id, createdAt);
    const groupEvent = {
      id: Number(result.id),
      title,
      date,
      time,
      type,
      createdById: user.id,
      createdBy: user.name,
      createdAt
    };
    sendJson(response, 201, { event: groupEvent });
    broadcastGroupEvent(groupEvent);
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/reports/range") {
    const range = dateRange(url.searchParams.get("from"), url.searchParams.get("to"));
    if (!range) {
      sendError(response, 400, "Provide a valid report range no longer than one year.");
      return;
    }
    const members = (await database.prepare("SELECT id, name, avatar FROM users ORDER BY LOWER(name)").all())
      .map(member => ({ ...safeUser(member), hours: 0, sessions: 0, workDays: 0, reports: [] }));
    const byId = new Map(members.map(member => [member.id, member]));
    const workedDays = new Map(members.map(member => [member.id, new Set()]));
    const sessions = await database.prepare(`
      SELECT user_id AS "userId", work_date AS date, started_at AS "startedAt", ended_at AS "endedAt"
      FROM work_sessions
      WHERE work_date BETWEEN ? AND ?
    `).all(range.from, range.to);
    for (const session of sessions) {
      const member = byId.get(session.userId);
      if (!member) continue;
      member.hours += elapsedHours(session.startedAt, session.endedAt || undefined);
      member.sessions += 1;
      workedDays.get(session.userId).add(session.date);
    }
    const reports = await database.prepare(`
      SELECT user_id AS "userId", work_date AS date, summary
      FROM daily_reports
      WHERE work_date BETWEEN ? AND ?
      ORDER BY work_date
    `).all(range.from, range.to);
    for (const report of reports) {
      const member = byId.get(report.userId);
      if (member) member.reports.push({ date: report.date, summary: report.summary });
    }
    for (const member of members) {
      member.hours = Math.round(member.hours * 100) / 100;
      member.workDays = workedDays.get(member.id).size;
    }
    const groupEvents = await database.prepare("SELECT COUNT(*) AS count FROM group_events WHERE event_date BETWEEN ? AND ?").get(range.from, range.to);
    sendJson(response, 200, {
      ...range,
      members,
      totalHours: Math.round(members.reduce((sum, member) => sum + member.hours, 0) * 100) / 100,
      totalSessions: members.reduce((sum, member) => sum + member.sessions, 0),
      reportCount: reports.length,
      groupEventCount: Number(groupEvents.count)
    });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/work/status") {
    const body = await readJson(request);
    const projects = typeof body.projects === "string" ? body.projects.trim() : null;
    const currentTask = typeof body.currentTask === "string" ? body.currentTask.trim() : null;
    if (projects === null || projects.length > 300 || currentTask === null || currentTask.length > 500) {
      sendError(response, 400, "Projects must be at most 300 characters and current work at most 500 characters.");
      return;
    }
    await database.prepare(`
      INSERT INTO member_work_status(user_id, projects, current_task, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET
        projects = excluded.projects, current_task = excluded.current_task, updated_at = excluded.updated_at
    `).run(user.id, projects, currentTask, new Date().toISOString());
    sendJson(response, 200, { members: await teamSnapshot() });
    broadcastTeam();
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/work/today") {
    sendJson(response, 200, await workDaySummary(user.id));
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/work/start") {
    const current = await database.prepare("SELECT id FROM work_sessions WHERE user_id = ? AND ended_at IS NULL").get(user.id);
    const leave = await database.prepare("SELECT 1 FROM leave_days WHERE user_id = ? AND work_date = ?").get(user.id, todayKey());
    if (leave) {
      sendError(response, 409, "You are marked as on leave today. Clear your leave status before starting work.");
      return;
    }
    if (current) {
      sendError(response, 409, "Your work session is already running.");
      return;
    }
    await database.prepare("INSERT INTO work_sessions(user_id, work_date, started_at) VALUES (?, ?, ?)")
      .run(user.id, todayKey(), new Date().toISOString());
    sendJson(response, 201, await workDaySummary(user.id));
    broadcastTeam();
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/work/end") {
    const current = await database.prepare("SELECT id FROM work_sessions WHERE user_id = ? AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1").get(user.id);
    if (!current) {
      sendError(response, 409, "There is no active work session to end.");
      return;
    }
    await database.prepare("UPDATE work_sessions SET ended_at = ? WHERE id = ?").run(new Date().toISOString(), current.id);
    sendJson(response, 200, await workDaySummary(user.id));
    broadcastTeam();
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/leave") {
    const body = await readJson(request);
    if (typeof body.onLeave !== "boolean") {
      sendError(response, 400, "Leave status must be true or false.");
      return;
    }
    const workDate = body.date === undefined ? todayKey() : body.date;
    if (!validDateKey(workDate) || workDate < todayKey()) {
      sendError(response, 400, "Leave must be scheduled for today or a future date.");
      return;
    }
    if (body.onLeave) {
      const activeSession = workDate === todayKey()
        ? await database.prepare("SELECT id FROM work_sessions WHERE user_id = ? AND ended_at IS NULL").get(user.id)
        : null;
      if (activeSession) {
        sendError(response, 409, "End your active work session before marking yourself on leave.");
        return;
      }
      const note = typeof body.note === "string" ? body.note.trim().slice(0, 160) : "";
      await database.prepare("INSERT INTO leave_days(user_id, work_date, note, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, work_date) DO UPDATE SET note = excluded.note, updated_at = excluded.updated_at")
        .run(user.id, workDate, note, new Date().toISOString());
    } else {
      await database.prepare("DELETE FROM leave_days WHERE user_id = ? AND work_date = ?").run(user.id, workDate);
    }
    sendJson(response, 200, { members: await teamSnapshot() });
    broadcastTeam();
    const leaveUpdate = { userId: user.id, date: workDate, onLeave: body.onLeave };
    const leavePayload = `event: leave-updated\ndata: ${JSON.stringify(leaveUpdate)}\n\n`;
    for (const stream of sseClients) {
      if (!stream.destroyed) stream.write(leavePayload);
    }
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/reports/today") {
    const body = await readJson(request);
    if (typeof body.summary !== "string" || body.summary.trim().length > 2000) {
      sendError(response, 400, "The daily report must be no more than 2,000 characters.");
      return;
    }
    const summary = body.summary.trim();
    const workDate = todayKey();
    await database.prepare("INSERT INTO daily_reports(user_id, work_date, summary, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, work_date) DO UPDATE SET summary = excluded.summary, updated_at = excluded.updated_at")
      .run(user.id, workDate, summary, new Date().toISOString());
    sendJson(response, 200, await workDaySummary(user.id, workDate));
    broadcastTeam();
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/events") {
    const responseUser = user;
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no"
    });
    response.write("event: connected\ndata: {}\n\n");
    response.userId = responseUser.id;
    sseClients.add(response);
    setPresence(responseUser.id, true);
    const heartbeat = setInterval(() => {
      if (response.destroyed) return;
      response.write(": heartbeat\n\n");
      if (responseUser.expiresAt <= Date.now()) {
        response.write("event: session-expired\ndata: {}\n\n");
        response.end();
      }
    }, 20_000);
    response.on("close", () => {
      clearInterval(heartbeat);
      sseClients.delete(response);
      setPresence(responseUser.id, false);
    });
    return;
  }

  sendError(response, 404, "API route not found.");
}

const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
      return;
    }
    if (request.method !== "GET" && request.method !== "HEAD") {
      sendError(response, 405, "Method not allowed.");
      return;
    }
    serveStatic(request, response);
  } catch (error) {
    console.error("Request failed:", error);
    if (!response.headersSent) sendError(response, error.status || 500, error.status ? error.message : "The server could not complete the request.");
    else response.destroy();
  }
});

async function main() {
  await database.initialize();
  if (process.argv[2] === "reset-password") {
    try {
      await issuePasswordResetCode(process.argv[3]);
    } catch (error) {
      console.error(error.message);
      process.exitCode = 1;
    } finally {
      await database.close();
    }
    return;
  }

  let lastStatusDate = todayKey();
  const dateChangeTimer = setInterval(() => {
    const currentDate = todayKey();
    if (currentDate !== lastStatusDate) {
      lastStatusDate = currentDate;
      broadcastTeam();
    }
  }, 60_000);
  dateChangeTimer.unref();
  server.listen(PORT, HOST, () => {
    console.log(`LSD tracker listening on http://${HOST}:${PORT} (timezone: ${TIME_ZONE})`);
  });

  const cleanup = setInterval(() => {
    Promise.all([
      database.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now()),
      database.prepare("DELETE FROM password_reset_tokens WHERE expires_at <= ?").run(Date.now())
    ]).then(() => {
      const now = Date.now();
      for (const [address, attempts] of loginAttempts) {
        if (attempts.resetAt <= now) loginAttempts.delete(address);
      }
      broadcastTeam();
    }).catch(error => console.error("Session cleanup failed:", error));
  }, 60_000);
  cleanup.unref();

  let stopping = false;
  function shutdown() {
    if (stopping) return;
    stopping = true;
    clearInterval(cleanup);
    clearInterval(dateChangeTimer);
    for (const response of sseClients) response.end();
    server.close(async () => {
      try {
        await database.close();
        process.exit(0);
      } catch (error) {
        console.error("Database shutdown failed:", error);
        process.exit(1);
      }
    });
    setTimeout(() => process.exit(1), 5_000).unref();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch(error => {
  console.error("Server startup failed:", error);
  database.close().catch(closeError => console.error("Database shutdown failed:", closeError))
    .finally(() => { process.exitCode = 1; });
});
