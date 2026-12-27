import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { publishToStore, signJwt } from "../scripts/publish-store.mjs";

const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = {
  client_email: "bot@example.test",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
};
const env = { CWS_SERVICE_ACCOUNT_KEY: JSON.stringify(key), CWS_PUBLISHER_ID: "pub", CWS_ITEM_ID: "item" };

function setup(answers = {}) {
  const calls = [];
  const logs = [];
  const statuses = [...(answers.statuses || [])];
  const fetch = async (url, options = {}) => {
    calls.push({ url, ...options });
    const reply = url.endsWith("/token") ? answers.token || { access_token: "tok-secret" }
      : url.endsWith(":upload") ? answers.upload || { uploadState: "SUCCEEDED", crxVersion: "1.5.0" }
      : url.endsWith(":fetchStatus") ? { lastAsyncUploadState: statuses.shift() }
      : answers.publish || { state: "PENDING_REVIEW" };
    const { httpStatus = 200, ...body } = reply;
    return new Response(JSON.stringify(body), { status: httpStatus });
  };
  const run = (extra = {}) => publishToStore({
    zip: Buffer.from("zip"), version: "1.5.0", env, fetch, wait: async () => {}, log: (m) => logs.push(m), ...extra,
  });
  return { calls, logs, run, steps: () => calls.map((c) => c.url.split(/[:/]/).at(-1)) };
}

test("the JWT is signed and carries the documented claims", () => {
  const [head, claims, signature] = signJwt(key, 1_000_000).split(".");
  assert.ok(crypto.verify("RSA-SHA256", Buffer.from(`${head}.${claims}`), publicKey, Buffer.from(signature, "base64url")));
  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url")), {
    iss: key.client_email,
    scope: "https://www.googleapis.com/auth/chromewebstore",
    aud: "https://oauth2.googleapis.com/token",
    iat: 1000,
    exp: 4600,
  });
});

test("uploads without submitting by default", async () => {
  const s = setup();
  assert.deepEqual(await s.run(), { submitted: false });
  assert.deepEqual(s.steps(), ["token", "upload"]);
  assert.equal(s.calls[1].url, "https://chromewebstore.googleapis.com/upload/v2/publishers/pub/items/item:upload");
  assert.equal(s.calls[1].headers.Authorization, "Bearer tok-secret");
});

test("submits only when asked, after a processed upload", async () => {
  const s = setup({ upload: { uploadState: "IN_PROGRESS" }, statuses: ["IN_PROGRESS", "SUCCEEDED"] });
  assert.deepEqual(await s.run({ submit: true }), { submitted: true, state: "PENDING_REVIEW" });
  assert.deepEqual(s.steps(), ["token", "upload", "fetchStatus", "fetchStatus", "publish"]);
});

test("a failed, stuck, refused or wrong upload is never submitted", async () => {
  for (const [answers, message] of [
    [{ upload: { uploadState: "FAILED" } }, /state: FAILED/],
    [{ upload: { uploadState: "IN_PROGRESS" }, statuses: Array(30).fill("IN_PROGRESS") }, /state: IN_PROGRESS/],
    [{ upload: { httpStatus: 403, error: { message: "denied" } } }, /Upload failed \(HTTP 403\): denied/],
    [{ upload: { uploadState: "SUCCEEDED", crxVersion: "1.4.1" } }, /version 1\.4\.1, expected 1\.5\.0/],
    [{ token: { httpStatus: 400, error: "invalid_grant" } }, /Sign-in failed \(HTTP 400\): invalid_grant/],
  ]) {
    const s = setup(answers);
    await assert.rejects(s.run({ submit: true }), message);
    assert.ok(!s.steps().includes("publish"));
  }
});

test("missing or broken settings stop before any request and do not leak the key", async () => {
  const s = setup();
  await assert.rejects(s.run({ env: { ...env, CWS_PUBLISHER_ID: "" } }), /CWS_PUBLISHER_ID is not set/);
  await assert.rejects(s.run({ env: { ...env, CWS_SERVICE_ACCOUNT_KEY: "topsecret{" } }), (e) => !e.message.includes("topsecret"));
  assert.equal(s.calls.length, 0);
});

test("neither key nor token is logged", async () => {
  const s = setup();
  await s.run({ submit: true });
  assert.ok(!/tok-secret|PRIVATE KEY|bot@example/.test(s.logs.join("\n")));
});
