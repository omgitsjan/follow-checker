// Account safety: stop signals, persistent pause, action limits, pacing, passive GET_ME, cancel.
import test from "node:test";
import assert from "node:assert/strict";
import {
  loadExtension,
  loadBridge,
  createWindow,
  createStorage,
  createBus,
  FakeClock,
  jsonResponse,
  advanceUntil,
  later,
  flush,
} from "./helpers/harness.mjs";
import { igRouter, igUser } from "./helpers/ig-fixtures.mjs";

const SAFETY = "fcSafety:instagram";
const MIN = 60_000;
const HOUR = 60 * MIN;
const LISTS = { following: [igUser(1), igUser(2)], followers: [igUser(2), igUser(3)] };
const IG_SENDER = { id: "test-extension", tab: { id: 1, url: "https://www.instagram.com/" }, url: "https://www.instagram.com/" };
const WAIT_BODY = { message: "Please wait a few minutes before you try again.", status: "fail" };

function world({ storageInitial = {} } = {}) {
  const clock = new FakeClock();
  const storage = createStorage({ initial: storageInitial });
  const bus = createBus({ storage, clock });
  const tab = (tabId = 1, opts = {}) => {
    const env = loadExtension(opts.files || ["fc-shared.js", "content.js"], {
      clock,
      storage,
      bus,
      tabId,
      url: opts.url,
      document: opts.document,
      window: opts.window || createWindow(),
      cookie: opts.cookie ?? "csrftoken=tok; ds_user_id=12345",
      cookieReply: opts.cookieReply,
      fetch: opts.fetch || igRouter({ lists: opts.lists || LISTS, overrides: opts.overrides }),
    });
    env.times = [];
    const realFetch = env.ctx.fetch;
    env.ctx.fetch = (url, init) => {
      env.times.push({ url: String(url), at: clock.now });
      return realFetch(url, init);
    };
    return env;
  };
  return { clock, storage, bus, tab };
}

const resultsOf = (env) => env.chrome.runtime.sent.filter((m) => m.type === "RESULT");
const listTimes = (env) => env.times.filter((t) => /friendships\/\d+\/(following|followers)\//.test(t.url)).map((t) => t.at);

async function settle(clock, promise, { step = 1000, max = 500 } = {}) {
  let outcome = null;
  promise.then((value) => (outcome = { value }), (error) => (outcome = { error }));
  await advanceUntil(clock, () => outcome !== null, { step, max });
  assert.ok(outcome, "settled");
  return outcome;
}

async function analyze(w, env, extra = {}) {
  const before = resultsOf(env).length;
  const res = await env.chrome.dispatch({ type: "ANALYZE", ...extra });
  assert.equal(res.started, true, JSON.stringify(res));
  await advanceUntil(w.clock, () => resultsOf(env).length > before, { step: 1000, max: 5000 });
  const result = resultsOf(env)[before];
  assert.ok(result, "job ended");
  return result;
}

const act = (w, env, action = "unfollow", userId = "77") =>
  settle(w.clock, env.chrome.dispatch({ type: "FRIENDSHIP", action, userId }), { step: 100 }).then((o) => o.value);

/* ---------- 1. typed errors / stop signals ---------- */

test("parseIgBody classifies refusals", () => {
  const env = world().tab();
  const codeOf = (status, body) => {
    env.ctx.__s = status;
    env.ctx.__t = typeof body === "string" ? body : JSON.stringify(body);
    return env.run(`(() => { try { parseIgBody(__s, __t); return "ok"; } catch (e) { return e.code || "none"; } })()`);
  };
  assert.equal(codeOf(429, ""), "rate_limited");
  assert.equal(codeOf(429, "<!DOCTYPE html>"), "rate_limited");
  assert.equal(codeOf(401, { ...WAIT_BODY, require_login: true }), "rate_limited");
  assert.equal(codeOf(400, WAIT_BODY), "rate_limited");
  assert.equal(codeOf(200, { status: "fail", message: "Bitte warte einige Minuten, bevor du es noch einmal versuchst." }), "rate_limited");
  assert.equal(codeOf(403, {}), "blocked");
  assert.equal(codeOf(403, "<html>"), "blocked");
  assert.equal(codeOf(400, { message: "checkpoint_required" }), "blocked");
  assert.equal(codeOf(400, { message: "challenge_required", challenge: {} }), "blocked");
  assert.equal(codeOf(400, { message: "", error_type: "checkpoint_challenge_required" }), "blocked");
  assert.equal(codeOf(400, { message: "feedback_required", spam: true }), "blocked");
  assert.equal(codeOf(200, { status: "fail", message: "feedback_required" }), "blocked");
  assert.equal(codeOf(200, { status: "ok", checkpoint_required: true }), "blocked");
  assert.equal(codeOf(401, {}), "login");
  assert.equal(codeOf(200, { status: "fail", require_login: true }), "login");
  assert.equal(codeOf(200, "<!DOCTYPE html><html>"), "login");
  // not stop signals
  assert.equal(codeOf(404, "<!DOCTYPE html><html>"), "none");
  assert.equal(codeOf(400, { message: "useragent mismatch" }), "none");
  assert.equal(codeOf(500, { message: "boom" }), "none");
  assert.equal(codeOf(200, { status: "ok", users: [{ username: "challenge_required" }] }), "ok");
});

test("429 during account detection: exactly one request, pause stored, details reach popup and storage", async () => {
  const w = world();
  const env = w.tab(1, { fetch: async () => jsonResponse(WAIT_BODY, 429) });
  const result = await analyze(w, env);
  assert.equal(env.fetchCalls.length, 1);
  assert.equal(result.ok, false);
  assert.equal(result.code, "rate_limited");
  const stored = w.storage.data[SAFETY];
  assert.equal(stored.reason, "rate_limited");
  assert.equal(result.until, stored.blockedUntil);
  assert.ok(stored.blockedUntil > w.clock.now + 23 * HOUR);
  const job = w.storage.data["fcJob:instagram"];
  assert.equal(job.errorCode, "rate_limited");
  assert.equal(job.until, stored.blockedUntil);
  assert.equal(w.storage.data["fcError:instagram"].code, "rate_limited");
  assert.equal(w.storage.data["fcError:instagram"].until, stored.blockedUntil);
});

test("checkpoint as HTTP 400 on the first list page is not retried with another variant", async () => {
  const w = world();
  const env = w.tab(1, {
    overrides: (url) => (url.includes("/following/") ? jsonResponse({ message: "checkpoint_required" }, 400) : undefined),
  });
  const result = await analyze(w, env);
  assert.equal(result.code, "blocked");
  assert.equal(env.fetchCalls.filter((c) => c.url.includes("/friendships/")).length, 1);
  assert.equal(w.storage.data[SAFETY].reason, "blocked");
});

test("a plain HTTP 400 on the first list page still tries the other variant, paced", async () => {
  const w = world();
  const env = w.tab(1, {
    overrides: (url) =>
      url.includes("/following/") && !url.includes("search_surface") ? jsonResponse({ message: "bad request" }, 400) : undefined,
  });
  const result = await analyze(w, env);
  assert.equal(result.ok, true);
  const times = listTimes(env);
  assert.equal(times.length, 3);
  assert.ok(times[1] - times[0] >= 2500);
});

test("posts: a stop signal ends all strategies and the likers loop", async () => {
  const w = world();
  const feed = w.tab(1, { overrides: (url) => (url.includes("/feed/user/") ? jsonResponse({ require_login: true, status: "fail" }) : undefined) });
  const res = (await settle(w.clock, feed.chrome.dispatch({ type: "FETCH_OWN_POSTS" }))).value;
  assert.equal(res.ok, false);
  assert.equal(res.code, "login");
  assert.equal(feed.fetchCalls.filter((c) => /feed\/user|query_hash=69cba|web_profile_info/.test(c.url)).length, 1);
  assert.equal(w.storage.data[SAFETY], undefined, "a missing login does not start the 24 h pause");

  const likers = w.tab(2, {
    overrides: (url) => {
      if (url.includes("/feed/user/")) return jsonResponse({ items: [{ pk: "1_9", id: "1_9", code: "a" }, { pk: "2_9", id: "2_9", code: "b" }] });
      if (url.includes("/likers/")) return jsonResponse({ message: "feedback_required" }, 400);
      return undefined;
    },
  });
  const res2 = (await settle(w.clock, likers.chrome.dispatch({ type: "FETCH_OWN_POSTS" }))).value;
  assert.equal(res2.code, "blocked");
  assert.equal(likers.fetchCalls.filter((c) => c.url.includes("/likers/")).length, 1);
});

/* ---------- 2. persistent pause ---------- */

test("blocked state survives a worker restart and stops every tab until it ends", async () => {
  const w = world();
  const a = w.tab(1, { overrides: (url) => (url.includes("/following/") ? jsonResponse({}, 403) : undefined) });
  assert.equal((await analyze(w, a)).code, "blocked");
  const until = w.storage.data[SAFETY].blockedUntil;
  w.bus.restart();

  const b = w.tab(2);
  for (const type of ["ANALYZE", "FETCH_OWN_POSTS"]) {
    const res = await b.chrome.dispatch({ type });
    assert.equal(res.ok, false);
    assert.equal(res.code, "cooldown");
    assert.equal(res.reason, "blocked");
    assert.equal(res.until, until);
  }
  const action = await act(w, b);
  assert.equal(action.code, "cooldown");
  assert.equal(action.until, until);
  const direct = await settle(w.clock, b.run(`igFetch("https://www.instagram.com/api/v1/x/")`));
  assert.equal(direct.error.code, "cooldown");
  assert.equal(b.fetchCalls.length, 0);

  await w.clock.advance(until - w.clock.now + 1);
  assert.equal((await analyze(w, b)).ok, true);
});

test("the pause is stored before the caller gets the error", async () => {
  const w = world();
  const env = w.tab(1, { fetch: async () => jsonResponse({}, 429) });
  let seen;
  await settle(w.clock, env.run(`igFetch("https://www.instagram.com/api/v1/x/")`).catch((e) => {
    seen = w.storage.data[SAFETY]?.blockedUntil;
    assert.equal(e.until, seen);
  }));
  assert.ok(seen > w.clock.now);
});

test("if the pause cannot be stored, this tab still stops", async () => {
  const w = world();
  const env = w.tab(1, { fetch: async () => jsonResponse({}, 429) });
  w.storage.failures.set = "QUOTA_BYTES quota exceeded";
  await settle(w.clock, env.run(`igFetch("https://www.instagram.com/api/v1/x/")`));
  w.storage.failures.set = null;
  const again = await settle(w.clock, env.run(`igFetch("https://www.instagram.com/api/v1/x/")`));
  assert.equal(again.error.code, "cooldown");
  assert.equal(env.fetchCalls.length, 1);
});

test("fail closed: unreadable or malformed safety state allows no analysis and no action", async () => {
  for (const breakIt of [(w) => (w.storage.failures.get = "io"), (w) => (w.storage.data[SAFETY] = { blockedUntil: "soon" })]) {
    const w = world();
    const env = w.tab();
    breakIt(w);
    assert.equal((await env.chrome.dispatch({ type: "ANALYZE" })).ok, false);
    assert.equal((await act(w, env)).ok, false);
    assert.ok((await settle(w.clock, env.run(`igFetch("https://www.instagram.com/api/v1/x/")`))).error);
    assert.equal(env.fetchCalls.length, 0);
  }
});

test("FC_SAFETY is only accepted from Instagram tabs", async () => {
  const w = world();
  const others = [
    { id: "test-extension", tab: { id: 5, url: "https://github.com/" }, url: "https://github.com/" },
    { id: "test-extension", url: "chrome-extension://test-extension/popup.html" },
    { ...IG_SENDER, id: "other-extension" },
  ];
  for (const sender of others) {
    assert.equal((await w.bus.send({ type: "FC_SAFETY", op: "block", reason: "blocked" }, sender)).ok, false);
  }
  assert.equal((await w.bus.send({ type: "FC_SAFETY", op: "block", reason: "login" }, IG_SENDER)).ok, false);
  assert.equal(w.storage.data[SAFETY], undefined);
});

/* ---------- 3. write actions ---------- */

const okAction = async () => jsonResponse({ status: "ok", friendship_status: { following: false } });

test("actions: 30 s apart, also after a failed attempt", async () => {
  const w = world();
  let first = true;
  const env = w.tab(1, {
    fetch: async () => {
      if (!first) return okAction();
      first = false;
      return jsonResponse({ message: "boom" }, 500);
    },
  });
  const t0 = w.clock.now;
  assert.equal((await act(w, env)).ok, false);
  const refused = await act(w, env);
  assert.equal(refused.code, "action_wait");
  assert.equal(refused.until, t0 + 30_000);
  assert.equal(env.fetchCalls.length, 1);
  await w.clock.advance(30_000);
  assert.equal((await act(w, env)).ok, true);
  assert.equal(env.fetchCalls.length, 2);
});

test("concurrent reserve_action from two tabs: exactly one gets the slot", async () => {
  const w = world();
  const a = w.tab(1, { fetch: okAction });
  const b = w.tab(2, { fetch: okAction });
  const results = await Promise.all([act(w, a), act(w, b)]);
  assert.deepEqual(results.map((r) => r.ok).sort(), [false, true]);
  assert.equal(a.fetchCalls.length + b.fetchCalls.length, 1);

  // the last free slot of the hour, requested ten times at once
  w.storage.data[SAFETY] = { blockedUntil: 0, actions: Array.from({ length: 9 }, (_, i) => w.clock.now - (i + 1) * MIN) };
  const many = await Promise.all(Array.from({ length: 10 }, () => w.bus.send({ type: "FC_SAFETY", op: "reserve_action" }, IG_SENDER)));
  assert.equal(many.filter((r) => r.ok).length, 1);
  assert.equal(w.storage.data[SAFETY].actions.length, 10);
});

test("actions: 10 per rolling hour and 40 per rolling 24 h, with the time the next one is free", async () => {
  const w = world();
  const reserve = () => w.bus.send({ type: "FC_SAFETY", op: "reserve_action" }, IG_SENDER);
  const t0 = w.clock.now;
  let granted = 0;
  for (let i = 0; i < 10; i++) {
    granted += (await reserve()).ok ? 1 : 0;
    await w.clock.advance(MIN);
  }
  assert.equal(granted, 10);
  const hour = await reserve();
  assert.equal(hour.code, "action_limit");
  assert.equal(hour.until, t0 + HOUR);
  await w.clock.advance(hour.until - w.clock.now);
  assert.equal((await reserve()).ok, true);

  const now = w.clock.now;
  const actions = Array.from({ length: 40 }, (_, i) => now - 23 * HOUR + i * 30 * MIN);
  w.storage.data[SAFETY] = { blockedUntil: 0, actions };
  const day = await reserve();
  assert.equal(day.code, "action_limit");
  assert.equal(day.until, actions[0] + 24 * HOUR);
});

test("actions are refused while an analysis runs, in the same and in another tab", async () => {
  const w = world();
  const a = w.tab(1, { overrides: (url) => (url.includes("/followers/") ? new Promise(() => {}) : undefined) });
  const b = w.tab(2);
  await a.chrome.dispatch({ type: "ANALYZE" });
  const before = a.fetchCalls.length;
  assert.equal((await act(w, b)).code, "busy");
  assert.equal(b.fetchCalls.length, 0);
  assert.equal((await act(w, a)).code, "busy");
  assert.ok(!a.fetchCalls.slice(before).some((c) => c.method === "POST"));
  assert.equal(w.storage.data[SAFETY].actions.length, 0);
});

test("remove_follower: second URL only after HTTP 404/405", async () => {
  const posts = async (status, body) => {
    const w = world();
    const env = w.tab(1, { fetch: async (url) => (url.includes("/web/friendships/") ? jsonResponse(body, status) : okAction()) });
    const res = await act(w, env, "remove_follower");
    return { n: env.fetchCalls.length, res, w };
  };
  for (const status of [404, 405]) {
    const r = await posts(status, "<!DOCTYPE html><html></html>");
    assert.equal(r.n, 2);
    assert.equal(r.res.ok, true);
    assert.equal(r.w.storage.data[SAFETY].actions.length, 1);
  }
  assert.equal((await posts(500, { message: "x" })).n, 1);
  assert.equal((await posts(400, { message: "x" })).n, 1);
  const blocked = await posts(400, { message: "feedback_required" });
  assert.equal(blocked.n, 1);
  assert.equal(blocked.res.code, "blocked");
  assert.ok(blocked.res.until > 0);
});

/* ---------- 4. analysis pacing and size ---------- */

test("60 minutes after a successful analysis, 10 minutes after the start of a failed one", async () => {
  const w = world();
  let fail = true;
  const env = w.tab(1, { overrides: (url) => (fail && url.includes("/following/") ? jsonResponse({}, 500) : undefined) });
  const t0 = w.clock.now;
  assert.equal((await analyze(w, env)).ok, false);
  fail = false;
  const failedRequests = env.fetchCalls.length;
  const early = await env.chrome.dispatch({ type: "ANALYZE" });
  assert.equal(early.code, "cooldown");
  assert.equal(early.reason, "recent");
  assert.equal(early.until, t0 + 10 * MIN);
  assert.equal(env.fetchCalls.length, failedRequests);
  await w.clock.advance(early.until - w.clock.now);
  assert.equal((await analyze(w, env)).ok, true);
  const doneAt = w.storage.data[SAFETY].lastAnalysisAt;
  const requests = env.fetchCalls.length;
  const again = await env.chrome.dispatch({ type: "ANALYZE" });
  assert.equal(again.ok, false);
  assert.equal(again.code, "cooldown");
  assert.equal(again.reason, "recent");
  assert.equal(again.until, doneAt + HOUR);
  assert.equal(env.fetchCalls.length, requests);
  await w.clock.advance(again.until - w.clock.now);
  assert.equal((await analyze(w, env)).ok, true);
});

test("cancel then restart: refused for 10 minutes from the start, also in another tab after a worker restart", async () => {
  const w = world();
  const env = w.tab(1, { overrides: pagedLists(30) });
  const t0 = w.clock.now;
  const { jobId } = await env.chrome.dispatch({ type: "ANALYZE" });
  assert.equal(w.storage.data[SAFETY].lastStartedAt, t0);
  await w.clock.advance(MIN);
  await env.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId });
  await flush();
  assert.equal(w.storage.data["fcJob:instagram"].errorCode, "cancelled");
  w.bus.restart();
  const other = w.tab(2);
  for (const tab of [env, other]) {
    const res = await tab.chrome.dispatch({ type: "ANALYZE" });
    assert.equal(res.code, "cooldown");
    assert.equal(res.reason, "recent");
    assert.equal(res.until, t0 + 10 * MIN);
  }
  assert.equal(other.fetchCalls.length, 0);
  assert.equal(w.storage.data[SAFETY].lastStartedAt, t0, "a refused start does not extend the gap");
  await w.clock.advance(t0 + 10 * MIN - w.clock.now);
  assert.equal((await analyze(w, other)).ok, true);
});

test("old safety state without lastStartedAt is accepted; a malformed one refuses", async () => {
  const old = world({ storageInitial: { [SAFETY]: { blockedUntil: 0, reason: null, actions: [], lastAnalysisAt: 0 } } });
  assert.equal((await old.tab().chrome.dispatch({ type: "ANALYZE" })).started, true);
  const bad = world({ storageInitial: { [SAFETY]: { lastStartedAt: "now" } } });
  assert.equal((await bad.tab().chrome.dispatch({ type: "ANALYZE" })).ok, false);
});

/** `pages` following pages, then one followers page. */
function pagedLists(pages, perPage = 1) {
  let n = 0;
  return (url) => {
    if (!url.includes("/following/")) return undefined;
    n += 1;
    const users = Array.from({ length: perPage }, (_, i) => igUser(n * perPage + i));
    return jsonResponse({ users, next_max_id: n < pages ? `c${n}` : null });
  };
}

test("list pages are 2.5 s apart, plus 15 s after every 10 pages across both lists", async () => {
  const w = world();
  const env = w.tab(1, { overrides: pagedLists(10) });
  assert.equal((await analyze(w, env)).ok, true);
  const t = listTimes(env);
  assert.equal(t.length, 11);
  const gaps = t.slice(1).map((at, i) => at - t[i]);
  assert.deepEqual(gaps.slice(0, 9), Array(9).fill(2500));
  // plus up to 1.5 s for the re-probe of the (here missing) page bridge
  assert.ok(gaps[9] >= 17_500 && gaps[9] <= 19_000, `long pause, got ${gaps[9]}`);
});

const profile = (followers, following) => (url) =>
  url.endsWith("/graphql/query")
    ? jsonResponse({ data: { user: { pk: "12345", username: "tester", follower_count: followers, following_count: following } } })
    : undefined;

test("more than 20000 accounts by profile counts: refused before any list request", async () => {
  const w = world();
  const env = w.tab(1, { overrides: profile(15_000, 5_001) });
  const result = await analyze(w, env);
  assert.equal(result.code, "too_large");
  assert.equal(listTimes(env).length, 0);
  assert.equal(w.storage.data["fcError:instagram"].code, "too_large");
});

test("unknown counts: loading stops at the same total across both lists, nothing is saved", async () => {
  const w = world();
  const page = pagedLists(3, 5000);
  let f = 0;
  const env = w.tab(1, {
    overrides: (url) => {
      if (/graphql|web_profile_info|web_form_data|\/info\//.test(url)) return jsonResponse({ message: "x" }, 500);
      if (url.includes("/followers/")) {
        f += 1;
        return jsonResponse({ users: Array.from({ length: 3000 }, (_, i) => igUser(100_000 + f * 3000 + i)), next_max_id: `f${f}` });
      }
      return page(url);
    },
  });
  const result = await analyze(w, env);
  assert.equal(result.ok, false);
  assert.equal(result.code, "too_large");
  assert.equal(f, 2);
  assert.equal(w.storage.data["fcResult:instagram"], undefined);
  assert.equal(w.storage.data[SAFETY].lastAnalysisAt, 0);
});

test("account detection: one request when the profile query answers, at most three when nothing does", async () => {
  const w = world();
  const good = w.tab(1);
  await settle(w.clock, good.run("getCurrentUser()"));
  assert.equal(good.fetchCalls.length, 1);
  const bad = w.tab(2, { fetch: async () => jsonResponse({ message: "x" }, 500) });
  const out = await settle(w.clock, bad.run("getCurrentUser()"));
  assert.equal(out.value.id, "12345");
  assert.equal(bad.fetchCalls.length, 3);
});

/* ---------- 5. enrichment ---------- */

const manyFollowers = { following: [igUser(1)], followers: Array.from({ length: 30 }, (_, i) => igUser(i + 1)) };
const lookupsOf = (env) => env.times.filter((t) => /web_profile_info\/\?username=user|\/info\//.test(t.url));

test("no profile lookups by default; with enrich at most 20, 3 s apart, one endpoint", async () => {
  const w = world();
  const off = w.tab(1, { lists: manyFollowers });
  assert.equal((await analyze(w, off)).ok, true);
  assert.equal(lookupsOf(off).length, 0);
  await w.clock.advance(HOUR);

  const on = w.tab(2, {
    lists: manyFollowers,
    overrides: (url) => (url.includes("username=user") ? jsonResponse({ message: "x" }, 500) : undefined),
  });
  assert.equal((await analyze(w, on, { enrich: true })).ok, true);
  const calls = lookupsOf(on);
  assert.equal(calls.length, 20);
  assert.ok(calls.every((c) => c.url.includes("web_profile_info")));
  assert.ok(calls.slice(1).every((c, i) => c.at - calls[i].at >= 3000));
  await w.clock.advance(HOUR);

  const truthy = w.tab(3, { lists: manyFollowers });
  await analyze(w, truthy, { enrich: "yes" });
  assert.equal(lookupsOf(truthy).length, 0);
});

test("enrichment ends at the first stop signal, keeps the lists and stores the pause", async () => {
  const w = world();
  const env = w.tab(1, {
    lists: manyFollowers,
    overrides: (url) => (url.includes("username=user") ? jsonResponse({ message: "challenge_required" }, 400) : undefined),
  });
  const result = await analyze(w, env, { enrich: true });
  assert.equal(result.ok, true);
  assert.equal(result.followers.length, 30);
  assert.equal(lookupsOf(env).length, 1);
  const safety = w.storage.data[SAFETY];
  assert.equal(safety.reason, "blocked");
  assert.ok(safety.blockedUntil > w.clock.now);
  assert.ok(safety.lastAnalysisAt > 0);
});

/* ---------- 6. passive GET_ME ---------- */

function pageDoc(json, cookie = "csrftoken=tok; ds_user_id=12345") {
  return {
    cookie,
    querySelectorAll: (sel) => (sel.startsWith("script") ? [{ textContent: json }] : []),
    querySelector: () => null,
  };
}
const viewerJson = (id, username) => `{"config":{"viewer":{"id":"${id}","username":"${username}","full_name":"Name","padding":"xxxxx"}}}`;

test("GET_ME makes no request; the cookie id decides, a username is used only if its id matches", async () => {
  const w = world({ storageInitial: { [SAFETY]: { blockedUntil: 9e15, actions: [] } } });
  const getMe = async (opts) => {
    const env = w.tab(1, opts);
    const res = (await settle(w.clock, env.chrome.dispatch({ type: "GET_ME" }))).value;
    assert.equal(env.fetchCalls.length, 0);
    return res;
  };
  assert.deepEqual({ ...(await getMe({})).me }, {
    id: "12345", username: "", fullName: "", profilePic: "", followersCount: null, followingCount: null,
  });
  const match = await getMe({ document: pageDoc(viewerJson("12345", "tester")) });
  assert.equal(match.me.username, "tester");
  assert.equal(match.me.fullName, "Name");
  const other = await getMe({ document: pageDoc(viewerJson("999", "somebody")) });
  assert.equal(other.me.id, "12345");
  assert.equal(other.me.username, "");
  const none = await getMe({ cookie: "", cookieReply: { ok: true, dsUserId: "", csrftoken: "" } });
  assert.equal(none.ok, false);
  const httpOnly = await getMe({ cookie: "", cookieReply: { ok: true, dsUserId: "777", csrftoken: "t" } });
  assert.equal(httpOnly.me.id, "777");
});

test("GET_ME reads the viewer through the page bridge without a request", async () => {
  const w = world();
  const win = createWindow();
  const viewer = { id: "12345", username: "bridged" };
  win.require = (name) => (name === "PolarisViewer" ? { data: viewer } : null);
  const bridge = loadBridge(win, { clock: w.clock, fetch: async () => jsonResponse({}) });
  const env = w.tab(1, { window: win });
  const ask = async () => (await settle(w.clock, env.chrome.dispatch({ type: "GET_ME" }))).value.me;
  assert.equal((await ask()).username, "bridged");
  viewer.id = "999";
  const me = await ask();
  assert.equal(me.id, "12345");
  assert.equal(me.username, "");
  assert.equal(bridge.calls.length + env.fetchCalls.length, 0);
});

/* ---------- 7. cancel ---------- */

async function assertCancelled(w, env, platform, jobId) {
  await flush();
  const [result] = resultsOf(env);
  assert.ok(result, "ends without waiting for the pause");
  assert.equal(result.ok, false);
  assert.equal(result.code, "cancelled");
  assert.equal(result.jobId, jobId);
  const job = w.storage.data[`fcJob:${platform}`];
  assert.equal(job.status, "failed");
  assert.equal(job.errorCode, "cancelled");
  assert.equal(w.storage.data[`fcError:${platform}`], undefined);
  assert.equal(w.storage.data[`fcResult:${platform}`], undefined);
  const requests = env.fetchCalls.length;
  await w.clock.advance(5 * MIN);
  assert.equal(env.fetchCalls.length, requests, "no request after the cancel");
  assert.equal(resultsOf(env).length, 1);
}

test("cancel during the long pause ends the job at once; other ids and tabs answer ok:false", async () => {
  const w = world();
  const env = w.tab(1, { overrides: pagedLists(30) });
  const other = w.tab(2);
  const { jobId } = await env.chrome.dispatch({ type: "ANALYZE" });
  await advanceUntil(w.clock, () => listTimes(env).length === 10, { step: 500 });
  await w.clock.advance(3000); // inside the 17.5 s wait
  assert.equal(listTimes(env).length, 10);
  assert.deepEqual({ ...(await env.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId: "nope" })) }, { ok: false });
  assert.deepEqual({ ...(await other.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId })) }, { ok: false });
  assert.deepEqual({ ...(await env.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId })) }, { ok: true });
  await assertCancelled(w, env, "instagram", jobId);
  assert.equal((await env.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId })).ok, false, "already over");
  assert.equal(w.storage.data[SAFETY].lastAnalysisAt, 0, "a cancelled run does not start the 60 minute gap");
});

test("cancel while a request is open: its refusal is still recorded, the job ends as cancelled", async () => {
  const w = world();
  const env = w.tab(1, { overrides: (url) => (url.includes("/following/") ? later(w.clock, 5000, jsonResponse({}, 429)) : undefined) });
  const { jobId } = await env.chrome.dispatch({ type: "ANALYZE" });
  await advanceUntil(w.clock, () => listTimes(env).length === 1, { step: 500 });
  assert.equal((await env.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId })).ok, true);
  await w.clock.advance(6000);
  await assertCancelled(w, env, "instagram", jobId);
  assert.equal(w.storage.data[SAFETY].reason, "rate_limited");
});

test("cancel works on GitHub too (shared listener)", async () => {
  const w = world();
  let id = 0;
  const env = w.tab(3, {
    files: ["fc-shared.js", "github.js"],
    url: "https://github.com/octo",
    document: { cookie: "", querySelectorAll: () => [], querySelector: () => ({ content: "octo" }) },
    fetch: async (url) =>
      url.endsWith("/users/octo")
        ? jsonResponse({ id: 1, login: "octo", followers: 900, following: 900 })
        : jsonResponse(Array.from({ length: 100 }, () => ({ id: ++id, login: `u${id}` }))),
  });
  const { jobId } = await env.chrome.dispatch({ type: "ANALYZE" });
  await w.clock.advance(1000); // between two pages (400 ms apart)
  assert.equal((await env.chrome.dispatch({ type: "CANCEL_ANALYSIS", jobId })).ok, true);
  await assertCancelled(w, env, "github", jobId);
});
