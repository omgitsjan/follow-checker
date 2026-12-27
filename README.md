# Follow Checker

[![CI](https://github.com/omgitsjan/instagram-follow-checker/actions/workflows/ci.yml/badge.svg)](https://github.com/omgitsjan/instagram-follow-checker/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Chrome extension (**Manifest V3**, **v1.4**) for follow relationships, local analytics, and bot heuristics. It reads the account already open in your browser on **Instagram**, **GitHub**, or **Bluesky**. No paywall, no backend.

**Unofficial.** Not affiliated with, endorsed by, or sponsored by Meta or related companies.

| Section | What you get |
|---------|----------------|
| **Relationships** | Following / Followers tiles; Mutual / Not back / You don’t follow |
| **Analytics** | Doughnut charts from your list buckets (mutual / not back / not you) |
| **Bots** | Heuristic “maybe bot” list (≥25 signals) with unfollow/remove actions |
| **Settings** | Language EN/DE, Safe or Direct mode for follow/unfollow/remove, more precise bot scores (off by default), open source, tip |

> **Vibe-coded.** Built exploratively with AI — not production/enterprise software. Expect rough edges, website breaking changes, and no support guarantee.

**UI language:** English by default. **German** is supported via full-page **Settings**.

---

## Important disclaimer

**Read this before installing or using the extension.**

### No warranty / no liability

- Provided **“as is”**, without warranty of any kind (express or implied).
- Authors and contributors are **not liable** for account restrictions, bans, lost followers, data loss, or any damages.
- Use **at your own risk**.

### Website terms / automation

This tool does **not** use an official Graph API. It loads data through the same kind of web session / internal web endpoints the Instagram website uses (cookies in your browser).

That may conflict with **Meta Terms of Use**, especially where they prohibit:

- automated access, scraping, or unofficial clients  
- bulk follow / unfollow  
- bot-like behaviour  

**Possible outcomes** (depending on usage and the website’s systems):

- temporary action blocks  
- limited features  
- **account restriction or permanent ban**  

The extension limits itself (see [Account safety limits](#account-safety-limits)), but a ban **cannot be ruled out**.

**Recommendations:**

- only use an account you can afford to risk  
- do **not** mass-follow or mass-unfollow  
- if Instagram limits or refuses a request, leave the account alone for a while, also on the website and in the app  
- do not use this for spam, harassment, or commercial bulk abuse  

This repo is **not** advice to circumvent ToS. You are responsible for complying with Meta rules, the website’s terms, and applicable law.

### Not affiliated

- **Not** affiliated with Meta, Instagram, or related companies  
- Unofficial tool  
- Internal website endpoints can break at any time  

---

## Features

- **Relationships:** full Following / Followers lists; mutual / not back / you don’t follow  
- **Analytics:** pie/doughnut charts from list buckets  
- **Bots:** local heuristics with unfollow / remove-follower style actions where available  
- Profile pictures (with fallback via the open website tab)  
- **Safe mode** (default): follow, unfollow and remove only open the profile, you do it there yourself. **Direct** (Instagram only, off by default) sends the action from the extension, within the [limits](#account-safety-limits)  
- **GitHub** and **Bluesky** lists, same mutual / not-back / you-don’t-follow view  
- **Follow** on Instagram from relationship lists (Safe mode opens the profile, Direct mode sends it)  
- Search and JSON export  
- Last result cached locally in the browser  
- **English** default UI + **German** in Settings  
- Everything local — **no** developer backend  

---

## Account safety limits

These limits apply on **Instagram** and cannot be switched off. They are conservative values chosen by this project: Instagram publishes no safe numbers, so staying within them is **no guarantee** against action blocks or a ban. They mean fewer and slower requests; they do not hide the extension or imitate a person.

| What | Limit |
|------|-------|
| Instagram answers with a rate limit, checkpoint, challenge or block | Stops at once, no retry and no other endpoint. Then **24 hours** without any Instagram API request from the extension |
| Login required | Stops at once, no 24-hour pause |
| Analysis | At least **60 minutes** after the last successful one, and at least **10 minutes** after the last start (a cancelled or failed one counts too) |
| Loading lists | 2.5 seconds between pages, plus 15 seconds after every 10 pages |
| Account size | No analysis above **20,000** following + followers together |
| Follow / unfollow / remove (Direct mode) | At least **30 seconds** apart, at most **10 per hour** and **40 per 24 hours**, failed attempts included. Not while an analysis runs |
| Extra profile lookups for the bot heuristics | **Off** by default. If you turn them on: at most 20 profiles per analysis, 3 seconds apart |

- Opening the popup sends no Instagram API request. Your account is read from the cookies and the page that is already open. Profile pictures may still load from Instagram's image servers.  
- A running analysis can be cancelled. A request already sent is still awaited, nothing new is sent.  
- The limits are kept in the browser and survive a restart. They are shared by all Instagram tabs and accounts in the same browser profile.  
- If the extension cannot read this stored state, it starts no analysis and sends no action.  
- In **Safe** mode, follow, unfollow and remove only open the profile. The extension sends none of these actions itself.  

GitHub and Bluesky are read through their public APIs and are not affected by these limits.

---

## Privacy

- Privacy policy: [PRIVACY.md](./PRIVACY.md)  
- Public URL (Chrome Web Store): https://github.com/omgitsjan/instagram-follow-checker/blob/main/PRIVACY.md  
- Store form answers: [`store/chrome-web-store-form-answers-en.txt`](./store/chrome-web-store-form-answers-en.txt) · [`store/chrome-web-store-form-answers-de.txt`](./store/chrome-web-store-form-answers-de.txt)

Relationship data is processed **locally in your browser**. Analysis results are not sent to the developer’s servers.

---

## Installation (unpacked)

### Option A – Release ZIP (recommended)

1. Download the latest **[Release](https://github.com/omgitsjan/instagram-follow-checker/releases)**  
   (e.g. [`instagram-follow-checker-v1.3.0.zip`](https://github.com/omgitsjan/instagram-follow-checker/releases/download/v1.3.0/instagram-follow-checker-v1.3.0.zip))  
2. Unzip  
3. Chrome → `chrome://extensions` → **Developer mode** → **Load unpacked**  
4. Select the **unzipped folder**  
5. Open [instagram.com](https://www.instagram.com), [github.com](https://github.com), or [bsky.app](https://bsky.app) (logged in) → extension icon → **Start analysis**

### Option B – From the repo

1. Clone the repository  
2. Load the project folder as an unpacked extension (steps 3–5 above)  

After code updates: click **Reload** on the extensions page and refresh the instagram.com tab.

**Tip:** Package with valid timestamps (avoids “Updated 1 Jan 1970” in the store):

```bash
node scripts/package-zip.mjs
```

---

## Usage

1. Stay logged in on Instagram, GitHub, or Bluesky (that tab open).  
2. Start analysis and wait (large accounts take longer; requests are paced). On Instagram the next analysis is possible 60 minutes after a successful one, or 10 minutes after starting one that failed or was cancelled.  
3. Use **Relationships** for tiles/tabs; **Analytics** for charts; **Bots** for heuristic flags.  
4. **Settings → Follow, unfollow, remove → Safe** (default) opens the person’s page. Do it there yourself, then tap **Mark unfollowed**, **Mark removed** or **Mark followed** to update the list locally. **Direct** sends the action only on Instagram.  
5. **Settings** → language EN/DE, GitHub, tip.  
6. On login or empty-list errors: reload the site tab, then try again. After a rate limit or block on Instagram the extension pauses for 24 hours.  

---

## Changelog

- **Unreleased** – Account safety on Instagram: stop at the first refusal and pause for 24 hours, limits for follow/unfollow/remove, 60 minutes between analyses (10 after a failed or cancelled one), slower list loading, 20,000-account cap, profile lookups off by default, no request when the popup opens, analyses can be cancelled. See [Account safety limits](#account-safety-limits).
- **1.4.1** – Fix "Could not detect your account" on Instagram. Account detection now tries several sources in turn (ds_user_id cookie via the `cookies` permission when HttpOnly, Instagram's page modules and inline JSON, the viewer GraphQL query, the edit-profile form data, the profile GraphQL query) instead of relying on `/api/v1/users/{id}/info/`, which Instagram now rejects on the web ("useragent mismatch"). If only the account id can be found, the analysis still runs.
- **1.4.0** – GitHub & Bluesky, Instagram page bridge, safe unfollow mode.

---

## Project structure

| File | Role |
|------|------|
| `manifest.json` | MV3, host permissions for Instagram, GitHub, Bluesky |
| `content.js` / `ig-bridge.js` | Instagram session: account detection, lists, optional direct follow/unfollow |
| `background.js` | Reads only `ds_user_id` / `csrftoken` for instagram.com when they are HttpOnly (`cookies` permission); coordinates analyses across tabs and enforces the Instagram safety limits |
| `github.js` / `bluesky.js` | Lists for those sites. Unfollow always opens the profile |
| `platforms.js` | Which open tab the popup talks to |
| `popup.*` | UI: sections, tiles, charts, bots, settings |
| `analytics.js` | Doughnut/pie charts from list buckets |
| `i18n.js` | English + German strings |
| `PRIVACY.md` | Privacy policy |
| `docs/V1.2-CONCEPT.md` | v1.2 product concept notes |
| `store/` | Chrome Web Store assets & form answers |

Data stays in the browser (`chrome.storage.local` for language, the last result per site, analysis status / last error, and the Instagram safety state).

---

## Limitations

- Website API/DOM changes can break the extension overnight  
- Rate limits / action blocks are possible  
- Large accounts mean long runtimes; above 20,000 following + followers together there is no Instagram analysis  
- No multi-account manager, no background auto-unfollow bot  

---

## CI / releases

Lightweight pipeline (no app bundler, no Web Store deploy in CI):

| Workflow | When | What |
|----------|------|------|
| **CI** (`ci.yml`) | Push/PR on `main` | Validate structure, JS syntax, ZIP artifact |
| **Release** (`release.yml`) | Tag `v*` (e.g. `v1.3.0`) | Validate, tag = manifest version, GitHub Release + ZIP |

Local checks:

```bash
node scripts/validate-extension.mjs
node --check content.js
node --check ig-bridge.js
node --check background.js
node --check fc-shared.js
node --check github.js
node --check bluesky.js
node --check platforms.js
node --check popup.js
node --check analytics.js
node --check i18n.js
```

Release example (bump `manifest.json` version first):

```bash
git tag v1.3.0
git push origin v1.3.0
```

---

## License

[MIT](./LICENSE) — plus the **disclaimers** above: use at your own risk; **no liability**, especially for account actions on third-party websites.

---

## Contributing

PRs welcome, no guarantee on review time. Please **do not** add features aimed at aggressive mass spam or bulk abuse.

---

## Credits

- Vibe-coded with AI assistance  
- Author: [omgitsjan](https://github.com/omgitsjan)  

If this helps you: a star on the repo is enough. Be fair to other accounts — and read the warnings again.
