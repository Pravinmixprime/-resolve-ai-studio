# Resolve — prompt to image, reel & video

A starter build for a website where users type a prompt and get back one of
three distinct content types:

- **Image** — a single still image
- **Reel** — a short vertical clip (9:16, a few seconds — Reels/TikTok/Shorts style)
- **Video** — a longer, widescreen (16:9) clip for general/long-form use

These are kept as separate modes throughout — separate buttons, separate
preview shapes, separate backend functions and model config — since they're
different products with different models under the hood, not one feature
with a toggle.

## What's included

- `public/index.html` — the full frontend UI (prompt console with an
  Image/Reel/Video mode switch, a vertical 9:16 preview stage for reels and
  widescreen for video, a denoise-style "resolving" animation, and a gallery
  of results). Right now the animation runs as a **visual placeholder** so
  you can see and demo the product with zero setup — it isn't calling any AI
  model yet.
- `server/index.js` — an Express backend with a `/api/generate` route and
  three separate functions (`createImage`, `createReel`, `createVideo`),
  each wired up for **Replicate** (recommended provider, see below) with its
  own model and aspect ratio. Once you add API keys, connect the frontend's
  `goBtn` handler to `POST /api/generate` instead of the placeholder
  animation, and it's live.

## Why Replicate as the first provider

- One account and one API key gives you access to many hosted models across
  all three categories — image models (Flux, SDXL) and video models (Kling,
  Luma, Wan) for both reels and longer clips — so you can ship all three
  without integrating multiple companies.
- Pay-per-use, no monthly minimum — sensible while you have no users yet.
- Swapping the underlying model later (e.g. a faster or cheaper one) is a
  one-line config change, not a rewrite.

Alternatives worth knowing about as you grow: OpenAI (images via their API),
Runway or Luma directly (video, more control, pricier), Stability AI
(self-hostable if you ever want to cut per-request costs at volume).

## Getting it running locally

1. Install dependencies:
   ```
   npm install
   ```
2. Create an account at replicate.com and generate an API token.
3. Copy `server/.env.example` to `server/.env` and fill in:
   - `REPLICATE_API_TOKEN`
   - `IMAGE_MODEL`, `REEL_MODEL`, and `VIDEO_MODEL`

   Two formats depending on the model:
   - **Official models** (badged "Official" on their Replicate page, e.g.
     `black-forest-labs/flux-2-flex`) — just use `owner/model-name`, no
     version needed.
   - **Community models** — need a version pinned: `owner/model-name:<version_id>`.
     Find the version id on the model's own page under the **API** tab (it's
     already in the code sample shown there), or via
     `GET https://api.replicate.com/v1/models/{owner}/{name}/versions`.

   For reel and video models, also check each model's input schema (same API
   tab) for an `aspect_ratio` field so you can request 9:16 for reels and
   16:9 for video.
4. Start the server:
   ```
   npm start
   ```
5. Open `http://localhost:3000`.

## Recharge requires real payment — no default fallback to free credits

Previously, if Razorpay wasn't configured, recharging fell back to directly
granting credits — useful for testing, but genuinely risky as a *default*,
since forgetting to add `RAZORPAY_KEY_ID`/`RAZORPAY_KEY_SECRET` anywhere
(e.g. on Render) would silently mean free credits for anyone. That fallback
is now **off by default everywhere**, regardless of whether Razorpay is
configured. It only turns on if you explicitly set
`ALLOW_TEST_RECHARGE=true` in `server/.env` — never set this anywhere real
users can reach. With nothing configured, recharging simply doesn't work
and says so plainly, rather than quietly giving credits away.

## Refer & Earn

Every account gets a unique 8-character referral code (`refer.html`, and in
the "Refer & Earn" link in the account menu) — share the code or a direct
signup link (`signup.html?ref=CODE`, which pre-fills the code field). When
someone signs up using a code: the new person gets a bonus 100 credits on
top of the normal 250 free credits, and whoever referred them gets 200
credits immediately. A mistyped or missing code never blocks signup — it
just means no bonus. The referral page shows your code, a shareable link,
and a running count of who's joined and how many credits you've earned.

## Real payment (Razorpay)

Recharging credits now uses **real payment** when configured — Razorpay's
Orders API and Checkout, with server-side signature verification, following
the current officially-documented flow:

1. Server creates a Razorpay order for the requested amount and records it
   itself (`db.createPaymentOrder`) — this record, not anything the browser
   says later, is what verification checks against.
2. Browser opens Razorpay's own hosted checkout (card, UPI, netbanking,
   etc.) — card details never touch this server.
3. On success, the browser reports the result back, and the server verifies
   it by recomputing the HMAC-SHA256 signature
   (`order_id|payment_id`, signed with your key secret) and comparing it to
   what Razorpay sent — only a match grants credits. A replayed or
   duplicate verification is caught (`credited` flag) and doesn't grant
   credits twice.

**To turn this on:** add `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` to
`server/.env` (from your Razorpay dashboard → Settings → API Keys — test
keys, `rzp_test_...`, work identically for trying this out before going
live). The moment those are set:

- The pricing page automatically uses real Razorpay checkout instead of the
  old direct-recharge fallback.
- **The old direct-recharge endpoint is disabled outright** — it returns a
  403 rather than silently granting free credits, which is what it would
  otherwise let anyone do once real payment exists alongside it.

Without those keys set, the site falls back to the old direct-recharge
behavior automatically — useful for testing the credit system itself, not
for a live site with real users.

## Credits & custom recharge

Generation now requires signing in and costs credits, at the rates from the
pricing research: image = 50, reel = 1,000, video = 3,500 (1 credit = ₹0.10).
New signups get 250 free credits. Credits are only deducted on a
**successful** generation — a failed request (bad token, provider error)
never costs the user anything, and running out of credits blocks the
request *before* the (paid) provider call is ever made.

**pricing.html** has a real custom-amount recharge calculator — type any
₹ amount and see exactly how many credits it becomes, live, with bonus
tiers for larger amounts (10% at ₹500+, 15% at ₹1,000+). The bonus math is
computed server-side only (`creditsForRupees` in `server/index.js`) — the
client never gets to say how many credits an amount is worth, only the
rupee amount itself, which matters once real payment is involved.

**Real payment is now wired up** — see the Razorpay section above. This
section's calculator and bonus tiers apply the same way whether a recharge
goes through real Razorpay checkout or (if no keys are configured yet) the
direct test-only fallback.

## Reference image uploads

Each mode now has an optional "Attach reference" control next to the prompt
box, so a user can upload an image to guide the generation (image-to-image
for stills, or an image-guided start frame for reels/video). In the demo
build this just shows a local preview; once connected to the backend it's
sent as a `reference` file field alongside `prompt` and `mode` in a
multipart form post to `/api/generate`, which converts it to a base64 data
URI and passes it to the model as an `image` input.

Not every model on Replicate accepts a reference image, and the ones that do
don't always call the field `image` — check the specific model's schema page
and adjust the field name in `createImage` / `createReel` / `createVideo` in
`server/index.js` if needed.

## Accounts: login, signup, profile, settings, history, pricing

The site now has a real (if minimal) account system:

- **login.html / signup.html** — email + password auth. Passwords are
  hashed with bcrypt, never stored in plain text.
- **profile.html** — view and edit your display name.
- **settings.html** — change password, sign out.
- **history.html** — every generation you made while signed in, pulled from
  the server. Generating while logged out still works, it just isn't saved
  anywhere.
- **pricing.html** — three static tiers (Free/Pro/Business). **Not
  connected to real billing** — every account is "Free" regardless of what's
  clicked. Wiring this up for real needs a payment processor (Stripe is the
  standard choice) plus metering each account's generation count against
  its plan limit.

**How it's stored:** `server/db.js` is a small JSON-file-based store
(`data/db.json`), not a real database — deliberately, so this still runs
with zero setup (`npm install` and go, no database server to install, no
native compilation to fight with on Windows). It's genuinely fine for early
development and your first users. It is **not** fine at real scale:
concurrent writes can race, and the whole thing loads into memory. When you
have real signups, swap `db.js` for Postgres or MySQL (e.g. via Prisma) —
every other file calls a small set of functions from that module, so the
rest of the app shouldn't need to change much.

**Sessions:** login state is a cookie, managed by `express-session`, backed
by an in-memory store — meaning everyone gets signed out if the server
restarts. Set `SESSION_SECRET` in `server/.env` to a long random string
(instructions are in `.env.example`) before this goes anywhere real; without
it, a hardcoded dev fallback is used, which is fine for testing but insecure
for production.

## Teams (company-level shared access)

**team.html** lets any account create a team and invite others by email. A
user belongs to at most one team in this starter (kept simple on purpose —
switching between multiple teams is a real feature but adds real
complexity). Once someone's on a team:

- Their generation history (**history.html**) shows their own work *and*
  everyone else's on the team, labeled with who made what.
- The owner can invite by email, remove members, and see pending invites.
- Invited people click a link (**accept-invite.html**), sign up or sign in
  with the invited email specifically (a different email is rejected — this
  is enforced server-side, not just hidden in the UI), and join
  automatically.
- An owner can't leave while other members remain, to avoid orphaning a
  team no one can manage — remove members first, or wait for them to leave.

Invites always produce a copyable link that works with zero setup. If you
also fill in `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` in `server/.env`, the
same invite is *also* sent as a real email automatically — any SMTP
provider works (Gmail app password, SendGrid, Mailgun, your own server).
Nothing breaks if you skip this; the link-copy path is always there.

## Sharing a single result

Every item in history has a **Share via link** button. It creates a public,
unauthenticated link (**view.html?token=...**) that shows just that one
image/reel/video and its prompt — anyone with the link can see it without
an account. Useful for showing a client or teammate one result without
giving them access to your whole history. The same optional-email setup
above applies here too, though the button as built just copies a link;
wiring "email this link to X" as a one-click send from history.html would
reuse the same `mailer.js` module and is a small follow-up if you want it.

## Neural voice (not the robotic browser one)

The browser's built-in text-to-speech (used for spoken announcements) sounds
robotic — that's a limitation of the free, built-in engine, not something
fixable with more code. For a genuinely natural voice, the voice settings
panel (the speaker icon next to the mic) lets a user **record or upload a
6+ second voice sample**, which gets cloned by
[xtts-v2](https://replicate.com/lucataco/xtts-v2) — an open-source neural
TTS model (Coqui XTTS-v2), run through the same Replicate account already
used for image/reel/video generation. No new company, no new billing
account.

- Set `TTS_MODEL` in `server/.env` (a working default is already in
  `.env.example`) to turn this on.
- If no sample is recorded, or the selected language isn't one of the 17
  xtts-v2 supports (notably **not** Marathi), announcements fall back
  automatically to the browser's own voice — always works, just more
  robotic.
- The voice sample lives in the browser's `localStorage`, not on the
  server — nothing about a user's recorded voice is stored server-side in
  this starter.

## Voice input & commands

Works entirely on the browser's built-in Web Speech API — no server, no API
key, but only reliable in Chrome and Edge (the mic button stays hidden in
browsers that don't support it). Click the mic, speak in any of ~12
supported languages, and it fills the prompt box — unless it recognizes one
of a few real commands first ("switch to video mode", "generate", "try
again", "what went wrong"), which trigger the action directly instead.

## Sharing to social platforms

Every generated result now gets a row of share icons. These vary in how much
they can actually do, because the platforms differ:

- **Facebook, X, LinkedIn, WhatsApp** — open that platform's own "share this
  link" page directly, pre-filled with the result's URL and prompt.
- **Native share** (the icon with the branching dots) — uses the browser's
  built-in share sheet where supported (mainly mobile, and some desktop
  browsers). This is the one that can hand off directly to Instagram or
  YouTube's own apps, since it's the OS doing the handoff, not a web link.
- **Instagram, YouTube** — neither platform provides a "share this URL from
  another site" link for third parties. Clicking their icons downloads the
  generated file and tells the user to post it from within that app
  themselves. This is a real platform limitation, not something fixable with
  more code — the only way around it is the full OAuth "connect your
  account" integration described below, which posts through their official
  APIs instead of a share link.

## Connecting the frontend to the real backend

In `public/index.html`, the `goBtn` click handler currently calls
`runResolveAnimation()` directly. Replace that with a `fetch('/api/generate', {...})`
call, and use the animation as a loading state while you wait for the
response — the pieces are already there, they just need to be wired together
once you have a provider key and want real output instead of the demo.

## What a real launch still needs (roadmap)

This starter now covers accounts and the core generation loop. Before
charging real users, you'll also want:

- **A real database** — swap `server/db.js`'s JSON file for Postgres/MySQL
  (see above).
- **Real billing** — the pricing page is static; connect Stripe (or similar)
  and meter each account's generation count against its plan.
- **Persistent sessions** — swap `express-session`'s in-memory store for
  something that survives a restart (e.g. `connect-pg-simple` once you're on
  a real database).
- **Storage** — generated files should be saved somewhere permanent (e.g. S3
  or Cloudflare R2) rather than relying on the provider's temporary URLs.
- **Content moderation** — a prompt filter or the provider's built-in safety
  checks, since this is open text input.
- **Email verification / password reset** — signup currently trusts any
  email address; there's no "forgot password" flow yet.
- **Hosting** — the frontend + backend here can deploy as-is to Render,
  Railway, or Fly.io; static hosts like Vercel work too if you move the
  Express routes to serverless functions.

## Deploying to Render

1. **Push this project to GitHub** (see below if you haven't done this yet).
2. On [render.com](https://render.com), **New +** → **Web Service** → connect
   your GitHub account → pick the `resolve-ai-studio` repo.
3. Configure the service:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Instance Type:** Free is fine to start
4. Under **Environment**, add every variable from your local
   `server/.env` — `REPLICATE_API_TOKEN`, `IMAGE_MODEL`, `REEL_MODEL`,
   `VIDEO_MODEL`, `TTS_MODEL`, `SESSION_SECRET`, and the `SMTP_*` ones if
   you're using real email. Render sets `PORT` for you automatically — you
   don't need to add it.
5. Deploy. Render gives you a live URL (something like
   `resolve-ai-studio.onrender.com`) once the build finishes.

### A real limitation to know about before relying on this

`server/db.js` is a JSON file on local disk (see the note at the top of that
file). Render's free/standard web services have an **ephemeral
filesystem** — it gets wiped on every redeploy, and can also reset on a
restart. In practice that means: **every time you push an update, all
signups, teams, invites, and history disappear.**

This is fine for showing the site to people or testing the flow end to end,
but not fine the moment you have real users you don't want to lose. Two ways
to fix it, in order of effort:

- **Quick:** add a Render **persistent disk** (a paid add-on) and point
  `DB_PATH` in `server/db.js` at a path on that disk — survives redeploys,
  but still not a real database (no concurrent-write safety, no querying).
- **Right:** move to a real hosted database — Render has one-click
  **PostgreSQL** — and swap `server/db.js`'s internals for it (the rest of
  the app calls a small, fixed set of functions from that file, so this is
  a contained change, not a rewrite).

## Pushing this to GitHub for the first time

If this project isn't in a Git repo yet:

```
cd C:\Ai\resolve-ai-studio\ai-studio
git init
git add .
git commit -m "Initial commit"
```

Then create an empty repo on github.com (don't initialize it with a
README — you already have one), and:

```
git remote add origin https://github.com/<your-username>/resolve-ai-studio.git
git branch -M main
git push -u origin main
```

The `.gitignore` in this project already excludes `server/.env` and
`data/db.json` — your API tokens and any local user data won't be pushed.
Double-check this before your first push if you're unsure:
`git status` should NOT list `server/.env` as a file to be committed.
