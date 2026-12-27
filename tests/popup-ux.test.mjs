// Popup behaviour: account binding, confirm, remembered view, manual marks + undo,
// rendering in chunks, progress, cancel, failure codes, language switch.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { loadPopup } from "./helpers/popup-harness.mjs";
import { ROOT, FakeClock, createStorage, flush } from "./helpers/harness.mjs";

const T0 = 1_800_000_000_000;
const A = { id: "1", username: "alice" }; // mutual
const B = { id: "2", username: "bob" }; // you follow, not back
const C = { id: "3", username: "carol" }; // follows you, you don't
const IG_TAB = { id: 7, url: "https://www.instagram.com/" };
const GH_TAB = { id: 8, url: "https://github.com/" };

function result(extra = {}) {
  return {
    type: "RESULT",
    ok: true,
    platform: "instagram",
    jobId: "j-old",
    me: { id: "12345", username: "tester" },
    counts: { following: 2, followers: 2, mutual: 1, notFollowingBack: 1, notFollowedByMe: 1 },
    following: [A, B],
    followers: [A, C],
    mutual: [A],
    notFollowingBack: [B],
    notFollowedByMe: [C],
    finishedAt: T0 - 600_000,
    ...extra,
  };
}

const open = (opts = {}) =>
  loadPopup({ clock: new FakeClock(T0), storageInitial: { "fcResult:instagram": result(), ...opts.stored }, ...opts });

const types = (p) => p.tabMessages.map((m) => m.msg.type);
const sentActions = (p) => p.tabMessages.filter((m) => m.msg.type === "FRIENDSHIP");
const button = (p, panel, cls) => p.$(panel).querySelector(`.${cls}`);
const status = (p) => p.$("status").textContent;

const site = (me = { id: "12345", username: "" }, friendship = { ok: true }) => (msg) =>
  msg.type === "GET_ME" ? { ok: true, me } : msg.type === "FRIENDSHIP" ? friendship : { ok: false, error: "?" };

/* ---------- 1: lists stay bound to their platform + account ---------- */

test("opening the popup only sends PING and GET_ME", async () => {
  const p = await open({ onTabMessage: site() });
  assert.deepEqual([...new Set(types(p))].sort(), ["GET_ME", "PING"]);
});

test("a GitHub result with an open Instagram tab links to GitHub and sends nothing to Instagram", async () => {
  const p = await open({
    stored: { "fcResult:github": result({ platform: "github", finishedAt: T0 - 1000 }), unfollowMode: "direct" },
    tabs: [IG_TAB],
    onTabMessage: site(),
  });
  assert.equal(p.run("state.resultPlatform"), "github");
  assert.equal(p.run("state.platformId"), "instagram", "the open tab is Instagram");
  const btn = button(p, "panel-notBack", "unfollow");
  assert.equal(btn.textContent, "Unfollow ↗");
  btn.click();
  await flush(40);
  await p.clock.advance(500);
  assert.equal(p.created[0].url, "https://github.com/bob");
  assert.equal(sentActions(p).length, 0);
  assert.match(p.$("accountHint").textContent, /Instagram/);
});

test("Instagram lists with an active GitHub tab: the action goes to the Instagram tab", async () => {
  const p = await open({ stored: { unfollowMode: "direct" }, tabs: [GH_TAB, IG_TAB], onTabMessage: site() });
  const btn = button(p, "panel-notBack", "unfollow");
  btn.click();
  await p.clock.advance(500);
  btn.click();
  await flush(60);
  assert.deepEqual(sentActions(p), [{ tabId: 7, msg: { type: "FRIENDSHIP", action: "unfollow", userId: "2" } }]);
});

test("no tab of the lists' platform: clear error naming the platform, nothing sent", async () => {
  const p = await open({ stored: { unfollowMode: "direct" }, tabs: [GH_TAB], onTabMessage: site() });
  const btn = button(p, "panel-notBack", "unfollow");
  btn.click();
  await p.clock.advance(500);
  btn.click();
  await flush(60);
  assert.equal(sentActions(p).length, 0);
  assert.match(status(p), /No Instagram tab is open/);
  assert.equal(btn.disabled, false);
  assert.equal(p.run("state.following.length"), 2);
});

test("same platform but another account: nothing sent, error names the account, stored result untouched", async () => {
  const p = await open({ stored: { unfollowMode: "direct" }, onTabMessage: site({ id: "999", username: "other" }) });
  assert.equal(p.run("state.me.username"), "tester");
  assert.equal(p.$("accountLine").textContent, "@tester");
  assert.match(p.$("accountHint").textContent, /other account \(@other\)/);
  const btn = button(p, "panel-notBack", "unfollow");
  btn.click();
  await p.clock.advance(500);
  btn.click();
  await flush(60);
  assert.equal(sentActions(p).length, 0);
  assert.match(status(p), /@tester/);
  await p.run("persistState()");
  assert.equal(p.storage.data["fcResult:instagram"].me.id, "12345");
});

test("an unknown account (GET_ME fails) sends nothing, not even a follow", async () => {
  const p = await open({ stored: { unfollowMode: "direct" }, onTabMessage: () => ({ ok: false }) });
  p.run('switchTab("notMe")');
  button(p, "panel-notMe", "follow").click();
  await flush(60);
  assert.equal(sentActions(p).length, 0);
  assert.match(status(p), /nothing was sent/);
});

test("an empty username from GET_ME keeps the known one", async () => {
  const p = await open({ onTabMessage: site({ id: "12345", username: "" }) });
  assert.equal(p.run("state.me.username"), "tester");
  assert.equal(p.$("accountHint").textContent, "");
});

/* ---------- 2: two-step confirm ---------- */

test("Direct mode: a double click only arms, a later press sends, the row stays in place", async () => {
  const p = await open({ stored: { unfollowMode: "direct" }, onTabMessage: site() });
  const btn = button(p, "panel-notBack", "unfollow");
  btn.click();
  await p.clock.advance(150);
  btn.click(); // double click
  await p.clock.advance(300);
  btn.dispatch("click", { detail: 2 }); // slow double click
  await flush(40);
  assert.equal(sentActions(p).length, 0);
  assert.equal(btn.textContent, "Sure?");
  btn.click();
  await flush(60);
  assert.equal(sentActions(p).length, 1);
  assert.equal(p.run("state.following.length"), 1);
  assert.equal(p.$("panel-notBack").querySelectorAll(".user-card").length, 1, "row not removed under the pointer");
  assert.equal(btn.textContent, "Done ✓");
  btn.click();
  await flush(40);
  assert.equal(sentActions(p).length, 1, "a finished button does nothing");
  p.run('switchTab("mutual"); switchTab("notBack")');
  assert.equal(p.$("panel-notBack").querySelectorAll(".user-card").length, 0);
});

test("Direct mode: the confirmation disarms after 3 seconds; removing a follower needs it too", async () => {
  const bot = { id: "9", username: "bot12345678" };
  const p = await open({
    stored: { unfollowMode: "direct", "fcResult:instagram": result({ followers: [A, C, bot] }) },
    onTabMessage: site(),
  });
  p.run('switchSection("bots")');
  const btn = button(p, "panel-bots", "remove-follower");
  btn.click();
  assert.equal(btn.textContent, "Sure?");
  await p.clock.advance(3100);
  assert.equal(btn.textContent, "Remove");
  btn.click();
  await flush(40);
  assert.equal(sentActions(p).length, 0, "armed again, not fired");
  await p.clock.advance(500);
  btn.click();
  await flush(60);
  assert.equal(sentActions(p)[0].msg.action, "remove_follower");
});

/* ---------- 3: remembered view ---------- */

test("the view is stored before the profile opens and restored on the next open", async () => {
  const p = await open();
  p.run('switchTab("mutual")');
  p.$("searchInput").value = "ali";
  p.$("searchInput").dispatch("input");
  await p.clock.advance(150);
  p.$("panel-mutual").clientHeight = 300;
  p.$("panel-mutual").scrollTop = 42;
  let atCreate;
  const create = p.chrome.tabs.create;
  p.chrome.tabs.create = async (o) => {
    atCreate = structuredClone(p.session.data);
    return create(o);
  };
  button(p, "panel-mutual", "unfollow").click();
  await flush(60);
  const view = atCreate["fcView:instagram:12345"];
  assert.equal(view.tab, "mutual");
  assert.equal(view.query, "ali");
  assert.equal(view.scroll.list, 42);

  const again = await loadPopup({ clock: new FakeClock(T0), storage: p.storage, session: p.session });
  assert.equal(again.run("state.activeTab"), "mutual");
  assert.equal(again.$("searchInput").value, "ali");
  assert.equal(again.$("panel-mutual").scrollTop, 42);

  const other = createStorage({ initial: { "fcResult:instagram": result({ me: { id: "77", username: "x" } }) } });
  const foreign = await loadPopup({ clock: new FakeClock(T0), storage: other, session: p.session });
  assert.equal(foreign.run("state.activeTab"), "notBack", "a view belongs to its account");
  assert.equal(foreign.$("searchInput").value, "");
});

test("without a working session storage everything else still works", async () => {
  const session = createStorage();
  session.failures.set = "nope";
  session.failures.get = "nope";
  const p = await open({ session });
  assert.equal(p.run("state.activeTab"), "notBack");
  button(p, "panel-notBack", "unfollow").click();
  await flush(60);
  assert.equal(p.created.length, 1);
});

test("an unknown stored section falls back; a fresh analysis starts at 'not following back'", async () => {
  const session = createStorage({
    initial: { "fcView:instagram:12345": { section: "liked", tab: "followers", query: "", botQuery: "", scroll: {} } },
  });
  const p = await open({ session });
  assert.equal(p.run("state.activeSection"), "relationships");
  assert.equal(p.run("state.activeTab"), "followers");
  await p.deliver(result({ jobId: "j-new", finishedAt: T0 }));
  assert.equal(p.run("state.activeTab"), "notBack");
});

/* ---------- 5 + 16: manual follow, marks, undo ---------- */

test("Safe mode: follow opens the profile, is marked by hand and never sent", async () => {
  const p = await open({ onTabMessage: site() });
  p.run('switchTab("notMe")');
  const btn = button(p, "panel-notMe", "follow");
  assert.equal(btn.textContent, "Follow ↗");
  btn.click();
  await flush(60);
  assert.match(p.created[0].url, /instagram\.com\/carol/);
  assert.equal(p.storage.data.pendingManual["instagram:12345:3"].action, "follow");
  assert.equal(btn.textContent, "Mark followed");
  btn.click(); // second half of a double click
  await flush(40);
  assert.equal(p.run("state.following.length"), 2);
  await p.clock.advance(500);
  btn.click();
  await flush(60);
  assert.deepEqual(p.run("state.mutual.map((u) => u.id)"), ["1", "3"]);
  assert.equal(p.run("state.counts.notFollowedByMe"), 0);
  assert.equal(sentActions(p).length, 0);
});

test("a follow reminder is resolved once a newer analysis finds the account in following", async () => {
  const at = T0 - 1000;
  const p = await open({
    stored: {
      pendingManual: { "instagram:12345:3": { action: "follow", at }, "instagram:12345:4": { action: "follow", at } },
    },
  });
  await p.deliver(result({ jobId: "j2", finishedAt: T0, following: [A, B, C], notFollowedByMe: [], mutual: [A, C] }));
  assert.deepEqual(Object.keys(p.storage.data.pendingManual), ["instagram:12345:4"]);
});

test("undo restores lists, counts and the reminder, and is persisted", async () => {
  const pending = { "instagram:12345:2": { action: "unfollow", at: T0 - 1000 } };
  const p = await open({ stored: { pendingManual: pending } });
  const before = structuredClone(p.storage.data["fcResult:instagram"]);
  const btn = button(p, "panel-notBack", "unfollow");
  assert.equal(btn.textContent, "Mark unfollowed");
  btn.click();
  await flush(60);
  assert.equal(p.storage.data["fcResult:instagram"].following.length, 1);
  assert.deepEqual(p.storage.data.pendingManual, {});
  await p.clock.advance(6500);
  assert.equal(p.$("undoBtn").hidden, false, "available for at least 6 seconds");
  p.run('switchTab("mutual")');
  p.$("undoBtn").click();
  await flush(60);
  const after = p.storage.data["fcResult:instagram"];
  for (const key of ["following", "followers", "mutual", "notFollowingBack", "notFollowedByMe", "counts"]) {
    assert.deepEqual(after[key], before[key], key);
  }
  assert.deepEqual(p.storage.data.pendingManual, pending);
  assert.equal(p.$("undoBtn").hidden, true);
});

test("the undo offer ends by itself", async () => {
  const p = await open({ stored: { pendingManual: { "instagram:12345:2": { action: "unfollow", at: T0 } } } });
  button(p, "panel-notBack", "unfollow").click();
  await flush(40);
  await p.clock.advance(10_500);
  assert.equal(p.$("undoBtn").hidden, true);
});

/* ---------- 7: rendering ---------- */

test("only the active tab is rendered, in chunks of 100, and search is debounced", async () => {
  const many = Array.from({ length: 250 }, (_, i) => ({ id: `u${i}`, username: `user${String(i).padStart(3, "0")}` }));
  const p = await open({
    stored: { "fcResult:instagram": result({ following: many, followers: [C], mutual: [], notFollowingBack: many }) },
  });
  const panel = p.$("panel-notBack");
  const rows = () => panel.querySelectorAll(".user-card").length;
  assert.equal(rows(), 100);
  assert.equal(p.$("panel-following").children.length, 0);
  Object.assign(panel, { clientHeight: 300, scrollHeight: 5800, scrollTop: 5450 });
  panel.dispatch("scroll");
  assert.equal(rows(), 200);
  panel.dispatch("scroll");
  panel.dispatch("scroll");
  assert.equal(rows(), 250);

  p.$("searchInput").value = "user24";
  p.$("searchInput").dispatch("input");
  await p.clock.advance(60);
  assert.equal(rows(), 250, "not yet");
  await p.clock.advance(80);
  assert.equal(rows(), 10);
});

test("bots beyond 200 are reachable, reasons are translated", async () => {
  const bots = Array.from({ length: 230 }, (_, i) => ({ id: `b${i}`, username: `bot${10000 + i}` }));
  const p = await open({ stored: { "fcResult:instagram": result({ followers: bots }) } });
  p.run('switchSection("bots")');
  const panel = p.$("panel-bots");
  Object.assign(panel, { clientHeight: 300, scrollHeight: 100, scrollTop: 0 });
  panel.dispatch("scroll");
  panel.dispatch("scroll");
  assert.equal(panel.querySelectorAll(".user-card").length, 230);
  const text = panel.children[0].textContent;
  assert.match(text, /no profile picture, many digits in name/);
  assert.doesNotMatch(text, /_|\bfl\.|\bfg\./);
});

/* ---------- 11: progress + cancel ---------- */

const job = { id: "job-1", platform: "instagram", kind: "analyze", owner: "t", status: "running", stage: "start", startedAt: T0, heartbeatAt: T0 };
const progress = (extra) => ({ type: "PROGRESS", platform: "instagram", jobId: "job-1", ...extra });

test("progress follows loaded/total, never goes back, and is indeterminate without a total", async () => {
  const p = await open({ stored: { "fcJob:instagram": job } });
  const bar = p.$("progressBar");
  const pct = () => p.$("progressFill").style.width;
  await p.deliver(progress({ stage: "following", loaded: 50, total: 100 }));
  assert.equal(pct(), "27%");
  assert.equal(bar.getAttribute("aria-valuenow"), "27");
  await p.deliver(progress({ stage: "followers", loaded: 50, total: 100 }));
  assert.equal(pct(), "68%");
  await p.deliver(progress({ stage: "following", loaded: 1, total: 100 }));
  assert.equal(pct(), "68%");
  await p.deliver(progress({ stage: "followers", loaded: 500 }));
  assert.equal(bar.getAttribute("aria-valuenow"), null);
  assert.ok(bar.classList.contains("indeterminate"));
  await p.deliver(progress({ stage: "enrich", enriched: 20, total: 20 }));
  assert.equal(pct(), "99%");
  assert.match(p.$("progressNote").textContent, /keep the Instagram tab open/);
});

test("live progress of a run does not replace the account of the shown lists", async () => {
  const p = await open({ stored: { "fcJob:instagram": job } });
  await p.deliver(progress({ stage: "user", me: { id: "999", username: "other" } }));
  assert.equal(p.run("state.me.username"), "tester");
});

test("Cancel asks all tabs of the platform and waits for the end, which is shown neutrally", async () => {
  const p = await open({
    stored: { "fcJob:instagram": job },
    tabs: [IG_TAB, GH_TAB, { ...IG_TAB, id: 9 }],
    onTabMessage: (msg, id) => ({ ok: msg.type === "CANCEL_ANALYSIS" && id === 9 }),
  });
  p.$("cancelBtn").click();
  await flush(40);
  const sent = p.tabMessages.filter((m) => m.msg.type === "CANCEL_ANALYSIS");
  assert.deepEqual(sent.map((m) => m.tabId), [7, 9]);
  assert.deepEqual(sent[0].msg, { type: "CANCEL_ANALYSIS", jobId: "job-1" });
  assert.equal(p.$("cancelBtn").disabled, true);
  assert.equal(p.$("cancelBtn").textContent, "Cancelling…");
  await p.deliver({ type: "RESULT", ok: false, platform: "instagram", jobId: "job-1", code: "cancelled", error: "x" });
  assert.match(status(p), /^Analysis cancelled\./);
  assert.equal(p.$("status").classList.contains("error"), false);
  assert.equal(p.run("state.analysisRunning"), false);
  assert.equal(p.$("cancelBtn").disabled, false);
});

test("Cancel without a reachable tab says so and can be pressed again", async () => {
  const p = await open({ stored: { "fcJob:instagram": job }, onTabMessage: () => ({ ok: false }) });
  p.$("cancelBtn").click();
  await flush(40);
  assert.match(status(p), /Could not reach the Instagram tab/);
  assert.equal(p.$("cancelBtn").disabled, false);
});

/* ---------- contract: ANALYZE + failure codes ---------- */

test("ANALYZE carries enrich from the setting (off by default)", async () => {
  for (const [stored, enrich] of [[{}, false], [{ detailedBotScores: true }, true]]) {
    const p = await open({ stored, onTabMessage: (m) => (m.type === "ANALYZE" ? { ok: true, started: true, jobId: "n" } : { ok: false }) });
    p.$("startBtn").click();
    await flush(60);
    assert.deepEqual(p.tabMessages.find((m) => m.msg.type === "ANALYZE").msg, { type: "ANALYZE", enrich });
  }
  const p = await open();
  p.$("detailedBotScores").checked = true;
  p.$("detailedBotScores").dispatch("change");
  await flush();
  assert.equal(p.storage.data.detailedBotScores, true);
});

test("a busy ANALYZE answer with a job is followed, not reported as an error", async () => {
  const p = await open({
    onTabMessage: (m) => (m.type === "ANALYZE" ? { ok: false, busy: true, code: "busy", error: "busy", job } : { ok: false }),
  });
  p.$("startBtn").click();
  await flush(60);
  assert.equal(p.run("state.jobId"), "job-1");
  assert.equal(status(p), "");
});

const UNTIL = T0 + 3 * 3600_000;
const CODES = {
  rate_limited: [{ until: UNTIL }, /too many requests/, /zu viele Anfragen/],
  blocked: [{ until: UNTIL }, /wants a confirmation/, /will eine Bestätigung/],
  login: [{}, /not logged in to Instagram/, /bei Instagram nicht eingeloggt/],
  cooldown: [{ until: UNTIL, reason: "recent" }, /too recent/, /zu frisch/],
  "cooldown:blocked": [{ until: UNTIL, reason: "blocked" }, /limited or refused/, /begrenzt oder abgelehnt/],
  too_large: [{}, /too large/, /zu groß/],
  action_wait: [{ until: UNTIL }, /short pause/, /kurze Pause/],
  action_limit: [{ until: UNTIL }, /limit for direct actions/, /Limit für direkte Aktionen/],
  busy: [{}, /analysis is running/, /läuft gerade eine Analyse/],
  cancelled: [{}, /cancelled/, /abgebrochen/],
};

for (const lang of ["en", "de"]) {
  test(`every failure code is translated with its local time (${lang})`, async () => {
    const p = await open({ stored: { lang } });
    const time = new Intl.DateTimeFormat(lang, { hour: "numeric", minute: "2-digit" }).format(UNTIL);
    for (const [name, [extra, en, de]] of Object.entries(CODES)) {
      const code = name.split(":")[0];
      await p.deliver({ type: "RESULT", ok: false, platform: "instagram", jobId: "f", code, error: "RAW", ...extra });
      const text = status(p);
      assert.match(text, lang === "en" ? en : de, name);
      assert.doesNotMatch(text, /RAW|\{\w+\}/, name);
      if (extra.until) assert.ok(text.includes(time), `${name}: ${text}`);
      assert.equal(p.$("status").classList.contains("error"), code !== "cancelled", name);
    }
  });
}

test("ANALYZE refusals, stored errors and action failures use the same translations", async () => {
  const refused = { ok: false, code: "cooldown", reason: "recent", until: UNTIL, error: "RAW" };
  const p = await open({ onTabMessage: (m) => (m.type === "ANALYZE" ? refused : { ok: false }) });
  p.$("startBtn").click();
  await flush(60);
  assert.match(status(p), /too recent/);
  assert.equal(p.run("state.analysisRunning"), false);

  const stored = { error: "RAW", code: "rate_limited", until: T0 - 1, at: T0 - 5 };
  const q = await open({ stored: { "fcError:instagram": stored } });
  assert.match(status(q), /too many requests.*pause is over/);

  const r = await open({
    stored: { unfollowMode: "direct" },
    onTabMessage: site(undefined, { ok: false, code: "action_wait", until: T0 + 20_000, error: "RAW" }),
  });
  const btn = button(r, "panel-notBack", "unfollow");
  btn.click();
  await r.clock.advance(500);
  btn.click();
  await flush(60);
  assert.match(status(r), /short pause.*wait until/);
  assert.equal(r.run("state.following.length"), 2);
});

test("unknown codes and errors without a code show the escaped text", async () => {
  const p = await open();
  for (const code of [undefined, "brand_new", "constructor"]) {
    await p.deliver({ type: "RESULT", ok: false, platform: "instagram", jobId: "f", code, error: "<img src=x> $& bad" });
    assert.match(p.$("status").innerHTML, /^&lt;img src=x&gt; \$&amp; bad/);
  }
});

/* ---------- 18: language ---------- */

test("switching the language translates the current error and progress instead of replacing them", async () => {
  const p = await open({ tabs: [] });
  p.$("startBtn").click();
  await flush(60);
  assert.match(status(p), /^Open a tab with Instagram/, "no literal tags");
  assert.doesNotMatch(p.$("status").innerHTML, /&lt;/);
  await p.run('setLanguage("de")');
  assert.match(status(p), /^Öffne einen Tab mit Instagram/);
  assert.ok(p.$("status").classList.contains("error"));

  const q = await open({ stored: { "fcJob:instagram": job } });
  await q.deliver(progress({ stage: "followers", loaded: 5, total: 10 }));
  await q.run('setLanguage("de")');
  assert.equal(q.$("progressText").textContent, "Follower geladen: 5 von etwa 10");
  assert.equal(q.$("progressFill").style.width, "68%");
});

test("the result line shows platform, account and a readable age", async () => {
  const p = await open({ stored: { "fcResult:instagram": result({ finishedAt: T0 - 3 * 86400_000 }) } });
  assert.equal(p.$("resultMeta").textContent, "Instagram · @tester · 3 days ago");
  await p.run('setLanguage("de")');
  assert.equal(p.$("resultMeta").textContent, "Instagram · @tester · vor 3 Tagen");
});

test("EN and DE have the same keys and placeholders; every key used in popup.html exists", () => {
  const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
  const { en, de } = JSON.parse(vm.runInNewContext(`${read("i18n.js")};JSON.stringify(I18N)`));
  assert.deepEqual(Object.keys(de).sort(), Object.keys(en).sort());
  const slots = (s) => [...new Set(s.match(/\{\w+\}/g))].sort();
  for (const key of Object.keys(en)) assert.deepEqual(slots(de[key]), slots(en[key]), key);
  for (const [, key] of read("popup.html").matchAll(/data-i18n(?:-\w+)?="(\w+)"/g)) assert.ok(key in en, key);
  const reasons = [...read("analytics.js").matchAll(/reasons\.push\("(\w+)"\)/g)].map((m) => m[1]);
  for (const code of reasons) assert.ok(`botReason_${code}` in en, code);
});
