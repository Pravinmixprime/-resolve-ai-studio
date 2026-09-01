// Resolve — tiny file-based data store.
//
// Why not a "real" database yet: this starter is meant to run with zero
// setup beyond `npm install` — no separate database server to install, no
// native compilation (which trips people up on Windows especially). It's a
// JSON file on disk, read/written synchronously. That's genuinely fine for
// early development and a first handful of users; it is NOT fine at real
// scale (concurrent writes can race, the whole file loads into memory,
// there's no query engine, and a team invite race could double-join
// someone). When you have real signups, swap this module for Postgres/MySQL
// (e.g. via Prisma) — every function below has a single clear job, so the
// call sites elsewhere in the server won't need to change much, only this
// file's internals.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DB_PATH = path.join(__dirname, '..', 'data', 'db.json');

function readDb(){
  try {
    const raw = fs.readFileSync(DB_PATH, 'utf-8');
    const data = JSON.parse(raw);
    // Fill in collections added after some databases already existed on
    // disk, so an older db.json doesn't crash the newer code.
    data.teams ||= [];
    data.teamInvites ||= [];
    data.shareLinks ||= [];
    data.paymentOrders ||= [];
    return data;
  } catch {
    return { users: [], generations: [], teams: [], teamInvites: [], shareLinks: [], paymentOrders: [] };
  }
}

function writeDb(data){
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function nextId(items){
  return items.length ? Math.max(...items.map(i => i.id)) + 1 : 1;
}

function makeToken(){
  return crypto.randomBytes(24).toString('hex');
}

// ---- users ----
function findUserByEmail(email){
  const db = readDb();
  return db.users.find(u => u.email.toLowerCase() === email.toLowerCase()) || null;
}

function findUserById(id){
  const db = readDb();
  return db.users.find(u => u.id === id) || null;
}

function generateReferralCode(){
  const db = readDb();
  let code;
  do {
    code = crypto.randomBytes(4).toString('hex').toUpperCase(); // 8 chars, e.g. "A1B2C3D4"
  } while (db.users.some(u => u.referralCode === code));
  return code;
}

function createUser({ name, email, passwordHash }){
  const db = readDb();
  const user = {
    id: nextId(db.users),
    name,
    email,
    passwordHash,
    plan: 'free',
    credits: 250, // matches the Free plan's monthly allowance
    referralCode: generateReferralCode(),
    referredBy: null,          // another user's id, if they signed up via a referral link
    referralCreditsEarned: 0,  // running total this user has earned by referring others
    teamId: null,   // a user belongs to at most one team in this starter
    teamRole: null, // 'owner' | 'member', meaningful only when teamId is set
    createdAt: new Date().toISOString(),
  };
  db.users.push(user);
  writeDb(db);
  return user;
}

function updateUser(id, patch){
  const db = readDb();
  const user = db.users.find(u => u.id === id);
  if (!user) return null;
  Object.assign(user, patch);
  writeDb(db);
  return user;
}

// ---- credits ----
// Deducts if (and only if) the balance covers it — returns the updated user,
// or null if the balance was insufficient (nothing is deducted in that case).
function deductCredits(userId, amount){
  const db = readDb();
  const user = db.users.find(u => u.id === userId);
  if (!user || (user.credits || 0) < amount) return null;
  user.credits -= amount;
  writeDb(db);
  return user;
}

function addCredits(userId, amount){
  const db = readDb();
  const user = db.users.find(u => u.id === userId);
  if (!user) return null;
  user.credits = (user.credits || 0) + amount;
  writeDb(db);
  return user;
}

// ---- referrals ----
function findUserByReferralCode(code){
  const db = readDb();
  return db.users.find(u => u.referralCode === code) || null;
}

// Credits the referrer and records the running total in one write.
function creditReferralBonus(referrerId, amount){
  const db = readDb();
  const user = db.users.find(u => u.id === referrerId);
  if (!user) return null;
  user.credits = (user.credits || 0) + amount;
  user.referralCreditsEarned = (user.referralCreditsEarned || 0) + amount;
  writeDb(db);
  return user;
}

function getReferralsForUser(userId){
  const db = readDb();
  return db.users
    .filter(u => u.referredBy === userId)
    .map(u => ({ name: u.name, joinedAt: u.createdAt }));
}

// ---- payment orders (Razorpay) ----
// A record created the moment we ask Razorpay for an order, BEFORE the user
// pays. This is what verification checks against — the amount and user come
// from here, never from anything the client claims when it reports the
// payment back. Also gives us idempotency: `credited` stops a replayed or
// double-submitted verification from granting credits twice.
function createPaymentOrder({ orderId, userId, amountRupees }){
  const db = readDb();
  db.paymentOrders ||= [];
  const record = { orderId, userId, amountRupees, credited: false, createdAt: new Date().toISOString() };
  db.paymentOrders.push(record);
  writeDb(db);
  return record;
}

function findPaymentOrder(orderId){
  const db = readDb();
  return (db.paymentOrders || []).find(o => o.orderId === orderId) || null;
}

function markPaymentCredited(orderId, creditsAdded){
  const db = readDb();
  const order = (db.paymentOrders || []).find(o => o.orderId === orderId);
  if (!order) return null;
  order.credited = true;
  order.creditsAdded = creditsAdded;
  writeDb(db);
  return order;
}

// ---- teams (company/workspace-level multi-user access) ----
function createTeam(name, ownerId){
  const db = readDb();
  const team = { id: nextId(db.teams), name, ownerId, createdAt: new Date().toISOString() };
  db.teams.push(team);
  const owner = db.users.find(u => u.id === ownerId);
  if (owner) { owner.teamId = team.id; owner.teamRole = 'owner'; }
  writeDb(db);
  return team;
}

function findTeamById(id){
  const db = readDb();
  return db.teams.find(t => t.id === id) || null;
}

function updateTeam(id, patch){
  const db = readDb();
  const team = db.teams.find(t => t.id === id);
  if (!team) return null;
  Object.assign(team, patch);
  writeDb(db);
  return team;
}

function getTeamMembers(teamId){
  const db = readDb();
  return db.users.filter(u => u.teamId === teamId);
}

function setUserTeam(userId, teamId, role){
  const db = readDb();
  const user = db.users.find(u => u.id === userId);
  if (!user) return null;
  user.teamId = teamId;
  user.teamRole = role;
  writeDb(db);
  return user;
}

// A member's own generations stay theirs on the way out, but their team
// membership ends — used for both "leave team" and "owner removes member".
function removeUserFromTeam(userId){
  return setUserTeam(userId, null, null);
}

// ---- team invites (join-by-email) ----
function createInvite({ teamId, email, role, invitedBy }){
  const db = readDb();
  const invite = {
    id: nextId(db.teamInvites),
    teamId, email, role, invitedBy,
    token: makeToken(),
    createdAt: new Date().toISOString(),
    acceptedAt: null,
  };
  db.teamInvites.push(invite);
  writeDb(db);
  return invite;
}

function findInviteByToken(token){
  const db = readDb();
  return db.teamInvites.find(i => i.token === token) || null;
}

function markInviteAccepted(token){
  const db = readDb();
  const invite = db.teamInvites.find(i => i.token === token);
  if (!invite) return null;
  invite.acceptedAt = new Date().toISOString();
  writeDb(db);
  return invite;
}

function getPendingInvites(teamId){
  const db = readDb();
  return db.teamInvites.filter(i => i.teamId === teamId && !i.acceptedAt);
}

function deleteInvite(id){
  const db = readDb();
  db.teamInvites = db.teamInvites.filter(i => i.id !== id);
  writeDb(db);
}

// ---- generation history ----
function addGeneration({ userId, teamId, mode, prompt, url, referenceUsed }){
  const db = readDb();
  const record = {
    id: nextId(db.generations),
    userId,
    teamId: teamId || null, // snapshot of the creator's team at the time
    mode,
    prompt,
    url,
    referenceUsed: !!referenceUsed,
    createdAt: new Date().toISOString(),
  };
  db.generations.push(record);
  writeDb(db);
  return record;
}

function findGenerationById(id){
  const db = readDb();
  return db.generations.find(g => g.id === id) || null;
}

// A user's history is their own generations, plus every generation made by
// anyone on their current team (if they're on one) — that's the "shared
// company workspace" behavior.
function getHistoryFor(userId, teamId){
  const db = readDb();
  return db.generations
    .filter(g => g.userId === userId || (teamId && g.teamId === teamId))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
}

// ---- per-item share links (view a single result via a public link) ----
function createShareLink(generationId){
  const db = readDb();
  // Reuse an existing link for the same generation rather than minting a
  // new one every time someone clicks "share".
  const existing = db.shareLinks.find(s => s.generationId === generationId);
  if (existing) return existing;
  const link = {
    id: nextId(db.shareLinks),
    generationId,
    token: makeToken(),
    createdAt: new Date().toISOString(),
  };
  db.shareLinks.push(link);
  writeDb(db);
  return link;
}

function findShareByToken(token){
  const db = readDb();
  return db.shareLinks.find(s => s.token === token) || null;
}

// Strip the password hash before ever sending a user object to the client.
function toPublicUser(user){
  if (!user) return null;
  const { passwordHash, ...rest } = user;
  return rest;
}

module.exports = {
  findUserByEmail, findUserById, createUser, updateUser,
  deductCredits, addCredits,
  findUserByReferralCode, creditReferralBonus, getReferralsForUser,
  createPaymentOrder, findPaymentOrder, markPaymentCredited,
  createTeam, findTeamById, updateTeam, getTeamMembers, setUserTeam, removeUserFromTeam,
  createInvite, findInviteByToken, markInviteAccepted, getPendingInvites, deleteInvite,
  addGeneration, findGenerationById, getHistoryFor,
  createShareLink, findShareByToken,
  toPublicUser,
};
