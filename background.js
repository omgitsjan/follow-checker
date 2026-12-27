/**
 * Service worker:
 * 1. Read the two Instagram cookies the content script needs (ds_user_id = your
 *    numeric account id, csrftoken = request header) when Instagram marks them
 *    HttpOnly. Values are passed to the Instagram tab that asked and are never
 *    stored or sent anywhere else. sessionid is never read.
 * 2. Coordinate analysis jobs across tabs (see "Analysis job lease" below).
 * 3. Keep the Instagram safety state: pause after a refusal, limits for write
 *    actions, minimum gap between analyses (see "Instagram safety state").
 */
const IG_URL = "https://www.instagram.com/";
const IG_COOKIE_NAMES = ["ds_user_id", "csrftoken"];

function fromInstagramTab(sender) {
  if (sender?.id !== chrome.runtime.id) return false;
  const url = sender.url || sender.tab?.url || "";
  return /^https:\/\/www\.instagram\.com\//.test(url);
}

async function readCookie(name) {
  try {
    const cookie = await chrome.cookies.get({ url: IG_URL, name });
    return cookie?.value || "";
  } catch {
    return "";
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== "FC_IG_COOKIES") return false;
  if (!fromInstagramTab(sender)) {
    sendResponse({ ok: false });
    return false;
  }
  (async () => {
    const [dsUserId, csrftoken] = await Promise.all(IG_COOKIE_NAMES.map(readCookie));
    sendResponse({
      ok: true,
      dsUserId: /^\d+$/.test(dsUserId) ? dsUserId : "",
      csrftoken,
    });
  })();
  return true;
});

/* ------------------------------------------------------------------------- */
/* Analysis job lease (one per platform, extension-wide)                      */
/*                                                                            */
/* Content scripts in different tabs cannot coordinate through               */
/* chrome.storage (read + write from two contexts is not atomic). The service */
/* worker is the single writer of the job records: every claim / heartbeat /  */
/* finish runs through one promise queue, so a read-decide-write step never   */
/* interleaves with another. The lease itself lives in chrome.storage.local,  */
/* so it survives the worker being suspended or restarted.                    */
/*                                                                            */
/* Lease = fcJob:<platform> { id, platform, kind, owner, status, stage,       */
/*   startedAt, heartbeatAt, endedAt?, error?, errorCode?, until?, reason? }. */
/* A running lease without a                                                  */
/* heartbeat for JOB_STALE_MS is expired and may be taken over. Heartbeat and */
/* finish are fenced: they only apply if the stored lease still has the same  */
/* job id + owner and is running, so a late write from an expired job can     */
/* never overwrite a newer one. Any storage error fails closed.               */
/* ------------------------------------------------------------------------- */
const JOB_STALE_MS = 120000;
const JOB_PLATFORM_URLS = {
  instagram: /^https:\/\/www\.instagram\.com\//,
  github: /^https:\/\/github\.com\//,
  bluesky: /^https:\/\/bsky\.app\//,
};
const JOB_KINDS = new Set(["analyze", "posts"]);
let jobQueue = Promise.resolve();

function serialized(fn) {
  const run = jobQueue.then(fn);
  jobQueue = run.catch(() => {});
  return run;
}

function leaseActive(job, now) {
  return Boolean(job && job.status === "running" && now - (job.heartbeatAt || job.startedAt || 0) < JOB_STALE_MS);
}

/** Persisted errors are short, single-line and free of URLs / token-like strings. */
function safeError(value) {
  return String(value || "Unknown error")
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/\b[\w-]*(token|session|csrf|secret|password|auth)[\w-]*\s*[=:]\s*\S+/gi, "[redacted]")
    .replace(/[A-Za-z0-9_\-]{24,}/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

function jobSenderOk(sender, platform) {
  if (sender?.id !== chrome.runtime.id) return false;
  const pattern = JOB_PLATFORM_URLS[platform];
  const url = sender.url || sender.tab?.url || "";
  return Boolean(pattern && sender.tab && pattern.test(url));
}

/* ------------------------------------------------------------------------- */
/* Instagram safety state                                                     */
/*                                                                            */
/* fcSafety:instagram { blockedUntil, reason, actions: [timestamps],          */
/*   lastAnalysisAt (last success), lastStartedAt (last granted analysis,     */
/*   however it ended) }. Written only here, inside the same queue as the job */
/* lease, so two tabs cannot both take the last free action slot. It lives in */
/* chrome.storage.local and therefore survives worker and browser restarts.   */
/* The numbers are conservative choices of this project; Instagram publishes  */
/* no safe limits. A state that cannot be read refuses (fail closed).         */
/* ------------------------------------------------------------------------- */
const SAFETY_KEY = "fcSafety:instagram";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const BLOCK_MS = DAY_MS;
const ACTION_GAP_MS = 30 * 1000;
const ACTIONS_PER_HOUR = 10;
const ACTIONS_PER_DAY = 40;
const ANALYSIS_GAP_MS = HOUR_MS; // after a successful analysis
const ANALYSIS_RESTART_GAP_MS = 10 * 60 * 1000; // after any start: cancelled, failed and unsaved runs count
const BLOCK_REASONS = new Set(["rate_limited", "blocked"]);

/** Stored value -> usable state; throws on anything malformed (callers then refuse). */
function safetyState(raw) {
  if (raw === undefined || raw === null) raw = {};
  const { blockedUntil = 0, reason = null, actions = [], lastAnalysisAt = 0, lastStartedAt = 0 } = raw;
  const valid =
    typeof raw === "object" &&
    Number.isFinite(blockedUntil) &&
    Number.isFinite(lastAnalysisAt) &&
    Number.isFinite(lastStartedAt) &&
    Array.isArray(actions) &&
    actions.every(Number.isFinite);
  if (!valid) throw new Error("safety state unreadable");
  return { blockedUntil, reason, actions, lastAnalysisAt, lastStartedAt };
}

function blockedAnswer(state, now) {
  if (state.blockedUntil <= now) return null;
  return {
    ok: false,
    code: "cooldown",
    reason: "blocked",
    until: state.blockedUntil,
    error: "Paused to protect your account: Instagram limited or refused a request. Nothing is sent to Instagram until the pause ends.",
  };
}

/** Earliest time at which fewer than `max` of the timestamps lie within `windowMs`. */
function windowFreeAt(actions, now, windowMs, max) {
  const recent = actions.filter((t) => t > now - windowMs).sort((a, b) => a - b);
  return recent.length < max ? 0 : recent[recent.length - max] + windowMs;
}

async function safetyOp(msg) {
  const now = Date.now();

  if (msg.op === "block") {
    if (!BLOCK_REASONS.has(msg.reason)) return { ok: false, error: "bad reason" };
    let state;
    try {
      state = safetyState((await chrome.storage.local.get([SAFETY_KEY]))?.[SAFETY_KEY]);
    } catch {
      state = safetyState(null); // the block itself must be stored even then
    }
    const until = now + BLOCK_MS;
    await chrome.storage.local.set({ [SAFETY_KEY]: { ...state, blockedUntil: until, reason: msg.reason } });
    return { ok: true, until };
  }

  const got = await chrome.storage.local.get([SAFETY_KEY, "fcJob:instagram"]);
  const state = safetyState(got?.[SAFETY_KEY]);

  if (msg.op === "status") {
    return { ok: true, blockedUntil: state.blockedUntil, reason: state.reason, lastAnalysisAt: state.lastAnalysisAt };
  }

  if (msg.op === "reserve_action") {
    const blocked = blockedAnswer(state, now);
    if (blocked) return blocked;
    if (leaseActive(got?.["fcJob:instagram"], now)) {
      return { ok: false, code: "busy", error: "An analysis is running. Wait until it has finished." };
    }
    const actions = state.actions.filter((t) => t > now - DAY_MS);
    const limitUntil = Math.max(
      windowFreeAt(actions, now, HOUR_MS, ACTIONS_PER_HOUR),
      windowFreeAt(actions, now, DAY_MS, ACTIONS_PER_DAY)
    );
    if (limitUntil > now) {
      return {
        ok: false,
        code: "action_limit",
        until: limitUntil,
        error: `Action limit reached (${ACTIONS_PER_HOUR} per hour, ${ACTIONS_PER_DAY} per 24 hours).`,
      };
    }
    const waitUntil = actions.length ? Math.max(...actions) + ACTION_GAP_MS : 0;
    if (waitUntil > now) {
      return { ok: false, code: "action_wait", until: waitUntil, error: "Wait at least 30 seconds between two actions." };
    }
    await chrome.storage.local.set({ [SAFETY_KEY]: { ...state, actions: [...actions, now] } });
    return { ok: true };
  }

  return { ok: false, error: "bad op" };
}

/** Why a new Instagram job must not start now (or null). Only analyses have a minimum gap. */
function instagramClaimRefusal(rawSafety, kind, now) {
  const state = safetyState(rawSafety);
  const blocked = blockedAnswer(state, now);
  if (blocked) return blocked;
  const nextAt = Math.max(state.lastAnalysisAt + ANALYSIS_GAP_MS, state.lastStartedAt + ANALYSIS_RESTART_GAP_MS);
  if (kind !== "analyze" || nextAt <= now) return null;
  return {
    ok: false,
    code: "cooldown",
    reason: "recent",
    until: nextAt,
    error: "The last Instagram analysis was too recent.",
  };
}

/** Machine-readable failure details of a job: short identifiers and a timestamp only. */
function failureDetails(msg) {
  const word = (v) => (typeof v === "string" && /^[a-z_]{1,32}$/.test(v) ? v : undefined);
  const out = {};
  if (word(msg.code)) out.code = msg.code;
  if (Number.isFinite(msg.until)) out.until = msg.until;
  if (word(msg.reason)) out.reason = msg.reason;
  return out;
}

async function jobOp(msg) {
  const platform = msg.platform;
  const keys = { job: `fcJob:${platform}`, result: `fcResult:${platform}`, error: `fcError:${platform}` };
  const stored = (await chrome.storage.local.get([keys.job, SAFETY_KEY])) || {};
  const current = stored[keys.job] || null;
  const now = Date.now();

  if (msg.op === "claim") {
    if (!JOB_KINDS.has(msg.kind)) return { ok: false, error: "bad job" };
    if (leaseActive(current, now)) return { ok: false, busy: true, job: current };
    if (platform === "instagram") {
      const refusal = instagramClaimRefusal(stored[SAFETY_KEY], msg.kind, now);
      if (refusal) return refusal;
    }
    const job = {
      id: String(msg.jobId),
      platform,
      kind: msg.kind,
      owner: String(msg.owner),
      status: "running",
      stage: "start",
      startedAt: now,
      heartbeatAt: now,
    };
    const items = { [keys.job]: job };
    if (platform === "instagram" && msg.kind === "analyze") {
      items[SAFETY_KEY] = { ...safetyState(stored[SAFETY_KEY]), lastStartedAt: now };
    }
    await chrome.storage.local.set(items);
    return { ok: true, job };
  }

  const mine =
    current && current.id === msg.jobId && current.owner === msg.owner && current.status === "running";
  if (!mine) return { ok: false, fenced: true };

  if (msg.op === "heartbeat") {
    const job = { ...current, heartbeatAt: now };
    if (typeof msg.stage === "string" && msg.stage) job.stage = msg.stage.slice(0, 32);
    await chrome.storage.local.set({ [keys.job]: job });
    return { ok: true };
  }

  if (msg.op === "finish") {
    const ok = Boolean(msg.ok);
    const job = { ...current, status: ok ? "succeeded" : "failed", endedAt: now, heartbeatAt: now };
    const items = { [keys.job]: job };
    if (!ok) {
      job.error = safeError(msg.error);
      const { code, ...rest } = failureDetails(msg);
      Object.assign(job, code ? { errorCode: code } : {}, rest);
      // Only analysis failures are reported as "last analysis failed"; a cancel is not a failure.
      if (current.kind === "analyze" && code !== "cancelled") {
        items[keys.error] = { error: job.error, at: now, jobId: job.id, kind: job.kind, ...(code ? { code } : {}), ...rest };
      }
    } else if (current.kind === "analyze" && msg.result?.ok) {
      items[keys.result] = { ...msg.result, platform, jobId: job.id };
      if (platform === "instagram") {
        // Same write as the result, so a stored analysis always starts the 60 minute gap.
        items[SAFETY_KEY] = { ...safetyState(stored[SAFETY_KEY]), lastAnalysisAt: now };
      }
    }
    await chrome.storage.local.set(items);
    return { ok: true, error: job.error };
  }

  return { ok: false, error: "bad op" };
}

/** Popup edits of the shown result: only applied to the result they were based on. */
async function resultEditOp(msg) {
  const key = `fcResult:${msg.platform}`;
  const got = await chrome.storage.local.get([key]);
  const current = got?.[key] || null;
  const same =
    !current ||
    (current.jobId ? current.jobId === msg.baseJobId : !msg.baseJobId && current.finishedAt === msg.baseFinishedAt);
  if (!same) return { ok: false, stale: true };
  const result = { ...msg.result, platform: msg.platform };
  if (current?.jobId) result.jobId = current.jobId;
  await chrome.storage.local.set({ [key]: result });
  await chrome.storage.local.remove(["lastResult"]);
  return { ok: true };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "FC_JOB") {
    if (!jobSenderOk(sender, msg.platform)) {
      sendResponse({ ok: false, error: "not allowed" });
      return false;
    }
    serialized(() => jobOp(msg)).then(sendResponse, () =>
      sendResponse({ ok: false, error: "job store unavailable" })
    );
    return true;
  }
  if (msg?.type === "FC_SAFETY") {
    if (!jobSenderOk(sender, "instagram")) {
      sendResponse({ ok: false, error: "not allowed" });
      return false;
    }
    serialized(() => safetyOp(msg)).then(sendResponse, () =>
      sendResponse({ ok: false, error: "safety state unavailable" })
    );
    return true;
  }
  if (msg?.type === "FC_RESULT_EDIT") {
    // Only the extension's own popup page (as popup or opened in a tab); content
    // scripts report the web page URL and are refused.
    const fromPopup =
      sender?.id === chrome.runtime.id && String(sender.url || "").startsWith(chrome.runtime.getURL("popup.html"));
    if (!fromPopup || !JOB_PLATFORM_URLS[msg.platform]) {
      sendResponse({ ok: false, error: "not allowed" });
      return false;
    }
    serialized(() => resultEditOp(msg)).then(sendResponse, () =>
      sendResponse({ ok: false, error: "result store unavailable" })
    );
    return true;
  }
  return false;
});
