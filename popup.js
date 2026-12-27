const $ = (id) => document.getElementById(id);

const startBtn = $("startBtn");
const statusEl = $("status");
const messageBar = $("messageBar");
const undoBtn = $("undoBtn");
const progressWrap = $("progressWrap");
const progressBar = $("progressBar");
const progressFill = $("progressFill");
const progressText = $("progressText");
const progressNote = $("progressNote");
const cancelBtn = $("cancelBtn");
const resultInfo = $("resultInfo");
const resultMeta = $("resultMeta");
const accountHint = $("accountHint");
const firstRun = $("firstRun");
const tabs = $("tabs");
const panels = $("panels");
const searchRow = $("searchRow");
const searchInput = $("searchInput");
const botSearchRow = $("botSearchRow");
const botSearchInput = $("botSearchInput");
const exportBtn = $("exportBtn");
const accountLine = $("accountLine");
const headerLogo = $("headerLogo");
const appHeader = document.querySelector(".header");
const settingsBtn = $("settingsBtn");
const settingsPanel = $("settingsPanel");
const detailedBotScoresInput = $("detailedBotScores");
const appMain = $("appMain");
const tipModal = $("tipModal");
const tipModalContinue = $("tipModalContinue");
const tipModalCancel = $("tipModalCancel");

const ALL_TABS = ["notBack", "notMe", "mutual", "following", "followers"];
const DEFAULT_TAB = "notBack";
const SECTIONS = ["relationships", "analytics", "bots"];
const BOT_SCORE_MIN = 25;
const LIST_CHUNK = 100;
const SEARCH_DEBOUNCE_MS = 120;
const CONFIRM_MS = 3000;
const CONFIRM_GUARD_MS = 400;
const UNDO_MS = 10000;
const OK_STATUS_MS = 12000;

const state = {
  // Account of the shown result; without a result: the account of the open tab.
  me: null,
  following: [],
  followers: [],
  mutual: [],
  notFollowingBack: [],
  notFollowedByMe: [],
  counts: null,
  activeTab: DEFAULT_TAB,
  activeSection: "relationships",
  query: "",
  botQuery: "",
  scroll: { list: 0, bots: 0 },
  lang: "en",
  status: null,
  progress: { jobId: null, pct: 0, indeterminate: true, message: null },
  undo: [],
  analysisRuns: 0,
  analysisRunning: false,
  // Job being shown as running (reconstructed from storage after a reopen).
  jobId: null,
  jobPlatform: null,
  jobAliveAt: 0,
  finishedAt: null,
  resultJobId: null,
  resultAccountId: null,
  resultPlatform: null,
  // Platform of the open tab (what "Start analysis" would analyse).
  platformId: "instagram",
  // Logged-in account of that tab: { platform, id, username }.
  tabAccount: null,
  unfollowMode: "safe",
  detailedBotScores: false,
  pendingManual: {},
};

/* ---------- platforms / accounts ---------- */

function platformList() {
  return typeof PLATFORMS !== "undefined" ? PLATFORMS : [];
}

function platformById(id) {
  return platformList().find((p) => p.id === id) || platformList()[0] || null;
}

function platformForUrl(url) {
  return platformList().find((p) => p.match(url || "")) || null;
}

function platformLabel(id) {
  return platformById(id)?.label || id || "";
}

/** Platform of the shown lists. List actions follow this, never the open tab. */
function listPlatformId() {
  return state.resultPlatform || state.platformId || "instagram";
}

function profileUrlFor(username) {
  const platform = platformById(listPlatformId());
  if (platform?.profileUrl) return platform.profileUrl(username);
  return `https://www.instagram.com/${encodeURIComponent(username)}/`;
}

/** True when list actions only open the profile (safe mode, or no direct support). */
function safeUnfollowActive() {
  if (!platformById(listPlatformId())?.supportsDirectUnfollow) return true;
  return state.unfollowMode !== "direct";
}

function sameId(a, b) {
  return a != null && b != null && String(a) !== "" && String(a) === String(b);
}

/** " (@name)" or "" when the name is unknown. */
function whoSuffix(username) {
  return username ? ` (@${username})` : "";
}

/** Merge account data without replacing known values by empty ones. */
function mergeMe(known, fresh) {
  const merged = { ...(known || {}) };
  for (const [key, value] of Object.entries(fresh || {})) {
    if (value != null && value !== "") merged[key] = value;
  }
  return merged;
}

/* ---------- opened-profile reminders ---------- */

/*
 * pendingManual["<platform>:<account>:<userId>"] = { action, at } where
 * <account> is me.id of the shown result. action "requested" marks a follow
 * request that was sent and is waiting. Older builds stored
 * "<platform>:<userId>" = action (no account): those are still shown and
 * removed when you mark them, but never auto-removed by an analysis.
 */
function pendingKey(userId) {
  const account = state.resultAccountId;
  return account ? `${listPlatformId()}:${account}:${userId}` : `${listPlatformId()}:${userId}`;
}

function legacyPendingKey(userId) {
  return `${listPlatformId()}:${userId}`;
}

function pendingAction(userId) {
  const value = state.pendingManual[pendingKey(userId)] ?? state.pendingManual[legacyPendingKey(userId)];
  return typeof value === "string" ? value : value?.action || null;
}

async function storePending() {
  try {
    await chrome.storage.local.set({ pendingManual: state.pendingManual });
  } catch {
    /* only a reminder */
  }
}

function rememberPending(userId, action) {
  state.pendingManual[pendingKey(userId)] = { action, at: Date.now() };
  return storePending();
}

/** Drops the reminders of a user and returns them (for undo). */
function forgetPending(userId) {
  const removed = {};
  for (const key of new Set([pendingKey(userId), legacyPendingKey(userId)])) {
    if (key in state.pendingManual) {
      removed[key] = state.pendingManual[key];
      delete state.pendingManual[key];
    }
  }
  if (Object.keys(removed).length) storePending();
  return removed;
}

/**
 * Opened-profile reminders of this account that an analysis finished *after*
 * the reminder was created can confirm are dropped (same rule for live and
 * restored results). Reminders of other accounts and legacy entries stay.
 */
function reconcilePendingManual(platform, accountId, finishedAt, following, followers) {
  if (!platform || !accountId || !finishedAt) return;
  const prefix = `${platform}:${accountId}:`;
  const followingIds = new Set((following || []).map((u) => u.id));
  const followerIds = new Set((followers || []).map((u) => u.id));
  let changed = false;
  for (const [key, value] of Object.entries(state.pendingManual)) {
    if (!key.startsWith(prefix) || !value || typeof value !== "object") continue;
    if (!(value.at < finishedAt)) continue;
    const id = key.slice(prefix.length);
    const resolved =
      value.action === "requested" ||
      (value.action === "follow" && followingIds.has(id)) ||
      (value.action === "unfollow" && !followingIds.has(id)) ||
      (value.action === "remove_follower" && !followerIds.has(id));
    if (resolved) {
      delete state.pendingManual[key];
      changed = true;
    }
  }
  if (changed) storePending();
}

/* ---------- i18n ---------- */

function template(key) {
  return (I18N[state.lang] || I18N.en)[key] ?? I18N.en[key] ?? key;
}

/** Plain text (for textContent / attributes). */
function t(key, vars = {}) {
  return template(key).replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));
}

/**
 * A message is { key, vars } or { text } (raw, e.g. from a content script).
 * It is stored as such and turned into HTML when shown, so a language switch
 * can translate it. Values are escaped; { key } and { time } values are resolved.
 */
function messageHtml(message) {
  if (message.key === undefined) return escapeHtml(message.text ?? "");
  const vars = message.vars || {};
  return template(message.key).replace(/\{(\w+)\}/g, (m, k) => {
    if (!(k in vars)) return m;
    const value = vars[k];
    if (value && typeof value === "object") {
      return value.time !== undefined ? escapeHtml(formatTime(value.time)) : messageHtml(value);
    }
    return escapeHtml(value ?? "");
  });
}

/** Error with translatable messages. */
class PopupError extends Error {
  constructor(...messages) {
    super(messages.map((m) => m.key || m.text).join(" "));
    this.messages = messages;
  }
}

function errorMessages(err) {
  return err?.messages || [{ text: err?.message || String(err) }];
}

/** Local clock time; with seconds when it is close, with the date on another day. */
function formatTime(ts) {
  const options = { hour: "numeric", minute: "2-digit" };
  if (ts - Date.now() < 120000) options.second = "2-digit";
  if (new Date(ts).toDateString() !== new Date().toDateString()) {
    options.day = "numeric";
    options.month = "short";
  }
  return new Intl.DateTimeFormat(state.lang, options).format(ts);
}

function formatAge(ts) {
  const minutes = Math.floor((Date.now() - ts) / 60000);
  if (minutes < 1) return t("ageNow");
  const relative = new Intl.RelativeTimeFormat(state.lang);
  if (minutes < 60) return relative.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return relative.format(-hours, "hour");
  return relative.format(-Math.floor(hours / 24), "day");
}

function applyStaticI18n() {
  document.documentElement.lang = state.lang === "de" ? "de" : "en";
  document.title = t("appTitle");

  document.querySelectorAll("[data-i18n]").forEach((el) => {
    el.textContent = t(el.getAttribute("data-i18n"));
  });
  document.querySelectorAll("[data-i18n-html]").forEach((el) => {
    el.innerHTML = messageHtml({ key: el.getAttribute("data-i18n-html") });
  });
  document.querySelectorAll("[data-i18n-placeholder]").forEach((el) => {
    el.placeholder = t(el.getAttribute("data-i18n-placeholder"));
  });
  document.querySelectorAll("[data-i18n-aria]").forEach((el) => {
    el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria")));
  });
  document.querySelectorAll("[data-i18n-title]").forEach((el) => {
    el.title = t(el.getAttribute("data-i18n-title"));
  });
  document.querySelectorAll(".lang-btn").forEach((btn) => {
    const on = btn.dataset.lang === state.lang;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });

  syncSettingsToggleUi(isSettingsOpen());
  applyUnfollowModeUi();
  refreshHeaderDisplay();
  updateLayout();
  renderStatus();
  renderProgress();
}

async function setLanguage(lang) {
  if (!I18N[lang]) return;
  state.lang = lang;
  applyStaticI18n();
  renderActive({ keepScroll: true });
  try {
    await chrome.storage.local.set({ lang });
  } catch {
    /* ignore */
  }
}

/* ---------- UI helpers ---------- */

function show(el, yes = true) {
  el.classList.toggle("hidden", !yes);
}

function escapeHtml(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function debounce(fn, ms) {
  let timer = null;
  return () => {
    clearTimeout(timer);
    timer = setTimeout(fn, ms);
  };
}

let statusTimer = null;

/**
 * Message below the lists. `messages`: one message or several, shown in a row.
 * kind: "ok" (hides itself), "error", "" (neutral).
 */
function setStatus(messages, kind = "") {
  clearTimeout(statusTimer);
  state.status = { messages: [].concat(messages), kind };
  if (kind === "ok") statusTimer = setTimeout(clearStatus, OK_STATUS_MS);
  renderStatus();
}

function clearStatus() {
  clearTimeout(statusTimer);
  state.status = null;
  renderStatus();
}

function renderStatus() {
  const status = state.status;
  statusEl.className = "status" + (status?.kind ? ` ${status.kind}` : "");
  statusEl.innerHTML = status ? status.messages.map(messageHtml).join(" ") : "";
  show(undoBtn, state.undo.length > 0);
  show(messageBar, Boolean(status) || state.undo.length > 0);
}

/** Which blocks are visible, depending on whether a result exists and a job runs. */
function updateLayout() {
  const hasResult = Boolean(state.counts);
  appMain.classList.toggle("has-result", hasResult);
  show(firstRun, !hasResult && !state.analysisRunning);
  for (const el of [resultInfo, tabs, searchRow, panels, botSearchRow]) show(el, hasResult);

  startBtn.classList.toggle("primary", !hasResult);
  startBtn.classList.toggle("ghost", hasResult);
  startBtn.setAttribute("data-i18n", hasResult ? "refresh" : "startAnalysis");
  startBtn.textContent = t(hasResult ? "refresh" : "startAnalysis");
  startBtn.title = hasResult ? t("refreshTitle") : "";
  startBtn.disabled = state.analysisRunning;

  if (hasResult) {
    const vars = {
      platform: platformLabel(state.resultPlatform),
      user: state.me?.username || "",
      age: state.finishedAt ? formatAge(state.finishedAt) : "",
    };
    resultMeta.textContent = t(vars.user ? "resultMeta" : "resultMetaNoUser", vars);
    resultMeta.title = state.finishedAt
      ? new Intl.DateTimeFormat(state.lang, { dateStyle: "medium", timeStyle: "short" }).format(state.finishedAt)
      : "";
  }
  renderAccountHint();
}

/** Tell when the shown lists belong to another platform/account than the open tab. */
function renderAccountHint() {
  const tab = state.tabAccount;
  const otherPlatform = tab && tab.platform !== state.resultPlatform;
  const mismatch = Boolean(
    state.counts && tab && (otherPlatform || !sameId(tab.id, state.resultAccountId))
  );
  accountHint.textContent = mismatch
    ? t(otherPlatform ? "hintOtherPlatform" : "hintOtherAccount", {
        platform: platformLabel(tab.platform),
        who: whoSuffix(tab.username),
      })
    : "";
  show(accountHint, mismatch);
}

/* ---------- avatars ---------- */

function placeholderAvatar(username) {
  const d = document.createElement("div");
  d.className = "avatar placeholder";
  d.textContent = (username || "?").slice(0, 1).toUpperCase();
  return d;
}

const avatarCache = new Map(); // picture URL → blob URL

/**
 * Instagram's image servers refuse to be embedded by other origins. The popup
 * then loads the picture itself, without cookies. The site tab is not involved.
 */
async function loadAvatarBlob(url) {
  if (!/^https:\/\/([\w-]+\.)*(cdninstagram\.com|fbcdn\.net)\//.test(url)) throw new Error("not supported");
  if (!avatarCache.has(url)) {
    const res = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    avatarCache.set(url, URL.createObjectURL(await res.blob()));
  }
  return avatarCache.get(url);
}

/** Load `url` into `img`; `onFail` runs when the picture is not available at all. */
function setAvatarSource(img, url, onFail) {
  img.referrerPolicy = "no-referrer";
  let retried = avatarCache.has(url);
  img.onerror = async () => {
    if (retried) {
      onFail();
      return;
    }
    retried = true;
    try {
      img.src = await loadAvatarBlob(url);
    } catch {
      onFail();
    }
  };
  img.src = avatarCache.get(url) || url;
}

function buildAvatar(u) {
  const wrap = document.createElement("div");
  wrap.className = "avatar-wrap";
  if (!u.profilePic) {
    wrap.appendChild(placeholderAvatar(u.username));
    return wrap;
  }
  const img = document.createElement("img");
  img.className = "avatar";
  img.alt = "";
  img.loading = "lazy";
  img.decoding = "async";
  setAvatarSource(img, u.profilePic, () => img.replaceWith(placeholderAvatar(u.username)));
  wrap.appendChild(img);
  return wrap;
}

function setHeaderLogoFallback() {
  headerLogo.classList.remove("has-photo");
  headerLogo.innerHTML = '<span class="logo-fallback">FC</span>';
}

let headerPic = "";

function refreshHeaderDisplay() {
  const me = state.me;
  accountLine.textContent = me?.username ? `@${me.username}` : t("tagline");
  const pic = (me?.username && me.profilePic) || "";
  if (!pic) {
    headerPic = "";
    setHeaderLogoFallback();
    return;
  }
  if (pic === headerPic) return;
  headerPic = pic;
  const img = document.createElement("img");
  img.className = "logo-photo";
  img.alt = "";
  setAvatarSource(img, pic, setHeaderLogoFallback);
  headerLogo.classList.add("has-photo");
  headerLogo.replaceChildren(img);
}

/* ---------- lists (only the visible one is in the DOM) ---------- */

/** The mounted list: { panel, scrollKey, items, build, shown }. */
let listView = null;

function appendChunk() {
  const view = listView;
  if (!view || view.shown >= view.items.length) return false;
  const frag = document.createDocumentFragment();
  for (const u of view.items.slice(view.shown, view.shown + LIST_CHUNK)) frag.appendChild(view.build(u));
  view.shown = Math.min(view.items.length, view.shown + LIST_CHUNK);
  view.panel.appendChild(frag);
  return true;
}

function emptyNote(text) {
  const empty = document.createElement("div");
  empty.className = "empty";
  empty.textContent = text;
  return empty;
}

function mountList(panel, scrollKey, items, build, emptyText) {
  const top = state.scroll[scrollKey];
  panel.replaceChildren();
  listView = { panel, scrollKey, items, build, shown: 0 };
  if (!items.length) {
    panel.appendChild(emptyNote(emptyText));
    return;
  }
  appendChunk();
  if (top > 0 && panel.clientHeight) {
    while (panel.scrollHeight < top + panel.clientHeight && appendChunk());
  }
  panel.scrollTop = top;
}

function onPanelScroll(panel) {
  // A hidden panel reports 0: keep the remembered position.
  if (listView?.panel !== panel || !panel.clientHeight) return;
  state.scroll[listView.scrollKey] = panel.scrollTop;
  if (panel.scrollTop + panel.clientHeight > panel.scrollHeight - 600) appendChunk();
  saveViewSoon();
}

function matchesQuery(list, query) {
  const q = query.trim().toLowerCase();
  if (!q) return list;
  return list.filter(
    (u) => u.username.toLowerCase().includes(q) || (u.fullName || "").toLowerCase().includes(q)
  );
}

function listForKey(key) {
  if (key === "following") return state.following;
  if (key === "followers") return state.followers;
  if (key === "mutual") return state.mutual;
  if (key === "notMe") return state.notFollowedByMe;
  return state.notFollowingBack;
}

let followingIds = { source: null, ids: new Set() };

function isFollowing(userId) {
  if (followingIds.source !== state.following) {
    followingIds = { source: state.following, ids: new Set(state.following.map((u) => u.id)) };
  }
  return followingIds.ids.has(userId);
}

let suspectedBots = { source: null, list: [] };

/** Followers with a relevant bot score, highest first (scored once per follower list). */
function botCandidates() {
  if (suspectedBots.source !== state.followers) {
    suspectedBots = {
      source: state.followers,
      list: window.IGAnalytics.sortByBotScoreDesc(state.followers).filter((u) => u.botScore >= BOT_SCORE_MIN),
    };
  }
  return suspectedBots.list;
}

function renderRelationships() {
  for (const key of ALL_TABS) {
    if (key !== state.activeTab) $(`panel-${key}`).replaceChildren();
  }
  if (!state.counts) return;
  const key = state.activeTab;
  mountList(
    $(`panel-${key}`),
    "list",
    matchesQuery(listForKey(key), state.query),
    (u) => userCard(u, key),
    state.query.trim() ? t("noSearchResults") : t("emptyList")
  );
}

function renderBots() {
  const panel = $("panel-bots");
  if (!state.followers.length) {
    listView = null;
    panel.replaceChildren(emptyNote(state.counts ? t("botNeedFollowers") : t("needAnalysisFirst")));
    return;
  }
  mountList(
    panel,
    "bots",
    matchesQuery(botCandidates(), state.botQuery),
    botCard,
    state.botQuery.trim() ? t("noSearchResults") : t("botsNoneAboveThreshold")
  );
}

/** Render the visible section. Rows kept in a "done" state disappear here. */
function renderActive({ keepScroll = false } = {}) {
  if (!keepScroll) state.scroll[state.activeSection === "bots" ? "bots" : "list"] = 0;
  if (state.activeSection === "analytics") renderAnalytics();
  else if (state.activeSection === "bots") renderBots();
  else renderRelationships();
}

function cardShell(u, subHtml) {
  const row = document.createElement("div");
  row.className = "user-card";
  row.dataset.userId = u.id;

  const link = document.createElement("a");
  link.className = "user-link";
  link.href = profileUrlFor(u.username);
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = t("openProfile", { user: u.username });
  link.addEventListener("click", (e) => {
    if (e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    openProfileTab(u.username).catch((err) => setStatus(errorMessages(err), "error"));
  });
  link.appendChild(buildAvatar(u));

  const meta = document.createElement("div");
  meta.className = "user-meta";
  meta.innerHTML = `<div class="name">@${escapeHtml(u.username)}</div><div class="full">${subHtml}</div>`;
  link.appendChild(meta);
  row.appendChild(link);

  const actions = document.createElement("div");
  actions.className = "user-actions";
  row.appendChild(actions);
  return { row, actions };
}

const ACTION_KEYS = {
  unfollow: {
    className: "unfollow",
    direct: ["unfollow", "unfollowUser"],
    open: ["openToUnfollow", "openToUnfollowUser"],
    mark: ["markUnfollowed", "markUnfollowedUser"],
    confirm: "confirmUnfollowUser",
    opened: "openedToUnfollow",
    marked: "markedUnfollowed",
    done: "unfollowed",
  },
  remove_follower: {
    className: "remove-follower",
    direct: ["removeFollower", "removeFollowerUser"],
    open: ["openToRemove", "openToRemoveUser"],
    mark: ["markRemoved", "markRemovedUser"],
    confirm: "confirmRemoveUser",
    opened: "openedToRemove",
    marked: "markedRemoved",
    done: "followerRemoved",
  },
  follow: {
    className: "follow",
    direct: ["follow", "followUser"],
    open: ["openToFollow", "openToFollowUser"],
    mark: ["markFollowed", "markFollowedUser"],
    opened: "openedToFollow",
    marked: "markedFollowed",
    done: "nowFollowing",
  },
};

function labelButton(btn, text, description) {
  btn.textContent = text;
  btn.title = description;
  btn.setAttribute("aria-label", description);
}

/** Label for the current mode: do it directly, open the profile, or mark it as done. */
function labelAction(btn, u, action) {
  const keys = ACTION_KEYS[action];
  const manual = safeUnfollowActive();
  const opened = manual && pendingAction(u.id) === action;
  const [text, description] = opened ? keys.mark : manual ? keys.open : keys.direct;
  labelButton(btn, t(text), t(description, { user: u.username }));
  if (opened) btn.dataset.opened = "1";
}

/** Keep the width while the label changes, so nothing moves under the pointer. */
function lockWidth(btn) {
  if (btn.offsetWidth) btn.style.minWidth = `${btn.offsetWidth}px`;
}

/** Final state of a button; the row stays where it is until the next view change. */
function markButtonDone(btn, row, text = t("actionDone")) {
  lockWidth(btn);
  btn.disabled = false;
  btn.dataset.done = "1";
  btn.textContent = text;
  btn.title = "";
  btn.removeAttribute("aria-label");
  btn.setAttribute("aria-disabled", "true");
  btn.classList.add("done");
  row.classList.add("is-done");
}

function actionButton(u, action, listKey, row) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `btn action ${ACTION_KEYS[action].className}`;
  if (action === "follow" && pendingAction(u.id) === "requested") {
    btn.textContent = t("requested");
    btn.disabled = true;
    return btn;
  }
  labelAction(btn, u, action);
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    // The second half of a double click must not confirm or mark anything.
    if (Date.now() - Number(btn.dataset.changedAt || 0) < CONFIRM_GUARD_MS) return;
    if (btn.dataset.armedAt && e.detail > 1) return;
    handleFriendship(u, action, listKey, btn, row);
  });
  return btn;
}

/** @param {"notBack"|"notMe"|"mutual"|"following"|"followers"} listKey */
function userCard(u, listKey) {
  const { row, actions } = cardShell(u, escapeHtml(u.fullName || ""));
  if (u.isPrivate) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = t("private");
    actions.appendChild(tag);
  }
  if (listKey === "notBack" || listKey === "following" || listKey === "mutual") {
    actions.appendChild(actionButton(u, "unfollow", listKey, row));
  }
  if (listKey === "notMe" || (listKey === "followers" && !isFollowing(u.id))) {
    actions.appendChild(actionButton(u, "follow", listKey, row));
  }
  return row;
}

function botReasonText(code) {
  const key = `botReason_${code}`;
  return key in I18N.en ? t(key) : "";
}

function botCard(u) {
  const { formatCount } = window.IGAnalytics;
  const facts = [
    u.followerCount != null ? t("botFollowers", { n: formatCount(u.followerCount) }) : "",
    u.followingCount != null ? t("botFollowing", { n: formatCount(u.followingCount) }) : "",
    (u.botReasons || []).map(botReasonText).filter(Boolean).slice(0, 2).join(", "),
  ].filter(Boolean);
  const { row, actions } = cardShell(u, facts.map(escapeHtml).join(" · "));

  const pill = document.createElement("span");
  pill.className = "score-pill " + (u.botScore >= 55 ? "high" : u.botScore >= 30 ? "mid" : "low");
  pill.textContent = t("botScore", { n: u.botScore });
  actions.appendChild(pill);
  actions.appendChild(actionButton(u, "remove_follower", "bots", row));
  if (isFollowing(u.id)) actions.appendChild(actionButton(u, "unfollow", "bots", row));
  return row;
}

/* ---------- analytics ---------- */

const CHART_LABELS = {
  mutual: "chartMutual",
  notBack: "chartNotBack",
  notMe: "chartNotMe",
  following: "following",
  followers: "followers",
  public: "chartPublic",
  private: "chartPrivate",
  verified: "chartVerified",
  notVerified: "chartNotVerified",
  riskHigh: "chartRiskHigh",
  riskMid: "chartRiskMid",
  riskFlagged: "chartRiskFlagged",
  riskClean: "chartRiskClean",
};

function buildChartCard(title, segments, centerText, centerSub) {
  const card = document.createElement("div");
  card.className = "chart-card";

  const h = document.createElement("h3");
  h.className = "chart-title";
  h.textContent = title;
  card.appendChild(h);

  const body = document.createElement("div");
  body.className = "chart-body";

  const canvas = document.createElement("canvas");
  canvas.className = "chart-canvas";
  canvas.setAttribute("aria-hidden", "true"); // the legend carries the same numbers
  body.appendChild(canvas);

  const legend = document.createElement("ul");
  legend.className = "chart-legend";
  const total = segments.reduce((s, x) => s + (Number(x.value) || 0), 0);
  for (const seg of segments) {
    const li = document.createElement("li");
    const pct = total > 0 ? Math.round(((Number(seg.value) || 0) / total) * 100) : 0;
    li.innerHTML = `
      <span class="swatch" style="background:${seg.color}"></span>
      <span class="lab">${escapeHtml(t(CHART_LABELS[seg.key]))}</span>
      <span class="num">${escapeHtml(String(seg.value))} · ${pct}%</span>`;
    legend.appendChild(li);
  }
  body.appendChild(legend);
  card.appendChild(body);

  // Draw after in DOM
  requestAnimationFrame(() => {
    window.IGAnalytics.drawDoughnut(canvas, segments, { size: 132, hole: 0.7, centerText, centerSub });
  });
  return card;
}

function renderAnalytics() {
  const summaryEl = $("analyticsSummary");
  const chartsEl = $("analyticsCharts");
  if (!state.counts) {
    summaryEl.replaceChildren();
    chartsEl.replaceChildren(emptyNote(t("needAnalysisFirst")));
    return;
  }

  const A = window.IGAnalytics;
  const s = A.buildAnalyticsSummary(state);
  const metric = (value, key) =>
    `<div class="metric"><strong>${escapeHtml(value)}</strong><span>${escapeHtml(t(key))}</span></div>`;
  summaryEl.innerHTML =
    metric(A.formatCount(s.followingCount), "following") +
    metric(A.formatCount(s.followersCount), "followers") +
    metric(A.formatPct(s.mutualRate), "metricMutualRate") +
    metric(A.formatPct(s.notBackRate), "metricNotBackRate") +
    metric(A.formatPct(s.oneWayFollowerRate), "metricOneWayFollowers") +
    metric(A.formatCount(s.botFlaggedCount), "metricBotFlagged");

  const wrap = document.createElement("div");
  wrap.className = "charts-grid";
  const card = (title, segments, center, sub) =>
    wrap.appendChild(buildChartCard(t(title), segments, center, t(sub)));
  card("chartFollowingTitle", s.followingSplit, A.formatCount(s.followingCount), "following");
  card("chartFollowersTitle", s.followersSplit, A.formatCount(s.followersCount), "followers");
  card("chartNetworkTitle", s.networkMix, A.formatPct(s.mutualRate), "chartMutual");
  card(
    "chartAudienceTitle",
    s.audienceBalance,
    A.formatCount(s.followingCount + s.followersCount),
    "chartAudienceCenter"
  );
  card("chartPrivacyTitle", s.followersPrivacy, A.formatCount(s.followersCount), "followers");
  card("chartVerifiedTitle", s.followingVerified, A.formatCount(s.verifiedFollowing), "chartVerified");
  card("chartBotRiskTitle", s.followersBotRisk, A.formatCount(s.botFlaggedCount), "chartFlagged");
  chartsEl.replaceChildren(wrap);
}

/* ---------- navigation ---------- */

function syncTablist(buttons, isActive) {
  buttons.forEach((btn) => {
    const on = isActive(btn);
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
    btn.tabIndex = on ? 0 : -1;
  });
}

function setSection(name) {
  state.activeSection = SECTIONS.includes(name) ? name : "relationships";
  syncTablist(document.querySelectorAll(".section-btn"), (b) => b.dataset.section === state.activeSection);
  for (const s of SECTIONS) show($(`section-${s}`), s === state.activeSection);
}

function setTab(name) {
  state.activeTab = ALL_TABS.includes(name) ? name : DEFAULT_TAB;
  syncTablist(document.querySelectorAll("#tabs .tab"), (b) => b.dataset.tab === state.activeTab);
  for (const key of ALL_TABS) {
    const panel = $(`panel-${key}`);
    panel.classList.toggle("active", key === state.activeTab);
    panel.hidden = key !== state.activeTab;
  }
}

function switchSection(name) {
  if (name === state.activeSection) return;
  setSection(name);
  renderActive({ keepScroll: true });
  saveView();
}

function switchTab(name) {
  if (name === state.activeTab) return;
  setTab(name);
  renderActive();
  saveView();
}

/** Arrow keys / Home / End move the selection inside a tablist (roving tabindex). */
function bindTablistKeys(list) {
  list.addEventListener("keydown", (e) => {
    const buttons = [...list.querySelectorAll('[role="tab"]')];
    const index = buttons.indexOf(document.activeElement);
    if (index < 0) return;
    const last = buttons.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    buttons[next].focus();
    buttons[next].click();
  });
}

/* ---------- remembered view (survives the popup closing) ---------- */

/*
 * Opening a profile closes the popup. Section, tab, searches and scroll
 * positions are kept in chrome.storage.session per platform + account.
 */
function viewKey(platform, accountId) {
  return `fcView:${platform}:${accountId}`;
}

async function saveView() {
  if (!state.counts || !state.resultPlatform || !state.resultAccountId) return;
  if (listView?.panel.clientHeight) state.scroll[listView.scrollKey] = listView.panel.scrollTop;
  try {
    await chrome.storage.session.set({
      [viewKey(state.resultPlatform, state.resultAccountId)]: {
        section: state.activeSection,
        tab: state.activeTab,
        query: state.query,
        botQuery: state.botQuery,
        scroll: { ...state.scroll },
      },
    });
  } catch {
    /* comfort only: go on without it */
  }
}

const saveViewSoon = debounce(saveView, 200);

async function restoreView(platform, accountId) {
  if (!platform || !accountId) return;
  const key = viewKey(platform, accountId);
  let view = null;
  try {
    view = (await chrome.storage.session.get(key))?.[key];
  } catch {
    return;
  }
  if (!view) return;
  if (SECTIONS.includes(view.section)) state.activeSection = view.section;
  if (ALL_TABS.includes(view.tab)) state.activeTab = view.tab;
  setQueries(String(view.query || ""), String(view.botQuery || ""));
  state.scroll = { list: Number(view.scroll?.list) || 0, bots: Number(view.scroll?.bots) || 0 };
}

function setQueries(query, botQuery) {
  state.query = query;
  state.botQuery = botQuery;
  searchInput.value = query;
  botSearchInput.value = botQuery;
}

async function openProfileTab(username) {
  await saveView();
  await chrome.tabs.create({ url: profileUrlFor(username), active: true });
}

/* ---------- list actions ---------- */

function byUsername(a, b) {
  return (a.username || "").localeCompare(b.username || "", undefined, { sensitivity: "base" });
}

function withoutUser(list, userId) {
  return list.filter((x) => x.id !== userId);
}

function withUserAt(list, user, index) {
  if (list.some((x) => x.id === user.id)) return list;
  const at = index < 0 ? list.length : Math.min(index, list.length);
  return [...list.slice(0, at), user, ...list.slice(at)];
}

/** Derived lists and counts always follow from following + followers. */
function recomputeLists() {
  const lists = fcCompareLists(state.following, state.followers);
  state.mutual = lists.mutual;
  state.notFollowingBack = lists.notFollowingBack;
  state.notFollowedByMe = lists.notFollowedByMe;
  state.counts = {
    ...state.counts,
    following: state.following.length,
    followers: state.followers.length,
    mutual: state.mutual.length,
    notFollowingBack: state.notFollowingBack.length,
    notFollowedByMe: state.notFollowedByMe.length,
  };
  updateBadges();
}

/** Change the shown lists; returns a function that takes exactly this change back. */
function applyListEdit(user, action) {
  const field = action === "remove_follower" ? "followers" : "following";
  const index = state[field].findIndex((x) => x.id === user.id);
  const original = state[field][index];
  if (action === "follow") {
    const next = state.following.findIndex((x) => byUsername(x, user) > 0);
    state.following = withUserAt(state.following, user, next);
  } else {
    state[field] = withoutUser(state[field], user.id);
  }
  recomputeLists();
  return () => {
    if (action === "follow") {
      if (!original) state.following = withoutUser(state.following, user.id);
    } else if (original) {
      state[field] = withUserAt(state[field], original, index);
    }
    recomputeLists();
  };
}

/** Apply a finished action to the lists. manual: only a local mark, not confirmed by the site. */
function commitAction(u, action, listKey, btn, row, { manual = false } = {}) {
  const reminders = forgetPending(u.id);
  const revert = applyListEdit(u, action);
  const keys = ACTION_KEYS[action];
  if (manual) pushUndo({ user: u, reminders, revert, listKey, row });
  setStatus({ key: manual ? keys.marked : keys.done, vars: { user: u.username } }, "ok");
  markButtonDone(btn, row);
  persistState();
}

function pushUndo(entry) {
  state.undo.push(entry);
  setTimeout(() => {
    state.undo = state.undo.filter((x) => x !== entry);
    renderStatus();
  }, UNDO_MS);
}

/** Take back the latest manual mark: lists, counts and the reminder. */
function undoLastMark() {
  const entry = state.undo.pop();
  if (!entry) return;
  entry.revert();
  Object.assign(state.pendingManual, entry.reminders);
  storePending();
  setStatus({ key: "markUndone", vars: { user: entry.user.username } }, "ok");
  if (entry.row.isConnected) {
    // Still on screen: swap the row in place instead of re-rendering the list.
    const fresh = entry.listKey === "bots" ? botCard(entry.user) : userCard(entry.user, entry.listKey);
    entry.row.replaceWith(fresh);
    fresh.querySelector("button")?.focus({ preventScroll: true });
  } else {
    renderActive({ keepScroll: true });
  }
  persistState();
}

async function handleFriendship(u, action, listKey, btn, row) {
  if (btn.disabled || btn.dataset.done) return;
  if (safeUnfollowActive()) await manualAction(u, action, listKey, btn, row);
  else await directAction(u, action, listKey, btn, row);
}

/** 1st press opens the profile, 2nd press marks it as done in the lists. */
async function manualAction(u, action, listKey, btn, row) {
  if (btn.dataset.opened === "1" || pendingAction(u.id) === action) {
    commitAction(u, action, listKey, btn, row, { manual: true });
    return;
  }
  btn.disabled = true;
  try {
    await rememberPending(u.id, action);
    await openProfileTab(u.username);
    btn.dataset.opened = "1";
    btn.dataset.changedAt = String(Date.now());
    labelAction(btn, u, action);
    setStatus({ key: ACTION_KEYS[action].opened, vars: { user: u.username } }, "ok");
  } catch (err) {
    forgetPending(u.id);
    setStatus(errorMessages(err), "error");
  }
  btn.disabled = false;
}

function disarm(btn, u, action) {
  delete btn.dataset.armedAt;
  delete btn.dataset.changedAt;
  btn.classList.remove("armed");
  labelAction(btn, u, action);
}

/** Unfollow / remove need a second press on the same button within 3 seconds. */
function confirmed(btn, u, action) {
  const armedAt = Number(btn.dataset.armedAt || 0);
  if (armedAt) {
    if (Date.now() - armedAt < CONFIRM_GUARD_MS) return false;
    if (Date.now() - armedAt < CONFIRM_MS) {
      disarm(btn, u, action);
      return true;
    }
  }
  const now = String(Date.now());
  lockWidth(btn);
  btn.dataset.armedAt = now;
  btn.dataset.changedAt = now;
  btn.classList.add("armed");
  labelButton(btn, t("confirmAction"), t(ACTION_KEYS[action].confirm, { user: u.username }));
  setTimeout(() => {
    if (btn.dataset.armedAt === now) disarm(btn, u, action);
  }, CONFIRM_MS);
  return false;
}

/** A tab of the lists' platform, the active one first. */
async function findPlatformTab(platform) {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (active?.id && platformForUrl(active.url)?.id === platform.id) return active;
  const [found] = await chrome.tabs.query({ url: platform.queries });
  if (found?.id) return found;
  throw new PopupError({ key: "noTabForPlatform", vars: { platform: platform.label } });
}

/** Send the action only if the tab is logged in with the account the lists belong to. */
async function sendFriendship(userId, action) {
  const platform = platformById(listPlatformId());
  const accountId = state.resultAccountId;
  const user = state.me?.username || String(accountId || "?");
  const tab = await findPlatformTab(platform);
  await ensureContentScript(tab.id);
  const who = await chrome.tabs.sendMessage(tab.id, { type: "GET_ME" });
  if (!who?.ok || !who.me?.id) {
    throw new PopupError({ key: "accountUnknown", vars: { platform: platform.label } });
  }
  if (!sameId(who.me.id, accountId)) {
    throw new PopupError({
      key: "accountMismatch",
      vars: { user, platform: platform.label, who: whoSuffix(who.me.username) },
    });
  }
  const res = await chrome.tabs.sendMessage(tab.id, { type: "FRIENDSHIP", action, userId });
  if (!res?.ok) {
    if (!res?.error && !res?.code) throw new PopupError({ key: "actionFailed" });
    throw new PopupError(...failureMessages(res, platform.id));
  }
  return res;
}

async function directAction(u, action, listKey, btn, row) {
  if (action !== "follow" && !confirmed(btn, u, action)) return;
  const shownFor = pendingKey(u.id);
  const hadFocus = document.activeElement === btn;
  lockWidth(btn);
  btn.disabled = true;
  btn.textContent = "…";
  try {
    const res = await sendFriendship(u.id, action);
    if (pendingKey(u.id) !== shownFor) {
      // Lists of another account are shown by now: never edit those.
      setStatus({ key: "resultChanged" });
      return;
    }
    if (action === "follow" && res.outgoingRequest && !res.following) {
      rememberPending(u.id, "requested");
      setStatus({ key: "followRequestSent", vars: { user: u.username } }, "ok");
      markButtonDone(btn, row, t("requested"));
    } else {
      commitAction(u, action, listKey, btn, row);
    }
  } catch (err) {
    btn.disabled = false;
    labelAction(btn, u, action);
    setStatus(errorMessages(err), "error");
  }
  if (hadFocus) btn.focus({ preventScroll: true });
}

function updateBadges() {
  $("statFollowing").textContent = state.counts.following;
  $("statFollowers").textContent = state.counts.followers;
  $("badgeMutual").textContent = state.counts.mutual;
  $("badgeNotBack").textContent = state.counts.notFollowingBack;
  $("badgeNotMe").textContent = state.counts.notFollowedByMe;
}

async function persistState() {
  if (!state.counts || !state.me) return;
  const platform = listPlatformId();
  const result = {
    type: "RESULT",
    ok: true,
    platform,
    me: state.me,
    counts: state.counts,
    following: state.following,
    followers: state.followers,
    mutual: state.mutual,
    notFollowingBack: state.notFollowingBack,
    notFollowedByMe: state.notFollowedByMe,
    // Keep the time of the analysis; local edits are not a fresh check.
    finishedAt: state.finishedAt || Date.now(),
    editedAt: Date.now(),
  };
  // Written by the service worker, and only if the stored result is still the
  // one this edit is based on (a newer analysis is never overwritten).
  let res = null;
  try {
    res = await chrome.runtime.sendMessage({
      type: "FC_RESULT_EDIT",
      platform,
      baseJobId: state.resultJobId,
      baseFinishedAt: state.finishedAt,
      result,
    });
  } catch {
    res = null; // worker unreachable
  }
  if (res?.ok) return;
  if (res?.stale) {
    // A newer analysis was stored meanwhile: show it instead of the outdated edit.
    const current = await fcJobs.read(fcJobs.keys(platform).result);
    if (current?.ok) onResult(current, { keepTab: true, restored: true });
    setStatus({ key: "editStale" }, "error");
    return;
  }
  setStatus({ key: "editNotSaved" }, "error");
}

/* ---------- website tab ---------- */

/** Tab to analyse: the active one, else one of the shown lists' platform, else any. */
async function getSiteTab() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const activePlatform = platformForUrl(active?.url);
  if (active?.id && activePlatform) {
    state.platformId = activePlatform.id;
    return active;
  }
  const preferred = platformList().filter((p) => p.id === state.resultPlatform);
  for (const platform of [...preferred, ...platformList()]) {
    const [found] = await chrome.tabs.query({ url: platform.queries });
    if (found?.id) {
      state.platformId = platform.id;
      return found;
    }
  }
  throw new PopupError({ key: "openSiteFirst" });
}

async function ensureContentScript(tabId) {
  const tab = await chrome.tabs.get(tabId);
  const platform = platformForUrl(tab?.url);
  if (!platform) throw new PopupError({ key: "openSiteFirst" });
  try {
    const res = await chrome.tabs.sendMessage(tabId, { type: "PING" });
    if (res?.ok && res.platform === platform.id) return;
  } catch {
    /* inject */
  }
  try {
    if (platform.bridge) {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [platform.bridge],
        world: "MAIN",
      });
    }
    await chrome.scripting.executeScript({
      target: { tabId },
      files: platform.shared ? ["fc-shared.js", platform.script] : [platform.script],
    });
  } catch {
    throw new PopupError({ key: "reloadTab", vars: { platform: platform.label } });
  }
}

/** Who is logged in in the open tab? Never replaces the account of the shown lists. */
async function loadHeaderAccount() {
  try {
    const tab = await getSiteTab();
    const platform = platformForUrl(tab.url)?.id || state.platformId;
    await ensureContentScript(tab.id);
    const res = await chrome.tabs.sendMessage(tab.id, { type: "GET_ME" });
    if (!res?.ok || !res.me?.id) return;
    state.tabAccount = { platform, id: res.me.id, username: res.me.username || "" };
    const shownAccount = platform === state.resultPlatform && sameId(res.me.id, state.resultAccountId);
    if (!state.counts || shownAccount) {
      state.me = mergeMe(state.me, res.me);
      refreshHeaderDisplay();
    }
    updateLayout();
  } catch {
    /* no website tab */
  }
}

/* ---------- failures ---------- */

const FAILURE_KEYS = {
  rate_limited: "errRateLimited",
  blocked: "errBlocked",
  login: "errLogin",
  cooldown: "errCooldownRecent",
  too_large: "errTooLarge",
  action_wait: "errActionWait",
  action_limit: "errActionLimit",
  busy: "errBusy",
  cancelled: "errCancelled",
};
const PAUSE_CODES = ["rate_limited", "blocked", "cooldown", "action_wait", "action_limit"];

/** Messages for a failure { code?, reason?, until?, error? } reported by a content script. */
function failureMessages(failure, platformId) {
  const { code, reason, until, error } = failure || {};
  let key = Object.hasOwn(FAILURE_KEYS, code || "") ? FAILURE_KEYS[code] : null;
  if (!key) return [error ? { text: error } : { key: "unknownError" }];
  if (code === "cooldown" && reason === "blocked") key = "errCooldownBlocked";
  const messages = [{ key, vars: { platform: platformLabel(platformId) } }];
  if (PAUSE_CODES.includes(code)) {
    if (!Number.isFinite(until)) messages.push({ key: "waitLater" });
    else if (until > Date.now()) messages.push({ key: "waitUntil", vars: { time: { time: until } } });
    else messages.push({ key: "waitOver" });
  }
  return messages;
}

/** Show why an analysis ended without a result; the lists on screen stay. */
function showFailure(failure, platformId, { restored = false } = {}) {
  let messages = failureMessages(failure, platformId);
  const cancelled = failure?.code === "cancelled";
  if (restored && !cancelled) {
    const [first, ...rest] = messages;
    messages = [{ key: "lastRunFailed", vars: { platform: platformLabel(platformId), error: first } }, ...rest];
  }
  if (state.counts) messages.push({ key: "lastRunKeptHint" });
  setStatus(messages, cancelled ? "" : "error");
}

/* ---------- progress ---------- */

/** [start, end] of each stage on the bar, in percent. */
const STAGE_RANGE = {
  start: [2, 5],
  user: [5, 8],
  following: [8, 45],
  followers: [45, 90],
  enrich: [90, 99],
};

function progressMessage(msg) {
  const { stage, total } = msg;
  if (stage === "user" && msg.me) {
    return { key: "progressAccount", vars: { user: msg.me.username || msg.me.id } };
  }
  if (stage === "following" || stage === "followers") {
    const key = stage === "following" ? "progressFollowing" : "progressFollowers";
    return { key: total > 0 ? `${key}Of` : key, vars: { loaded: msg.loaded ?? 0, total } };
  }
  if (stage === "enrich") {
    return { key: "progressEnrich", vars: { enriched: msg.enriched ?? 0, total: total ?? 0 } };
  }
  return { key: "loadingLists" };
}

/** Move the bar for a stage; it never goes back within one job. */
function updateProgress(jobId, msg, message) {
  if (state.progress.jobId !== jobId) {
    state.progress = { jobId, pct: 0, indeterminate: true, message: null };
  }
  const [from, to] = STAGE_RANGE[msg.stage] || STAGE_RANGE.start;
  const done = msg.stage === "enrich" ? msg.enriched : msg.loaded;
  const known = msg.total > 0;
  const fraction = known ? Math.min(1, Math.max(0, (Number(done) || 0) / msg.total)) : 0;
  const p = state.progress;
  p.pct = Math.max(p.pct, Math.round(from + (to - from) * fraction));
  p.indeterminate = !known;
  p.message = message;
  renderProgress();
}

function renderProgress() {
  show(progressWrap, state.analysisRunning);
  show(cancelBtn, Boolean(state.jobId));
  if (!state.analysisRunning) return;
  const { pct, indeterminate, message } = state.progress;
  const text = message ? t(message.key, message.vars) : "";
  progressFill.style.width = `${pct}%`;
  progressBar.classList.toggle("indeterminate", indeterminate);
  if (indeterminate) progressBar.removeAttribute("aria-valuenow");
  else progressBar.setAttribute("aria-valuenow", String(pct));
  progressBar.setAttribute("aria-valuetext", text);
  progressText.textContent = text;
  progressNote.textContent = t("progressNote", { platform: platformLabel(state.jobPlatform) });
  cancelBtn.textContent = t(cancelBtn.disabled ? "cancelling" : "cancel");
}

/* ---------- analysis job (see fcJobs in fc-shared.js) ---------- */

const JOB_WATCH_MS = 5000;
let jobWatchTimer = null;

function enterRunningState(job, message = null) {
  state.analysisRunning = true;
  state.jobId = job?.id || null;
  state.jobPlatform = job?.platform || state.platformId;
  state.jobAliveAt = Date.now();
  clearStatus();
  updateProgress(
    state.jobId,
    { stage: job?.stage || "start" },
    message || { key: "analysisInProgress", vars: { platform: platformLabel(state.jobPlatform) } }
  );
  updateLayout();
  if (state.jobId && !jobWatchTimer) jobWatchTimer = setInterval(checkRunningJob, JOB_WATCH_MS);
}

function leaveRunningState() {
  state.analysisRunning = false;
  state.jobId = null;
  state.jobPlatform = null;
  cancelBtn.disabled = false;
  renderProgress();
  updateLayout();
  clearInterval(jobWatchTimer);
  jobWatchTimer = null;
}

/**
 * Ask every tab of the job's platform to stop. The button stays disabled until
 * the tab that runs the job reports the end (a request on its way is awaited).
 */
async function cancelAnalysis() {
  const jobId = state.jobId;
  const platform = platformById(state.jobPlatform);
  if (!jobId || !platform || cancelBtn.disabled) return;
  cancelBtn.disabled = true;
  renderProgress();
  let siteTabs = [];
  try {
    siteTabs = await chrome.tabs.query({ url: platform.queries });
  } catch {
    /* handled as unreachable */
  }
  const answers = await Promise.all(
    siteTabs.map((tab) => chrome.tabs.sendMessage(tab.id, { type: "CANCEL_ANALYSIS", jobId }).catch(() => null))
  );
  if (answers.some((a) => a?.ok) || state.jobId !== jobId) return;
  cancelBtn.disabled = false;
  renderProgress();
  setStatus({ key: "cancelFailed", vars: { platform: platform.label } }, "error");
}

/** Fallback while waiting: the job may end (or die) without a message reaching this popup. */
async function checkRunningJob() {
  if (!state.analysisRunning || !state.jobPlatform) return;
  const keys = fcJobs.keys(state.jobPlatform);
  const job = await fcJobs.read(keys.job);
  if (!state.analysisRunning) return;
  const same = job && (!state.jobId || job.id === state.jobId);
  if (same && fcJobs.isActive(job)) {
    state.jobAliveAt = Date.now();
    return;
  }
  if (same && job.status === "succeeded") {
    const result = await fcJobs.read(keys.result);
    if (result?.ok) {
      onResult(result);
      return;
    }
  }
  if (same && job.status === "failed") {
    const stored = await fcJobs.read(keys.error);
    const err = stored?.jobId === job.id ? stored : null;
    onResult({
      type: "RESULT",
      ok: false,
      platform: job.platform,
      jobId: job.id,
      error: err?.error || job.error,
      code: err?.code || job.errorCode,
      until: err?.until ?? job.until,
      reason: err?.reason || job.reason,
    });
    return;
  }
  // Record missing (e.g. storage write failed) → only give up after the stale window.
  if (!same && Date.now() - state.jobAliveAt < fcJobs.STALE_MS) return;
  const platform = platformLabel(state.jobPlatform);
  leaveRunningState();
  setStatus({ key: "lastRunInterrupted", vars: { platform } }, "error");
}

/** Everything the popup needs to restore: newest good result, newer failure, running job. */
async function readRestoreSnapshot() {
  const ids = platformList().map((p) => p.id);
  const wanted = ["lastResult", ...ids.flatMap((id) => Object.values(fcJobs.keys(id)))];
  let stored = {};
  try {
    stored = (await chrome.storage.local.get(wanted)) || {};
  } catch {
    stored = {};
  }
  const now = Date.now();
  let result = null;
  let error = null;
  let running = null;
  let interrupted = null;
  for (const id of ids) {
    const k = fcJobs.keys(id);
    const r = stored[k.result];
    if (r?.ok && !r.impersonating && (!result || (r.finishedAt || 0) > (result.finishedAt || 0))) {
      result = { ...r, platform: r.platform || id };
    }
    const e = stored[k.error];
    if ((e?.error || e?.code) && (!error || (e.at || 0) > (error.at || 0))) error = { ...e, platform: id };
    const job = stored[k.job];
    // Only relationship analyses drive the start button / progress view.
    if (job && job.kind && job.kind !== "analyze") continue;
    if (fcJobs.isActive(job, now)) running = job;
    else if (fcJobs.isInterrupted(job, now)) interrupted = job;
  }
  const legacy = stored.lastResult;
  if (!result && legacy?.ok && !legacy.impersonating) {
    result = { ...legacy, platform: legacy.platform || "instagram" };
  }
  if (error && result && (error.at || 0) <= (result.finishedAt || 0)) error = null;
  return { result, error, running, interrupted, legacyImpersonating: Boolean(legacy?.impersonating) };
}

/** Live PROGRESS/RESULT: only the tracked job, or (when idle) a job of the selected platform. */
function acceptsJobMessage(msg) {
  if (!msg?.jobId) return false;
  if (state.jobId) return msg.jobId === state.jobId;
  return msg.platform === state.platformId;
}

function onProgress(msg) {
  if (!acceptsJobMessage(msg)) return;
  if (!state.jobId) enterRunningState({ id: msg.jobId, platform: msg.platform });
  state.jobAliveAt = Date.now();
  // The shown lists keep their own account until the new result arrives.
  if (msg.stage === "user" && msg.me && !state.counts) {
    state.me = msg.me;
    refreshHeaderDisplay();
  }
  updateProgress(msg.jobId, msg, progressMessage(msg));
}

function onResult(msg, { keepTab = false, restored = false } = {}) {
  // Live messages: only the job we are waiting for (or one of the selected platform).
  if (!restored) {
    if (!acceptsJobMessage(msg)) return;
    leaveRunningState();
  }

  if (!msg.ok) {
    showFailure(msg, msg.platform || state.platformId);
    return;
  }

  // Skip stale Impersonator results from older versions
  if (msg.impersonating) return;

  const previousView = state.counts ? viewKey(state.resultPlatform, state.resultAccountId) : null;
  if (msg.platform) state.platformId = msg.platform;
  state.resultPlatform = msg.platform || state.platformId;
  state.resultAccountId = msg.me?.id || null;
  state.me = msg.me;
  state.following = msg.following || [];
  state.followers = msg.followers || [];
  state.mutual = msg.mutual || [];
  state.notFollowingBack = msg.notFollowingBack || [];
  state.notFollowedByMe = msg.notFollowedByMe || [];
  state.finishedAt = msg.finishedAt || null;
  state.resultJobId = msg.jobId || null;
  state.undo = []; // marks belong to the previous lists
  reconcilePendingManual(state.resultPlatform, state.resultAccountId, state.finishedAt, state.following, state.followers);

  // Older cached results may lack full lists: rebuild when possible
  if (!state.following.length) {
    state.following = [...state.mutual, ...state.notFollowingBack].sort(byUsername);
  }
  if (!state.followers.length) {
    state.followers = [...state.mutual, ...state.notFollowedByMe].sort(byUsername);
  }
  state.counts = {
    ...msg.counts,
    following: state.following.length || msg.counts?.following || 0,
    followers: state.followers.length || msg.counts?.followers || 0,
  };

  if (!restored) {
    // The tab that was analysed is logged in with this account.
    if (!state.tabAccount || state.tabAccount.platform === state.resultPlatform) {
      state.tabAccount = {
        platform: state.resultPlatform,
        id: state.resultAccountId,
        username: msg.me?.username || "",
      };
    }
    if (previousView && previousView !== viewKey(state.resultPlatform, state.resultAccountId)) setQueries("", "");
  }
  if (!keepTab) {
    state.activeTab = DEFAULT_TAB;
    state.scroll = { list: 0, bots: 0 };
  }

  refreshHeaderDisplay();
  updateBadges();
  updateLayout();
  setTab(state.activeTab);
  setSection(state.activeSection);
  renderActive({ keepScroll: true });
  if (restored) {
    renderStatus();
    return;
  }
  saveView();
  setStatus(
    {
      key: "doneSummary",
      vars: {
        notBack: state.counts.notFollowingBack,
        notMe: state.counts.notFollowedByMe,
        mutual: state.counts.mutual,
      },
    },
    "ok"
  );
}

/* ---------- re-run dialog ---------- */

let tipModalResolver = null;
let tipModalReturnFocus = null;

function setBackgroundInert(inert) {
  for (const el of [appHeader, settingsPanel, appMain]) {
    if (el) el.inert = inert;
  }
}

/** Confirm a second run in the same popup session. */
function askTipConfirm() {
  return new Promise((resolve) => {
    tipModalResolver = resolve;
    tipModalReturnFocus = document.activeElement;
    show(tipModal, true);
    setBackgroundInert(true);
    tipModalContinue.focus();
  });
}

function closeTipModal(result) {
  if (!tipModalResolver) return;
  const resolve = tipModalResolver;
  tipModalResolver = null;
  show(tipModal, false);
  setBackgroundInert(false);
  tipModalReturnFocus?.focus?.();
  resolve(result);
}

function onTipModalKey(e) {
  if (e.key === "Escape") {
    e.preventDefault();
    closeTipModal(false);
    return;
  }
  if (e.key !== "Tab") return;
  const stops = [...tipModal.querySelectorAll("button, a")];
  const edge = e.shiftKey ? stops[0] : stops[stops.length - 1];
  if (document.activeElement !== edge) return;
  e.preventDefault();
  (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
}

/* ---------- settings ---------- */

function isSettingsOpen() {
  return !settingsPanel.classList.contains("hidden");
}

function syncSettingsToggleUi(open) {
  settingsBtn.setAttribute("aria-expanded", open ? "true" : "false");
  const label = open ? t("close") : t("settings");
  settingsBtn.title = label;
  settingsBtn.setAttribute("aria-label", label);
}

function applyUnfollowModeUi() {
  document.querySelectorAll("[data-unfollow-mode]").forEach((btn) => {
    const on = btn.dataset.unfollowMode === state.unfollowMode;
    btn.classList.toggle("active", on);
    btn.setAttribute("aria-pressed", on ? "true" : "false");
  });
  $("unfollowModeHelp").textContent = t(
    state.unfollowMode === "direct" ? "unfollowDirectHelp" : "unfollowSafeHelp"
  );
}

async function setUnfollowMode(mode) {
  if (mode !== "safe" && mode !== "direct") return;
  state.unfollowMode = mode;
  applyUnfollowModeUi();
  renderActive({ keepScroll: true });
  try {
    await chrome.storage.local.set({ unfollowMode: mode });
  } catch {
    /* ignore */
  }
}

async function setDetailedBotScores(on) {
  state.detailedBotScores = Boolean(on);
  try {
    await chrome.storage.local.set({ detailedBotScores: state.detailedBotScores });
  } catch {
    /* ignore */
  }
}

/** Full-page settings under the fixed header; the gear becomes a close button. */
function toggleSettings(open) {
  show(appMain, !open);
  show(settingsPanel, open);
  syncSettingsToggleUi(open);
  // Lists rendered while hidden have no scroll position yet.
  if (!open) renderActive({ keepScroll: true });
}

/* ---------- analysis start ---------- */

async function runGlobalAnalysis() {
  if (state.analysisRunning) return;

  // Second+ run in this popup session: ask first
  if (state.analysisRuns >= 1 && !(await askTipConfirm())) return;
  if (state.analysisRunning) return;

  enterRunningState(null, { key: "connecting" });
  try {
    const tab = await getSiteTab();
    const platformId = state.platformId;
    state.jobPlatform = platformId;
    renderProgress();
    await ensureContentScript(tab.id);
    const res = await chrome.tabs.sendMessage(tab.id, { type: "ANALYZE", enrich: state.detailedBotScores });
    if (res?.busy && res.job?.kind === "analyze") {
      // Already running (e.g. started before the popup was reopened): follow it.
      enterRunningState(res.job);
      return;
    }
    if (!res?.started) {
      leaveRunningState();
      showFailure(res?.busy ? { code: "busy" } : res, platformId);
      return;
    }
    state.analysisRuns += 1;
    enterRunningState({ id: res.jobId, platform: platformId }, { key: "loadingLists" });
  } catch (err) {
    leaveRunningState();
    setStatus(errorMessages(err), "error");
  }
}

function exportResult() {
  if (!state.counts) return;
  const payload = {
    exportedAt: new Date().toISOString(),
    account: state.me,
    counts: state.counts,
    following: state.following,
    followers: state.followers,
    mutual: state.mutual,
    notFollowingBack: state.notFollowingBack,
    notFollowedByMe: state.notFollowedByMe,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `follow-check-${state.me?.username || "export"}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- events ---------- */

startBtn.addEventListener("click", () => runGlobalAnalysis());
cancelBtn.addEventListener("click", () => cancelAnalysis());
undoBtn.addEventListener("click", () => undoLastMark());
exportBtn.addEventListener("click", () => exportResult());

settingsBtn.addEventListener("click", () => toggleSettings(!isSettingsOpen()));
detailedBotScoresInput.addEventListener("change", () => setDetailedBotScores(detailedBotScoresInput.checked));
document.querySelectorAll(".lang-btn").forEach((btn) => {
  btn.addEventListener("click", () => setLanguage(btn.dataset.lang));
});
document.querySelectorAll("[data-unfollow-mode]").forEach((btn) => {
  btn.addEventListener("click", () => setUnfollowMode(btn.dataset.unfollowMode));
});

tipModalContinue.addEventListener("click", () => closeTipModal(true));
tipModalCancel.addEventListener("click", () => closeTipModal(false));
tipModal.addEventListener("keydown", onTipModalKey);
tipModal.addEventListener("click", (e) => {
  if (e.target === tipModal) closeTipModal(false);
});

document.querySelectorAll("#tabs .tab").forEach((btn) => {
  btn.addEventListener("click", () => switchTab(btn.dataset.tab));
});
document.querySelectorAll(".section-btn").forEach((btn) => {
  btn.addEventListener("click", () => switchSection(btn.dataset.section));
});
bindTablistKeys(tabs);
bindTablistKeys($("sectionNav"));

for (const id of [...ALL_TABS.map((key) => `panel-${key}`), "panel-bots"]) {
  const panel = $(id);
  panel.addEventListener("scroll", () => onPanelScroll(panel));
}

const applySearch = debounce(() => {
  if (state.query === searchInput.value && state.botQuery === botSearchInput.value) return;
  state.query = searchInput.value;
  state.botQuery = botSearchInput.value;
  renderActive();
  saveView();
}, SEARCH_DEBOUNCE_MS);
searchInput.addEventListener("input", applySearch);
botSearchInput.addEventListener("input", applySearch);

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "PROGRESS") onProgress(msg);
  if (msg?.type === "RESULT") onResult(msg);
});

/* ---------- init ---------- */

async function init() {
  const stored = await chrome.storage.local.get([
    "lang",
    "unfollowMode",
    "detailedBotScores",
    "pendingManual",
  ]);
  // Drop leftover Impersonator keys from older builds
  try {
    await chrome.storage.local.remove([
      "impersonating",
      "impersonatorUsername",
      "readOnly",
    ]);
  } catch {
    /* ignore */
  }
  if (stored.lang && I18N[stored.lang]) {
    state.lang = stored.lang;
  }
  if (stored.unfollowMode === "direct" || stored.unfollowMode === "safe") {
    state.unfollowMode = stored.unfollowMode;
  }
  state.detailedBotScores = stored.detailedBotScores === true;
  detailedBotScoresInput.checked = state.detailedBotScores;
  if (stored.pendingManual && typeof stored.pendingManual === "object") {
    state.pendingManual = stored.pendingManual;
  }
  applyStaticI18n();

  const restore = await readRestoreSnapshot();
  if (restore.result) {
    await restoreView(restore.result.platform, restore.result.me?.id);
    onResult(restore.result, { keepTab: true, restored: true });
  }
  if (restore.running) {
    enterRunningState(restore.running);
  } else if (restore.interrupted) {
    setStatus(
      { key: "lastRunInterrupted", vars: { platform: platformLabel(restore.interrupted.platform) } },
      "error"
    );
  } else if (restore.error) {
    showFailure(restore.error, restore.error.platform, { restored: true });
  }
  if (restore.legacyImpersonating) {
    try {
      await chrome.storage.local.remove(["lastResult"]);
    } catch {
      /* ignore */
    }
  }

  loadHeaderAccount();
}

init();
