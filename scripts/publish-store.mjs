/**
 * Upload a release ZIP to the existing Chrome Web Store item (API v2).
 * Usage: node scripts/publish-store.mjs <zip> <version> [--submit]
 * Env: CWS_SERVICE_ACCOUNT_KEY (JSON key), CWS_PUBLISHER_ID, CWS_ITEM_ID
 * Without --submit nothing is sent to review. Never prints the key or the token.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://chromewebstore.googleapis.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/chromewebstore";

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function signJwt(key, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const claims = { iss: key.client_email, scope: SCOPE, aud: TOKEN_URL, iat, exp: iat + 3600 };
  const input = `${b64({ alg: "RS256", typ: "JWT" })}.${b64(claims)}`;
  return `${input}.${crypto.sign("RSA-SHA256", Buffer.from(input), key.private_key).toString("base64url")}`;
}

function parseKey(raw) {
  let key;
  try {
    key = JSON.parse(raw);
  } catch {
    // The parser's own message can quote the input, so it is not passed on.
    throw new Error("CWS_SERVICE_ACCOUNT_KEY is not valid JSON");
  }
  if (!key?.client_email || !key?.private_key) {
    throw new Error("CWS_SERVICE_ACCOUNT_KEY is not a service account key");
  }
  return key;
}

export async function publishToStore({
  zip,
  version,
  submit = false,
  env,
  fetch = globalThis.fetch,
  wait = (ms) => new Promise((r) => setTimeout(r, ms)),
  log = console.log,
}) {
  for (const name of ["CWS_SERVICE_ACCOUNT_KEY", "CWS_PUBLISHER_ID", "CWS_ITEM_ID"]) {
    if (!env[name]) throw new Error(`${name} is not set`);
  }
  const key = parseKey(env.CWS_SERVICE_ACCOUNT_KEY);

  async function request(step, url, options) {
    const res = await fetch(url, options);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = body.error?.message || body.error_description || body.error || "no details";
      throw new Error(`${step} failed (HTTP ${res.status}): ${reason}`);
    }
    return body;
  }

  const { access_token: token } = await request("Sign-in", TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signJwt(key),
    }),
  });
  if (!token) throw new Error("Sign-in failed: no access token");

  const headers = { Authorization: `Bearer ${token}` };
  const item = `v2/publishers/${env.CWS_PUBLISHER_ID}/items/${env.CWS_ITEM_ID}`;

  const upload = await request("Upload", `${API}/upload/${item}:upload`, { method: "POST", headers, body: zip });
  let state = upload.uploadState;
  for (let i = 0; state === "IN_PROGRESS" && i < 30; i++) {
    await wait(5000);
    state = (await request("Status", `${API}/${item}:fetchStatus`, { headers })).lastAsyncUploadState;
  }
  if (state !== "SUCCEEDED") throw new Error(`Upload did not succeed (state: ${state})`);
  if (upload.crxVersion && upload.crxVersion !== version) {
    throw new Error(`Store reports version ${upload.crxVersion}, expected ${version}`);
  }
  log(`Uploaded version ${version}.`);

  if (!submit) {
    log("Not submitted for review.");
    return { submitted: false };
  }
  const result = await request("Submit", `${API}/${item}:publish`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ blockOnWarnings: true }),
  });
  log(`Submitted. State: ${result.state}`);
  return { submitted: true, state: result.state };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [zipPath, version, flag] = process.argv.slice(2);
  try {
    if (!zipPath || !version) throw new Error("Usage: publish-store.mjs <zip> <version> [--submit]");
    await publishToStore({ zip: fs.readFileSync(zipPath), version, submit: flag === "--submit", env: process.env });
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
