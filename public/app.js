const STORAGE_KEY = "lsd-team-tracker-v1";
const seed = {
  tasks: [],
  projects: [],
  events: [],
  attendance: [],
  timeEntries: [],
  goals: []
};

function loadState(userId) {
  try {
    const saved = localStorage.getItem(`${STORAGE_KEY}:${userId}`);
    if (!saved) return structuredClone(seed);
    const parsed = JSON.parse(saved);
    return { ...structuredClone(seed), ...parsed };
  } catch (error) {
    console.error("Could not load saved tracker data.", error);
    return structuredClone(seed);
  }
}

let state = structuredClone(seed);
let people = [];
let currentUser = null;
let workday = { sessions: [], totalHours: 0, activeSession: null, report: null };
let eventSource = null;
let activeView = "dashboard";
let taskFilter = "All";
let selectedCalendarDate = toDateKey(new Date());
let calendarView = "month";
let calendarReport = null;
let calendarReportRange = "";
let calendarLoadError = "";
let calendarRequestId = 0;
let reportPeriod = "week";
let reportScope = "team";
let reportAnchorDate = toDateKey(new Date());
let reportSlide = 0;
let presentationReport = null;
let presentationReportRange = "";
let presentationReportError = "";
let presentationReportRequestId = 0;
let groupEvents = [];
let lmsStatus = null;
let lmsStatusLoading = false;
let leaveDays = [];
let profileAvatarDraft = "";
let timerSeconds = 0;
let timerStartedAt = null;
let toastTimeout;

const page = document.getElementById("page-content");
const dashboardAd = document.getElementById("dashboard-ad");
const dashboardAdFrame = document.getElementById("dashboard-ad-frame");
const adViewport = window.matchMedia("(max-width: 850px)");
let activeAdFormat = "";
const sectionTitles = {
  dashboard: "Overview", tasks: "Project tasks", projects: "Projects", calendar: "Calendar",
  attendance: "Attendance", reports: "Reports", time: "Time tracking", performance: "Performance", team: "Team"
};
const colors = { indigo: "#7770da", peach: "#e99170", blue: "#5c91c5", green: "#43a882", pink: "#c775a1" };

function saveState() {
  if (!currentUser) return;
  localStorage.setItem(`${STORAGE_KEY}:${currentUser.id}`, JSON.stringify(state));
}
function toDateKey(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function formatShortDate(value) {
  return new Date(`${value}T12:00:00`).toLocaleDateString("en", { month: "short", day: "numeric" });
}
function formatLongDate(value) {
  return new Date(`${value}T12:00:00`).toLocaleDateString("en", { weekday: "long", month: "long", day: "numeric" });
}
function calendarDateRange() {
  const anchor = new Date(`${selectedCalendarDate}T12:00:00`);
  let start;
  let end;
  if (calendarView === "day") {
    start = anchor;
    end = anchor;
  } else if (calendarView === "week") {
    start = new Date(anchor);
    start.setDate(start.getDate() - start.getDay());
    end = new Date(start);
    end.setDate(end.getDate() + 6);
  } else if (calendarView === "month") {
    start = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    end = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  } else if (calendarView === "quarter") {
    const firstMonth = Math.floor(anchor.getMonth() / 3) * 3;
    start = new Date(anchor.getFullYear(), firstMonth, 1);
    end = new Date(anchor.getFullYear(), firstMonth + 3, 0);
  } else {
    start = new Date(anchor.getFullYear(), 0, 1);
    end = new Date(anchor.getFullYear(), 11, 31);
  }
  return { from: toDateKey(start), to: toDateKey(end) };
}
function calendarRangeLabel() {
  const range = calendarDateRange();
  if (calendarView === "day") return formatLongDate(range.from);
  if (calendarView === "month") return new Date(`${range.from}T12:00:00`).toLocaleDateString("en", { month: "long", year: "numeric" });
  if (calendarView === "quarter") {
    const month = new Date(`${range.from}T12:00:00`).getMonth();
    return `Q${Math.floor(month / 3) + 1} ${range.from.slice(0, 4)}`;
  }
  if (calendarView === "year") return range.from.slice(0, 4);
  const dateOptions = { month: "short", day: "numeric", year: "numeric" };
  const start = new Date(`${range.from}T12:00:00`).toLocaleDateString("en", dateOptions);
  const end = new Date(`${range.to}T12:00:00`).toLocaleDateString("en", dateOptions);
  return `${start} – ${end}`;
}
function rangeEvents(from, to) {
  const leaves = leaveDays.map(leave => ({
    id: `${leave.userId}-${leave.date}`,
    title: `${leave.name} — Leave`,
    date: leave.date,
    time: "All day",
    type: "Leave",
    scope: "leave",
    userId: leave.userId,
    note: leave.note
  }));
  return [...state.events, ...groupEvents, ...leaves]
    .filter(event => event.date >= from && event.date <= to)
    .sort((a, b) => `${a.date}${a.time}`.localeCompare(`${b.date}${b.time}`));
}
function avatar(initials, color = "indigo", photo = "") {
  const image = photo ? `<img src="${escapeHTML(photo)}" alt="">` : escapeHTML(initials);
  return `<span class="avatar avatar-${color} ${photo ? "has-photo" : ""}" style="color:#fff;background:${colors[color] || colors.indigo}">${image}</span>`;
}
function memberFor(name) {
  return people.find(person => person.name === name) || {
    name,
    role: "Team member",
    initials: String(name || "?").split(/\s+/).map(part => part[0]).join("").slice(0, 2).toUpperCase(),
    color: "indigo",
    avatar: "",
    online: false,
    onLeave: false,
    todayHours: 0,
    report: "",
    availabilityStatus: "Available"
  };
}
function initialsFor(name) {
  return String(name || "?").split(/\s+/).map(part => part[0]).join("").slice(0, 2).toUpperCase();
}
async function apiRequest(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...options.headers
    }
  });
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    throw new Error("The server returned an invalid response.");
  }
  if (!response.ok) {
    const error = new Error(payload.error || "The request could not be completed.");
    error.status = response.status;
    throw error;
  }
  return payload;
}
async function refreshCalendarData(shouldRender = true) {
  const range = calendarDateRange();
  const requestId = ++calendarRequestId;
  const query = new URLSearchParams(range);
  calendarLoadError = "";
  calendarReport = null;
  calendarReportRange = `${range.from}:${range.to}`;
  const [eventData, reportData, leaveData] = await Promise.all([
    apiRequest(`/api/group-events?${query}`),
    apiRequest(`/api/reports/range?${query}`),
    apiRequest(`/api/leave-days?${query}`)
  ]);
  if (requestId !== calendarRequestId) return;
  const eventsById = new Map(groupEvents.map(groupEvent => [groupEvent.id, groupEvent]));
  for (const groupEvent of eventData.events) eventsById.set(groupEvent.id, { ...groupEvent, scope: "group" });
  groupEvents = [...eventsById.values()];
  leaveDays = [
    ...leaveDays.filter(leave => leave.date < range.from || leave.date > range.to),
    ...leaveData.leaves
  ];
  calendarReport = reportData;
  if (shouldRender && activeView === "calendar") render();
}
async function refreshUpcomingGroupEvents() {
  const from = toDateKey(new Date());
  const until = new Date();
  until.setDate(until.getDate() + 365);
  const query = new URLSearchParams({ from, to: toDateKey(until) });
  const [result, leaveResult] = await Promise.all([
    apiRequest(`/api/group-events?${query}`),
    apiRequest(`/api/leave-days?${query}`)
  ]);
  const eventsById = new Map(groupEvents.map(groupEvent => [groupEvent.id, groupEvent]));
  for (const groupEvent of result.events) eventsById.set(groupEvent.id, { ...groupEvent, scope: "group" });
  groupEvents = [...eventsById.values()];
  leaveDays = [
    ...leaveDays.filter(leave => leave.date < from || leave.date > toDateKey(until)),
    ...leaveResult.leaves
  ];
}
function loadCalendarData() {
  refreshCalendarData(activeView === "calendar").catch(error => {
    console.error("Could not load calendar data and reports.", error);
    calendarLoadError = error.message;
    if (activeView === "calendar") render();
    else showToast("Could not load shared calendar data.");
  });
}
function setTeamMembers(members) {
  const palette = ["indigo", "peach", "blue", "green", "pink"];
  people = members.map((member, index) => ({
    ...member,
    role: "Team member",
    initials: initialsFor(member.name),
    color: palette[(member.id - 1) % palette.length]
  }));
  currentUser = people.find(member => member.id === currentUser.id) || currentUser;
  const profileButton = document.querySelector(".profile-button");
  if (currentUser && profileButton) {
    profileButton.querySelector(".avatar").outerHTML = avatar(currentUser.initials || initialsFor(currentUser.name), currentUser.color, currentUser.avatar);
    profileButton.querySelector(".profile-copy strong").textContent = currentUser.name;
    profileButton.setAttribute("aria-label", `Sign out ${currentUser.name}`);
    profileButton.title = "Sign out";
    const topAvatar = document.querySelector(".top-avatar");
    topAvatar.innerHTML = currentUser.avatar
      ? `<img src="${escapeHTML(currentUser.avatar)}" alt="">`
      : escapeHTML(currentUser.initials || initialsFor(currentUser.name));
    topAvatar.title = "Edit profile photo";
    topAvatar.setAttribute("aria-label", "Edit profile photo");
  }
}
async function refreshSharedData(shouldRender = true) {
  const reportInput = document.getElementById("daily-report-text");
  const reportDraft = reportInput && document.activeElement === reportInput ? reportInput.value : null;
  const [teamData, dayData, projectData, taskData] = await Promise.all([
    apiRequest("/api/team"),
    apiRequest("/api/work/today"),
    apiRequest("/api/projects"),
    apiRequest("/api/tasks")
  ]);
  workday = dayData;
  state.projects = projectData.projects;
  state.tasks = taskData.tasks;
  state.attendance = dayData.sessions.map(session => ({
    id: session.id,
    date: toDateKey(new Date(session.startedAt)),
    in: session.startedAt,
    out: session.endedAt
  }));
  setTeamMembers(teamData.members);
  if (shouldRender) {
    render();
    if (reportDraft !== null) {
      const refreshedInput = document.getElementById("daily-report-text");
      if (refreshedInput) refreshedInput.value = reportDraft;
    }
  }
}
async function migrateLegacyWorkspace() {
  const migrationKey = `${STORAGE_KEY}:shared-work-migrated:${currentUser.id}`;
  if (localStorage.getItem(migrationKey) === "done") return;
  const projects = Array.isArray(state.projects) ? state.projects : [];
  const tasks = Array.isArray(state.tasks) ? state.tasks : [];
  if (!projects.length && !tasks.length) {
    localStorage.setItem(migrationKey, "done");
    return;
  }
  try {
    await apiRequest("/api/workspace/migrate", {
      method: "POST",
      body: JSON.stringify({ projects, tasks })
    });
    localStorage.setItem(migrationKey, "done");
  } catch (error) {
    console.error("Could not import previously saved projects and tasks.", error);
    showToast("Saved local projects/tasks could not be shared yet; they remain saved in this browser.");
  }
}
function startPresenceStream() {
  if (eventSource) eventSource.close();
  eventSource = new EventSource("/api/events");
  eventSource.addEventListener("team-updated", () => {
    refreshSharedData().then(() => {
      if (activeView === "reports") loadPresentationReport();
    }).catch(error => {
      console.error("Could not refresh team status.", error);
      showToast("Could not update team status. Check your connection.");
    });
  });
  eventSource.addEventListener("leave-updated", () => {
    refreshUpcomingGroupEvents().then(() => {
      if (activeView === "calendar") loadCalendarData();
      else render();
    }).catch(error => {
      console.error("Could not refresh the shared leave calendar.", error);
      showToast("Could not update the shared leave calendar.");
    });
  });
  eventSource.addEventListener("group-event", event => {
    let groupEvent;
    try {
      groupEvent = JSON.parse(event.data);
    } catch (error) {
      console.error("Could not read the shared calendar notification.", error);
      showToast("A team event arrived but could not be displayed.");
      return;
    }
    if (!groupEvents.some(item => item.id === groupEvent.id)) groupEvents.push({ ...groupEvent, scope: "group" });
    if (Number(groupEvent.createdById) !== currentUser.id) {
      showToast(`New group event: ${groupEvent.title}`);
      if ("Notification" in window && Notification.permission === "granted") {
        new Notification(`LSD team event: ${groupEvent.title}`, {
          body: `${formatLongDate(groupEvent.date)} at ${groupEvent.time} · added by ${groupEvent.createdBy}`
        });
      }
    }
    if (activeView === "calendar") loadCalendarData();
    else render();
  });
  eventSource.addEventListener("session-expired", () => {
    eventSource.close();
    currentUser = null;
    updateDashboardAd();
    document.getElementById("app-shell").hidden = true;
    document.getElementById("auth-screen").hidden = false;
    showAuthError("Your session expired. Please sign in again.");
  });
}
function showAuthError(message = "", isError = true) {
  const feedback = document.getElementById("auth-error");
  feedback.textContent = message;
  feedback.classList.toggle("auth-success", Boolean(message) && !isError);
}
async function enterApp(user) {
  currentUser = user;
  state = loadState(currentUser.id);
  try {
    await migrateLegacyWorkspace();
    await refreshSharedData(false);
  } catch (error) {
    currentUser = null;
    throw error;
  }
  try {
    await refreshCalendarData(false);
  } catch (error) {
    console.error("Could not load shared calendar data.", error);
    calendarLoadError = error.message;
  }
  try {
    await refreshUpcomingGroupEvents();
  } catch (error) {
    console.error("Could not load upcoming group events.", error);
    showToast("Could not load upcoming group events.");
  }
  document.getElementById("auth-screen").hidden = true;
  document.getElementById("app-shell").hidden = false;
  startPresenceStream();
  render();
  loadLmsStatus();
}
async function startApp() {
  try {
    const result = await apiRequest("/api/me");
    if (!result.user) {
      document.getElementById("auth-screen").hidden = false;
      document.getElementById("app-shell").hidden = true;
      return;
    }
    await enterApp(result.user);
  } catch (error) {
    if (error.status === 401) {
      document.getElementById("auth-screen").hidden = false;
      document.getElementById("app-shell").hidden = true;
      return;
    }
    console.error("Could not connect to LSD tracker.", error);
    document.getElementById("auth-screen").hidden = false;
    showAuthError("Could not connect to the LSD server. Try reloading this page.");
  }
}
function showToast(message) {
  const region = document.getElementById("toast-region");
  const toast = document.createElement("div");
  toast.className = "toast";
  toast.textContent = message;
  region.append(toast);
  window.setTimeout(() => toast.remove(), 3200);
}
function heading(title, subtitle, action = "") {
  return `<div class="page-heading"><div><div class="eyebrow">LSD TEAM</div><h1>${title}</h1><p class="page-subtitle">${subtitle}</p></div>${action ? `<div class="heading-actions">${action}</div>` : ""}</div>`;
}
function statCard(label, value, note, icon) {
  return `<article class="stat-card"><div class="stat-top"><span>${label}</span><span class="stat-icon">${icon}</span></div><div class="stat-value">${value}</div><div class="stat-note">${note}</div></article>`;
}
function taskRow(task) {
  const due = new Date(`${task.due}T12:00:00`);
  const overdue = task.status !== "Done" && due < new Date(new Date().toDateString());
  const assigned = memberFor(task.assignee);
  return `<div class="task-row" data-search="${escapeHTML(`${task.title} ${task.project} ${task.assignee}`.toLowerCase())}">
    <button class="task-check ${task.status === "Done" ? "done" : ""}" data-complete="${task.id}" ${task.isMember ? "" : "disabled"} aria-label="${task.status === "Done" ? "Reopen" : "Complete"} ${escapeHTML(task.title)}">${task.status === "Done" ? "✓" : ""}</button>
    <div><div class="task-title">${escapeHTML(task.title)}</div><div class="task-meta">${escapeHTML(task.project)} <span>·</span>${avatar(assigned.initials, assigned.color, assigned.avatar)}<span>${escapeHTML(assigned.name.split(" ")[0])}</span></div></div>
    <div><span class="priority ${escapeHTML(task.priority)}">${escapeHTML(task.priority)}</span><div class="task-date ${overdue ? "overdue" : ""}" style="margin-top:5px;text-align:right">${overdue ? "Overdue · " : ""}${formatShortDate(task.due)}</div></div>
  </div>`;
}
function agendaItem(event) {
  const date = new Date(`${event.date}T12:00:00`);
  return `<div class="agenda-item"><div class="agenda-date"><span>${date.toLocaleDateString("en", { weekday: "short" })}</span><strong>${date.getDate()}</strong></div><div class="agenda-copy"><strong>${escapeHTML(event.title)}</strong><small>${escapeHTML(event.time)} · ${escapeHTML(event.type)}</small></div><span class="agenda-color ${event.type.replaceAll(" ", "-")}"></span></div>`;
}
function progressRow(project) {
  return `<div class="progress-row"><span>${escapeHTML(project.name)}</span><div class="progress-track"><div class="progress-fill" style="width:${project.progress}%"></div></div><strong>${project.progress}%</strong></div>`;
}
function teamOverviewRow(person) {
  const presenceClass = person.onLeave ? "on-leave" : person.availabilityStatus === "On a short break" ? "on-break" : person.online ? "online" : "";
  const status = person.onLeave ? "On leave" : person.availabilityStatus === "On a short break" ? "On a short break" : person.online ? person.workStartedAt ? "Working" : "Online" : "Offline";
  return `<button class="team-overview-row" type="button" data-member-id="${person.id}">
    ${avatar(person.initials, person.color, person.avatar)}
    <span class="team-overview-copy"><strong>${escapeHTML(person.name)}</strong><small>${escapeHTML(currentWorkText(person, "No current work shared"))}</small></span>
    <span class="team-presence ${presenceClass}">${status}</span>
    <strong class="team-overview-hours">${Number(person.todayHours || 0).toFixed(1)}h</strong>
  </button>`;
}
async function loadLmsStatus() {
  if (!currentUser || lmsStatusLoading) return;
  lmsStatusLoading = true;
  try {
    lmsStatus = await apiRequest("/api/lms-status");
  } catch (error) {
    lmsStatus = { configured: true, error: error.message, monitors: [] };
  } finally {
    lmsStatusLoading = false;
  }
  if (activeView === "dashboard") {
    const panel = document.getElementById("lms-status-panel");
    if (panel) panel.outerHTML = lmsStatusPanel();
  }
}
function lmsStatusRow(monitor) {
  const labels = { up: "Up", down: "Down", paused: "Paused", pending: "Checking", unknown: "Unknown" };
  const since = monitor.since ? `${monitor.status === "down" ? "Down" : "Since"} ${new Date(monitor.since).toLocaleString("en", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}` : "";
  const uptime = monitor.uptimeMonth !== null ? `${monitor.uptimeMonth.toFixed(2)}% · 30 days` : "";
  const detail = [uptime, since].filter(Boolean).join(" · ");
  return `<div class="lms-status-row ${escapeHTML(monitor.status)}"><span class="lms-dot" aria-hidden="true"></span><span class="lms-copy"><strong>${escapeHTML(monitor.name)}</strong><small>${escapeHTML(detail || monitor.url)}</small></span><span class="lms-badge">${labels[monitor.status] || "Unknown"}</span></div>`;
}
function lmsStatusPanel() {
  let body;
  let summary = "Live status from UptimeRobot";
  if (!lmsStatus) {
    body = `<div class="empty-state">Loading LMS status…</div>`;
  } else if (!lmsStatus.configured) {
    body = `<div class="empty-state">UptimeRobot is not connected. Set UPTIMEROBOT_API_KEY on the server.</div>`;
  } else if (lmsStatus.error && !lmsStatus.monitors.length) {
    body = `<div class="empty-state">${escapeHTML(lmsStatus.error)}</div>`;
  } else if (!lmsStatus.monitors.length) {
    body = `<div class="empty-state">No monitors found in UptimeRobot.</div>`;
  } else {
    const down = lmsStatus.monitors.filter(monitor => monitor.status === "down").length;
    const up = lmsStatus.monitors.filter(monitor => monitor.status === "up").length;
    summary = `${down ? `${down} down · ` : ""}${up} of ${lmsStatus.monitors.length} up${lmsStatus.checkedAt ? ` · updated ${new Date(lmsStatus.checkedAt).toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" })}` : ""}${lmsStatus.stale ? " · showing last known status" : ""}`;
    body = lmsStatus.monitors.map(lmsStatusRow).join("");
  }
  return `<section class="panel" id="lms-status-panel"><div class="panel-heading"><div><h2>LMS status</h2><p>${escapeHTML(summary)}</p></div></div><div class="lms-status-list">${body}</div></section>`;
}
function greetingForNow() {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  if (hour >= 17 && hour < 21) return "Good evening";
  return "Good night";
}
function renderDashboard() {
  const openTasks = state.tasks.filter(task => task.status !== "Done");
  const completed = state.tasks.length ? Math.round((state.tasks.length - openTasks.length) / state.tasks.length * 100) : 0;
  const teamHours = people.reduce((sum, person) => sum + Number(person.todayHours || 0), 0);
  const todayEvents = rangeEvents(toDateKey(new Date()), "9999-12-31").slice(0, 3);
  const recent = [...state.tasks].sort((a, b) => a.due.localeCompare(b.due)).slice(0, 4);
  const breakAction = currentUser.availabilityStatus === "On a short break" ? "End break" : "Take a short break";
  return `${heading(`${greetingForNow()}, ${escapeHTML(currentUser.name)} <span aria-hidden="true">✦</span>`, "Here’s what’s happening with your team today.", `<button class="button button-soft" data-action="toggle-break">${breakAction}</button><button class="button button-soft" data-action="edit-work-status">Set current work</button><button class="button button-quiet" data-action="add-group-event">＋ Group event</button><button class="button button-primary" data-action="add-task">＋ New task</button>`)}
    <section class="stats-grid">
      ${statCard("Open tasks", openTasks.length, `<strong>${state.tasks.filter(t => t.status === "In progress").length} in progress</strong> across your team`, "▤")}
      ${statCard("Projects on track", state.projects.filter(p => p.status === "On track").length, `of ${state.projects.length} active projects`, "▦")}
      ${statCard("Hours logged today", teamHours.toFixed(1), "team hours recorded", "◴")}
      ${statCard("Tasks completed", `${completed}%`, "of all tracked tasks", "✓")}
    </section>
    <div class="dashboard-grid">
      <div>
        <section class="panel"><div class="panel-heading"><div><h2>Tasks to keep an eye on</h2><p>A quick look at what’s moving</p></div><button class="link-button" data-view-link="tasks">View all tasks →</button></div><div class="task-list">${recent.length ? recent.map(taskRow).join("") : `<div class="empty-state">No tasks yet. Create one to get started.</div>`}</div></section>
        <section class="panel"><div class="panel-heading"><div><h2>Project progress</h2><p>How your active work is shaping up</p></div><button class="link-button" data-view-link="projects">All projects →</button></div><div class="progress-list">${state.projects.map(progressRow).join("")}</div></section>
      </div>
      <div>
        ${lmsStatusPanel()}
        <section class="panel"><div class="panel-heading"><div><h2>Upcoming</h2><p>Events and deadlines on your calendar</p></div><button class="link-button" data-view-link="calendar">Calendar →</button></div><div class="agenda-list">${todayEvents.length ? todayEvents.map(agendaItem).join("") : `<div class="empty-state">Nothing scheduled. Enjoy the breathing room.</div>`}</div></section>
        <section class="panel"><div class="panel-heading"><div><h2>Team pulse</h2><p>Everyone’s status · select a member for details</p></div><button class="link-button" data-view-link="team">Meet team →</button></div><div class="team-overview-list">${people.length ? people.map(teamOverviewRow).join("") : `<div class="empty-state">No team members yet.</div>`}</div></section>
      </div>
    </div>`;
}
function renderTasks() {
  const tasks = state.tasks.filter(task => taskFilter === "All" || task.status === taskFilter);
  return `${heading("Project tasks", "Shared tasks from every team project. Join a project to add or update its tasks.", `<button class="button button-primary" data-action="add-task">＋ New task</button>`)}
    <section class="panel">
      <div class="toolbar"><div class="filter-tabs">${["All", "To-do", "In progress", "Review", "Done"].map(filter => `<button class="filter-tab ${taskFilter === filter ? "active" : ""}" data-filter="${filter}">${filter}</button>`).join("")}</div><span class="page-subtitle">${tasks.length} tasks</span></div>
      <div class="table-wrap"><table class="data-table"><thead><tr><th>TASK</th><th>PROJECT</th><th>ASSIGNEE</th><th>DUE DATE</th><th>PRIORITY</th><th>STATUS</th><th></th></tr></thead><tbody>${tasks.length ? tasks.map(task => {
        const person = memberFor(task.assignee);
        const overdue = task.status !== "Done" && new Date(`${task.due}T12:00:00`) < new Date(new Date().toDateString());
        return `<tr data-search="${escapeHTML(`${task.title} ${task.project} ${task.assignee}`.toLowerCase())}"><td><button class="task-check ${task.status === "Done" ? "done" : ""}" data-complete="${task.id}" ${task.isMember ? "" : "disabled"} aria-label="Toggle task completion">${task.status === "Done" ? "✓" : ""}</button> <span class="table-main">${escapeHTML(task.title)}</span></td><td>${escapeHTML(task.project)}</td><td><span class="assignee-cell">${avatar(person.initials, person.color, person.avatar)}${escapeHTML(person.name)}</span></td><td style="${overdue ? "color:#df696e" : ""}">${formatShortDate(task.due)}${overdue ? " · overdue" : ""}</td><td><span class="priority ${escapeHTML(task.priority)}">${escapeHTML(task.priority)}</span></td><td><select class="select-small task-status-select" data-task-status="${task.id}" ${task.isMember ? "" : "disabled"}>${["To-do", "In progress", "Review", "Done"].map(status => `<option ${task.status === status ? "selected" : ""}>${status}</option>`).join("")}</select></td><td><button class="mini-action" data-whatsapp="${task.id}" data-kind="task">WhatsApp</button></td></tr>`;
      }).join("") : `<tr><td colspan="7"><div class="empty-state">No tasks in this view.</div></td></tr>`}</tbody></table></div>
    </section>`;
}
function renderProjects() {
  return `${heading("Projects", "Stay on top of the work your team is doing together.", `<button class="button button-primary" data-action="add-project">＋ New project</button>`)}
    <div class="project-grid">${state.projects.length ? state.projects.map((project, index) => `<article class="project-card" data-search="${escapeHTML(`${project.name} ${project.description}`.toLowerCase())}">
      <div class="project-top"><span class="project-mark">${["✦", "◉", "▣"][index % 3]}</span><span class="project-tools">${project.isMember ? `<button class="mini-action" data-edit-project="${project.id}" aria-label="Edit ${escapeHTML(project.name)}">Edit</button>` : ""}${Number(project.createdById) === Number(currentUser.id) ? `<button class="mini-action mini-danger" data-delete-project="${project.id}" aria-label="Delete ${escapeHTML(project.name)}">Delete</button>` : ""}<span class="project-status">● ${escapeHTML(project.status)}</span></span></div>
      <h3>${escapeHTML(project.name)}</h3><p>${escapeHTML(project.description)}</p>
      <div class="project-meta"><span>${project.tasks} tasks · ${project.members.length} members</span><span>${project.progress}% complete</span></div><div class="progress-track"><div class="progress-fill" style="width:${project.progress}%"></div></div>
      <div class="project-members">${project.members.slice(0, 6).map(member => {
        const person = memberFor(member.name);
        return `<span title="${escapeHTML(member.name)}">${avatar(initialsFor(member.name), person.color, member.avatar)}</span>`;
      }).join("")}</div>
      <div class="project-actions">${project.isMember
        ? `<button class="button button-soft button-small" data-project-task="${project.id}">＋ Add task</button><button class="button button-quiet button-small" data-leave-project="${project.id}">Leave project</button>`
        : `<button class="button button-primary button-small" data-join-project="${project.id}">Join project</button>`}</div>
    </article>`).join("") : `<div class="empty-state">No projects yet. Create one to get started.</div>`}</div>`;
}
function eventCard(event) {
  const isGroup = event.scope === "group";
  const isLeave = event.scope === "leave";
  const actions = isLeave
    ? event.userId === currentUser.id && event.date >= toDateKey(new Date())
      ? `<button class="mini-action" data-cancel-leave="${escapeHTML(event.date)}">Cancel</button>`
      : `<span class="event-scope">Leave</span>`
    : `<span class="event-scope ${isGroup ? "shared" : ""}">${isGroup ? "Team" : "Personal"}</span><button class="mini-action" data-whatsapp="${event.id}" data-kind="event">WA</button>`;
  return `<div class="event-card ${isGroup ? "group-event-card" : ""} ${isLeave ? "leave-event-card" : ""}">
    <span class="event-time">${escapeHTML(event.time)}</span>
    <div><div class="event-name">${escapeHTML(event.title)}</div><div class="event-kind">${isLeave ? `Leave${event.note ? ` · ${escapeHTML(event.note)}` : ""}` : `${escapeHTML(event.type)}${event.createdBy ? ` · ${escapeHTML(event.createdBy)}` : ""}`}</div></div>
    <div class="event-actions">${actions}</div>
  </div>`;
}
function calendarMonthGrid(year, month, mini = false) {
  const firstDay = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const weekdayNames = mini ? ["S", "M", "T", "W", "T", "F", "S"] : ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const cells = [];
  for (let index = 0; index < 42; index++) {
    const date = new Date(year, month, index - firstDay + 1, 12);
    const key = toDateKey(date);
    const events = rangeEvents(key, key);
    const classes = [
      "calendar-day",
      date.getMonth() === month ? "" : "muted",
      key === toDateKey(new Date()) ? "today" : "",
      key === selectedCalendarDate ? "selected" : "",
      mini ? "calendar-day-mini" : ""
    ].filter(Boolean).join(" ");
    const dots = events.length
      ? `<span class="calendar-dots">${events.slice(0, mini ? 1 : 3).map(event => `<i class="calendar-dot ${event.type.replaceAll(" ", "-")} ${event.scope === "group" ? "group" : ""}"></i>`).join("")}</span>`
      : "";
    cells.push(`<button class="${classes}" data-select-date="${key}" aria-label="${formatLongDate(key)}${events.length ? `, ${events.length} events` : ""}">${date.getDate()}${dots}</button>`);
  }
  return `<div class="calendar-grid ${mini ? "calendar-grid-mini" : ""}">${weekdayNames.map(day => `<div class="calendar-weekday">${day}</div>`).join("")}${cells.join("")}</div>`;
}
function renderCalendarDay(range) {
  const events = rangeEvents(range.from, range.to);
  return `<section class="panel calendar-day-panel"><div class="calendar-day-heading"><span class="eyebrow">DAILY SCHEDULE</span><strong>${formatLongDate(range.from)}</strong></div>
    ${events.length ? `<div class="calendar-event-list">${events.map(eventCard).join("")}</div>` : `<div class="empty-state">No events scheduled for this day.</div>`}</section>`;
}
function renderCalendarWeek(range) {
  const start = new Date(`${range.from}T12:00:00`);
  const days = [];
  for (let offset = 0; offset < 7; offset++) {
    const date = new Date(start);
    date.setDate(start.getDate() + offset);
    const key = toDateKey(date);
    const events = rangeEvents(key, key);
    days.push(`<section class="calendar-week-day ${key === toDateKey(new Date()) ? "today" : ""}">
      <button class="calendar-week-date" data-select-date="${key}"><span>${date.toLocaleDateString("en", { weekday: "short" })}</span><strong>${date.getDate()}</strong></button>
      <div class="calendar-week-events">${events.length ? events.map(event => `<button class="calendar-week-event ${event.scope === "group" ? "shared" : event.scope === "leave" ? "leave" : ""}" data-select-date="${key}"><strong>${escapeHTML(event.time)} · ${escapeHTML(event.title)}</strong><small>${event.scope === "group" ? "Team event" : event.scope === "leave" ? "Team leave" : "Personal event"}</small></button>`).join("") : `<span class="calendar-empty-day">No events</span>`}</div>
    </section>`);
  }
  return `<div class="calendar-week-grid">${days.join("")}</div>`;
}
function renderCalendarQuarter(range) {
  const first = new Date(`${range.from}T12:00:00`);
  const months = [];
  for (let offset = 0; offset < 3; offset++) {
    const month = new Date(first.getFullYear(), first.getMonth() + offset, 1);
    const monthEvents = rangeEvents(toDateKey(month), toDateKey(new Date(month.getFullYear(), month.getMonth() + 1, 0)));
    months.push(`<section class="panel calendar-mini-month"><div class="calendar-mini-heading"><strong>${month.toLocaleDateString("en", { month: "long" })}</strong><span>${monthEvents.length} events</span></div>${calendarMonthGrid(month.getFullYear(), month.getMonth(), true)}</section>`);
  }
  return `<div class="calendar-quarter-grid">${months.join("")}</div>`;
}
function renderCalendarYear(range) {
  const year = Number(range.from.slice(0, 4));
  const months = [];
  for (let month = 0; month < 12; month++) {
    const start = toDateKey(new Date(year, month, 1));
    const end = toDateKey(new Date(year, month + 1, 0));
    const count = rangeEvents(start, end).length;
    months.push(`<section class="panel calendar-mini-month"><div class="calendar-mini-heading"><strong>${new Date(year, month, 1).toLocaleDateString("en", { month: "long" })}</strong><span>${count}</span></div>${calendarMonthGrid(year, month, true)}</section>`);
  }
  return `<div class="calendar-year-grid">${months.join("")}</div>`;
}
function renderCalendarReport(range) {
  if (calendarLoadError) return `<section class="panel calendar-report"><div class="panel-heading"><div><h2>Work report</h2><p>${escapeHTML(calendarRangeLabel())}</p></div></div><p class="form-note">Could not load this report: ${escapeHTML(calendarLoadError)}</p></section>`;
  if (!calendarReport || calendarReportRange !== `${range.from}:${range.to}`) {
    return `<section class="panel calendar-report"><div class="panel-heading"><div><h2>Work report</h2><p>${escapeHTML(calendarRangeLabel())}</p></div></div><div class="empty-state">Loading the team report…</div></section>`;
  }
  const reportRows = calendarReport.members.map(member => `<details class="report-member">
    <summary><span>${escapeHTML(member.name)}</span><strong>${Number(member.hours).toFixed(1)}h</strong><small>${member.workDays} days · ${member.sessions} sessions · ${member.reports.length} reports</small></summary>
    ${member.reports.length ? `<div class="report-notes">${member.reports.map(report => `<p><strong>${formatShortDate(report.date)}</strong> ${escapeHTML(report.summary || "No notes added.")}</p>`).join("")}</div>` : `<p class="report-notes">No daily notes for this period.</p>`}
  </details>`).join("");
  return `<section class="panel calendar-report">
    <div class="panel-heading"><div><h2>Work report</h2><p>${escapeHTML(calendarRangeLabel())} · shared team activity</p></div><button class="button button-quiet" data-action="download-report">Download CSV</button></div>
    <div class="report-stats">${statCard("Team hours", Number(calendarReport.totalHours).toFixed(1), "tracked in this period", "◴")}${statCard("Work sessions", calendarReport.totalSessions, "recorded", "✓")}${statCard("Daily reports", calendarReport.reportCount, "submitted", "▤")}${statCard("Tasks completed", calendarReport.tasksCompleted, "during this period", "✓")}${statCard("Group events", calendarReport.groupEventCount, "scheduled", "▣")}</div>
    <div class="report-member-list">${reportRows || `<div class="empty-state">No team members to report.</div>`}</div>
  </section>`;
}
function reportDateRange() {
  const anchor = new Date(`${reportAnchorDate}T12:00:00`);
  let from;
  let to;
  if (reportPeriod === "day") {
    from = anchor;
    to = anchor;
  } else if (reportPeriod === "week") {
    from = new Date(anchor);
    from.setDate(from.getDate() - from.getDay());
    to = new Date(from);
    to.setDate(to.getDate() + 6);
  } else if (reportPeriod === "month") {
    from = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
    to = new Date(anchor.getFullYear(), anchor.getMonth() + 1, 0);
  } else {
    from = new Date(anchor.getFullYear(), 0, 1);
    to = new Date(anchor.getFullYear(), 11, 31);
  }
  return { from: toDateKey(from), to: toDateKey(to) };
}
function reportRangeLabel(range) {
  if (reportPeriod === "day") return formatLongDate(range.from);
  if (reportPeriod === "month") return new Date(`${range.from}T12:00:00`).toLocaleDateString("en", { month: "long", year: "numeric" });
  if (reportPeriod === "year") return range.from.slice(0, 4);
  const options = { month: "short", day: "numeric", year: "numeric" };
  const start = new Date(`${range.from}T12:00:00`).toLocaleDateString("en", options);
  const end = new Date(`${range.to}T12:00:00`).toLocaleDateString("en", options);
  return `${start} – ${end}`;
}
async function loadPresentationReport() {
  const range = reportDateRange();
  const rangeKey = `${range.from}:${range.to}`;
  const requestId = ++presentationReportRequestId;
  presentationReport = null;
  presentationReportError = "";
  presentationReportRange = rangeKey;
  render();
  try {
    const query = new URLSearchParams(range);
    const result = await apiRequest(`/api/reports/range?${query}`);
    if (requestId !== presentationReportRequestId) return;
    presentationReport = result;
    render();
  } catch (error) {
    if (requestId !== presentationReportRequestId) return;
    console.error("Could not load the presentation report.", error);
    presentationReportError = error.message;
    render();
  }
}
function reportMembers() {
  if (!presentationReport) return [];
  return presentationReport.members.filter(member => reportScope === "team" || Number(member.id) === currentUser.id);
}
function renderReportSlide() {
  const range = reportDateRange();
  const members = reportMembers();
  const isTeam = reportScope === "team";
  const titlePrefix = isTeam ? "Team" : "My";
  const periodName = { day: "Daily", week: "Weekly", month: "Monthly", year: "Yearly" }[reportPeriod];
  const hours = isTeam ? Number(presentationReport.totalHours) : Number(members[0]?.hours || 0);
  const sessions = isTeam ? Number(presentationReport.totalSessions) : Number(members[0]?.sessions || 0);
  const tasks = isTeam ? Number(presentationReport.tasksCompleted) : Number(members[0]?.tasksCompleted || 0);
  const updates = members.reduce((sum, member) => sum + member.reports.length, 0);
  const workDays = members.reduce((sum, member) => sum + member.workDays, 0);
  const slideTitles = ["Overview", isTeam ? "Team progress" : "Your progress", "Daily updates"];
  let content = "";
  if (reportSlide === 0) {
    content = `<div class="report-cover">
      <span class="eyebrow">${escapeHTML(periodName.toUpperCase())} PRESENTATION · ${isTeam ? "TEAM" : "PERSONAL"}</span>
      <h2>${escapeHTML(titlePrefix)} ${escapeHTML(periodName.toLowerCase())} update</h2>
      <p>${escapeHTML(reportRangeLabel(range))} · A clear snapshot of work, progress, and updates.</p>
      <div class="report-presentation-stats">
        ${statCard("Hours tracked", hours.toFixed(1), isTeam ? "across the team" : "your tracked work", "◴")}
        ${statCard("Work sessions", sessions, isTeam ? "team sessions" : "your sessions", "✓")}
        ${statCard("Tasks completed", tasks, isTeam ? "by team members" : "assigned to you", "▤")}
        ${statCard("Daily updates", updates, isTeam ? "shared by the team" : "shared by you", "✦")}
      </div>
      <div class="report-cover-footer"><span>${isTeam ? `${members.length} team ${members.length === 1 ? "member" : "members"}` : `${workDays} work days`}</span>${isTeam ? `<span>${Number(presentationReport.groupEventCount)} team events</span>` : ""}</div>
    </div>`;
  } else if (reportSlide === 1) {
    content = `<div class="report-people-grid">${members.map(member => `<article class="report-person-card">
      <div class="report-person-heading">${avatar(initialsFor(member.name), member.color || "indigo", member.avatar)}<div><strong>${escapeHTML(member.name)}</strong><small>${member.workDays} work days · ${member.reports.length} updates</small></div></div>
      <div class="report-person-stats"><span><strong>${Number(member.hours).toFixed(1)}h</strong>Hours</span><span><strong>${member.sessions}</strong>Sessions</span><span><strong>${member.tasksCompleted || 0}</strong>Tasks done</span></div>
      ${!isTeam && member.reports.length ? `<p class="report-featured-note">${escapeHTML(member.reports[0].summary || "No note added.")}</p>` : ""}
    </article>`).join("") || `<div class="empty-state">No report data for this period.</div>`}</div>`;
  } else {
    const notes = members.flatMap(member => member.reports.map(report => ({ ...report, name: member.name })))
      .sort((left, right) => right.date.localeCompare(left.date));
    content = `<div class="report-updates">${notes.length ? notes.map(note => `<article class="report-update-card"><div><strong>${escapeHTML(note.name)}</strong><time>${formatShortDate(note.date)}</time></div><p>${escapeHTML(note.summary || "No notes added.")}</p></article>`).join("") : `<div class="empty-state">No daily updates were shared during this period.</div>`}</div>`;
  }
  return `<section class="report-slide" aria-live="polite">
    <div class="report-slide-heading"><div><span class="eyebrow">SLIDE ${reportSlide + 1} OF 3</span><h2>${escapeHTML(slideTitles[reportSlide])}</h2></div><span class="report-slide-range">${escapeHTML(reportRangeLabel(range))}</span></div>
    ${content}
  </section>`;
}
function renderReports() {
  const range = reportDateRange();
  const rangeKey = `${range.from}:${range.to}`;
  const periodOptions = [["day", "Daily"], ["week", "Weekly"], ["month", "Monthly"], ["year", "Yearly"]];
  let deck;
  if (presentationReportError) {
    deck = `<section class="panel report-error">Could not load this report: ${escapeHTML(presentationReportError)}</section>`;
  } else if (!presentationReport || presentationReportRange !== rangeKey) {
    deck = `<section class="panel report-loading">Preparing your presentation…</section>`;
  } else {
    deck = renderReportSlide();
  }
  return `${heading("Reports", "Present a team-wide update or focus on your own work.", `<button class="button button-quiet" data-action="download-presentation-report" ${presentationReport ? "" : "disabled"}>Download CSV</button>`)}
    <section class="panel report-controls">
      <div class="report-control-row"><div class="report-toggle" aria-label="Report period">${periodOptions.map(([key, label]) => `<button class="${reportPeriod === key ? "active" : ""}" data-report-period="${key}" aria-pressed="${reportPeriod === key}">${label}</button>`).join("")}</div>
        <div class="report-toggle report-scope-toggle" aria-label="Report scope"><button class="${reportScope === "team" ? "active" : ""}" data-report-scope="team" aria-pressed="${reportScope === "team"}">Everyone</button><button class="${reportScope === "mine" ? "active" : ""}" data-report-scope="mine" aria-pressed="${reportScope === "mine"}">My report</button></div>
      </div>
      <div class="report-date-controls"><button class="calendar-nav-button" data-report-nav="-1" aria-label="Previous ${reportPeriod}">‹</button><button class="button button-quiet button-small" data-report-today>Current ${reportPeriod}</button><strong>${escapeHTML(reportRangeLabel(range))}</strong><button class="calendar-nav-button" data-report-nav="1" aria-label="Next ${reportPeriod}">›</button></div>
    </section>
    ${deck}
    ${presentationReport && !presentationReportError ? `<nav class="report-presentation-nav" aria-label="Presentation slides"><button class="button button-quiet" data-report-slide="${Math.max(0, reportSlide - 1)}" ${reportSlide === 0 ? "disabled" : ""}>← Previous</button><div class="report-slide-tabs">${["Overview", reportScope === "team" ? "Team progress" : "Your progress", "Daily updates"].map((label, index) => `<button class="${reportSlide === index ? "active" : ""}" data-report-slide="${index}" aria-label="Slide ${index + 1}: ${label}" aria-pressed="${reportSlide === index}"><span></span>${label}</button>`).join("")}</div><button class="button button-primary" data-report-slide="${Math.min(2, reportSlide + 1)}" ${reportSlide === 2 ? "disabled" : ""}>Next →</button></nav>` : ""}`;
}
function renderCalendar() {
  const range = calendarDateRange();
  let calendarBody;
  if (calendarView === "day") {
    calendarBody = renderCalendarDay(range);
  } else if (calendarView === "week") {
    calendarBody = renderCalendarWeek(range);
  } else if (calendarView === "month") {
    const month = new Date(`${range.from}T12:00:00`);
    const dayEvents = rangeEvents(selectedCalendarDate, selectedCalendarDate);
    calendarBody = `<div class="calendar-layout"><section class="panel calendar-panel">${calendarMonthGrid(month.getFullYear(), month.getMonth())}</section>
      <section class="panel calendar-selected-day"><div class="panel-heading"><div><h2>${formatLongDate(selectedCalendarDate)}</h2><p>${dayEvents.length} scheduled ${dayEvents.length === 1 ? "event" : "events"}</p></div></div>${dayEvents.length ? `<div class="calendar-event-list">${dayEvents.map(eventCard).join("")}</div>` : `<div class="empty-state">No events for this day.</div>`}</section></div>`;
  } else if (calendarView === "quarter") {
    calendarBody = renderCalendarQuarter(range);
  } else {
    calendarBody = renderCalendarYear(range);
  }
  const views = [["day", "Day"], ["week", "Week"], ["month", "Month"], ["quarter", "Quarter"], ["year", "Year"]];
  return `${heading("Calendar", "Plan team events, leave, and review work across any period.", `<button class="button button-quiet" data-action="schedule-leave">＋ Plan leave</button><button class="button button-quiet" data-action="add-event">＋ Personal event</button><button class="button button-primary" data-action="add-group-event">＋ Group event</button>`)}
    <section class="panel calendar-toolbar">
      <div class="calendar-view-tabs">${views.map(([key, label]) => `<button class="calendar-view-button ${calendarView === key ? "active" : ""}" data-calendar-view="${key}" aria-pressed="${calendarView === key}">${label}</button>`).join("")}</div>
      <div class="calendar-range-controls"><button class="calendar-nav-button" data-calendar-nav="-1" aria-label="Previous ${calendarView}">‹</button><button class="button button-quiet button-small" data-calendar-today>Today</button><strong>${escapeHTML(calendarRangeLabel())}</strong><button class="calendar-nav-button" data-calendar-nav="1" aria-label="Next ${calendarView}">›</button></div>
    </section>
    ${calendarBody}
    ${renderCalendarReport(range)}`;
}
function renderAttendance() {
  const todayRecords = workday.sessions;
  const checkedIn = Boolean(workday.activeSession);
  const now = new Date();
  const leaveAction = currentUser.onLeave
    ? `<button class="button button-quiet" data-action="toggle-leave">Clear today’s leave</button>`
    : `<button class="button button-quiet" data-action="toggle-leave">＋ Mark leave today</button>`;
  const clockNote = currentUser.onLeave
    ? `On leave today${currentUser.leaveNote ? ` · ${escapeHTML(currentUser.leaveNote)}` : ""}`
    : checkedIn
      ? `Work started at ${new Date(workday.activeSession.startedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })}`
      : "Start your workday to let your teammates know you’re online.";
  return `${heading("Attendance", "Track your workday and share today's status with the team. Plan future leave from Calendar.", leaveAction)}
    <div class="attendance-hero"><section class="clock-card"><div><div class="eyebrow">YOUR DAY · ${now.toLocaleDateString("en", { weekday: "long", month: "short", day: "numeric" }).toUpperCase()}</div><div class="clock-time">${now.toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })}</div><p>${clockNote}</p></div><button class="clock-button" data-action="clock" ${currentUser.onLeave ? "disabled" : ""}>${currentUser.onLeave ? "On leave" : checkedIn ? "End work" : "Start work"}</button></section>
    <div class="attendance-summary">${statCard("Hours today", Number(workday.totalHours || 0).toFixed(1), "your tracked work time", "◴")}${statCard("Work sessions", todayRecords.length, "started today", "✓")}</div></div>
    <section class="panel"><div class="panel-heading"><div><h2>Today’s work sessions</h2><p>Your start and end times for today</p></div></div><div class="table-wrap"><table class="data-table"><thead><tr><th>MEMBER</th><th>START</th><th>END</th><th>HOURS</th><th>STATUS</th></tr></thead><tbody>${todayRecords.length ? todayRecords.map(record => {
      const hours = record.endedAt ? (Date.parse(record.endedAt) - Date.parse(record.startedAt)) / 3600000 : workday.totalHours;
      return `<tr><td><span class="assignee-cell">${avatar(currentUser.initials, currentUser.color, currentUser.avatar)}${escapeHTML(currentUser.name)}</span></td><td>${new Date(record.startedAt).toLocaleTimeString("en",{hour:"2-digit",minute:"2-digit"})}</td><td>${record.endedAt ? new Date(record.endedAt).toLocaleTimeString("en",{hour:"2-digit",minute:"2-digit"}) : "—"}</td><td>${Math.max(0, hours).toFixed(1)}h</td><td><span class="status-pill ${record.endedAt ? "Done" : "In-progress"}">${record.endedAt ? "Ended" : "Working"}</span></td></tr>`;
    }).join("") : `<tr><td colspan="5"><div class="empty-state">No work session yet. Start work to record your day.</div></td></tr>`}</tbody></table></div></section>
    <section class="panel"><div class="panel-heading"><div><h2>Today’s work report</h2><p>Share what you worked on; teammates can see this on the Team page.</p></div></div>
      <div class="daily-report"><textarea id="daily-report-text" maxlength="2000" placeholder="What did you work on today?">${escapeHTML(workday.report?.summary || "")}</textarea><div class="daily-report-actions"><span class="page-subtitle">${workday.report ? "Saved for today" : "Not submitted yet"}</span><button class="button button-primary" data-action="save-report">Save today’s report</button></div></div>
    </section>`;
}
function renderTime() {
  const today = toDateKey(new Date());
  const entries = [...state.timeEntries].sort((a, b) => b.date.localeCompare(a.date));
  const total = state.timeEntries.filter(entry => entry.date === today).reduce((sum, entry) => sum + Number(entry.hours), 0);
  return `${heading("Time tracking", "Log focused work and keep project time visible.", `<button class="button button-quiet" data-action="add-time">＋ Add time</button>`)}
    <div class="dashboard-grid"><section class="panel"><div class="panel-heading"><div><h2>Focus timer</h2><p>Track a work session as it happens</p></div><span class="stat-icon">◴</span></div><div class="timer-display" id="timer-display">00:00:00</div><div class="timer-actions"><button class="button button-primary" data-action="timer">${timerStartedAt ? "Pause timer" : "Start timer"}</button><button class="button button-quiet" data-action="timer-save">Save session</button></div><p class="timer-note">Timer runs while this page is open. Save the session to add it to your timesheet.</p></section>
    <section class="panel"><div class="panel-heading"><div><h2>Today at a glance</h2><p>Hours recorded across your team</p></div></div>${statCard("Hours logged", total.toFixed(1), "today", "◴")}${statCard("Time entries", state.timeEntries.filter(entry => entry.date === today).length, "today", "▤")}</section></div>
    <section class="panel" style="margin-top:16px"><div class="panel-heading"><div><h2>Recent time entries</h2><p>Project work logged by your team</p></div><button class="link-button" data-action="add-time">＋ Add entry</button></div><div class="table-wrap"><table class="data-table"><thead><tr><th>WORK</th><th>PROJECT</th><th>MEMBER</th><th>DATE</th><th>HOURS</th></tr></thead><tbody>${entries.length ? entries.map(entry => `<tr><td class="table-main">${escapeHTML(entry.description)}</td><td>${escapeHTML(entry.project)}</td><td>${escapeHTML(entry.member)}</td><td>${formatShortDate(entry.date)}</td><td class="table-main">${Number(entry.hours).toFixed(1)}h</td></tr>`).join("") : `<tr><td colspan="5"><div class="empty-state">No time entries yet.</div></td></tr>`}</tbody></table></div></section>`;
}
function renderPerformance() {
  const average = Math.round(state.goals.reduce((sum, goal) => sum + goal.progress, 0) / Math.max(state.goals.length, 1));
  return `${heading("Performance", "Celebrate progress and keep team goals in focus.", `<button class="button button-primary" data-action="add-goal">＋ Add goal</button>`)}
    <div class="performance-summary">${statCard("Average goal progress", `${average}%`, "across tracked goals", "↗")}${statCard("Goals on track", state.goals.filter(goal => goal.progress >= 60).length, `of ${state.goals.length} active goals`, "✓")}${statCard("Team tasks done", state.tasks.filter(task => task.status === "Done").length, "completed so far", "▤")}</div>
    <section class="panel"><div class="panel-heading"><div><h2>Team goals</h2><p>Progress is a conversation starter, not a scorecard.</p></div></div>${state.goals.length ? state.goals.map(goal => `<div class="goal-row"><div class="goal-copy"><strong>${escapeHTML(goal.title)}</strong><small>${escapeHTML(goal.category)} · ${escapeHTML(goal.target)}</small></div><div class="progress-track"><div class="progress-fill" style="width:${goal.progress}%"></div></div><span class="goal-percent">${goal.progress}%</span></div>`).join("") : `<div class="empty-state">No goals yet. Add one to start tracking progress.</div>`}</section>`;
}
function renderTeam() {
  const breakAction = currentUser.availabilityStatus === "On a short break" ? "End break" : "Take a short break";
  return `${heading("Your team", "Live presence, projects, current work, hours, and daily updates.", `<button class="button button-soft" data-action="toggle-break">${breakAction}</button><button class="button button-soft" data-action="edit-work-status">Set current work</button>`)}<div class="team-grid">${people.map(person => {
    const presenceClass = person.onLeave ? "on-leave" : person.availabilityStatus === "On a short break" ? "on-break" : person.online ? "online" : "";
    const presenceText = person.onLeave ? "On leave" : person.availabilityStatus === "On a short break" ? "On a short break" : person.online ? person.workStartedAt ? "Online · Working" : "Online" : "Offline";
    const startText = person.workStartedAt ? `Started ${new Date(person.workStartedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" })}` : "Not started";
    const sessions = (person.workSessions || []).map(session => {
      const start = new Date(session.startedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
      const end = session.endedAt ? new Date(session.endedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" }) : "Now";
      return `${start}–${end}`;
    }).join(", ");
    return `<article class="team-card team-card-selectable" data-member-id="${person.id}" role="button" tabindex="0" aria-label="View ${escapeHTML(person.name)} details"><div class="team-header">${avatar(person.initials, person.color, person.avatar)}<div style="flex:1"><strong>${escapeHTML(person.name)}</strong><small>${escapeHTML(startText)}</small></div><span class="team-presence ${presenceClass}">${presenceText}</span></div>
      <div class="team-detail"><span>Work time today</span><strong>${Number(person.todayHours || 0).toFixed(1)}h</strong></div>
      <div class="team-detail"><span>Start / end</span><strong>${escapeHTML(sessions || "No work session")}</strong></div>
      <div class="team-current-work"><strong>Projects</strong><span>${escapeHTML(memberProjectNames(person).join(", ") || "Not shared yet")}</span></div>
      <div class="team-current-work"><strong>Working on now</strong><span>${escapeHTML(currentWorkText(person, "Not shared yet"))}</span></div>
      ${person.onLeave && person.leaveNote ? `<div class="leave-note" style="margin-top:9px">${escapeHTML(person.leaveNote)}</div>` : ""}
      <div class="team-report">${person.report ? escapeHTML(person.report) : "No daily report submitted yet."}</div></article>`;
  }).join("")}</div>`;
}
function memberProjectNames(person) {
  const joined = state.projects
    .filter(project => (project.members || []).some(member => Number(member.id) === Number(person.id)))
    .map(project => project.name);
  if (joined.length) return joined;
  return String(person.projects || "").split(",").map(project => project.trim()).filter(Boolean);
}
function showMemberDetails(id) {
  const person = people.find(member => member.id === id);
  if (!person) return;
  const presenceClass = person.onLeave ? "on-leave" : person.availabilityStatus === "On a short break" ? "on-break" : person.online ? "online" : "";
  const presenceText = person.onLeave ? "On leave" : person.availabilityStatus === "On a short break" ? "On a short break" : person.online ? person.workStartedAt ? "Online · Working" : "Online" : "Offline";
  const projects = memberProjectNames(person);
  const sessions = (person.workSessions || []).map(session => {
    const start = new Date(session.startedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" });
    const end = session.endedAt ? new Date(session.endedAt).toLocaleTimeString("en", { hour: "2-digit", minute: "2-digit" }) : "Now";
    return `<div class="member-session"><span>${escapeHTML(start)}–${escapeHTML(end)}</span><strong>${session.endedAt ? "Completed" : "In progress"}</strong></div>`;
  }).join("");
  document.getElementById("member-detail-heading").textContent = person.name;
  document.getElementById("member-detail-content").innerHTML = `<div class="member-detail-status">${avatar(person.initials, person.color, person.avatar)}<span class="team-presence ${presenceClass}">${presenceText}</span><strong>${Number(person.todayHours || 0).toFixed(1)} hours today</strong></div>
    <section class="member-detail-section"><h3>Projects</h3>${projects.length ? `<div class="member-project-tags">${projects.map(project => `<span>${escapeHTML(project)}</span>`).join("")}</div>` : `<p>Projects have not been shared yet.</p>`}</section>
    <section class="member-detail-section"><h3>Currently working on</h3><p>${escapeHTML(currentWorkText(person, "No current task shared."))}</p></section>
    <section class="member-detail-section"><h3>Today’s work sessions</h3>${sessions || `<p>No work sessions recorded today.</p>`}</section>
    <section class="member-detail-section"><h3>Today’s report</h3><p class="team-report">${escapeHTML(person.report || "No daily report submitted yet.")}</p></section>
    ${person.onLeave && person.leaveNote ? `<p class="leave-note">${escapeHTML(person.leaveNote)}</p>` : ""}`;
  document.getElementById("member-detail-dialog").showModal();
}
function render() {
  const renderers = { dashboard: renderDashboard, tasks: renderTasks, projects: renderProjects, calendar: renderCalendar, attendance: renderAttendance, reports: renderReports, time: renderTime, performance: renderPerformance, team: renderTeam };
  page.innerHTML = renderers[activeView]();
  updateDashboardAd();
  document.getElementById("current-section").textContent = sectionTitles[activeView];
  document.querySelectorAll(".nav-item").forEach(button => button.classList.toggle("active", button.dataset.view === activeView));
  document.getElementById("open-task-count").textContent = state.tasks.filter(task => task.status !== "Done").length;
  if (activeView === "time") updateTimerDisplay();
  applySearch();
}
function updateDashboardAd() {
  const shouldShow = Boolean(currentUser) && activeView === "dashboard";
  dashboardAd.hidden = !shouldShow;
  if (!shouldShow) {
    dashboardAdFrame.replaceChildren();
    activeAdFormat = "";
    return;
  }

  const format = adViewport.matches ? "mobile" : "desktop";
  if (activeAdFormat === format && dashboardAdFrame.firstElementChild) return;

  dashboardAdFrame.replaceChildren();
  const iframe = document.createElement("iframe");
  iframe.src = `https://lsd-team-tracker-adframes.tsadeepa77.workers.dev/ad-frame-${format}.html`;
  iframe.title = "Advertisement";
  iframe.width = format === "mobile" ? "320" : "468";
  iframe.height = format === "mobile" ? "50" : "60";
  iframe.loading = "lazy";
  iframe.referrerPolicy = "strict-origin";
  // The ad frame is cross-origin, so allowing its own origin cannot expose tracker data.
  iframe.setAttribute("sandbox", "allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox");
  dashboardAdFrame.append(iframe);
  activeAdFormat = format;
}
adViewport.addEventListener("change", updateDashboardAd);
function navigate(view) {
  if (!sectionTitles[view]) return;
  activeView = view;
  document.getElementById("sidebar").classList.remove("open");
  render();
  if (view === "calendar") loadCalendarData();
  if (view === "reports") loadPresentationReport();
}
function applySearch() {
  const query = document.getElementById("global-search").value.trim().toLowerCase();
  document.querySelectorAll("[data-search]").forEach(item => {
    item.hidden = Boolean(query) && !item.dataset.search.includes(query);
  });
}
function populateSelects() {
  const taskProjects = state.projects.filter(project => project.isMember);
  document.getElementById("task-project").innerHTML = `<option value="">Select a project</option>${taskProjects.map(project => `<option value="${project.id}">${escapeHTML(project.name)}</option>`).join("")}`;
  document.getElementById("time-project").innerHTML = state.projects.length
    ? state.projects.map(project => `<option>${escapeHTML(project.name)}</option>`).join("")
    : `<option value="">No projects yet</option>`;
  updateTaskAssignees(document.getElementById("task-project").value);
}
function updateTaskAssignees(projectId) {
  const project = state.projects.find(item => item.id === Number(projectId));
  const members = project?.members || [];
  document.getElementById("task-assignee").innerHTML = members.length
    ? members.map(member => `<option value="${member.id}" ${member.id === currentUser.id ? "selected" : ""}>${escapeHTML(member.name)}</option>`).join("")
    : `<option value="">Join a project first</option>`;
}
function openDialog(id) {
  populateSelects();
  const form = document.querySelector(`#${id} form`);
  if (form) {
    const dateInput = form.querySelector('input[type="date"]');
    if (dateInput && !dateInput.value) dateInput.value = toDateKey(new Date());
  }
  document.getElementById(id).showModal();
}
function openTaskDialog(projectId = null) {
  openDialog("task-dialog");
  const projectSelect = document.getElementById("task-project");
  if (projectId !== null) projectSelect.value = String(projectId);
  else if (!projectSelect.value) {
    const firstJoinedProject = state.projects.find(project => project.isMember);
    if (firstJoinedProject) projectSelect.value = String(firstJoinedProject.id);
  }
  updateTaskAssignees(projectSelect.value);
  document.getElementById("task-project-help").hidden = state.projects.some(project => project.isMember);
}
function currentWorkText(person, fallback = "") {
  const project = String(person.projects || "").trim();
  const task = String(person.currentTask || "").trim();
  if (project && task) return `${project} · ${task}`;
  return task || project || fallback;
}
function openCurrentWorkDialog() {
  const form = document.getElementById("current-work-form");
  const selected = String(currentUser.projects || "").trim();
  const option = name => `<option value="${escapeHTML(name)}"${name === selected ? " selected" : ""}>${escapeHTML(name)}</option>`;
  const mine = state.projects.filter(project => project.isMember).map(project => project.name);
  const others = state.projects.filter(project => !project.isMember).map(project => project.name);
  const known = new Set([...mine, ...others]);
  document.getElementById("current-work-project").innerHTML = `<option value="">No project selected</option>`
    + (selected && !known.has(selected) ? `<optgroup label="Previously shared">${option(selected)}</optgroup>` : "")
    + (mine.length ? `<optgroup label="Your projects">${mine.map(option).join("")}</optgroup>` : "")
    + (others.length ? `<optgroup label="Other projects">${others.map(option).join("")}</optgroup>` : "");
  form.elements.currentTask.value = currentUser.currentTask || "";
  document.getElementById("current-work-dialog").showModal();
}
function openLeaveDialog(date = toDateKey(new Date())) {
  const form = document.getElementById("leave-form");
  form.reset();
  const today = toDateKey(new Date());
  form.elements.date.min = today;
  form.elements.date.value = date >= today ? date : today;
  document.getElementById("leave-dialog").showModal();
}
function openProfileDialog() {
  profileAvatarDraft = currentUser.avatar || "";
  document.getElementById("profile-avatar-file").value = "";
  renderProfileAvatarPreview();
  document.getElementById("profile-dialog").showModal();
}
function renderProfileAvatarPreview() {
  document.getElementById("profile-avatar-preview").innerHTML =
    avatar(currentUser.initials || initialsFor(currentUser.name), currentUser.color, profileAvatarDraft);
}
async function prepareAvatar(file) {
  if (!file || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
    showToast("Choose a JPG, PNG, or WebP image.");
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showToast("Choose a photo smaller than 5 MB.");
    return;
  }
  try {
    const source = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error("Could not read this photo."));
      reader.readAsDataURL(file);
    });
    const image = new Image();
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => reject(new Error("Could not open this image."));
      image.src = String(source);
    });
    if (!image.naturalWidth || !image.naturalHeight || image.naturalWidth * image.naturalHeight > 40_000_000) {
      throw new Error("Choose a photo with smaller image dimensions.");
    }
    const scale = Math.min(1, 320 / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not prepare this photo.");
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    let data = canvas.toDataURL("image/webp", 0.84);
    if (!data.startsWith("data:image/webp;")) data = canvas.toDataURL("image/jpeg", 0.84);
    if (data.length > 700_000) throw new Error("This photo is still too large. Choose a smaller image.");
    profileAvatarDraft = data;
    renderProfileAvatarPreview();
  } catch (error) {
    showToast(error.message);
  }
}
async function saveProfileAvatar() {
  const submitButton = document.querySelector("#profile-form button[type=submit]");
  submitButton.disabled = true;
  try {
    await apiRequest("/api/profile/avatar", {
      method: "POST",
      body: JSON.stringify({ avatar: profileAvatarDraft })
    });
    document.getElementById("profile-dialog").close();
    await refreshSharedData();
    showToast(profileAvatarDraft ? "Your profile photo is shared with the team." : "Your profile photo was removed.");
  } catch (error) {
    showToast(error.message);
  } finally {
    submitButton.disabled = false;
  }
}
function makeWhatsAppMessage(kind, item) {
  const message = kind === "task"
    ? `Reminder: ${item.title} is due ${formatShortDate(item.due)}${item.project ? ` (${item.project})` : ""}.`
    : `Reminder: ${item.title} on ${formatLongDate(item.date)} at ${item.time}.`;
  const phone = window.prompt("Enter the recipient's phone number with country code (digits only).");
  if (phone === null) return;
  const digits = phone.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) {
    showToast("Enter a valid phone number including country code.");
    return;
  }
  window.open(`https://wa.me/${digits}?text=${encodeURIComponent(message)}`, "_blank", "noopener,noreferrer");
}
async function updateTaskStatus(id, status) {
  try {
    await apiRequest(`/api/tasks/${Number(id)}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status })
    });
    await refreshSharedData();
    showToast(status === "Done" ? "Task marked as complete." : "Task status updated.");
  } catch (error) {
    showToast(error.message);
  }
}
function toggleTask(id) {
  const task = state.tasks.find(item => item.id === Number(id));
  if (task) updateTaskStatus(task.id, task.status === "Done" ? "To-do" : "Done");
}
async function addTask(form) {
  const values = new FormData(form);
  const task = {
    title: String(values.get("title") || "").trim(),
    projectId: Number(values.get("project")),
    assigneeId: Number(values.get("assignee")),
    due: values.get("due"),
    priority: values.get("priority")
  };
  const submitButton = form.querySelector('button[value="default"]');
  submitButton.disabled = true;
  try {
    await apiRequest("/api/tasks", { method: "POST", body: JSON.stringify(task) });
    form.reset();
    document.getElementById("task-dialog").close();
    await refreshSharedData(false);
    navigate("tasks");
    showToast("Shared project task created.");
    if (values.has("reminder")) requestBrowserReminder(`Task due: ${task.title}`, task.due);
  } catch (error) {
    showToast(error.message);
  } finally {
    submitButton.disabled = false;
  }
}
function addEvent(form) {
  const values = new FormData(form);
  const event = { id: Date.now(), title: values.get("title").trim(), date: values.get("date"), time: values.get("time"), type: values.get("type"), reminder: values.has("reminder") };
  state.events.push(event);
  saveState();
  form.reset();
  document.getElementById("event-dialog").close();
  selectedCalendarDate = event.date;
  navigate("calendar");
  showToast("Event added to your calendar.");
  if (event.reminder) requestBrowserReminder(`Upcoming: ${event.title}`, event.date, event.time);
}
async function addGroupEvent(form) {
  const values = new FormData(form);
  const submitButton = form.querySelector('button[type="submit"], button[value="default"]');
  submitButton.disabled = true;
  try {
    const result = await apiRequest("/api/group-events", {
      method: "POST",
      body: JSON.stringify({
        title: String(values.get("title") || "").trim(),
        date: values.get("date"),
        time: values.get("time"),
        type: values.get("type")
      })
    });
    if (!groupEvents.some(event => event.id === result.event.id)) groupEvents.push({ ...result.event, scope: "group" });
    form.reset();
    document.getElementById("group-event-dialog").close();
    selectedCalendarDate = result.event.date;
    navigate("calendar");
    showToast("Group event added. Online teammates have been notified.");
  } catch (error) {
    showToast(error.message);
  } finally {
    submitButton.disabled = false;
  }
}
async function saveCurrentWork(form) {
  const values = new FormData(form);
  try {
    await apiRequest("/api/work/status", {
      method: "POST",
      body: JSON.stringify({
        projects: String(values.get("projects") || ""),
        currentTask: String(values.get("currentTask") || "")
      })
    });
    document.getElementById("current-work-dialog").close();
    await refreshSharedData();
    showToast("Your current work is now shared with the team.");
  } catch (error) {
    showToast(error.message);
  }
}
function downloadCalendarReport(report = calendarReport, membersOverride = null, scope = "team") {
  if (!report) {
    showToast("The report is not ready to download yet.");
    return;
  }
  const rows = [["From", "To", "Report scope", "Member", "Hours", "Work sessions", "Work days", "Tasks completed", "Report date", "Daily report"]];
  for (const member of membersOverride || report.members) {
    const dailyReports = member.reports.length ? member.reports : [{ date: "", summary: "" }];
    for (const dailyReport of dailyReports) {
      rows.push([
        report.from,
        report.to,
        scope === "mine" ? "My report" : "Team report",
        member.name,
        member.hours,
        member.sessions,
        member.workDays,
        scope === "mine" ? member.tasksCompleted : report.tasksCompleted,
        dailyReport.date,
        dailyReport.summary
      ]);
    }
  }
  const csv = rows.map(row => row.map(value => `"${String(value ?? "").replaceAll('"', '""')}"`).join(",")).join("\r\n");
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `lsd-${scope}-report-${report.from}-to-${report.to}.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function requestBrowserReminder(title, date, time = "09:00") {
  if (!("Notification" in window)) {
    showToast("Browser notifications are not supported here.");
    return;
  }
  Notification.requestPermission().then(permission => {
    if (permission !== "granted") {
      showToast("Browser notifications are not enabled.");
      return;
    }
    const due = new Date(`${date}T${time}:00`);
    const delay = due.getTime() - Date.now();
    if (delay < 0 || delay > 2147483647) {
      showToast("Reminder saved. Browser reminders work for events due within about 24 days.");
      return;
    }
    window.setTimeout(() => new Notification(title, { body: `Scheduled for ${formatShortDate(date)} at ${time}.` }), delay);
    showToast("Browser reminder enabled while this page stays open.");
  }).catch(error => {
    console.error("Could not enable browser notification.", error);
    showToast("Could not enable browser notifications.");
  });
}
function addTimeEntry(form, hoursOverride) {
  const values = new FormData(form);
  const hours = hoursOverride || Number(values.get("hours"));
  if (!Number.isFinite(hours) || hours <= 0) {
    showToast("Enter a valid number of hours.");
    return;
  }
  state.timeEntries.unshift({ id: Date.now(), description: values.get("description").trim(), project: values.get("project"), hours, date: toDateKey(new Date()), member: currentUser.name });
  saveState();
  form.reset();
  document.getElementById("time-dialog").close();
  render();
  showToast("Time entry saved.");
}
async function clockAction() {
  const endpoint = workday.activeSession ? "/api/work/end" : "/api/work/start";
  try {
    await apiRequest(endpoint, { method: "POST", body: "{}" });
    await refreshSharedData();
    showToast(endpoint.endsWith("/start") ? "Work started. Your team can see you’re online." : "Work session ended.");
  } catch (error) {
    showToast(error.message);
  }
}
async function toggleLeave() {
  if (currentUser.onLeave) {
    try {
      await apiRequest("/api/leave", { method: "POST", body: JSON.stringify({ onLeave: false, date: toDateKey(new Date()) }) });
      await refreshSharedData();
      await refreshUpcomingGroupEvents();
      if (activeView === "calendar") loadCalendarData();
      showToast("Your leave status was cleared.");
    } catch (error) {
      showToast(error.message);
    }
    return;
  }
  openLeaveDialog(toDateKey(new Date()));
}
async function saveLeave(form) {
  const values = new FormData(form);
  const date = String(values.get("date") || "");
  try {
    await apiRequest("/api/leave", { method: "POST", body: JSON.stringify({ onLeave: true, date, note: values.get("note") }) });
    document.getElementById("leave-dialog").close();
    selectedCalendarDate = date;
    await refreshUpcomingGroupEvents();
    await refreshSharedData();
    if (activeView === "calendar") loadCalendarData();
    showToast(date === toDateKey(new Date()) ? "Today’s leave status is visible to the team." : "Your planned leave is on the shared team calendar.");
  } catch (error) {
    showToast(error.message);
  }
}
async function cancelScheduledLeave(date) {
  try {
    await apiRequest("/api/leave", {
      method: "POST",
      body: JSON.stringify({ onLeave: false, date })
    });
    await refreshUpcomingGroupEvents();
    await refreshSharedData();
    if (activeView === "calendar") loadCalendarData();
    showToast("Your planned leave was removed.");
  } catch (error) {
    showToast(error.message);
  }
}
async function saveDailyReport() {
  const summary = document.getElementById("daily-report-text").value;
  try {
    await apiRequest("/api/reports/today", { method: "POST", body: JSON.stringify({ summary }) });
    await refreshSharedData();
    showToast("Today’s report was shared with the team.");
  } catch (error) {
    showToast(error.message);
  }
}
async function logout() {
  try {
    await apiRequest("/api/auth/logout", { method: "POST", body: "{}" });
    if (eventSource) eventSource.close();
    eventSource = null;
    currentUser = null;
    updateDashboardAd();
    document.getElementById("app-shell").hidden = true;
    document.getElementById("auth-screen").hidden = false;
    document.getElementById("auth-form").reset();
    showAuthError("");
  } catch (error) {
    showToast(error.message);
  }
}
function updateTimerDisplay() {
  const display = document.getElementById("timer-display");
  if (!display) return;
  const elapsed = timerSeconds + (timerStartedAt ? Math.floor((Date.now() - timerStartedAt) / 1000) : 0);
  const hours = String(Math.floor(elapsed / 3600)).padStart(2, "0");
  const mins = String(Math.floor(elapsed % 3600 / 60)).padStart(2, "0");
  const secs = String(elapsed % 60).padStart(2, "0");
  display.textContent = `${hours}:${mins}:${secs}`;
}
function toggleTimer() {
  if (timerStartedAt) {
    timerSeconds += Math.floor((Date.now() - timerStartedAt) / 1000);
    timerStartedAt = null;
  } else {
    timerStartedAt = Date.now();
  }
  render();
}
function saveTimerSession() {
  const elapsed = timerSeconds + (timerStartedAt ? Math.floor((Date.now() - timerStartedAt) / 1000) : 0);
  if (elapsed < 60) {
    showToast("Track at least one minute before saving a session.");
    return;
  }
  const hours = Math.round(elapsed / 3600 * 4) / 4;
  timerStartedAt = null;
  timerSeconds = 0;
  openDialog("time-dialog");
  document.querySelector("#time-form [name=hours]").value = String(Math.max(.25, hours));
}
function openProjectDialog(projectId = null) {
  const form = document.getElementById("project-form");
  const project = projectId ? state.projects.find(item => item.id === Number(projectId)) : null;
  form.reset();
  form.elements.projectId.value = project ? String(project.id) : "";
  form.elements.name.value = project ? project.name : "";
  form.elements.description.value = project ? project.description : "";
  document.getElementById("project-dialog-title").textContent = project ? "Edit project" : "Create a project";
  document.getElementById("project-dialog-submit").textContent = project ? "Save changes" : "Create project";
  document.getElementById("project-dialog-note").textContent = project
    ? "Changes are shown to everyone on the team."
    : "Everyone on the team can see this project. You will join it automatically; teammates can join or leave at any time.";
  openDialog("project-dialog");
}
function openDeleteProjectDialog(projectId) {
  const project = state.projects.find(item => item.id === Number(projectId));
  if (!project) return;
  const form = document.getElementById("delete-project-form");
  form.elements.projectId.value = String(project.id);
  document.getElementById("delete-project-title").textContent = `Delete “${project.name}”?`;
  document.getElementById("delete-project-note").textContent = project.tasks
    ? `This also deletes its ${project.tasks} task${project.tasks === 1 ? "" : "s"} for everyone on the team. This cannot be undone.`
    : "The project is removed for everyone on the team. This cannot be undone.";
  openDialog("delete-project-dialog");
}
async function deleteProject(form) {
  const submitButton = form.querySelector('button[value="default"]');
  submitButton.disabled = true;
  try {
    await apiRequest(`/api/projects/${Number(form.elements.projectId.value)}`, { method: "DELETE" });
    document.getElementById("delete-project-dialog").close();
    await refreshSharedData();
    showToast("Project deleted.");
  } catch (error) {
    showToast(error.message);
  } finally {
    submitButton.disabled = false;
  }
}
async function addProject(form) {
  const values = new FormData(form);
  const submitButton = form.querySelector('button[value="default"]');
  const projectId = Number(values.get("projectId")) || null;
  submitButton.disabled = true;
  try {
    await apiRequest(projectId ? `/api/projects/${projectId}` : "/api/projects", {
      method: projectId ? "PATCH" : "POST",
      body: JSON.stringify({
        name: String(values.get("name") || "").trim(),
        description: String(values.get("description") || "").trim()
      })
    });
    form.reset();
    document.getElementById("project-dialog").close();
    await refreshSharedData();
    showToast(projectId ? "Project updated." : "Project shared with the team. You joined automatically.");
  } catch (error) {
    showToast(error.message);
  } finally {
    submitButton.disabled = false;
  }
}
async function changeProjectMembership(projectId, action) {
  try {
    await apiRequest(`/api/projects/${Number(projectId)}/${action}`, { method: "POST", body: "{}" });
    await refreshSharedData();
    showToast(action === "join" ? "You joined the project." : "You left the project.");
  } catch (error) {
    showToast(error.message);
  }
}
async function toggleBreakStatus() {
  const status = currentUser.availabilityStatus === "On a short break" ? "Available" : "On a short break";
  try {
    await apiRequest("/api/work/availability", { method: "POST", body: JSON.stringify({ status }) });
    await refreshSharedData();
    showToast(status === "Available" ? "Your status is available again." : "Your team can see that you’re on a short break.");
  } catch (error) {
    showToast(error.message);
  }
}
function addGoal() {
  const title = window.prompt("Goal name:");
  if (title === null) return;
  const trimmed = title.trim();
  if (!trimmed) {
    showToast("A goal name is required.");
    return;
  }
  state.goals.push({ title: trimmed, category: "Team goal", progress: 0, target: "New goal" });
  saveState();
  render();
  showToast("Goal added.");
}

let authMode = "login";
function authSubmitLabel(mode) {
  return mode === "register" ? "Create account" : mode === "forgot" ? "Reset password" : "Sign in";
}
function setAuthMode(mode) {
  authMode = mode;
  const isRegister = mode === "register";
  const isForgot = mode === "forgot";
  document.getElementById("auth-heading").textContent = isRegister
    ? "Create your LSD account"
    : isForgot ? "Reset your password" : "Welcome back";
  document.getElementById("auth-description").textContent = isRegister
    ? "Join your team to share today's status and work report."
    : isForgot
      ? "Ask your team admin for a one-time reset code."
      : "Sign in to see your team and today's work.";
  document.getElementById("auth-confirm-field").hidden = !(isRegister || isForgot);
  document.getElementById("auth-confirm-password").required = isRegister || isForgot;
  document.getElementById("auth-invite-field").hidden = !isRegister;
  if (!isRegister) document.getElementById("auth-invite-code").value = "";
  document.getElementById("auth-reset-field").hidden = !isForgot;
  document.getElementById("auth-reset-token").required = isForgot;
  if (!isForgot) document.getElementById("auth-reset-token").value = "";
  document.getElementById("auth-reset-help").hidden = !isForgot;
  document.getElementById("auth-password-label").textContent = isForgot ? "New password" : "Password";
  document.getElementById("auth-password").autocomplete = isRegister || isForgot ? "new-password" : "current-password";
  document.getElementById("auth-submit").textContent = authSubmitLabel(mode);
  document.getElementById("auth-switch-prompt").textContent = isRegister ? "Already have an account?" : isForgot ? "" : "New to LSD?";
  document.getElementById("auth-mode-toggle").textContent = isRegister || isForgot ? "Sign in" : "Create an account";
  document.getElementById("auth-forgot-prompt").hidden = mode !== "login";
  showAuthError("");
}
document.getElementById("auth-mode-toggle").addEventListener("click", () => {
  setAuthMode(authMode === "login" ? "register" : "login");
});
document.getElementById("auth-forgot-toggle").addEventListener("click", () => setAuthMode("forgot"));
document.getElementById("auth-form").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const values = new FormData(form);
  const name = String(values.get("name") || "").trim();
  const password = values.get("password");
  const isRegister = authMode === "register";
  const isForgot = authMode === "forgot";
  if ((isRegister || isForgot) && password !== values.get("confirmPassword")) {
    showAuthError("The passwords do not match.");
    return;
  }
  const submitButton = document.getElementById("auth-submit");
  submitButton.disabled = true;
  document.getElementById("auth-mode-toggle").disabled = true;
  document.getElementById("auth-forgot-toggle").disabled = true;
  submitButton.textContent = isRegister ? "Creating account…" : isForgot ? "Resetting password…" : "Signing in…";
  showAuthError("");
  try {
    if (isForgot) {
      await apiRequest("/api/auth/reset-password", {
        method: "POST",
        body: JSON.stringify({ name, password, resetToken: values.get("resetToken") })
      });
      form.reset();
      setAuthMode("login");
      showAuthError("Password reset. Please sign in with your new password.", false);
      return;
    }
    const result = await apiRequest(isRegister ? "/api/auth/register" : "/api/auth/login", {
      method: "POST",
      body: JSON.stringify({
        name,
        password,
        ...(isRegister ? { inviteCode: values.get("inviteCode") } : {})
      })
    });
    await enterApp(result.user);
  } catch (error) {
    showAuthError(error.message);
  } finally {
    submitButton.disabled = false;
    document.getElementById("auth-mode-toggle").disabled = false;
    document.getElementById("auth-forgot-toggle").disabled = false;
    submitButton.textContent = authSubmitLabel(authMode);
  }
});
document.getElementById("leave-form").addEventListener("submit", event => {
  event.preventDefault();
  saveLeave(event.currentTarget);
});
document.getElementById("profile-form").addEventListener("submit", event => {
  event.preventDefault();
  saveProfileAvatar();
});
document.getElementById("profile-avatar-file").addEventListener("change", event => {
  const file = event.currentTarget.files[0];
  if (file) prepareAvatar(file);
});

document.addEventListener("click", event => {
  const closeButton = event.target.closest("[data-dialog-close]");
  if (closeButton) {
    closeButton.closest("dialog").close();
    return;
  }
  const memberCard = event.target.closest("[data-member-id]");
  if (memberCard) {
    showMemberDetails(Number(memberCard.dataset.memberId));
    return;
  }
  const viewButton = event.target.closest("[data-view], [data-view-link]");
  if (viewButton) {
    navigate(viewButton.dataset.view || viewButton.dataset.viewLink);
    return;
  }
  const action = event.target.closest("[data-action]")?.dataset.action;
  if (action === "add-task") openTaskDialog();
  else if (action === "add-event") openDialog("event-dialog");
  else if (action === "add-group-event") openDialog("group-event-dialog");
  else if (action === "schedule-leave") openLeaveDialog(selectedCalendarDate);
  else if (action === "edit-profile") openProfileDialog();
  else if (action === "remove-profile-photo") {
    profileAvatarDraft = "";
    renderProfileAvatarPreview();
  }
  else if (action === "add-time") openDialog("time-dialog");
  else if (action === "edit-work-status") openCurrentWorkDialog();
  else if (action === "add-project") openProjectDialog();
  else if (action === "create-project-from-task") {
    document.getElementById("task-dialog").close();
    openDialog("project-dialog");
  }
  else if (action === "add-goal") addGoal();
  else if (action === "clock") clockAction();
  else if (action === "timer") toggleTimer();
  else if (action === "timer-save") saveTimerSession();
  else if (action === "toggle-leave") toggleLeave();
  else if (action === "toggle-break") toggleBreakStatus();
  else if (action === "save-report") saveDailyReport();
  else if (action === "download-report") downloadCalendarReport();
  else if (action === "download-presentation-report") downloadCalendarReport(presentationReport, reportMembers(), reportScope);
  else if (action === "logout") logout();

  const completeButton = event.target.closest("[data-complete]");
  if (completeButton) toggleTask(completeButton.dataset.complete);
  const joinButton = event.target.closest("[data-join-project]");
  if (joinButton) changeProjectMembership(joinButton.dataset.joinProject, "join");
  const editProjectButton = event.target.closest("[data-edit-project]");
  if (editProjectButton) openProjectDialog(editProjectButton.dataset.editProject);
  const deleteProjectButton = event.target.closest("[data-delete-project]");
  if (deleteProjectButton) openDeleteProjectDialog(deleteProjectButton.dataset.deleteProject);
  const leaveProjectButton = event.target.closest("[data-leave-project]");
  if (leaveProjectButton) changeProjectMembership(leaveProjectButton.dataset.leaveProject, "leave");
  const projectTaskButton = event.target.closest("[data-project-task]");
  if (projectTaskButton) openTaskDialog(projectTaskButton.dataset.projectTask);
  const filterButton = event.target.closest("[data-filter]");
  if (filterButton) {
    taskFilter = filterButton.dataset.filter;
    render();
  }
  const reportPeriodButton = event.target.closest("[data-report-period]");
  if (reportPeriodButton) {
    reportPeriod = reportPeriodButton.dataset.reportPeriod;
    reportSlide = 0;
    loadPresentationReport();
    return;
  }
  const reportScopeButton = event.target.closest("[data-report-scope]");
  if (reportScopeButton) {
    reportScope = reportScopeButton.dataset.reportScope;
    reportSlide = 0;
    render();
    return;
  }
  const reportSlideButton = event.target.closest("[data-report-slide]");
  if (reportSlideButton) {
    reportSlide = Number(reportSlideButton.dataset.reportSlide);
    render();
    return;
  }
  const reportNavButton = event.target.closest("[data-report-nav]");
  if (reportNavButton) {
    const anchor = new Date(`${reportAnchorDate}T12:00:00`);
    const amount = Number(reportNavButton.dataset.reportNav);
    if (reportPeriod === "day") anchor.setDate(anchor.getDate() + amount);
    else if (reportPeriod === "week") anchor.setDate(anchor.getDate() + amount * 7);
    else if (reportPeriod === "month") {
      anchor.setDate(1);
      anchor.setMonth(anchor.getMonth() + amount);
    } else {
      anchor.setFullYear(anchor.getFullYear() + amount);
    }
    reportAnchorDate = toDateKey(anchor);
    reportSlide = 0;
    loadPresentationReport();
    return;
  }
  const reportTodayButton = event.target.closest("[data-report-today]");
  if (reportTodayButton) {
    reportAnchorDate = toDateKey(new Date());
    reportSlide = 0;
    loadPresentationReport();
    return;
  }
  const dateButton = event.target.closest("[data-select-date]");
  if (dateButton) {
    selectedCalendarDate = dateButton.dataset.selectDate;
    render();
    if (activeView === "calendar") loadCalendarData();
    return;
  }
  const calendarViewButton = event.target.closest("[data-calendar-view]");
  if (calendarViewButton) {
    calendarView = calendarViewButton.dataset.calendarView;
    render();
    loadCalendarData();
    return;
  }
  const calendarNavButton = event.target.closest("[data-calendar-nav]");
  if (calendarNavButton) {
    const anchor = new Date(`${selectedCalendarDate}T12:00:00`);
    const amount = Number(calendarNavButton.dataset.calendarNav);
    if (calendarView === "day") anchor.setDate(anchor.getDate() + amount);
    else if (calendarView === "week") anchor.setDate(anchor.getDate() + amount * 7);
    else {
      const monthStep = calendarView === "quarter" ? 3 : calendarView === "year" ? 12 : 1;
      const target = new Date(anchor.getFullYear(), anchor.getMonth() + amount * monthStep, 1, 12);
      target.setDate(Math.min(anchor.getDate(), new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()));
      anchor.setTime(target.getTime());
    }
    selectedCalendarDate = toDateKey(anchor);
    render();
    loadCalendarData();
    return;
  }
  const todayButton = event.target.closest("[data-calendar-today]");
  if (todayButton) {
    selectedCalendarDate = toDateKey(new Date());
    render();
    loadCalendarData();
    return;
  }
  const waButton = event.target.closest("[data-whatsapp]");
  if (waButton) {
    const items = waButton.dataset.kind === "task" ? state.tasks : [...state.events, ...groupEvents];
    const item = items.find(entry => entry.id === Number(waButton.dataset.whatsapp));
    if (item) makeWhatsAppMessage(waButton.dataset.kind, item);
  }
  const cancelLeaveButton = event.target.closest("[data-cancel-leave]");
  if (cancelLeaveButton) cancelScheduledLeave(cancelLeaveButton.dataset.cancelLeave);
});
document.addEventListener("keydown", event => {
  const memberCard = event.target.closest("[data-member-id]");
  if (memberCard && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    showMemberDetails(Number(memberCard.dataset.memberId));
  }
});

document.getElementById("task-form").addEventListener("submit", event => {
  event.preventDefault();
  addTask(event.currentTarget);
});
document.getElementById("project-form").addEventListener("submit", event => {
  event.preventDefault();
  addProject(event.currentTarget);
});
document.getElementById("delete-project-form").addEventListener("submit", event => {
  event.preventDefault();
  deleteProject(event.currentTarget);
});
document.getElementById("task-project").addEventListener("change", event => {
  updateTaskAssignees(event.currentTarget.value);
});
document.addEventListener("change", event => {
  const statusSelect = event.target.closest("[data-task-status]");
  if (statusSelect) updateTaskStatus(statusSelect.dataset.taskStatus, statusSelect.value);
});
document.getElementById("event-form").addEventListener("submit", event => {
  event.preventDefault();
  addEvent(event.currentTarget);
});
document.getElementById("group-event-form").addEventListener("submit", event => {
  event.preventDefault();
  addGroupEvent(event.currentTarget);
});
document.getElementById("current-work-form").addEventListener("submit", event => {
  event.preventDefault();
  saveCurrentWork(event.currentTarget);
});
document.getElementById("time-form").addEventListener("submit", event => {
  event.preventDefault();
  addTimeEntry(event.currentTarget);
});
document.getElementById("global-search").addEventListener("input", applySearch);
document.getElementById("global-search").addEventListener("keydown", event => {
  if (event.key === "Escape") {
    event.currentTarget.value = "";
    applySearch();
  }
});
document.addEventListener("keydown", event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
    event.preventDefault();
    document.getElementById("global-search").focus();
  }
});
document.getElementById("notification-button").addEventListener("click", async () => {
  if (!("Notification" in window)) {
    showToast("Browser notifications are not supported here.");
    return;
  }
  const permission = await Notification.requestPermission();
  showToast(permission === "granted" ? "Browser notifications enabled." : "Browser notifications were not enabled.");
});
const themeButton = document.getElementById("theme-button");
function setDarkMode(enabled) {
  document.body.classList.toggle("dark-mode", enabled);
  document.querySelector('meta[name="theme-color"]').content = enabled ? "#151a24" : "#f5f7fb";
  themeButton.textContent = enabled ? "☀" : "☾";
  themeButton.title = enabled ? "Switch to light mode" : "Switch to dark mode";
  themeButton.setAttribute("aria-label", themeButton.title);
  themeButton.setAttribute("aria-pressed", String(enabled));
  localStorage.setItem("orbit-theme", enabled ? "dark" : "light");
}
themeButton.addEventListener("click", () => setDarkMode(!document.body.classList.contains("dark-mode")));
setDarkMode(localStorage.getItem("orbit-theme") === "dark");
const holidayDate = new Date();
document.body.classList.toggle("holiday-season", holidayDate.getMonth() === 11 && holidayDate.getDate() <= 26);
document.getElementById("mobile-menu").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("open"));
window.setInterval(updateTimerDisplay, 1000);
window.setInterval(() => { if (!document.hidden) loadLmsStatus(); }, 60_000);

startApp();
