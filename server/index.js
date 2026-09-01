// Resolve — backend
// A small Express server that takes a text prompt and calls an AI generation
// provider (Replicate, by default) to create one of three distinct content
// types:
//   - image  — a single still image
//   - reel   — a short vertical clip (9:16, a few seconds — Instagram Reels /
//              TikTok / Shorts style)
//   - video  — a longer, widescreen (16:9) clip for general/long-form use
// Each has its own function below and its own model configured via env vars,
// since reel-style and long-form video models tend to differ (short-form
// models optimize for quick, punchy generation; long-form models allow
// longer durations and more cinematic control).
//
// Why Replicate to start: one API key gives you access to many hosted models
// across all three categories, it's pay-per-use with no monthly minimum, and
// swapping models later is just changing a string — good for getting a real
// product live before you know which model your users prefer. You can swap
// this out for OpenAI, Stability, Runway, fal.ai, etc. later; only the
// functions below (`createImage`, `createReel`, `createVideo`) would need
// to change.

const path = require('path');
// Explicitly point at server/.env — dotenv's default config() only looks in
// process.cwd(), which is wherever `npm start` was run FROM (the project
// root), not necessarily this file's own folder. Without this, a correctly
// filled-in server/.env can be silently ignored.
require('dotenv').config({ path: path.join(__dirname, '.env') });
const express = require('express');
const multer = require('multer');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('./db');
const fetch = global.fetch; // Node 18+ has fetch built in

const app = express();
// Default body limit (100kb) is too small for a base64 voice-sample data URI
// sent to /api/speak — raised to 10mb to cover that without affecting the
// other JSON routes, which stay tiny.
app.use(express.json({ limit: '10mb' }));

// Sessions identify who's logged in across requests via a cookie. The
// MemoryStore below (express-session's default) is fine for a single-process
// starter — it's wiped whenever the server restarts, which just means
// everyone gets logged out. For real deployment behind multiple server
// processes, swap in a persistent store (e.g. connect-pg-simple once you've
// also moved off db.js to a real database).
app.use(session({
  secret: process.env.SESSION_SECRET || 'dev-only-secret-change-me',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 }, // 30 days
}));

app.use(express.static(path.join(__dirname, '..', 'public')));

// ---- auth ----
app.post('/api/auth/signup', async (req, res) => {
  const { name, email, password, referralCode } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are all required.' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters.' });
  }
  if (db.findUserByEmail(email)) {
    return res.status(409).json({ error: 'An account with that email already exists.' });
  }
  const passwordHash = await bcrypt.hash(password, 10);
  const user = db.createUser({ name, email, passwordHash });
  req.session.userId = user.id;

  // A referral code is entirely optional and never blocks signup — a
  // mistyped or missing code just means no bonus, not an error.
  let referralApplied = false;
  if (referralCode && typeof referralCode === 'string') {
    const referrer = db.findUserByReferralCode(referralCode.trim().toUpperCase());
    if (referrer) {
      db.updateUser(user.id, { referredBy: referrer.id });
      db.addCredits(user.id, REFERRAL_BONUS_NEW_USER);
      db.creditReferralBonus(referrer.id, REFERRAL_BONUS_REFERRER);
      referralApplied = true;
    }
  }

  const finalUser = db.findUserById(user.id);
  res.json({ user: db.toPublicUser(finalUser), referralApplied, referralBonus: referralApplied ? REFERRAL_BONUS_NEW_USER : 0 });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body || {};
  const user = email ? db.findUserByEmail(email) : null;
  const ok = user && await bcrypt.compare(password || '', user.passwordHash);
  if (!ok) {
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }
  req.session.userId = user.id;
  res.json({ user: db.toPublicUser(user) });
});

app.post('/api/auth/logout', (req, res) => {
  req.session.destroy(() => res.json({ ok: true }));
});

app.get('/api/auth/me', (req, res) => {
  if (!req.session.userId) return res.status(401).json({ error: 'Not signed in.' });
  const user = db.findUserById(req.session.userId);
  if (!user) return res.status(401).json({ error: 'Not signed in.' });
  res.json({ user: db.toPublicUser(user) });
});

app.post('/api/auth/profile', requireAuth, (req, res) => {
  const { name } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Name is required.' });
  const user = db.updateUser(req.session.userId, { name: name.trim() });
  res.json({ user: db.toPublicUser(user) });
});

app.post('/api/auth/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  const user = db.findUserById(req.session.userId);
  const ok = user && await bcrypt.compare(currentPassword || '', user.passwordHash);
  if (!ok) return res.status(401).json({ error: 'Current password is incorrect.' });
  if (!newPassword || newPassword.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters.' });
  }
  const passwordHash = await bcrypt.hash(newPassword, 10);
  db.updateUser(user.id, { passwordHash });
  res.json({ ok: true });
});

// ---- history ----
app.get('/api/history', requireAuth, (req, res) => {
  const user = db.findUserById(req.session.userId);
  const items = db.getHistoryFor(req.session.userId, user?.teamId).map(g => ({
    ...g,
    mine: g.userId === user.id,
    creatorName: g.userId === user.id ? null : (db.findUserById(g.userId)?.name || 'Teammate'),
  }));
  res.json({ items });
});

function requireAuth(req, res, next){
  if (!req.session.userId) return res.status(401).json({ error: 'Not signed in.' });
  next();
}

const mailer = require('./mailer');

// ---- teams (company-level shared workspace) ----
// A user belongs to at most one team in this starter. The owner can invite
// people by email; everyone on the team sees everyone else's generations in
// their shared history (see getHistoryFor in db.js).

app.post('/api/teams', requireAuth, (req, res) => {
  const { name } = req.body || {};
  if (!name || !name.trim()) return res.status(400).json({ error: 'Team name is required.' });
  const user = db.findUserById(req.session.userId);
  if (user.teamId) return res.status(409).json({ error: 'You are already on a team. Leave it first to create a new one.' });
  const team = db.createTeam(name.trim(), user.id);
  res.json({ team });
});

app.get('/api/teams/me', requireAuth, (req, res) => {
  const user = db.findUserById(req.session.userId);
  if (!user.teamId) return res.json({ team: null });
  const team = db.findTeamById(user.teamId);
  const members = db.getTeamMembers(team.id).map(db.toPublicUser);
  const pendingInvites = user.teamRole === 'owner' ? db.getPendingInvites(team.id) : [];
  res.json({ team, members, myRole: user.teamRole, pendingInvites });
});

app.post('/api/teams/invite', requireAuth, async (req, res) => {
  const { email } = req.body || {};
  if (!email || !email.trim()) return res.status(400).json({ error: 'An email address is required.' });
  const user = db.findUserById(req.session.userId);
  if (!user.teamId || user.teamRole !== 'owner') {
    return res.status(403).json({ error: 'Only the team owner can invite people.' });
  }
  const team = db.findTeamById(user.teamId);
  const invite = db.createInvite({ teamId: team.id, email: email.trim(), role: 'member', invitedBy: user.id });

  const link = `${req.protocol}://${req.get('host')}/accept-invite.html?token=${invite.token}`;
  const mail = await mailer.sendMail({
    to: invite.email,
    subject: `${user.name} invited you to join ${team.name} on Resolve`,
    text: `${user.name} invited you to join the "${team.name}" team on Resolve.\n\nJoin here: ${link}\n\nIf you don't have an account yet, you'll be asked to create one with this email address first.`,
    html: `<p>${user.name} invited you to join the "<b>${team.name}</b>" team on Resolve.</p><p><a href="${link}">Join the team</a></p><p>If you don't have an account yet, you'll be asked to create one with this email address first.</p>`,
  });

  res.json({ invite, link, emailSent: mail.sent });
});

app.post('/api/teams/cancel-invite', requireAuth, (req, res) => {
  const { inviteId } = req.body || {};
  const user = db.findUserById(req.session.userId);
  if (!user.teamId || user.teamRole !== 'owner') {
    return res.status(403).json({ error: 'Only the team owner can manage invites.' });
  }
  db.deleteInvite(inviteId);
  res.json({ ok: true });
});

app.post('/api/teams/accept-invite', requireAuth, (req, res) => {
  const { token } = req.body || {};
  const invite = token ? db.findInviteByToken(token) : null;
  if (!invite || invite.acceptedAt) {
    return res.status(404).json({ error: 'This invite link is invalid or has already been used.' });
  }
  const user = db.findUserById(req.session.userId);
  if (user.email.toLowerCase() !== invite.email.toLowerCase()) {
    return res.status(403).json({ error: `This invite was sent to ${invite.email} — sign in with that email to accept it.` });
  }
  if (user.teamId) {
    return res.status(409).json({ error: 'You are already on a team. Leave it first to accept a new invite.' });
  }
  db.setUserTeam(user.id, invite.teamId, 'member');
  db.markInviteAccepted(token);
  const team = db.findTeamById(invite.teamId);
  res.json({ team });
});

app.post('/api/teams/remove-member', requireAuth, (req, res) => {
  const { userId } = req.body || {};
  const user = db.findUserById(req.session.userId);
  if (!user.teamId || user.teamRole !== 'owner') {
    return res.status(403).json({ error: 'Only the team owner can remove members.' });
  }
  if (userId === user.id) return res.status(400).json({ error: "Use 'leave team' to remove yourself." });
  const target = db.findUserById(userId);
  if (!target || target.teamId !== user.teamId) {
    return res.status(404).json({ error: 'That person is not on your team.' });
  }
  db.removeUserFromTeam(userId);
  res.json({ ok: true });
});

app.post('/api/teams/leave', requireAuth, (req, res) => {
  const user = db.findUserById(req.session.userId);
  if (!user.teamId) return res.status(400).json({ error: 'You are not on a team.' });
  if (user.teamRole === 'owner' && db.getTeamMembers(user.teamId).length > 1) {
    return res.status(400).json({ error: 'Remove or wait for other members to leave before leaving as owner, or remove them first.' });
  }
  db.removeUserFromTeam(user.id);
  res.json({ ok: true });
});

// ---- credits & payment (Razorpay) ----
const RAZORPAY_KEY_ID = process.env.RAZORPAY_KEY_ID || '';
const RAZORPAY_KEY_SECRET = process.env.RAZORPAY_KEY_SECRET || '';
const razorpayConfigured = Boolean(RAZORPAY_KEY_ID && RAZORPAY_KEY_SECRET);

let razorpayInstance = null;
if (razorpayConfigured) {
  const Razorpay = require('razorpay');
  razorpayInstance = new Razorpay({ key_id: RAZORPAY_KEY_ID, key_secret: RAZORPAY_KEY_SECRET });
}

app.get('/api/credits/me', requireAuth, (req, res) => {
  const user = db.findUserById(req.session.userId);
  res.json({ credits: user.credits || 0, costs: CREDIT_COSTS });
});

app.get('/api/referrals/me', requireAuth, (req, res) => {
  const user = db.findUserById(req.session.userId);
  const referred = db.getReferralsForUser(user.id);
  res.json({
    code: user.referralCode,
    referredCount: referred.length,
    creditsEarned: user.referralCreditsEarned || 0,
    referred,
    bonusPerReferral: REFERRAL_BONUS_REFERRER,
    newUserBonus: REFERRAL_BONUS_NEW_USER,
  });
});

app.get('/api/payments/config', (req, res) => {
  res.json({
    configured: razorpayConfigured,
    keyId: razorpayConfigured ? RAZORPAY_KEY_ID : null,
    testRechargeAllowed: allowTestRecharge,
  });
});

// Step 1 of the real flow: create a Razorpay order for the amount BEFORE
// any payment happens. We record it ourselves (db.createPaymentOrder) so
// that when the client reports a completed payment back to us, we check
// against what WE said the order was for — never what the client claims.
app.post('/api/payments/create-order', requireAuth, async (req, res) => {
  if (!razorpayConfigured) {
    return res.status(503).json({ error: 'Payment isn\u2019t configured on this server yet.' });
  }
  const amount = Number((req.body || {}).amountRupees);
  if (!amount || amount <= 0) {
    return res.status(400).json({ error: 'A positive rupee amount is required.' });
  }
  try {
    const order = await razorpayInstance.orders.create({
      amount: Math.round(amount * 100), // Razorpay wants paise, not rupees
      currency: 'INR',
      receipt: `resolve_${req.session.userId}_${Date.now()}`,
    });
    db.createPaymentOrder({ orderId: order.id, userId: req.session.userId, amountRupees: amount });
    res.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId: RAZORPAY_KEY_ID });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Could not create payment order.' });
  }
});

// Step 2: the browser reports back what Razorpay's checkout gave it. This
// is the security-critical step — the payment isn't trusted until the
// signature checks out against OUR key_secret, proving Razorpay (and only
// Razorpay) actually produced it for THIS order and payment pair.
app.post('/api/payments/verify', requireAuth, (req, res) => {
  if (!razorpayConfigured) {
    return res.status(503).json({ error: 'Payment isn\u2019t configured on this server yet.' });
  }
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body || {};
  if (!razorpay_order_id || !razorpay_payment_id || !razorpay_signature) {
    return res.status(400).json({ error: 'Missing payment details.' });
  }

  const order = db.findPaymentOrder(razorpay_order_id);
  if (!order || order.userId !== req.session.userId) {
    return res.status(404).json({ error: 'No matching order for this account.' });
  }
  if (order.credited) {
    // Already processed (e.g. a duplicate callback) — return the same
    // result again rather than crediting twice or erroring.
    return res.json({ credits: db.findUserById(req.session.userId).credits, added: order.creditsAdded, alreadyProcessed: true });
  }

  const expectedSignature = crypto
    .createHmac('sha256', RAZORPAY_KEY_SECRET)
    .update(`${razorpay_order_id}|${razorpay_payment_id}`)
    .digest('hex');
  if (expectedSignature !== razorpay_signature) {
    return res.status(400).json({ error: 'Payment could not be verified.' });
  }

  const creditsToAdd = creditsForRupees(order.amountRupees);
  const user = db.addCredits(req.session.userId, creditsToAdd);
  db.markPaymentCredited(razorpay_order_id, creditsToAdd);
  res.json({ credits: user.credits, added: creditsToAdd });
});

// Direct, unverified recharge — no real money checked at all. This only
// ever existed to test the credit system (balances, deduction, blocking at
// zero) before Razorpay was wired in. Once real keys are configured, it's
// disabled outright: leaving it live alongside real payment would let
// anyone grant themselves free credits by calling it directly.
// Test-only recharge, for exercising the credit system (balances,
// deduction, blocking at zero) without a real payment. This is OFF by
// default and stays off unless explicitly enabled — deliberately not
// tied to "Razorpay isn't configured", since forgetting to set Razorpay
// keys on a host is exactly the kind of accident that should never
// result in free credits. To use it locally, set ALLOW_TEST_RECHARGE=true
// in server/.env. There is no default under which this grants credits
// without that explicit flag.
const allowTestRecharge = process.env.ALLOW_TEST_RECHARGE === 'true';

app.post('/api/credits/recharge', requireAuth, (req, res) => {
  if (!allowTestRecharge) {
    return res.status(403).json({
      error: razorpayConfigured
        ? 'Direct recharge is disabled now that real payment is configured. Use the checkout flow instead.'
        : 'Payment isn\u2019t set up on this server yet — recharging isn\u2019t available.',
    });
  }
  const { amountRupees } = req.body || {};
  const amount = Number(amountRupees);
  if (!amount || amount <= 0) {
    return res.status(400).json({ error: 'A positive rupee amount is required.' });
  }
  const creditsToAdd = creditsForRupees(amount);
  const user = db.addCredits(req.session.userId, creditsToAdd);
  res.json({ credits: user.credits, added: creditsToAdd, demoMode: true });
});

// Bonus tiers for larger top-ups — computed here, server-side, and nowhere
// else. The client only ever sends a rupee amount; it never gets to say
// how many credits that should be worth. Mirror this exact logic in the
// frontend's live preview so the number shown matches what's actually
// granted, but the frontend's copy is just for display — this function is
// what actually decides.
function creditsForRupees(amount){
  const base = amount * 10; // 1 credit = ₹0.10
  if (amount >= 1000) return Math.round(base * 1.15);
  if (amount >= 500) return Math.round(base * 1.10);
  return Math.round(base);
}

// ---- per-item share links ----
app.post('/api/share/:generationId', requireAuth, (req, res) => {
  const generation = db.findGenerationById(Number(req.params.generationId));
  const user = db.findUserById(req.session.userId);
  if (!generation) return res.status(404).json({ error: 'Not found.' });
  const canAccess = generation.userId === user.id || (user.teamId && generation.teamId === user.teamId);
  if (!canAccess) return res.status(403).json({ error: "You don't have access to this generation." });

  const share = db.createShareLink(generation.id);
  const link = `${req.protocol}://${req.get('host')}/view.html?token=${share.token}`;
  res.json({ link });
});

// Public — no login required. Anyone with the link can view this one result.
app.get('/api/share/:token', (req, res) => {
  const share = db.findShareByToken(req.params.token);
  if (!share) return res.status(404).json({ error: 'This share link is invalid or has expired.' });
  const generation = db.findGenerationById(share.generationId);
  if (!generation) return res.status(404).json({ error: 'This shared item no longer exists.' });
  const { userId, teamId, ...safe } = generation; // don't leak internal ids
  res.json({ item: safe });
});

// Reference image uploads (for image-to-image / image-guided reel & video
// generation) are kept in memory and converted to a base64 data URI below —
// fine for a starter build; swap for disk/S3 storage if references get large
// or you want to keep a permanent copy per user.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024 } });

const REPLICATE_API_TOKEN = process.env.REPLICATE_API_TOKEN;

// Model identifiers — for OFFICIAL models (marked "Official" on Replicate,
// like black-forest-labs/flux-2-flex) just use "owner/model-name", no
// version hash needed. For COMMUNITY models, append ":<version_id>" — find
// that id on the model's page under the API tab's code sample, or via
// GET https://api.replicate.com/v1/models/{owner}/{name}/versions.
const IMAGE_MODEL = process.env.IMAGE_MODEL || '';
const REEL_MODEL = process.env.REEL_MODEL || '';
const VIDEO_MODEL = process.env.VIDEO_MODEL || '';

// Neural text-to-speech, for spoken announcements ("your image is ready",
// error messages read aloud) — a genuinely different-sounding voice from
// the browser's free built-in one. lucataco/xtts-v2 is an open-source,
// community-hosted model (Coqui XTTS-v2) that clones a voice from a short
// (6s+) reference clip the user supplies, then speaks arbitrary text in it.
// It's a community model, so this needs the pinned version — the value
// below (visible on the model's own Replicate page) was current as of this
// writing; check replicate.com/lucataco/xtts-v2/versions if it's changed.
const TTS_MODEL = process.env.TTS_MODEL || '';

// Credit costs per generation — matches the researched retail pricing
// (1 credit = ₹0.10). These are deliberately NOT proportional to raw
// provider cost alone; they include margin, same as the pricing page.
const CREDIT_COSTS = { image: 50, reel: 1000, video: 3500 };

// Refer & earn: the referrer gets a flat bonus once their code is used at
// signup; the new user gets extra starting credits on top of the normal
// free allowance, as an incentive to actually use a code instead of
// signing up directly.
const REFERRAL_BONUS_REFERRER = 200;
const REFERRAL_BONUS_NEW_USER = 100;

async function runReplicate(model, input) {
  if (!REPLICATE_API_TOKEN) {
    throw new Error('Missing REPLICATE_API_TOKEN. Add it to server/.env — see README.md.');
  }
  if (!model) {
    throw new Error('Missing model identifier. Set IMAGE_MODEL, REEL_MODEL, or VIDEO_MODEL in server/.env.');
  }

  // 1. Kick off a prediction. The "version" field accepts three formats:
  //    "owner/name" (official models), "owner/name:version_id" (community
  //    models), or a bare 64-char version_id.
  const startRes = await fetch('https://api.replicate.com/v1/predictions', {
    method: 'POST',
    headers: {
      Authorization: `Token ${REPLICATE_API_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ version: model, input }),
  });
  const start = await startRes.json();
  if (!startRes.ok) {
    throw new Error(start?.detail || 'Failed to start generation');
  }

  // 2. Poll until it finishes (simple approach — fine for a first version;
  // swap for webhooks later if you want to avoid holding the connection open)
  let prediction = start;
  const pollUrl = prediction.urls.get;
  while (prediction.status === 'starting' || prediction.status === 'processing') {
    await new Promise(r => setTimeout(r, 1500));
    const pollRes = await fetch(pollUrl, {
      headers: { Authorization: `Token ${REPLICATE_API_TOKEN}` },
    });
    prediction = await pollRes.json();
  }

  if (prediction.status !== 'succeeded') {
    throw new Error(prediction.error || `Generation ${prediction.status}`);
  }

  return prediction.output; // usually a URL string, or array of URLs
}

async function createImage(prompt, referenceDataUri) {
  const output = await runReplicate(IMAGE_MODEL, {
    prompt,
    // model-specific params (aspect ratio, steps, etc.) go here —
    // check the model's page on Replicate for its exact input schema.
    // Most image models accept a reference under "image" or "image_prompt" —
    // check the specific model's schema and rename this field if needed.
    ...(referenceDataUri ? { image: referenceDataUri } : {}),
  });
  return Array.isArray(output) ? output[0] : output;
}

async function createReel(prompt, referenceDataUri) {
  const output = await runReplicate(REEL_MODEL, {
    prompt,
    // most video models expose an aspect_ratio or width/height field —
    // check the specific model's schema on Replicate and set it here,
    // e.g. aspect_ratio: "9:16", so output comes out reel-shaped.
    aspect_ratio: '9:16',
    // many image-to-video models take the reference as "image" or
    // "start_image" — check the specific model's schema and rename if needed.
    ...(referenceDataUri ? { image: referenceDataUri } : {}),
  });
  return Array.isArray(output) ? output[0] : output;
}

async function createVideo(prompt, referenceDataUri) {
  const output = await runReplicate(VIDEO_MODEL, {
    prompt,
    // widescreen, general/long-form orientation — the opposite of the
    // reel's 9:16. Some models also expose a duration/num_frames field;
    // set that here too once you know the specific model's schema.
    aspect_ratio: '16:9',
    ...(referenceDataUri ? { image: referenceDataUri } : {}),
  });
  return Array.isArray(output) ? output[0] : output;
}

// xtts-v2's own input schema (confirmed against its Replicate page): text,
// speaker (a reference audio file/URL/data URI), language (a short code —
// "en", "hi", etc., NOT "en-US"). It supports 17 languages; notably it does
// NOT include Marathi, so callers should fall back to something else for
// languages it doesn't cover.
async function createSpeech(text, language, speakerDataUri) {
  const output = await runReplicate(TTS_MODEL, {
    text,
    language,
    speaker: speakerDataUri,
  });
  return Array.isArray(output) ? output[0] : output;
}

app.post('/api/generate', requireAuth, upload.single('reference'), async (req, res) => {
  const { prompt, mode } = req.body || {};
  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'A text prompt is required.' });
  }
  if (mode !== 'image' && mode !== 'reel' && mode !== 'video') {
    return res.status(400).json({ error: 'mode must be "image", "reel", or "video".' });
  }

  const user = db.findUserById(req.session.userId);
  const cost = CREDIT_COSTS[mode];
  if ((user.credits || 0) < cost) {
    return res.status(402).json({
      error: `Not enough credits — ${mode} costs ${cost} credits, you have ${user.credits || 0}. Top up on the pricing page.`,
      code: 'insufficient_credits',
    });
  }

  // If the user attached a reference image, turn it into a data URI —
  // Replicate (and most providers) accept these directly as an "image" input.
  let referenceDataUri = null;
  if (req.file) {
    referenceDataUri = `data:${req.file.mimetype};base64,${req.file.buffer.toString('base64')}`;
  }

  try {
    let url;
    if (mode === 'image') url = await createImage(prompt, referenceDataUri);
    else if (mode === 'reel') url = await createReel(prompt, referenceDataUri);
    else url = await createVideo(prompt, referenceDataUri);

    // Only deduct on a SUCCESSFUL generation — a failed request (bad
    // token, provider error) shouldn't cost the user anything.
    const updatedUser = db.deductCredits(user.id, cost);

    const record = db.addGeneration({
      userId: req.session.userId,
      teamId: user.teamId || null,
      mode, prompt, url,
      referenceUsed: !!referenceDataUri,
    });

    res.json({ url, generationId: record.id, creditsRemaining: updatedUser?.credits ?? user.credits });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || 'Generation failed.' });
  }
});

app.post('/api/speak', async (req, res) => {
  const { text, language, speaker } = req.body || {};
  if (!text || typeof text !== 'string') {
    return res.status(400).json({ error: 'Text to speak is required.' });
  }
  if (!speaker) {
    return res.status(400).json({ error: 'A reference voice sample is required for neural speech.' });
  }
  try {
    const url = await createSpeech(text, language || 'en', speaker);
    res.json({ url });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: err.message || 'Speech generation failed.' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    providerConfigured: Boolean(REPLICATE_API_TOKEN && IMAGE_MODEL),
    ttsConfigured: Boolean(REPLICATE_API_TOKEN && TTS_MODEL),
  });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Resolve server running on http://localhost:${PORT}`));
