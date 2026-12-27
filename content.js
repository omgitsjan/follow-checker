/**
 * Content script – runs on instagram.com with the user's session.
 * Loads followers/following via the same web endpoints as Instagram.com.
 */

const IG_APP_ID = "936619743392459";
const PAGE_SIZE = 50;

/**
 * Account safety limits. Conservative own values: Instagram publishes no safe
 * numbers. Write-action limits, the pause after a refusal and the minimum gap
 * between analyses are enforced by the service worker (background.js).
 */
const DELAY_MS = 2500; // between list pages
const LONG_PAUSE_EVERY_PAGES = 10; // counted across following + followers
const LONG_PAUSE_MS = 15000; // on top of DELAY_MS
const MAX_LIST_ACCOUNTS = 20000; // following + followers together
const ENRICH_MAX_PROFILES = 20;
const ENRICH_DELAY_MS = 3000;
const MAX_ACCOUNT_LOOKUPS = 3; // requests to find username/counts when the id is known
const BLOCK_FALLBACK_MS = 24 * 60 * 60 * 1000; // only used if the worker could not store the block
const SAFETY_REPLY_TIMEOUT_MS = 5000;
const SAFETY_UNAVAILABLE =
  "The account safety state could not be read, so nothing was sent to Instagram. Reload the tab and try again.";
const COOLDOWN_TEXT =
  "Paused to protect your account: Instagram limited or refused a request. Nothing is sent to Instagram until the pause ends.";
let igBlockedUntil = 0; // this tab's copy, in case the worker could not store the block

let igWwwClaim = "";
let igCsrfToken = "";

/**
 * Page bridge (ig-bridge.js, MAIN world) presence:
 *   unknown --PONG--> ok
 *   unknown --no PONG in BRIDGE_PING_TIMEOUT_MS--> missing (direct fetch)
 *   missing --after BRIDGE_MISSING_TTL_MS, next request--> re-probed
 *   ok --bridged request timed out--> unknown (re-probed next time)
 * Presence is probed with a cheap FC_PING, never inferred from how long a real
 * Instagram request takes. One probe at a time (shared promise).
 */
const BRIDGE_PING_TIMEOUT_MS = 1500;
const BRIDGE_MISSING_TTL_MS = 30000;
const BRIDGE_FETCH_TIMEOUT_MS = 20000;
const igBridge = { state: "unknown", checkedAt: 0, probe: null };

/**
 * HttpOnly cookie lookup via the service worker: single flight; only a lookup
 * that produced a csrftoken stops further lookups. Failures / empty answers are
 * retried after a backoff instead of being sticky for the whole page.
 */
const COOKIE_RETRY_AFTER_FAIL_MS = 10000;
const COOKIE_RETRY_AFTER_EMPTY_MS = 60000;
const COOKIE_LOOKUP_TIMEOUT_MS = 5000;
const igCookieLookup = { inflight: null, retryAt: 0 };

function getCookie(name) {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

/** App id / ASBD / claim from the page Instagram already rendered. */
function scrapeIgBootstrap() {
  const found = { appId: "", asbd: "", claim: "", lsd: "", dtsg: "", csrf: "" };
  const scripts = document.querySelectorAll("script:not([src])");
  for (const script of scripts) {
    const text = script.textContent || "";
    if (text.length < 20) continue;
    if (!found.appId) {
      const match = text.match(/"(?:APP_ID|X-IG-App-ID|appId)"\s*:\s*"(\d{6,})"/);
      if (match) found.appId = match[1];
    }
    if (!found.asbd) {
      const match = text.match(/"(?:ASBD_ID|asbdId|asbd_id)"\s*:\s*"?(\d{4,})"?/);
      if (match) found.asbd = match[1];
    }
    if (!found.claim) {
      const match = text.match(/"www_claim"\s*:\s*"([^"]+)"/);
      if (match) found.claim = match[1];
    }
    if (!found.lsd) {
      const match = text.match(/"LSD"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/);
      if (match) found.lsd = match[1];
    }
    if (!found.dtsg) {
      const match = text.match(/"DTSGInitialData"\s*,\s*\[\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"/);
      if (match) found.dtsg = match[1];
    }
    if (!found.csrf) {
      const match = text.match(/"csrf_token"\s*:\s*"([^"]{8,})"/);
      if (match) found.csrf = match[1];
    }
    if (found.appId && found.asbd && found.claim && found.lsd && found.dtsg && found.csrf) break;
  }
  return found;
}

function igHeaders() {
  const boot = scrapeIgBootstrap();
  const headers = {
    "x-ig-app-id": boot.appId || IG_APP_ID,
    "x-requested-with": "XMLHttpRequest",
    "x-csrftoken": getCookie("csrftoken") || igCsrfToken || boot.csrf || "",
    Accept: "*/*",
  };
  if (boot.asbd) headers["x-asbd-id"] = boot.asbd;
  headers["x-ig-www-claim"] = igWwwClaim || boot.claim || "0";
  if (boot.lsd) headers["x-fb-lsd"] = boot.lsd;
  return headers;
}

function newBridgeId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Ask the page bridge once and wait for a reply with a matching id (or null on timeout). */
function bridgeRequest(message, timeoutMs) {
  return new Promise((resolve) => {
    const id = newBridgeId();
    const timer = setTimeout(() => {
      window.removeEventListener("message", onMessage);
      resolve(null);
    }, timeoutMs);
    function onMessage(event) {
      if (event.source !== window) return;
      const data = event.data;
      if (!data || data.source !== "fc-bridge" || data.id !== id) return;
      clearTimeout(timer);
      window.removeEventListener("message", onMessage);
      resolve(data);
    }
    window.addEventListener("message", onMessage);
    window.postMessage({ source: "fc-content", ...message, id }, location.origin);
  });
}

/** true if the page bridge is usable right now (probes at most once per TTL). */
function ensureBridge() {
  if (igBridge.state === "ok") return Promise.resolve(true);
  if (igBridge.state === "missing" && Date.now() - igBridge.checkedAt < BRIDGE_MISSING_TTL_MS) {
    return Promise.resolve(false);
  }
  if (!igBridge.probe) {
    igBridge.probe = bridgeRequest({ type: "FC_PING" }, BRIDGE_PING_TIMEOUT_MS).then((reply) => {
      igBridge.probe = null;
      igBridge.checkedAt = Date.now();
      igBridge.state = reply ? "ok" : "missing";
      return Boolean(reply);
    });
  }
  return igBridge.probe;
}

async function pageFetch(url, options) {
  if (!(await ensureBridge())) throw new Error("bridge-missing");
  fcJobs.check(); // the probe can take a moment; a cancel during it still stops the request
  const reply = await bridgeRequest(
    {
      type: "FC_FETCH",
      url,
      method: options.method || "GET",
      headers: options.headers || {},
      body: options.body || null,
    },
    BRIDGE_FETCH_TIMEOUT_MS
  );
  if (!reply) {
    // The page may still be executing the request: re-probe next time and
    // tell the caller it timed out (it must not blindly replay non-GETs).
    igBridge.state = "unknown";
    throw new Error("bridge-timeout");
  }
  if (reply.error) throw new Error(reply.error);
  return reply;
}

/**
 * Stop signal in an Instagram answer, or "" if there is none:
 *   rate_limited  429 or "please wait a few minutes" (EN/DE; Instagram also sends that text with 401)
 *   blocked       checkpoint / challenge / feedback required (any status), other 403
 *   login         401, login required
 * Only the error fields are looked at, never the whole body (a username could match).
 */
function igStopCode(status, data) {
  const fields = [data?.message, data?.error_type, data?.error];
  const text = fields.map((v) => (v && typeof v === "object" ? JSON.stringify(v) : String(v ?? ""))).join(" ");
  if (status === 429 || /wait a few minutes|warte (einige|ein paar) minuten/i.test(text)) return "rate_limited";
  if (
    /(checkpoint|challenge|feedback)_(\w+_)?required/i.test(text) ||
    data?.checkpoint_required ||
    data?.challenge_required ||
    data?.feedback_required
  ) {
    return "blocked";
  }
  if (status === 401 || data?.require_login || /login_required/i.test(text)) return "login";
  return status === 403 ? "blocked" : "";
}

function parseIgBody(status, text) {
  const trimmed = String(text || "").replace(/^(\)\]\}'|for\s*\(;;\);)+/, "").trim();
  const isPage = /^<!DOCTYPE|^<html/i.test(trimmed);
  let data;
  let isJson = false;
  if (!isPage) {
    try {
      data = JSON.parse(trimmed);
      isJson = true;
    } catch {
      /* handled below */
    }
  }
  const detail = data?.message ? String(data.message).slice(0, 160) : "";

  const code = igStopCode(status, data);
  if (code === "rate_limited") {
    throw fcMakeError(
      status === 429
        ? "Instagram rate-limited requests (429). Wait a few minutes and try again."
        : `Instagram rate-limited requests: ${detail}`,
      { code }
    );
  }
  if (code) {
    throw fcMakeError(
      status === 401 || status === 403
        ? "Not logged in or blocked. Log in on instagram.com and try again later."
        : `Instagram refused the request${detail ? ` (${detail})` : ""}. Resolve any checkpoint in the tab, then try again.`,
      { code }
    );
  }

  const httpError = (message) => {
    const err = new Error(message);
    err.status = status;
    return err;
  };
  // A missing endpoint is answered with a page too; that says nothing about the login.
  if (isPage && status !== 404 && status !== 405) {
    throw fcMakeError(
      "Instagram returned a page instead of data. Reload instagram.com and make sure you are logged in.",
      { code: "login" }
    );
  }
  if (!isJson) {
    throw httpError(status ? `HTTP ${status}: non-JSON response` : "Instagram returned a non-JSON response.");
  }
  if (!status || status >= 400) throw httpError(detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`);
  if (data?.status === "fail") {
    throw httpError(detail || "Instagram refused the request. Resolve any checkpoint in the tab, then try again.");
  }
  return data;
}

/** Ask the service worker about the safety state; null if it does not answer. */
async function igSafety(payload) {
  let timer;
  try {
    const reply = await Promise.race([
      chrome.runtime.sendMessage({ type: "FC_SAFETY", ...payload }),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), SAFETY_REPLY_TIMEOUT_MS);
      }),
    ]);
    return reply || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** Throws (without any request) while the extension is paused or the state is unknown. */
async function assertIgAllowed() {
  let until = igBlockedUntil;
  if (until <= Date.now()) {
    const state = await igSafety({ op: "status" });
    if (!state?.ok) throw fcMakeError(SAFETY_UNAVAILABLE);
    until = state.blockedUntil;
  }
  if (until > Date.now()) throw fcMakeError(COOLDOWN_TEXT, { code: "cooldown", until, reason: "blocked" });
  fcJobs.check();
}

/** Store the pause before the caller learns about the refusal. */
async function recordIgBlock(err) {
  if (err?.code !== "rate_limited" && err?.code !== "blocked") return;
  igBlockedUntil = Date.now() + BLOCK_FALLBACK_MS;
  const stored = await igSafety({ op: "block", reason: err.code });
  err.until = stored?.ok ? stored.until : igBlockedUntil;
}

async function igFetch(url, options = {}) {
  const method = options.method || "GET";
  if (!getCookie("csrftoken") && !igCsrfToken && (igCookieLookup.inflight || Date.now() >= igCookieLookup.retryAt)) {
    await getIgCookies();
  }
  await assertIgAllowed();
  const headers = {
    ...igHeaders(),
    ...(options.headers || {}),
  };

  let status;
  let text;
  let responseHeaders = {};
  try {
    const bridged = await pageFetch(url, { method, headers, body: options.body || null });
    status = bridged.status;
    text = bridged.text || "";
    responseHeaders = bridged.headers || {};
    fcJobs.touch(); // a finished request is progress for the job watchdog
  } catch (err) {
    const reason = err?.message;
    if (reason === "bridge-timeout" && method !== "GET") {
      throw new Error("Instagram request timed out. Check the tab before trying again.");
    }
    if (reason !== "bridge-missing" && reason !== "bridge-timeout") throw err;
    if (reason === "bridge-timeout") await assertIgAllowed(); // time has passed since the first check
    const res = await fcFetchText(
      url,
      { method, credentials: "include", headers, body: options.body, referrer: location.href },
      { label: "Instagram request" }
    );
    status = res.status;
    text = res.text;
    const claim = res.headers?.get?.("x-ig-set-www-claim");
    if (claim) responseHeaders["x-ig-set-www-claim"] = claim;
  }

  if (responseHeaders["x-ig-set-www-claim"]) {
    igWwwClaim = responseHeaders["x-ig-set-www-claim"];
  }
  try {
    return parseIgBody(status, text);
  } catch (err) {
    await recordIgBlock(err);
    throw err;
  }
}

/** One slot for a write action, taken before the request (a failed attempt counts too). */
async function reserveIgAction() {
  const reply = fcJobs.current()
    ? { ok: false, code: "busy", error: "An analysis is running. Wait until it has finished." }
    : await igSafety({ op: "reserve_action" });
  if (reply?.ok) return;
  throw fcMakeError(reply?.code ? reply.error : SAFETY_UNAVAILABLE, reply || {});
}

/** Follow / unfollow / remove follower via Instagram web endpoints */
async function friendshipAction(userId, action) {
  // action: "create" | "destroy" | "remove_follower"
  await reserveIgAction();
  let url;
  if (action === "remove_follower") {
    // Web UI: remove someone from your followers
    url = `https://www.instagram.com/api/v1/web/friendships/${userId}/remove_follower/`;
  } else {
    url = `https://www.instagram.com/api/v1/friendships/${action}/${userId}/`;
  }

  let data;
  try {
    data = await igFetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        "x-instagram-ajax": "1",
      },
      body: "",
    });
  } catch (err) {
    // Fallback path used by some website builds, only if the first one does not exist
    if (action === "remove_follower" && !err?.stop && (err?.status === 404 || err?.status === 405)) {
      data = await igFetch(
        `https://www.instagram.com/api/v1/friendships/remove_follower/${userId}/`,
        {
          method: "POST",
          headers: {
            "content-type": "application/x-www-form-urlencoded",
            "x-instagram-ajax": "1",
          },
          body: "",
        }
      );
    } else {
      throw err;
    }
  }

  if (data?.status && data.status !== "ok") {
    throw new Error(data.message || `Action failed (${data.status})`);
  }

  // friendship_status.following / outgoing_request / followed_by
  const fs = data?.friendship_status || {};
  return {
    ok: true,
    following: Boolean(fs.following),
    outgoingRequest: Boolean(fs.outgoing_request),
    followedBy: fs.followed_by === undefined ? undefined : Boolean(fs.followed_by),
    raw: data,
  };
}

/** Profilbild als Data-URL laden (falls CDN im Popup blockt) */
async function fetchImageAsDataUrl(imageUrl) {
  if (!imageUrl) return null;
  try {
    const res = await fetch(imageUrl, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    if (!res.ok) return null;
    const blob = await res.blob();
    return await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------- */
/* Account detection                                                          */
/* Instagram keeps moving where the logged-in user is exposed. Every source   */
/* below is optional; the first one that yields an id + username wins.        */
/* ------------------------------------------------------------------------- */

const IG_RESERVED_PATHS = new Set([
  "accounts", "explore", "reels", "reel", "direct", "stories", "p", "tv",
  "about", "legal", "developer", "challenge", "emails", "session", "web",
  "api", "graphql", "privacy", "terms", "lite", "nametag", "directory", "ar",
]);
const IG_VIEWER_QUERY_HASH = "d6f4427fbe92d846298cf93df0b937d3";
const IG_PROFILE_DOC_ID = "25980296051578533"; // PolarisProfilePageContentQuery

function isIgUserId(value) {
  return /^\d{3,25}$/.test(String(value || ""));
}

function isIgUsername(value) {
  const v = String(value || "");
  return /^[A-Za-z0-9._]{1,30}$/.test(v) && !IG_RESERVED_PATHS.has(v.toLowerCase());
}

function decodeJsonString(raw) {
  try {
    return JSON.parse(`"${raw}"`);
  } catch {
    return raw;
  }
}

/** Ask the service worker for HttpOnly cookies (one request in flight at a time). */
function lookupIgCookiesInBackground() {
  if (!igCookieLookup.inflight) {
    igCookieLookup.inflight = (async () => {
      let res = null;
      let timer;
      try {
        // Bounded: an unanswered message must not stall the caller.
        res = await Promise.race([
          chrome.runtime.sendMessage({ type: "FC_IG_COOKIES" }),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), COOKIE_LOOKUP_TIMEOUT_MS);
          }),
        ]);
      } catch {
        /* background not reachable (e.g. extension reloaded) */
      } finally {
        clearTimeout(timer);
      }
      const ok = Boolean(res?.ok);
      if (ok && res.csrftoken) igCsrfToken = res.csrftoken;
      igCookieLookup.retryAt =
        Date.now() + (ok ? COOKIE_RETRY_AFTER_EMPTY_MS : COOKIE_RETRY_AFTER_FAIL_MS);
      igCookieLookup.inflight = null;
      return ok ? res : null;
    })();
  }
  return igCookieLookup.inflight;
}

/** ds_user_id / csrftoken – document.cookie first, then the extension cookie API (HttpOnly-safe). */
async function getIgCookies() {
  const out = {
    dsUserId: getCookie("ds_user_id") || "",
    csrftoken: getCookie("csrftoken") || igCsrfToken || "",
  };
  if (!isIgUserId(out.dsUserId) || !out.csrftoken) {
    const res = await lookupIgCookiesInBackground();
    if (res) {
      if (!isIgUserId(out.dsUserId) && isIgUserId(res.dsUserId)) out.dsUserId = res.dsUserId;
      if (!out.csrftoken && res.csrftoken) out.csrftoken = res.csrftoken;
    }
  }
  if (!isIgUserId(out.dsUserId)) out.dsUserId = "";
  if (out.csrftoken) igCsrfToken = out.csrftoken;
  return out;
}

/** Viewer data from the page's own JS modules (MAIN world via ig-bridge.js). */
async function bridgeViewer() {
  if (!(await ensureBridge())) return null;
  const reply = await bridgeRequest({ type: "FC_VIEWER" }, BRIDGE_PING_TIMEOUT_MS);
  return reply?.viewer || null;
}

/** Viewer data from inline JSON Instagram ships with the page. */
function scrapeViewerFromPage() {
  // userId belongs to `username` (same viewer object); ids are all viewer ids on the page.
  const found = { ids: [], userId: "", username: "", fullName: "", profilePic: "", csrf: "" };
  const addId = (v) => {
    if (isIgUserId(v) && !found.ids.includes(v)) found.ids.push(v);
  };
  const readBlock = (text, start) => {
    const block = text.slice(start, start + 4000);
    const id = block.match(/"(?:id|pk|user_id)"\s*:\s*"?(\d{3,25})"?/);
    const username = block.match(/"username"\s*:\s*"([A-Za-z0-9._]{1,30})"/);
    const fullName = block.match(/"full_name"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    const pic = block.match(/"profile_pic_url(?:_hd)?"\s*:\s*"((?:[^"\\]|\\.)*)"/);
    return {
      id: id ? id[1] : "",
      username: username ? username[1] : "",
      fullName: fullName ? decodeJsonString(fullName[1]) : "",
      profilePic: pic ? decodeJsonString(pic[1]) : "",
    };
  };

  const scripts = document.querySelectorAll("script:not([src])");
  for (const script of scripts) {
    const text = script.textContent || "";
    if (text.length < 20) continue;

    // Viewer objects (PolarisViewer module, XIGSharedData config.viewer)
    for (const marker of ['"PolarisViewer"', '"viewer":{', '"viewer": {']) {
      let idx = text.indexOf(marker);
      while (idx !== -1 && !found.username) {
        const block = readBlock(text, idx);
        if (block.username && isIgUsername(block.username)) {
          addId(block.id);
          found.userId = isIgUserId(block.id) ? block.id : "";
          found.username = block.username;
          found.fullName = block.fullName;
          found.profilePic = block.profilePic;
        }
        idx = text.indexOf(marker, idx + marker.length);
      }
    }

    for (const re of [
      /"viewerId"\s*:\s*"(\d{3,25})"/,
      /"viewer_id"\s*:\s*"(\d{3,25})"/,
      /"NON_FACEBOOK_USER_ID"\s*:\s*"(\d{3,25})"/,
    ]) {
      const m = text.match(re);
      if (m) addId(m[1]);
    }

    if (!found.csrf) {
      const m = text.match(/"csrf_token"\s*:\s*"([^"]{8,})"/);
      if (m) found.csrf = m[1];
    }
  }
  return found;
}

/** Last resort: the profile link in Instagram's nav whose avatar alt text names the user. */
function scrapeUsernameFromNav() {
  const links = document.querySelectorAll('nav a[href^="/"], [role="navigation"] a[href^="/"]');
  for (const a of links) {
    const m = (a.getAttribute("href") || "").match(/^\/([A-Za-z0-9._]{1,30})\/?$/);
    if (!m || !isIgUsername(m[1])) continue;
    const img = a.querySelector("img[alt]");
    const alt = (img?.getAttribute("alt") || "").toLowerCase();
    if (alt.includes(m[1].toLowerCase())) return m[1];
  }
  return "";
}

function meFromUserObject(u, fallbackId = "") {
  if (!u) return null;
  const id = String(u.pk || u.id || u.pk_id || fallbackId || "");
  if (!isIgUserId(id) && !u.username) return null;
  return {
    id: isIgUserId(id) ? id : "",
    username: u.username || "",
    fullName: u.full_name || "",
    profilePic: u.profile_pic_url_hd || u.hd_profile_pic_url_info?.url || u.profile_pic_url || "",
    followersCount: u.follower_count ?? u.edge_followed_by?.count ?? null,
    followingCount: u.following_count ?? u.edge_follow?.count ?? null,
  };
}

async function fetchProfileByUsername(username) {
  const data = await igFetch(
    `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`
  );
  return meFromUserObject(data?.data?.user);
}

async function fetchProfileByIdGraphql(userId) {
  const boot = scrapeIgBootstrap();
  const params = new URLSearchParams({
    variables: JSON.stringify({ id: String(userId), render_surface: "PROFILE" }),
    doc_id: IG_PROFILE_DOC_ID,
    server_timestamps: "true",
  });
  if (boot.lsd) params.set("lsd", boot.lsd);
  if (boot.dtsg) params.set("fb_dtsg", boot.dtsg);
  const data = await igFetch("https://www.instagram.com/graphql/query", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: params.toString(),
  });
  return meFromUserObject(data?.data?.user, userId);
}

/**
 * Account shown in the popup before an analysis: cookies and data already in the
 * page only, no request to Instagram. A username is only used if it belongs to
 * the logged-in id; counts are unknown.
 */
async function getMePassive() {
  const cookies = await getIgCookies();
  const page = scrapeViewerFromPage();
  const bridged = await bridgeViewer();
  const bridgedId = isIgUserId(bridged?.id) ? String(bridged.id) : "";
  const id = cookies.dsUserId || bridgedId || page.userId || page.ids[0] || "";
  if (!id) {
    throw new Error("Could not detect your account. Reload instagram.com while logged in, then try again.");
  }
  const viewer = [{ ...bridged, id: bridgedId }, { ...page, id: page.userId }].find(
    (v) => v.id === id && isIgUsername(v.username)
  );
  return {
    id,
    username: viewer?.username || "",
    fullName: viewer?.fullName || "",
    profilePic: viewer?.profilePic || "",
    followersCount: null,
    followingCount: null,
  };
}

/**
 * Account for an analysis, with counts if possible. Sends as few requests as it
 * can: usually one, at most MAX_ACCOUNT_LOOKUPS when the id is known. A stop
 * signal ends the search at once.
 */
async function getCurrentUser() {
  const errors = [];
  let lookups = 0;
  /** One request; null if it failed or the budget is used up. */
  const attempt = async (label, fn) => {
    if (userId && lookups >= MAX_ACCOUNT_LOOKUPS) return null;
    lookups += 1;
    try {
      return await fn();
    } catch (err) {
      if (err?.stop) throw err;
      errors.push(`${label}: ${err?.message || err}`);
      return null;
    }
  };

  // --- 1) Id candidates without extra API calls ---
  const cookies = await getIgCookies();
  const page = scrapeViewerFromPage();
  if (page.csrf && !igCsrfToken && !getCookie("csrftoken")) igCsrfToken = page.csrf;
  const viewer = await bridgeViewer();
  // The cookie names the logged-in account; page data of another account is ignored.
  const foreign = (id) => Boolean(cookies.dsUserId && isIgUserId(id) && String(id) !== cookies.dsUserId);
  const bridged = foreign(viewer?.id) ? null : viewer;

  const ids = [];
  const addId = (v) => {
    if (isIgUserId(v) && !ids.includes(String(v))) ids.push(String(v));
  };
  addId(cookies.dsUserId);
  addId(bridged?.id);
  page.ids.forEach(addId);
  const userId = ids[0] || "";

  const finish = (profile, base) => ({
    ...profile,
    fullName: profile.fullName || base?.fullName || "",
    profilePic: profile.profilePic || base?.profilePic || "",
  });

  /** Profile (name + counts) by the known id; asked at most once. */
  let queriedById = false;
  const queryById = () => {
    if (queriedById) return null;
    queriedById = true;
    return attempt("profile query", () => fetchProfileByIdGraphql(userId));
  };

  /**
   * Resolve a username to the full profile. `strong` = the source is known to
   * describe the logged-in viewer; weak hints must match the known user id.
   */
  const resolve = async (base, strong) => {
    if (!base?.username) return null;
    if (strong && base.id && base.followersCount != null && base.followingCount != null) return base;
    const profile = await attempt("web_profile_info", () => fetchProfileByUsername(base.username));
    if (profile?.id) {
      const expected = strong ? cookies.dsUserId : userId;
      if (!expected || profile.id === expected) return finish(profile, base);
      return null; // the name belongs to someone else
    }
    if (!strong) return null;
    const id = base.id || userId;
    if (!id) return null;
    let counts = base;
    if (counts.followersCount == null && id === userId) {
      counts = (await queryById()) || base;
    }
    return {
      id,
      username: base.username,
      fullName: base.fullName || counts.fullName || "",
      profilePic: base.profilePic || counts.profilePic || "",
      followersCount: counts.followersCount ?? null,
      followingCount: counts.followingCount ?? null,
    };
  };

  // --- 2) Sources: page data first (no request), then endpoints ---
  const sources = [
    // Instagram's own JS modules in the page (MAIN world)
    async () =>
      bridged?.username && isIgUsername(bridged.username)
        ? [meFromUserObject({ id: bridged.id, username: bridged.username, full_name: bridged.fullName, profile_pic_url: bridged.profilePic }, userId), true]
        : null,
    // Inline viewer JSON in the HTML
    async () =>
      page.username && !foreign(page.userId)
        ? [meFromUserObject({ id: page.userId, username: page.username, full_name: page.fullName, profile_pic_url: page.profilePic }, userId), false]
        : null,
    // Avatar link in Instagram's navigation
    async () => {
      const name = scrapeUsernameFromNav();
      return name ? [{ id: "", username: name }, false] : null;
    },
    // Profile GraphQL query by id: name and counts in one request
    async () => (userId ? [await queryById(), true] : null),
    // Legacy viewer GraphQL query (still used by instaloader's login check)
    async () => {
      const data = await attempt("viewer query", () =>
        igFetch(`https://www.instagram.com/graphql/query/?query_hash=${IG_VIEWER_QUERY_HASH}&variables=%7B%7D`)
      );
      return [meFromUserObject(data?.data?.user, userId), true];
    },
    // Edit-profile form data (web endpoint, logged-in user only)
    async () => {
      const data = await attempt("edit form", () =>
        igFetch("https://www.instagram.com/api/v1/accounts/edit/web_form_data/")
      );
      const f = data?.form_data;
      return f?.username ? [meFromUserObject({ username: f.username, full_name: f.first_name }, userId), true] : null;
    },
    // Old user info endpoint (fails with "useragent mismatch" on many web sessions)
    async () => {
      if (!userId) return null;
      const data = await attempt("user info", () =>
        igFetch(`https://www.instagram.com/api/v1/users/${userId}/info/`)
      );
      return [meFromUserObject(data?.user, userId), true];
    },
    // Profile URL of the current tab
    async () => {
      const m = location.pathname.match(/^\/([A-Za-z0-9._]+)\/?$/);
      return m && isIgUsername(m[1]) ? [{ id: "", username: m[1] }, false] : null;
    },
  ];

  const tried = new Set();
  for (const source of sources) {
    const hit = await source();
    if (!hit?.[0]?.username || foreign(hit[0].id)) continue;
    const key = hit[0].username.toLowerCase();
    if (tried.has(key) && !hit[1]) continue;
    tried.add(key);
    const me = await resolve(hit[0], hit[1]);
    if (me?.id) return me;
  }

  // Logged-in id but Instagram would not reveal the username: lists still work by id.
  if (userId) {
    if (errors.length) console.warn("[Follow Checker] username lookup failed:", errors);
    return {
      id: userId,
      username: "",
      fullName: "",
      profilePic: "",
      followersCount: null,
      followingCount: null,
    };
  }

  if (errors.length) console.warn("[Follow Checker] account detection failed:", errors);
  throw new Error(
    "Could not detect your account. Reload instagram.com while logged in, open your profile once, then try again."
  );
}

function pickProfilePic(u) {
  const raw =
    u.profile_pic_url_hd ||
    u.profile_pic_url ||
    u.hd_profile_pic_url_info?.url ||
    u.profile_pic_url_info?.url ||
    (Array.isArray(u.hd_profile_pic_versions) && u.hd_profile_pic_versions[0]?.url) ||
    "";
  if (!raw) return "";
  if (raw.startsWith("//")) return `https:${raw}`;
  return raw;
}

function mapUser(u) {
  const followerCount =
    u.follower_count ?? u.followers_count ?? u.edge_followed_by?.count ?? null;
  const followingCount =
    u.following_count ?? u.follow_count ?? u.edge_follow?.count ?? null;
  const mediaCount =
    u.media_count ?? u.total_igtv_videos ?? u.edge_owner_to_timeline_media?.count ?? null;

  return {
    id: String(u.pk ?? u.id ?? u.pk_id ?? ""),
    username: u.username || "",
    fullName: u.full_name || "",
    profilePic: pickProfilePic(u),
    isPrivate: Boolean(u.is_private),
    isVerified: Boolean(u.is_verified),
    hasAnonymousProfilePic: Boolean(
      u.has_anonymous_profile_picture || u.is_anonymous_profile_picture
    ),
    followerCount: followerCount != null ? Number(followerCount) : null,
    followingCount: followingCount != null ? Number(followingCount) : null,
    mediaCount: mediaCount != null ? Number(mediaCount) : null,
  };
}

function shortCodeFromId(idOrCode) {
  const s = String(idOrCode || "");
  // Media pk often "123_456" — shortcode is separate `code` field when present
  if (/^[A-Za-z0-9_-]+$/.test(s) && !s.includes("_")) return s;
  return s.split("_")[0] || s;
}

function mapMediaItem(item, fallbackAuthor = null) {
  const user = item.user || item.owner || fallbackAuthor || {};
  const captionObj = item.caption;
  const caption =
    (typeof captionObj === "object" && captionObj?.text) ||
    (typeof captionObj === "string" ? captionObj : "") ||
    item.accessibility_caption ||
    "";
  const thumb =
    item.image_versions2?.candidates?.[0]?.url ||
    item.carousel_media?.[0]?.image_versions2?.candidates?.[0]?.url ||
    item.thumbnail_url ||
    "";
  const code = item.code || shortCodeFromId(item.pk ?? item.id ?? "");
  const id = String(item.pk ?? item.id ?? code);
  const likeCount = item.like_and_view_counts_disabled
    ? null
    : item.like_count != null
      ? Number(item.like_count)
      : null;
  const commentCount =
    item.comment_count != null ? Number(item.comment_count) : null;
  const playCount =
    item.play_count ?? item.ig_play_count ?? item.view_count ?? item.video_view_count ?? null;

  return {
    id,
    code: String(code),
    caption: typeof caption === "string" ? caption : "",
    thumb: thumb.startsWith("//") ? `https:${thumb}` : thumb,
    takenAt: item.taken_at || item.device_timestamp || null,
    likeCount: likeCount != null ? Number(likeCount) : null,
    commentCount: commentCount != null ? Number(commentCount) : null,
    playCount: playCount != null ? Number(playCount) : null,
    mediaType: item.media_type ?? null, // 1 image, 2 video, 8 carousel
    productType: item.product_type || "",
    author: {
      id: String(user.pk ?? user.id ?? ""),
      username: user.username || "",
      fullName: user.full_name || "",
      profilePic: pickProfilePic(user),
    },
    permalink: `https://www.instagram.com/p/${encodeURIComponent(String(code))}/`,
  };
}

function engagementScore(p) {
  return (p.likeCount || 0) + (p.commentCount || 0) * 3;
}

function sortPostsByEngagement(posts) {
  return [...posts].sort((a, b) => {
    const d = engagementScore(b) - engagementScore(a);
    if (d !== 0) return d;
    return (b.takenAt || 0) - (a.takenAt || 0);
  });
}

function sortPostsByRecency(posts) {
  return [...posts].sort((a, b) => (b.takenAt || 0) - (a.takenAt || 0));
}

function mapGraphMediaNode(n, meAuthor) {
  return mapMediaItem(
    {
      pk: n.id,
      id: n.id,
      code: n.shortcode,
      caption: n.edge_media_to_caption?.edges?.[0]?.node?.text || n.caption || "",
      taken_at: n.taken_at_timestamp || n.taken_at,
      like_count: n.edge_liked_by?.count ?? n.edge_media_preview_like?.count,
      comment_count: n.edge_media_to_comment?.count,
      thumbnail_url: n.thumbnail_src || n.display_url,
      image_versions2: n.display_url
        ? { candidates: [{ url: n.display_url }] }
        : undefined,
      media_type: n.is_video ? 2 : 1,
      user: meAuthor,
    },
    meAuthor
  );
}

/** First page via web_profile_info (often works when feed/user fails). */
async function fetchOwnPostsViaWebProfile(username, meAuthor) {
  if (!username) return [];
  const data = await igFetch(
    `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(username)}`
  );
  const user = data?.data?.user;
  const edges = user?.edge_owner_to_timeline_media?.edges || [];
  return edges.map((e) => mapGraphMediaNode(e.node || e, meAuthor));
}

/** GraphQL user media (legacy query_hash still works for many sessions). */
async function fetchOwnPostsViaGraphql(userId, meAuthor, onProgress, maxPages = 5) {
  const results = [];
  let after = null;
  for (let page = 1; page <= maxPages; page++) {
    const variables = { id: String(userId), first: 12, after };
    const url =
      "https://www.instagram.com/graphql/query/?query_hash=69cba40317214236af40e7efa697781d&variables=" +
      encodeURIComponent(JSON.stringify(variables));
    const data = await igFetch(url);
    const conn = data?.data?.user?.edge_owner_to_timeline_media;
    const edges = conn?.edges || [];
    for (const e of edges) {
      results.push(mapGraphMediaNode(e.node || e, meAuthor));
    }
    if (onProgress) {
      onProgress({
        phase: "posts",
        loaded: results.length,
        page,
        hasMore: Boolean(conn?.page_info?.has_next_page),
      });
    }
    if (!conn?.page_info?.has_next_page) break;
    after = conn.page_info.end_cursor || null;
    if (!after) break;
    await fcSleep(DELAY_MS);
  }
  return results;
}

/**
 * Own posts with multiple strategies (feed/user often fails / 400).
 */
async function fetchOwnPosts(userId, onProgress, { maxPages = 8, me = null } = {}) {
  let meAuthor = null;
  try {
    me = me || (await getCurrentUser());
    meAuthor = {
      pk: me.id,
      id: me.id,
      username: me.username,
      full_name: me.fullName,
      profile_pic_url: me.profilePic,
    };
    if (!userId) userId = me.id;
  } catch (err) {
    if (err?.stop) throw err;
    /* continue */
  }

  if (!userId && !me?.username) {
    throw new Error("Could not resolve your account for posts. Stay logged in on instagram.com.");
  }

  const results = [];
  const seen = new Set();
  const pushAll = (list) => {
    for (const p of list) {
      if (!p?.id || seen.has(p.id)) continue;
      seen.add(p.id);
      results.push(p);
    }
  };

  const errors = [];

  // Strategy A: classic feed/user
  try {
    let maxId = null;
    let page = 0;
    do {
      page += 1;
      let url = `https://www.instagram.com/api/v1/feed/user/${encodeURIComponent(userId)}/?count=12`;
      if (maxId) url += `&max_id=${encodeURIComponent(maxId)}`;
      const data = await igFetch(url);
      const list = Array.isArray(data.items) ? data.items : [];
      pushAll(list.map((raw) => mapMediaItem(raw.media || raw, meAuthor)));
      if (onProgress) {
        onProgress({
          phase: "posts",
          loaded: results.length,
          page,
          hasMore: Boolean(data.more_available),
        });
      }
      maxId =
        data.next_max_id ||
        (data.more_available && list.length
          ? String(list[list.length - 1].pk || list[list.length - 1].id || "")
          : null);
      if (!maxId || !data.more_available || page >= maxPages) break;
      await fcSleep(DELAY_MS);
    } while (maxId);
  } catch (err) {
    if (err?.stop) throw err;
    errors.push(`feed/user: ${err?.message || err}`);
  }

  // Strategy B: web_profile_info
  if (!results.length) {
    try {
      const viaProfile = await fetchOwnPostsViaWebProfile(me?.username, meAuthor);
      pushAll(viaProfile);
      if (onProgress) {
        onProgress({
          phase: "posts",
          loaded: results.length,
          page: 1,
          hasMore: false,
          note: "web_profile",
        });
      }
    } catch (err) {
      if (err?.stop) throw err;
      errors.push(`web_profile: ${err?.message || err}`);
    }
  }

  // Strategy C: GraphQL user media
  if (!results.length && userId) {
    try {
      const viaGql = await fetchOwnPostsViaGraphql(
        userId,
        meAuthor,
        onProgress,
        Math.min(5, maxPages)
      );
      pushAll(viaGql);
    } catch (err) {
      if (err?.stop) throw err;
      errors.push(`graphql: ${err?.message || err}`);
    }
  }

  if (!results.length) {
    throw new Error(
      `Could not load your posts. ${errors.join(" · ") || "Unknown error"}. Open your profile on instagram.com and try again.`
    );
  }

  return sortPostsByEngagement(results);
}

/** Likers of one media id (pk). */
async function fetchMediaLikers(mediaId) {
  const id = encodeURIComponent(String(mediaId).split("_")[0] || mediaId);
  const urls = [
    `https://www.instagram.com/api/v1/media/${id}/likers/`,
    `https://www.instagram.com/api/v1/media/${encodeURIComponent(mediaId)}/likers/`,
  ];
  let lastErr = null;
  for (const url of new Set(urls)) {
    try {
      const data = await igFetch(url);
      return (data.users || []).map(mapUser);
    } catch (err) {
      if (err?.stop) throw err;
      lastErr = err;
    }
  }
  throw lastErr || new Error("Likers unavailable");
}

/**
 * Load own posts + rank fans by how many of your recent posts they liked.
 * Tie-break: likes on newer posts rank higher (recency score).
 */
async function analyzeOwnPostsWithFans(onProgress, options = {}) {
  const maxPostPages = options.maxPostPages ?? 6;
  const maxPostsForLikers = options.maxPostsForLikers ?? 12;

  const me = await getCurrentUser();
  const postsRanked = await fetchOwnPosts(me.id, onProgress, {
    maxPages: maxPostPages,
    me,
  });

  // Recency order (newest first) for weight assignment
  const chronological = sortPostsByRecency(postsRanked);
  const scan = chronological.slice(0, maxPostsForLikers);
  const n = scan.length;

  /** @type {Map<string, {user: object, count: number, recencyScore: number, postIds: string[]}>} */
  const fanMap = new Map();

  for (let i = 0; i < n; i++) {
    const post = scan[i];
    // Newer posts get higher weight → win ties when like-counts equal
    const weight = n - i;
    if (onProgress) {
      onProgress({
        phase: "likers",
        postIndex: i + 1,
        postTotal: n,
        loaded: postsRanked.length,
        fans: fanMap.size,
      });
    }
    try {
      const likers = await fetchMediaLikers(post.id);
      for (const u of likers) {
        if (!u.id || u.id === me.id) continue;
        let entry = fanMap.get(u.id);
        if (!entry) {
          entry = { user: u, count: 0, recencyScore: 0, postIds: [] };
          fanMap.set(u.id, entry);
        }
        if (!entry.postIds.includes(post.id)) {
          entry.count += 1;
          entry.recencyScore += weight;
          entry.postIds.push(post.id);
          // Prefer richer profile fields if later liker payload has more
          if (!entry.user.profilePic && u.profilePic) entry.user = u;
        }
      }
    } catch (err) {
      if (err?.stop) throw err;
      // skip a post whose likers are not available
    }
    if (i < n - 1) await fcSleep(DELAY_MS);
  }

  const topFans = [...fanMap.values()]
    .map((e) => ({
      ...e.user,
      postsLiked: e.count,
      recencyScore: e.recencyScore,
      likedPostIds: e.postIds,
    }))
    .sort((a, b) => {
      if (b.postsLiked !== a.postsLiked) return b.postsLiked - a.postsLiked;
      if (b.recencyScore !== a.recencyScore) return b.recencyScore - a.recencyScore;
      return (a.username || "").localeCompare(b.username || "");
    });

  return {
    posts: postsRanked,
    chronological,
    topFans,
    postsScannedForLikers: n,
    me,
  };
}

function listPayload(data) {
  if (Array.isArray(data?.users)) {
    return {
      users: data.users,
      next: data.next_max_id ? String(data.next_max_id) : null,
    };
  }
  const buckets = data?.data && typeof data.data === "object" ? Object.values(data.data) : [];
  for (const node of buckets) {
    if (node && Array.isArray(node.users)) {
      return {
        users: node.users,
        next: node.next_max_id ? String(node.next_max_id) : null,
      };
    }
  }
  return { users: [], next: null };
}

async function fetchListPage(userId, type, maxId, variant, count) {
  let url = `https://www.instagram.com/api/v1/friendships/${userId}/${type}/?count=${count}`;
  if (variant === "surface") url += "&search_surface=follow_list_page";
  if (maxId) url += `&max_id=${encodeURIComponent(maxId)}`;
  return listPayload(await igFetch(url));
}

function tooLargeError() {
  return fcMakeError(
    `This account has more than ${MAX_LIST_ACCOUNTS} following and followers together. Loading that many would need too many requests, so no analysis was made.`,
    { code: "too_large" }
  );
}

/** Pacing and size limit shared by the following and the followers list of one analysis. */
function createListBudget() {
  let requests = 0;
  let accounts = 0;
  return {
    /** Wait as long as needed before the next list request. */
    async beforeRequest() {
      if (requests > 0) await fcSleep(DELAY_MS + (requests % LONG_PAUSE_EVERY_PAGES === 0 ? LONG_PAUSE_MS : 0));
      requests += 1;
    },
    add(count) {
      accounts += count;
      if (accounts > MAX_LIST_ACCOUNTS) throw tooLargeError();
    },
  };
}

async function fetchList(userId, type, onProgress, expectedCount = null, budget = createListBudget()) {
  const results = [];
  const seen = new Set();
  let maxId = null;
  let page = 0;
  let variant = "plain";
  const expected = Number(expectedCount);
  const expectSome = Number.isFinite(expected) && expected > 0;
  const guard = fcPageGuard(`Instagram ${type}`);
  const loadPage = async (count) => {
    await budget.beforeRequest();
    return fetchListPage(userId, type, maxId, variant, count);
  };

  do {
    page += 1;
    let payload;
    try {
      payload = await loadPage(PAGE_SIZE);
    } catch (err) {
      const wrongVariant = !err?.stop && (err?.status === 400 || err?.status === 404);
      if (page === 1 && variant === "plain" && wrongVariant) {
        variant = "surface";
        payload = await loadPage(25);
      } else {
        throw err;
      }
    }

    if (page === 1 && variant === "plain" && payload.users.length === 0 && expectSome) {
      variant = "surface";
      payload = await loadPage(25);
    }

    if (page === 1 && payload.users.length === 0 && expectSome) {
      throw new Error(
        `Instagram returned an empty ${type} list even though the profile count is ${expected}. Reload instagram.com while logged in, open your profile once, then start again.`
      );
    }

    const before = results.length;
    for (const user of payload.users.map(mapUser)) {
      if (!user.id || seen.has(user.id)) continue;
      seen.add(user.id);
      results.push(user);
    }
    budget.add(results.length - before);
    guard.check(payload.next, results.length - before, results.length);

    if (onProgress) {
      onProgress({
        type,
        loaded: results.length,
        page,
        hasMore: Boolean(payload.next),
      });
    }

    maxId = payload.next;
  } while (maxId);

  return results;
}

function applyProfileInfoToUser(u, info) {
  if (!info) return false;
  let changed = false;
  // REST user object
  if (info.follower_count != null) {
    u.followerCount = Number(info.follower_count);
    changed = true;
  }
  if (info.following_count != null) {
    u.followingCount = Number(info.following_count);
    changed = true;
  }
  if (info.media_count != null) {
    u.mediaCount = Number(info.media_count);
    changed = true;
  }
  // web_profile_info graph shape
  if (info.edge_followed_by?.count != null) {
    u.followerCount = Number(info.edge_followed_by.count);
    changed = true;
  }
  if (info.edge_follow?.count != null) {
    u.followingCount = Number(info.edge_follow.count);
    changed = true;
  }
  if (info.edge_owner_to_timeline_media?.count != null) {
    u.mediaCount = Number(info.edge_owner_to_timeline_media.count);
    changed = true;
  }
  if (info.is_private != null) u.isPrivate = Boolean(info.is_private);
  if (info.is_verified != null) u.isVerified = Boolean(info.is_verified);
  if (info.has_anonymous_profile_picture != null) {
    u.hasAnonymousProfilePic = Boolean(info.has_anonymous_profile_picture);
  }
  if (!u.profilePic && (info.profile_pic_url || info.profile_pic_url_hd)) {
    u.profilePic = pickProfilePic(info);
  }
  if (!u.fullName && info.full_name) u.fullName = info.full_name;
  return changed;
}

/**
 * Fill missing public counts (list API almost never includes them on web): one
 * web_profile_info request per profile, only if the user asked for it. Any stop
 * signal ends it; the lists stay valid, just with fewer counts.
 */
async function enrichUsersWithCounts(
  users,
  onProgress,
  { max = ENRICH_MAX_PROFILES, delayMs = ENRICH_DELAY_MS } = {}
) {
  const targets = (users || []).filter(
    (u) =>
      u.username &&
      (u.followerCount == null ||
        u.followingCount == null ||
        u.mediaCount == null)
  );
  // Prefer sparse / digit-heavy accounts so bot heuristics get counts where useful
  targets.sort((a, b) => {
    const hint = (u) => {
      let s = 0;
      const un = (u.username || "").toLowerCase();
      if (u.hasAnonymousProfilePic || !u.profilePic) s += 3;
      if (/\d{4,}$/.test(un) || (un.match(/\d/g) || []).length >= 5) s += 3;
      if (!(u.fullName || "").trim()) s += 1;
      if (u.isPrivate) s += 1;
      return s;
    };
    return hint(b) - hint(a);
  });
  const slice = targets.slice(0, max);
  let ok = 0;
  for (let i = 0; i < slice.length; i++) {
    const u = slice[i];
    await fcSleep(delayMs);
    try {
      const data = await igFetch(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(u.username)}`
      );
      if (applyProfileInfoToUser(u, data?.data?.user)) ok += 1;
    } catch (err) {
      if (err?.code === "cancelled") throw err;
      if (err?.stop) break;
    }
    if (onProgress) {
      onProgress({ enriched: i + 1, total: slice.length, ok });
    }
  }
  return users;
}

/** Full relationship analysis. `report` sends PROGRESS and keeps the job heartbeat fresh. */
async function runInstagramAnalysis(report, { enrich = false } = {}) {
  const me = await getCurrentUser();
  report({ stage: "user", me });
  // Unknown counts add nothing here; the budget then stops at the same total while loading.
  if ((me.followingCount || 0) + (me.followersCount || 0) > MAX_LIST_ACCOUNTS) throw tooLargeError();
  const budget = createListBudget();

  report({ stage: "following", loaded: 0, total: me.followingCount });
  const following = await fetchList(
    me.id,
    "following",
    (p) => report({ stage: "following", loaded: p.loaded, total: me.followingCount }),
    me.followingCount,
    budget
  );

  report({ stage: "followers", loaded: 0, total: me.followersCount });
  const followers = await fetchList(
    me.id,
    "followers",
    (p) => report({ stage: "followers", loaded: p.loaded, total: me.followersCount }),
    me.followersCount,
    budget
  );

  // Opt-in, for bot heuristics only (charts use list buckets, no counts needed)
  if (enrich) {
    await enrichUsersWithCounts(followers, (p) =>
      report({
        stage: "enrich",
        target: "followers",
        enriched: p.enriched,
        total: p.total,
        ok: p.ok,
      })
    );
  }

  return fcBuildResult("instagram", me, following, followers);
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "PING") {
    sendResponse({ ok: true, platform: "instagram" });
    return false;
  }

  if (msg?.type === "GET_ME") {
    (async () => {
      try {
        const me = await getMePassive();
        sendResponse({ ok: true, me });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (msg?.type === "FRIENDSHIP") {
    // action: "follow" | "unfollow" | "remove_follower"
    (async () => {
      try {
        const userId = String(msg.userId || "");
        if (!userId) throw new Error("No user id.");
        let apiAction = "destroy";
        if (msg.action === "follow") apiAction = "create";
        else if (msg.action === "unfollow") apiAction = "destroy";
        else if (msg.action === "remove_follower") apiAction = "remove_follower";
        else throw new Error(`Unknown friendship action: ${msg.action}`);
        const result = await friendshipAction(userId, apiAction);
        sendResponse({ ok: true, ...result });
      } catch (err) {
        sendResponse({ ok: false, ...fcFailure(err) });
      }
    })();
    return true; // async sendResponse
  }

  if (
    msg?.type === "FETCH_OWN_POSTS" ||
    msg?.type === "FETCH_LIKED" ||
    msg?.type === "ANALYZE_OWN_POSTS"
  ) {
    (async () => {
      // Shares the single job slot with ANALYZE so both never hit Instagram in parallel.
      const claim = await fcJobs.start("instagram", "posts");
      if (!claim.ok) {
        sendResponse(claim.busy ? { ...claim, error: "Analysis already running." } : claim);
        return;
      }
      const job = claim.job;
      let outcome = { ok: false, error: "aborted" };
      try {
        const onProgress = (p) => {
          fcJobs.progress(job, "posts");
          chrome.runtime
            .sendMessage({
              type: "PROGRESS",
              stage: "posts",
              ...p,
            })
            .catch(() => {});
        };

        // Full analysis: posts ranked + fan ranking by likes on your posts
        const result = await analyzeOwnPostsWithFans(onProgress, {
          maxPostPages: msg.maxPages ?? 6,
          maxPostsForLikers: msg.maxPostsForLikers ?? 12,
        });

        fcJobs.check(job); // cancelled during the last step
        outcome = { ok: true };
        sendResponse({
          ok: true,
          posts: result.posts,
          liked: result.posts,
          topFans: result.topFans,
          postsScannedForLikers: result.postsScannedForLikers,
          me: result.me,
          finishedAt: Date.now(),
        });
      } catch (err) {
        outcome = { ok: false, ...fcJobs.failure(job, err) };
        sendResponse(outcome);
      } finally {
        await fcJobs.finish(job, outcome);
      }
    })();
    return true;
  }

  if (msg?.type === "FETCH_AVATAR") {
    (async () => {
      try {
        const dataUrl = await fetchImageAsDataUrl(msg.url);
        sendResponse({ ok: Boolean(dataUrl), dataUrl });
      } catch (err) {
        sendResponse({ ok: false, error: err?.message || String(err) });
      }
    })();
    return true;
  }

  if (msg?.type === "CANCEL_ANALYSIS") {
    sendResponse({ ok: fcJobs.cancel(msg.jobId) });
    return false;
  }

  if (msg?.type === "ANALYZE") {
    fcJobs
      .runAnalysis("instagram", (report) => runInstagramAnalysis(report, { enrich: msg.enrich === true }))
      .then((res) => sendResponse(res.ok || !res.busy ? res : { ...res, error: "Analysis already running." }));
    return true; // async sendResponse
  }

  return false;
});
