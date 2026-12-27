// Storage adapter: uses Firebase (shared, real-time) when configured,
// otherwise falls back to this browser's local storage.
import { app, firebaseConfig } from "./firebase-config.js";

export const firebaseReady = Boolean(firebaseConfig && firebaseConfig.apiKey);

let db = null;
let fs = null; // firestore module functions

// Firebase itself is now initialized once, in firebase-config.js (auth.js
// needs that same initialized `app` too) — this just hands Firestore the
// shared instance instead of calling initializeApp a second time, which
// throws ("Firebase App named '[DEFAULT]' already exists").
async function ensureDb() {
  if (!firebaseReady || db) return db;
  fs = await import("firebase/firestore");
  db = fs.getFirestore(app);
  return db;
}

const localGet = (k) => {
  try {
    return JSON.parse(localStorage.getItem(k) || "null");
  } catch {
    return null;
  }
};
const localSet = (k, v) => localStorage.setItem(k, JSON.stringify(v));

// ── Chat ──
export function watchChat(cb) {
  if (!firebaseReady) {
    cb(localGet("pfa-chat") || []);
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    const q = fs.query(fs.collection(db, "chat"), fs.orderBy("ts"), fs.limitToLast(200));
    unsub = fs.onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))));
  });
  return () => unsub();
}

export async function sendChat(msg) {
  if (!firebaseReady) {
    const entry = { ...msg, id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    const c = (localGet("pfa-chat") || []).concat(entry).slice(-200);
    localSet("pfa-chat", c);
    return c;
  }
  await ensureDb();
  await fs.addDoc(fs.collection(db, "chat"), msg);
  return null;
}

export async function removeChatMessage(id) {
  if (!firebaseReady) {
    const c = (localGet("pfa-chat") || []).filter((m) => m.id !== id);
    localSet("pfa-chat", c);
    return c;
  }
  await ensureDb();
  await fs.deleteDoc(fs.doc(db, "chat", id));
  return null;
}

// Pins/unpins a chat message. NOTE: this needs a Firestore rules change —
// the chat collection's rule only ever had `allow delete: if isMod();`,
// no `update` at all, so this updateDoc call is rejected until the rules
// gain `allow update: if isMod();` under match /chat/{msg}. See the
// companion firestore.rules file delivered alongside this.
export async function pinChatMessage(id, pinned) {
  if (!firebaseReady) {
    const c = (localGet("pfa-chat") || []).map((m) => (m.id === id ? { ...m, pinned } : m));
    localSet("pfa-chat", c);
    return c;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "chat", id), { pinned });
  return null;
}

// ── News ──
// NOTE the spread order below: `{ ...d.data(), id: d.id }`, NOT
// `{ id: d.id, ...d.data() }`. Some older documents have a stale `id` field
// stored in their own data (written before postNewsItem stopped including
// one). With the spread last, that stale value overwrote the real Firestore
// document ID, so pin/edit/delete addressed a document that doesn't exist
// and failed silently. Putting `id: d.id` last makes the true document ID
// always win, which repairs those older items without a data migration.
// Same reasoning applies to watchChat and watchApplications.
export function watchNews(cb) {
  if (!firebaseReady) {
    cb(localGet("pfa-news") || []);
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    const q = fs.query(fs.collection(db, "news"), fs.orderBy("ts", "desc"), fs.limit(50));
    unsub = fs.onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))));
  });
  return () => unsub();
}

export async function postNewsItem(item) {
  if (!firebaseReady) {
    const entry = { ...item, id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    const n = [entry].concat(localGet("pfa-news") || []).slice(0, 50);
    localSet("pfa-news", n);
    return n;
  }
  await ensureDb();
  await fs.addDoc(fs.collection(db, "news"), item);
  return null;
}

export async function removeNewsItem(id) {
  if (!firebaseReady) {
    const n = (localGet("pfa-news") || []).filter((x) => x.id !== id);
    localSet("pfa-news", n);
    return n;
  }
  await ensureDb();
  await fs.deleteDoc(fs.doc(db, "news", id));
  return null;
}

export async function pinNewsItem(id, pinned) {
  if (!firebaseReady) {
    const n = (localGet("pfa-news") || []).map((x) => (x.id === id ? { ...x, pinned } : x));
    localSet("pfa-news", n);
    return n;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "news", id), { pinned });
  return null;
}

// Edits an existing news item's tag/title/body in place. Firestore rules
// already cover this — news's `allow write: if isMod();` grants create,
// update, AND delete together, unlike chat (see pinChatMessage below,
// which needed a real rules change since chat only ever had `delete`).
export async function editNewsItem(id, updates) {
  if (!firebaseReady) {
    const n = (localGet("pfa-news") || []).map((x) => (x.id === id ? { ...x, ...updates } : x));
    localSet("pfa-news", n);
    return n;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "news", id), updates);
  return null;
}

// ── Applications (Apply-to-Team) ──
export function watchApplications(cb) {
  if (!firebaseReady) {
    cb(localGet("pfa-applications") || []);
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    const q = fs.query(fs.collection(db, "applications"), fs.orderBy("ts"));
    unsub = fs.onSnapshot(q, (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))));
  });
  return () => unsub();
}

// Counts users awaiting approval (pendingApproval === true on their
// /users/{uid} doc) so the Admin tab's "Users" button can show a visual
// cue without needing the full Users tab UI to compute it. Deliberately a
// separate, lightweight query kept here rather than routed through
// AdminPanel.jsx (the component that actually renders the Users tab's
// approve/reject UI) -- that file wasn't part of this session, so adding
// a callback prop through it would mean re-verifying its current
// internals sight-unseen. The users/{uid} read rule is open to any
// authenticated user (allow read: if request.auth != null, no role
// check), so this is safe to watch regardless of who's logged in, even
// though only the count matters for anyone who isn't an admin.
export function watchPendingApprovalCount(cb) {
  if (!firebaseReady) {
    cb(0); // no meaningful local-fallback count without a real backend
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    const q = fs.query(fs.collection(db, "users"), fs.where("pendingApproval", "==", true));
    unsub = fs.onSnapshot(q, (snap) => cb(snap.size));
  });
  return () => unsub();
}

export async function submitApplication(app) {
  if (!firebaseReady) {
    const entry = { ...app, id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    const a = (localGet("pfa-applications") || []).concat(entry);
    localSet("pfa-applications", a);
    return a;
  }
  await ensureDb();
  await fs.addDoc(fs.collection(db, "applications"), app);
  return null;
}

// Marks an application as excluded from the auto-hire timer's candidate
// pool, WITHOUT removing it from the list — the application stays fully
// visible (an admin still sees the coach applied), it just can never be
// the one a timer auto-picks. Doesn't touch `hired` at all: an admin can
// still manually hire an ignored applicant if they choose to override —
// this only takes them out of the automatic pick, same as
// applicantEligibility already does for the promotion/relegation rule.
// Same Firestore rule as hireApplicant/unhireApplicant (applications'
// `allow update: if isAdmin();`) — no rules change needed.
export async function ignoreApplication(id) {
  const updates = { ignored: true, ignoredAt: Date.now() };
  if (!firebaseReady) {
    const a = (localGet("pfa-applications") || []).map((x) => (x.id === id ? { ...x, ...updates } : x));
    localSet("pfa-applications", a);
    return a;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "applications", id), updates);
  return null;
}

// Reverses ignoreApplication — the application becomes a normal
// auto-hire candidate again.
export async function unignoreApplication(id) {
  const updates = { ignored: false, ignoredAt: null };
  if (!firebaseReady) {
    const a = (localGet("pfa-applications") || []).map((x) => (x.id === id ? { ...x, ...updates } : x));
    localSet("pfa-applications", a);
    return a;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "applications", id), updates);
  return null;
}

// Marks a specific application as the team's hire. Doesn't touch Sleeper —
// this is the Alliance's own record of the decision; the roster still has
// to be reassigned by hand in Sleeper afterward. The `applications`
// collection's Firestore rule already grants isAdmin() update (same rule
// the ranked applicant list on Standings already relies on), so this needs
// no rules change.
export async function hireApplicant(id) {
  const updates = { hired: true, hiredAt: Date.now() };
  if (!firebaseReady) {
    const a = (localGet("pfa-applications") || []).map((x) => (x.id === id ? { ...x, ...updates } : x));
    localSet("pfa-applications", a);
    return a;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "applications", id), updates);
  return null;
}

// Reverses a mistaken hire — clears the flag, application goes back to
// being just a ranked, un-hired entry.
export async function unhireApplicant(id) {
  const updates = { hired: false, hiredAt: null };
  if (!firebaseReady) {
    const a = (localGet("pfa-applications") || []).map((x) => (x.id === id ? { ...x, ...updates } : x));
    localSet("pfa-applications", a);
    return a;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "applications", id), updates);
  return null;
}

// ── Hire Timers (per open team, admin-set auto-hire deadline) ──
// Doc ID is deterministic from tierKey+team so a team only ever has ONE
// active timer doc — setting a new one overwrites rather than piling up
// stale ones. Status moves pending -> processing -> fired; "processing" is
// a short-lived claim state (see claimHireTimer) that exists purely to stop
// two admin tabs open at once from both auto-hiring the same team.
function hireTimerKey(tierKey, team) {
  return `${tierKey}__${team}`;
}

export function watchHireTimers(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-hire-timers") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "hireTimers"), (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))));
  });
  return () => unsub();
}

export async function setHireTimer(tierKey, team, deadlineMs) {
  const key = hireTimerKey(tierKey, team);
  const data = { tierKey, team, deadline: deadlineMs, status: "pending" };
  if (!firebaseReady) {
    const all = localGet("pfa-hire-timers") || {};
    all[key] = { ...data, id: key };
    localSet("pfa-hire-timers", all);
    return Object.values(all);
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "hireTimers", key), data);
  return null;
}

export async function cancelHireTimer(tierKey, team) {
  const key = hireTimerKey(tierKey, team);
  if (!firebaseReady) {
    const all = localGet("pfa-hire-timers") || {};
    delete all[key];
    localSet("pfa-hire-timers", all);
    return Object.values(all);
  }
  await ensureDb();
  await fs.deleteDoc(fs.doc(db, "hireTimers", key));
  return null;
}

// Atomically flips a pending, past-due timer to "processing" so only ONE
// connected admin tab wins the race to actually perform the auto-hire +
// news post — every other admin tab polling at the same moment gets `null`
// back and does nothing. Returns the timer's own data (so the caller
// doesn't need a second read) when this client wins, otherwise null.
export async function claimHireTimer(tierKey, team) {
  const key = hireTimerKey(tierKey, team);
  if (!firebaseReady) {
    const all = localGet("pfa-hire-timers") || {};
    const t = all[key];
    if (!t || t.status !== "pending" || t.deadline > Date.now()) return null;
    all[key] = { ...t, status: "processing" };
    localSet("pfa-hire-timers", all);
    return all[key];
  }
  await ensureDb();
  const ref = fs.doc(db, "hireTimers", key);
  try {
    return await fs.runTransaction(db, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return null;
      const data = snap.data();
      if (data.status !== "pending" || data.deadline > Date.now()) return null;
      tx.update(ref, { status: "processing" });
      return { ...data, id: key };
    });
  } catch (e) {
    console.error("claimHireTimer failed", e);
    return null;
  }
}

export async function markHireTimerDone(tierKey, team, status) {
  const key = hireTimerKey(tierKey, team);
  if (!firebaseReady) {
    const all = localGet("pfa-hire-timers") || {};
    if (all[key]) all[key] = { ...all[key], status };
    localSet("pfa-hire-timers", all);
    return;
  }
  await ensureDb();
  await fs.updateDoc(fs.doc(db, "hireTimers", key), { status });
}

// ── Promotion Window (global, commissioner-controlled on/off switch) ──
export function watchPromotionWindow(cb) {
  if (!firebaseReady) {
    cb(Boolean(localGet("pfa-promotion-window")));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.doc(db, "settings", "promotionWindow"), (snap) => {
      cb(snap.exists() ? Boolean(snap.data().open) : false);
    });
  });
  return () => unsub();
}

export async function setPromotionWindow(isOpen) {
  if (!firebaseReady) {
    localSet("pfa-promotion-window", isOpen);
    return isOpen;
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "settings", "promotionWindow"), { open: isOpen });
  return null;
}

// ── Week-17 season lock (2026-12-24) ──
// One doc per season in `settings` (public read, admin write -- existing
// rule, no change): { tiers: { tierKey: { rosterId: {w,l,t,pts,maxPts,
// faabUsed,streak} } }, savedAt }. Everything that counts is final at the
// end of week 17, but Sleeper keeps folding week 18 into its totals.
export async function getSeasonLock(year) {
  if (!firebaseReady) return localGet(`pfa-season-lock-${year}`);
  await ensureDb();
  const snap = await fs.getDoc(fs.doc(db, "settings", `seasonLock-${year}`));
  return snap.exists() ? snap.data() : null;
}

export async function saveSeasonLock(year, data) {
  if (!firebaseReady) {
    localSet(`pfa-season-lock-${year}`, data);
    return;
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "settings", `seasonLock-${year}`), data);
}

// ── Weekly Results (Weekly Awards tab's cache) ──
// One doc per {tierKey, year, week}, doc ID built directly from those three
// so a lookup is a single getDoc, never a query. Written once per league-week,
// ever — App.jsx checks here before ever hitting Sleeper.
function weeklyResultKey(tierKey, year, week) {
  return `${tierKey}_${year}_${week}`;
}

export async function getWeeklyResult(tierKey, year, week) {
  const key = weeklyResultKey(tierKey, year, week);
  if (!firebaseReady) {
    return (localGet("pfa-weekly-results") || {})[key] || null;
  }
  await ensureDb();
  const snap = await fs.getDoc(fs.doc(db, "weeklyResults", key));
  return snap.exists() ? snap.data() : null;
}

export async function setWeeklyResult(tierKey, year, week, data) {
  const key = weeklyResultKey(tierKey, year, week);
  if (!firebaseReady) {
    const all = localGet("pfa-weekly-results") || {};
    all[key] = data;
    localSet("pfa-weekly-results", all);
    return data;
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "weeklyResults", key), data);
  return null;
}

// ── 300 Club (live, auto-detected) ──
// Doc ID is deterministic from the find itself (tier/year/week/roster), so
// the SAME score getting detected twice — once via the Weekly Awards lazy
// fetch, once via the existing current-week fetch in loadLeague — just
// overwrites the same doc rather than duplicating an entry.
function club300Key(tierKey, year, week, rosterId) {
  return `${tierKey}_${year}_${week}_${rosterId}`;
}

export async function addClub300Entry(tierKey, year, week, rosterId, entry) {
  const key = club300Key(tierKey, year, week, rosterId);
  if (!firebaseReady) {
    const all = localGet("pfa-club300-live") || {};
    all[key] = entry;
    localSet("pfa-club300-live", all);
    return Object.values(all); // local fallback only; Firebase updates via watchClub300Live's snapshot
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "club300Live", key), entry);
  return null;
}

export function watchClub300Live(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-club300-live") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "club300Live"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}

// ── 300 Club (historical, migrated off the curated CLUB_300 array,
// 2026-08-21) ──
// Separate collection from club300Live on purpose. club300All (App.jsx)
// deliberately drops any club300Live entry whose year isn't the current
// season — that filter exists because of a real bug with stale metadata
// on leftover past-season live-detected entries, and it needs to keep
// applying ONLY to club300Live. This collection instead holds the
// trusted, curated historical migration — no such filter applies here,
// it merges in for every year unconditionally.
//
// PERMANENT as of 2026-08-21: she's confident in the migrated data (154
// games, confirmed clean across two runs — the second after a
// CONF_TO_TIER_KEY alias fix), so the Admin "Migrate 300 Club Historical
// Data" button and its App.jsx handler have been retired. Nothing in
// App.jsx calls these two functions anymore. Left here rather than
// deleted, same "keep as a backup" spirit as the now-block-commented
// CLUB_300 array in App.jsx — if a correction to 300 Club history is
// ever needed again, this is the machinery a future one-off fix would
// reuse (build a small fresh entries array, call replaceClub300Historical
// directly) rather than writing it from scratch.
function club300HistoricalKey(tierKey, week, year, pts) {
  return `${tierKey}_${week}_${year}_${pts.toFixed(2)}`;
}

// Bulk, SELF-HEALING replace — not a per-entry overwrite. The naive
// version (write each entry to its deterministic key, one at a time) looks
// idempotent but isn't: the key depends on resolving `conf` through
// CONF_TO_TIER_KEY, and that alias table can gain new entries later (it
// already did — "PAC 12" -> TEN, added the same day this shipped). When an
// alias changes, an entry's computed key changes with it, so a naive
// re-write leaves the OLD key's doc sitting in Firestore as an orphan
// instead of overwriting it — silent duplicate data, the exact class of
// bug this project's mistakes.md already warns about. This version instead
// fetches what's actually in the collection, deletes anything that isn't
// in the freshly-computed key set, then writes the fresh set — safe to
// re-click after ANY future alias/data change, not just today's.
//
// freshEntries: array of [key, entry] pairs, keyed via club300HistoricalKey.
export { club300HistoricalKey };

export async function replaceClub300Historical(freshEntries) {
  if (!firebaseReady) {
    const all = {};
    for (const [key, entry] of freshEntries) all[key] = entry;
    localSet("pfa-club300-historical", all);
    return Object.values(all); // local fallback only; Firebase updates via watchClub300Historical's snapshot
  }
  await ensureDb();
  const freshKeys = new Set(freshEntries.map(([key]) => key));
  const snap = await fs.getDocs(fs.collection(db, "club300Historical"));
  const deletions = [];
  snap.forEach((d) => {
    if (!freshKeys.has(d.id)) deletions.push(fs.deleteDoc(d.ref));
  });
  await Promise.all(deletions);
  for (const [key, entry] of freshEntries) {
    await fs.setDoc(fs.doc(db, "club300Historical", key), entry);
  }
  return null;
}

export function watchClub300Historical(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-club300-historical") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "club300Historical"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}

// One-off correction to a single club300Historical doc — a genuine
// data-entry mistake (a wrong year on one entry, confirmed by Lainey
// 2026-08-21), not an alias/config change like the "PAC 12" case above.
// The general bulk migration (replaceClub300Historical) isn't the right
// tool here: it reconciles against the FULL 154-entry source array, which
// is overkill (and requires resurrecting the retired CLUB_300 array as
// live code) just to fix one field on one record. This instead targets
// exactly the two keys involved: delete the doc filed under its old
// (wrong) key, write the corrected entry under its new (right) key.
// Firestore's deleteDoc is a no-op if the old key doesn't exist, so this
// is safe to re-run if it's ever needed for a similar one-off fix again.
export async function correctClub300HistoricalEntry(oldKey, newKey, newEntry) {
  if (!firebaseReady) {
    const all = localGet("pfa-club300-historical") || {};
    delete all[oldKey];
    all[newKey] = newEntry;
    localSet("pfa-club300-historical", all);
    return Object.values(all); // local fallback only; Firebase updates via watchClub300Historical's snapshot
  }
  await ensureDb();
  await fs.deleteDoc(fs.doc(db, "club300Historical", oldKey));
  await fs.setDoc(fs.doc(db, "club300Historical", newKey), newEntry);
  return null;
}

// ── Streak Bonuses (X Points, live/auto-computed) ──
// Same shape as club300Live above: one doc per qualifying WEEK, not one doc
// per roster-season. A roster on an 8-game win streak earns a bonus on
// weeks 4 through 8 (5 separate paying weeks under the tiered table), so
// each of those weeks is its own doc — deterministic key means re-running
// the sweep (e.g. after a new week's games go final) just overwrites that
// week's doc instead of duplicating it. Season totals are a SUM over every
// doc matching a given {tierKey, year, rosterId}, computed by whoever reads
// this collection (see watchStreakBonusesLive) rather than stored anywhere
// separately, so there's never a stale cached total to fall out of sync.
function streakBonusKey(tierKey, year, week, rosterId) {
  return `${tierKey}_${year}_${week}_${rosterId}`;
}

export async function addStreakBonusEntry(tierKey, year, week, rosterId, entry) {
  const key = streakBonusKey(tierKey, year, week, rosterId);
  if (!firebaseReady) {
    const all = localGet("pfa-streak-bonuses-live") || {};
    all[key] = entry;
    localSet("pfa-streak-bonuses-live", all);
    return Object.values(all); // local fallback only; Firebase updates via watchStreakBonusesLive's snapshot
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "streakBonusesLive", key), entry);
  return null;
}

// Self-healing replace for one tier-year (2026-12-24), same idea as
// replaceXPointsForTierYear below: writes the fresh set and deletes whatever
// else is stored under that tier-year. Admin only (deletes are isAdmin()).
export async function replaceStreakBonusesForTierYear(tierKey, year, entries) {
  const prefix = `${tierKey}_${year}_`;
  const fresh = new Map(entries.map((e) => [streakBonusKey(tierKey, year, e.week, e.rosterId), e]));
  if (!firebaseReady) {
    const all = localGet("pfa-streak-bonuses-live") || {};
    Object.keys(all).forEach((k) => { if (k.startsWith(prefix)) delete all[k]; });
    fresh.forEach((e, k) => { all[k] = e; });
    localSet("pfa-streak-bonuses-live", all);
    return;
  }
  await ensureDb();
  const snap = await fs.getDocs(
    fs.query(
      fs.collection(db, "streakBonusesLive"),
      fs.where(fs.documentId(), ">=", prefix),
      fs.where(fs.documentId(), "<", prefix + "\uf8ff")
    )
  );
  const ops = [];
  snap.forEach((d) => { if (!fresh.has(d.id)) ops.push((b) => b.delete(d.ref)); });
  fresh.forEach((e, k) => ops.push((b) => b.set(fs.doc(db, "streakBonusesLive", k), e)));
  for (let i = 0; i < ops.length; i += 400) {
    const batch = fs.writeBatch(db);
    ops.slice(i, i + 400).forEach((apply) => apply(batch));
    await batch.commit();
  }
}

// `year` (optional, 2026-12-18): listen to one season's docs only. The
// Coaches tab and Promotion Score only ever use the current season, which is
// ~570 of ~2,500 docs; each listener pays one read per doc it loads. Omit it
// for every season (admin tools: the Season CP lock needs history).
export function watchStreakBonusesLive(cb, year) {
  if (!firebaseReady) {
    const all = Object.values(localGet("pfa-streak-bonuses-live") || {});
    cb(year == null ? all : all.filter((e) => e.year === year));
    return () => {};
  }
  let unsub = () => {};
  let stopped = false;
  ensureDb().then(() => {
    if (stopped) return; // closed before Firestore finished loading
    const col = fs.collection(db, "streakBonusesLive");
    const src = year == null ? col : fs.query(col, fs.where("year", "==", year));
    unsub = fs.onSnapshot(src, (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => {
    stopped = true;
    unsub();
  };
}

// ── X Points: computed award bonuses (2026-08-28) ──
// A SECOND X Points collection alongside streakBonusesLive above, not a
// replacement for it: streaks have their own well-tested sweep and stay
// exactly as they are. This one holds everything from Troy's award list —
// weekly high/low, wins/losses over 10, most/least points, division and
// conference winners, title-run playoff wins, undefeated. Both collections
// are summed together wherever "X Pts" is shown or locked.
//
// Key carries `kind` and `week` because a single roster can legitimately
// earn several different awards in the same week (league high AND Alliance
// high), and several of the same kind across a season (a playoff win in
// weeks 15, 16 and 17). Season-long awards use week 0.
export function xPointsKey(tierKey, year, rosterId, kind, week) {
  return `${tierKey}_${year}_${rosterId}_${kind}_${week || 0}`;
}

// Self-healing bulk replace, scoped to ONE tier/year — built this shape from
// the first line rather than as a per-entry writer, per the lesson the 300
// Club migration cost us: an award can legitimately MOVE from one roster to
// another when the rules or the underlying data change (a corrected score
// flips who had the week's high), and a naive setDoc-by-key leaves the old
// roster's doc orphaned, silently double-paying. Deleting anything under
// this tier/year prefix that isn't in the fresh set makes a re-run always
// reconcile to exactly what the engine currently computes.
export async function replaceXPointsForTierYear(tierKey, year, freshEntries) {
  const prefix = `${tierKey}_${year}_`;
  if (!firebaseReady) {
    const all = localGet("pfa-xpoints-live") || {};
    Object.keys(all).forEach((k) => { if (k.startsWith(prefix)) delete all[k]; });
    for (const [key, entry] of freshEntries) all[key] = entry;
    localSet("pfa-xpoints-live", all);
    return Object.values(all); // local fallback only; Firebase updates via watchXPointsLive's snapshot
  }
  await ensureDb();
  const freshKeys = new Set(freshEntries.map(([key]) => key));
  // Only this tier/year's docs, by document ID range (2026-12-18). This
  // used to load the WHOLE collection (~2,700 docs) on every call to find
  // the few hundred under one prefix: 13 calls per automatic sweep ≈ 36,000
  // reads, 52 per "Compute X Points Awards" click ≈ 143,000 — most of the
  // project's daily read count. The ID range selects exactly the docs the
  // startsWith(prefix) check below keeps, so nothing else changes.
  const snap = await fs.getDocs(
    fs.query(
      fs.collection(db, "xPointsLive"),
      fs.where(fs.documentId(), ">=", prefix),
      fs.where(fs.documentId(), "<", prefix + "\uf8ff")
    )
  );

  // BATCHED on purpose, not one write at a time. A full sweep touches
  // thousands of docs (weekly high/low alone is 17 weeks x 13 tiers x 2),
  // and every individual setDoc fires watchXPointsLive's onSnapshot, which
  // calls setXPointsLive, which re-renders the whole app. Writing them
  // singly turned one sweep into thousands of renders and pinned the main
  // thread — the app stayed responsive-ish but stopped repainting, which
  // showed up as sorts and year changes appearing only after switching
  // tabs. Batching collapses that into a handful of snapshot events.
  //
  // 400 ops per batch keeps clear headroom under Firestore's 500-operation
  // limit, and deletes and writes share the same batches since they're the
  // same kind of operation to Firestore.
  const ops = [];
  snap.forEach((d) => {
    if (d.id.startsWith(prefix) && !freshKeys.has(d.id)) ops.push((b) => b.delete(d.ref));
  });
  for (const [key, entry] of freshEntries) {
    ops.push((b) => b.set(fs.doc(db, "xPointsLive", key), entry));
  }
  const CHUNK = 400;
  for (let i = 0; i < ops.length; i += CHUNK) {
    const batch = fs.writeBatch(db);
    ops.slice(i, i + CHUNK).forEach((apply) => apply(batch));
    await batch.commit();
  }
  return null;
}

// How far the award sweep has already been run for a season. Without this,
// the live effect re-ran a full 13-tier x 18-week pass on EVERY page load for
// EVERY signed-in user — up to 234 cache lookups a load, most of them hitting
// Firestore. Same idea as club4000Processed, with one deliberate difference:
// that one is write-once per season, because a 4000-point season total can
// only be judged after week 17. These awards accumulate week by week, so this
// marker has to move forward rather than latch — hence a stored week number
// instead of a boolean, and an `update` rule rather than `allow update: if
// false`.
//
// Returns 0 rather than null when there's no marker yet, so callers can just
// compare numbers without a null check.
export async function getXPointsProcessedWeek(year) {
  if (!firebaseReady) {
    const all = localGet("pfa-xpoints-processed") || {};
    return all[String(year)] || 0;
  }
  await ensureDb();
  const snap = await fs.getDoc(fs.doc(db, "xPointsProcessed", String(year)));
  return snap.exists() ? snap.data().throughWeek || 0 : 0;
}

export async function setXPointsProcessedWeek(year, throughWeek) {
  if (!firebaseReady) {
    const all = localGet("pfa-xpoints-processed") || {};
    all[String(year)] = throughWeek;
    localSet("pfa-xpoints-processed", all);
    return;
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "xPointsProcessed", String(year)), { throughWeek, updatedAt: Date.now() });
}

// One team's awards, every season, for the team popup's history (2026-12-27,
// #79). Two equality filters, so Firestore needs no extra index, and it reads
// only that team's own docs. Same public read as the rest of the collection.
export async function getXPointsForRoster(tierKey, rosterId) {
  if (!firebaseReady) {
    return Object.values(localGet("pfa-xpoints-live") || {}).filter((e) => e.conf === tierKey && e.rosterId === Number(rosterId));
  }
  await ensureDb();
  const snap = await fs.getDocs(
    fs.query(fs.collection(db, "xPointsLive"), fs.where("conf", "==", tierKey), fs.where("rosterId", "==", Number(rosterId)))
  );
  return snap.docs.map((d) => d.data());
}

// `year` (optional, 2026-12-18): same as watchStreakBonusesLive above —
// one season's docs (~500 of ~2,700), or every season when omitted.
export function watchXPointsLive(cb, year) {
  if (!firebaseReady) {
    const all = Object.values(localGet("pfa-xpoints-live") || {});
    cb(year == null ? all : all.filter((e) => e.year === year));
    return () => {};
  }
  let unsub = () => {};
  let stopped = false;
  ensureDb().then(() => {
    if (stopped) return; // closed before Firestore finished loading
    const col = fs.collection(db, "xPointsLive");
    const src = year == null ? col : fs.query(col, fs.where("year", "==", year));
    unsub = fs.onSnapshot(src, (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => {
    stopped = true;
    unsub();
  };
}

// ── Manual Coach Penalties/Bonuses ──
// Unlike streakBonusesLive above (deterministic key, one doc per paying
// week), these are entered one at a time by an admin for real-life-conduct
// reasons the site has no way to detect automatically — no natural "one
// per X" key, so same addDoc/auto-ID shape as chat above, not a setDoc key.
// entry shape: { tierKey, year, rosterId, coach, team, points, description,
// addedBy, addedAt }. `points` carries its own sign (negative = penalty,
// positive = bonus) — the UI presents them as two separate actions, but
// they're the same collection underneath.
export function watchManualPenalties(cb) {
  if (!firebaseReady) {
    cb(localGet("pfa-manual-penalties") || []);
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "manualPenalties"), (snap) => cb(snap.docs.map((d) => ({ ...d.data(), id: d.id }))));
  });
  return () => unsub();
}

export async function addManualPenalty(entry) {
  if (!firebaseReady) {
    const withId = { ...entry, id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}` };
    const all = (localGet("pfa-manual-penalties") || []).concat(withId);
    localSet("pfa-manual-penalties", all);
    return all;
  }
  await ensureDb();
  await fs.addDoc(fs.collection(db, "manualPenalties"), entry);
  return null;
}

export async function removeManualPenalty(id) {
  if (!firebaseReady) {
    const all = (localGet("pfa-manual-penalties") || []).filter((p) => p.id !== id);
    localSet("pfa-manual-penalties", all);
    return all;
  }
  await ensureDb();
  await fs.deleteDoc(fs.doc(db, "manualPenalties", id));
  return null;
}

// ── Season CP — final locked record ──
// The permanent, official Season CP snapshot for a completed tier/year,
// written once by the Admin "Lock Final Season CP" action (App.jsx) instead
// of ever being recomputed live like the current season's running total is.
// Deterministic key (same pattern as streakBonusesLive above) — safe to
// re-run the lock for a tier/year already written, e.g. after League
// Strength's historical formula lands and needs to fill in a value that was
// previously null; it just overwrites, never duplicates.
//
// entry shape: { coach, team, tierKey, year, rosterId, place, winPoints,
// pointsComponent, faabComponent, xPointsTotal, penaltiesBonusesTotal,
// placeCP, leagueStrengthCP, ptsMaxRatio, total, pending }. `leagueStrengthCP`
// is null and `pending` includes "leagueStrength" until a tier/year's score
// has been computed and stored in conferenceStrengthHistorical below (see
// that collection's comment) — re-running this lock after that collection
// has a fresh entry picks it up automatically and patches the existing
// record, same overwrite-in-place behavior as everything else here.
function seasonCPFinalKey(tierKey, year, rosterId) {
  return `${tierKey}_${year}_${rosterId}`;
}

export async function writeSeasonCPFinalEntry(tierKey, year, rosterId, entry) {
  const key = seasonCPFinalKey(tierKey, year, rosterId);
  if (!firebaseReady) {
    const all = localGet("pfa-season-cp-final") || {};
    all[key] = entry;
    localSet("pfa-season-cp-final", all);
    return Object.values(all);
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "seasonCPFinal", key), entry);
  return null;
}

export function watchSeasonCPFinal(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-season-cp-final") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "seasonCPFinal"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}

// ── Conference Strength / League Strength — historical scores ──
// A tier's League Strength score for a completed year, computed by the
// Admin "Compute Historical League Strength" action (App.jsx) using the
// exact same confirmed formula as the live badge, just fed from that year's
// own standings instead of the current season's. Deliberately its OWN
// collection, separate from seasonCPFinal, because it doesn't depend on
// HISTORICAL_FINAL_ORDER (Place) the way the full lock does — a year can
// have its League Strength computed and stored here well before that
// year's bracket backfill is done and the full Season CP lock can run.
// Deterministic key `tierKey_year` (one score per tier per year, not per
// roster — every coach in a tier shares the same value). Safe to re-run.
//
// entry shape: { tierKey, year, score, poolSize }.
function conferenceStrengthHistoricalKey(tierKey, year) {
  return `${tierKey}_${year}`;
}

export async function writeConferenceStrengthHistoricalEntry(tierKey, year, entry) {
  const key = conferenceStrengthHistoricalKey(tierKey, year);
  if (!firebaseReady) {
    const all = localGet("pfa-conference-strength-historical") || {};
    all[key] = entry;
    localSet("pfa-conference-strength-historical", all);
    return Object.values(all);
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "conferenceStrengthHistorical", key), entry);
  return null;
}

export function watchConferenceStrengthHistorical(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-conference-strength-historical") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "conferenceStrengthHistorical"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}

// ── 4000 Club (live, auto-detected) ──
// Same shape as club300Live above, but the "score" being checked is a
// roster's SEASON total (Sleeper's own running fpts/fpts_decimal — the
// exact number Standings' PF column already shows), not a single week's
// matchup score. Doc ID is deterministic from tier/year/roster (no week —
// there's only ever one season total per roster per year), so re-running
// the sweep is always safe to repeat, never duplicates an entry.
function club4000Key(tierKey, year, rosterId) {
  return `${tierKey}_${year}_${rosterId}`;
}

export async function addClub4000Entry(tierKey, year, rosterId, entry) {
  const key = club4000Key(tierKey, year, rosterId);
  if (!firebaseReady) {
    const all = localGet("pfa-club4000-live") || {};
    all[key] = entry;
    localSet("pfa-club4000-live", all);
    return Object.values(all); // local fallback only; Firebase updates via watchClub4000Live's snapshot
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "club4000Live", key), entry);
  return null;
}

export function watchClub4000Live(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-club4000-live") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "club4000Live"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}

// ── 4000 Club (historical, migrated off the curated CLUB_4000 array,
// following the exact same pattern as club300Historical above) ──
// Deterministic key mirrors the fingerprint club4000All already uses for
// dedup: tier+year+coach, not tier+year+points — there's no "week" here
// (one season total per roster per year), and a coach only ever holds one
// roster per league per year, so coach alone is a unique identity within a
// tier+year without needing points as a tiebreaker (see club4000All's own
// comment in App.jsx). Built self-healing FROM THE START this time — the
// 300 Club version started as a naive per-entry overwrite and had to be
// rebuilt after a CONF_TO_TIER_KEY alias change orphaned one doc (see
// mistakes.md). A key derived from a lookup table is only as stable as
// that table, and this project's alias table has already changed twice in
// one week — so straight to fetch-diff-delete-then-write.
//
// PERMANENT as of 2026-08-21, same as club300Historical: confirmed
// 53/53, she's confident in the data, so the Admin "Migrate 4000 Club
// Historical Data" button and its App.jsx handler have been retired.
// Nothing in App.jsx calls these two functions anymore. Left here rather
// than deleted — the machinery a future one-off correction would reuse.
function club4000HistoricalKey(tierKey, year, coach) {
  return `${tierKey}_${year}_${coach}`;
}

export { club4000HistoricalKey };

export async function replaceClub4000Historical(freshEntries) {
  if (!firebaseReady) {
    const all = {};
    for (const [key, entry] of freshEntries) all[key] = entry;
    localSet("pfa-club4000-historical", all);
    return Object.values(all); // local fallback only; Firebase updates via watchClub4000Historical's snapshot
  }
  await ensureDb();
  const freshKeys = new Set(freshEntries.map(([key]) => key));
  const snap = await fs.getDocs(fs.collection(db, "club4000Historical"));
  const deletions = [];
  snap.forEach((d) => {
    if (!freshKeys.has(d.id)) deletions.push(fs.deleteDoc(d.ref));
  });
  await Promise.all(deletions);
  for (const [key, entry] of freshEntries) {
    await fs.setDoc(fs.doc(db, "club4000Historical", key), entry);
  }
  return null;
}

export function watchClub4000Historical(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-club4000-historical") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "club4000Historical"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}

// One-off correction to a single club4000Historical doc's `team` field —
// a spelling/short-form mismatch against TEAM_ART's canonical full name
// (Troy confirmed 2026-08-26, after a live screenshot showed four missing
// 4000 Club logos: "Coastal Carolina Chanticleers" -> "Carolina
// Chanticleers", "AK Pine Bluff Lions" -> "Pine Bluff Golden Lions", "Jax
// State Gamecocks" -> "Jacksonville State Gamecocks", "PVAM Panthers" ->
// "PVAMU Panthers"). Unlike correctClub300HistoricalEntry, this never
// needs a key change — club4000HistoricalKey is tierKey_year_coach, none
// of which are touched by a team-name spelling fix, so this is a plain
// single-field update at the doc's existing key rather than a
// delete-old/write-new pair.
//
// Fetches the doc first and checks its current `team` matches exactly
// what we expect before writing anything — if the doc's missing at that
// key, or its team field is something other than the expected old
// string (already fixed, or the key-casing assumption was wrong), this
// returns a reason instead of guessing. Safe to re-run: a doc already
// holding the corrected name just reports "mismatch" harmlessly instead
// of double-writing.
export async function correctClub4000HistoricalEntry(key, expectedOldTeam, newTeam) {
  if (!firebaseReady) {
    const all = localGet("pfa-club4000-historical") || {};
    const entry = all[key];
    if (!entry) return { ok: false, reason: "not-found" };
    if (entry.team !== expectedOldTeam) return { ok: false, reason: "mismatch", found: entry.team };
    all[key] = { ...entry, team: newTeam };
    localSet("pfa-club4000-historical", all);
    return { ok: true }; // local fallback only; Firebase updates via watchClub4000Historical's snapshot
  }
  await ensureDb();
  const ref = fs.doc(db, "club4000Historical", key);
  const snap = await fs.getDoc(ref);
  if (!snap.exists()) return { ok: false, reason: "not-found" };
  const data = snap.data();
  if (data.team !== expectedOldTeam) return { ok: false, reason: "mismatch", found: data.team };
  await fs.updateDoc(ref, { team: newTeam });
  return { ok: true };
}

// ── Coach Trophies (historical, migrated off the curated COACH_TROPHIES
// object) ──
// Structurally different from club300Historical/club4000Historical: the
// source data is ALREADY a map (coach key -> array of trophy objects), not
// a flat list, so the natural fit is one Firestore doc per coach, doc ID =
// the coach key itself (already lowercase in COACH_TROPHIES). Notably
// SAFER than the club300/4000 key schemes: there's no alias-table
// resolution involved in building this key at all — a coach's own name is
// immutable raw data, not a value resolved through a lookup table that
// could gain new entries later (see mistakes.md's "PAC 12" entry for why
// that distinction mattered enough to rebuild a whole migration over).
// Still built as a self-healing bulk replace for consistency, and because
// the underlying reason for wanting that pattern doesn't disappear just
// because THIS key happens to be stable — if a coach's entry is ever
// removed entirely from COACH_TROPHIES, the collection should clean up
// the stale doc rather than leave orphaned trophy data floating around
// for a coach who no longer has any recorded.
//
// freshEntries: array of [coachKey, trophiesArray] pairs — literally
// Object.entries(COACH_TROPHIES), no key-computation function needed
// (unlike club300HistoricalKey/club4000HistoricalKey).
//
// PERMANENT as of 2026-08-21, same as club300Historical/club4000Historical:
// confirmed 36/36, she's confident in the data, so the Admin "Migrate
// Trophy Historical Data" button and its App.jsx handler have been
// retired. Nothing in App.jsx calls this function anymore. Left here
// rather than deleted — the machinery a future one-off correction would
// reuse.
export async function replaceCoachTrophiesHistorical(freshEntries) {
  if (!firebaseReady) {
    const all = {};
    for (const [key, value] of freshEntries) all[key] = value;
    localSet("pfa-coach-trophies-historical", all);
    return all; // local fallback only; Firebase updates via watchCoachTrophiesHistorical's snapshot. Note: an OBJECT, not an array, matching COACH_TROPHIES' own shape.
  }
  await ensureDb();
  const freshKeys = new Set(freshEntries.map(([key]) => key));
  const snap = await fs.getDocs(fs.collection(db, "coachTrophiesHistorical"));
  const deletions = [];
  snap.forEach((d) => {
    if (!freshKeys.has(d.id)) deletions.push(fs.deleteDoc(d.ref));
  });
  await Promise.all(deletions);
  for (const [key, value] of freshEntries) {
    // Firestore docs must be maps, not bare arrays at the top level, so
    // the trophies array is wrapped in a { trophies: [...] } field.
    await fs.setDoc(fs.doc(db, "coachTrophiesHistorical", key), { trophies: value });
  }
  return null;
}

export function watchCoachTrophiesHistorical(cb) {
  if (!firebaseReady) {
    cb(localGet("pfa-coach-trophies-historical") || {});
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "coachTrophiesHistorical"), (snap) => {
      const obj = {};
      snap.forEach((d) => {
        obj[d.id] = d.data().trophies;
      });
      cb(obj);
    });
  });
  return () => unsub();
}

// Guards the 13-league sweep (see detect4000/its calling effect in App.jsx)
// so it only actually hits Sleeper once per season, the first time anyone
// loads the site after week 17 -- without this, EVERY page load for the
// rest of the off-season would re-fetch all 13 leagues just to find
// nothing new. Same write-once/read-thereafter shape as tournamentSeeds
// below, just a bare marker instead of seed data.
export async function getClub4000ProcessedYear(year) {
  const key = `pfa-club4000-processed-${year}`;
  if (!firebaseReady) {
    return Boolean(localGet(key));
  }
  await ensureDb();
  const snap = await fs.getDoc(fs.doc(db, "club4000Processed", String(year)));
  return snap.exists();
}

export async function markClub4000ProcessedYear(year) {
  const key = `pfa-club4000-processed-${year}`;
  if (!firebaseReady) {
    localSet(key, true);
    return;
  }
  await ensureDb();
  const ref = fs.doc(db, "club4000Processed", String(year));
  const existing = await fs.getDoc(ref);
  if (existing.exists()) return;
  await fs.setDoc(ref, { processedAt: fs.serverTimestamp() });
}

// ── Tournament (frozen seed snapshot, written once per season) ──
// One doc per season — tournamentSeeds/{year}. Written ONCE, at the
// Week7->Week8 rollover, then only ever read from for the rest of that
// season's event — a real single-elimination bracket can't reseed itself
// mid-tournament the way R3_LIVE/BR_LIVE harmlessly do every render. The
// Firestore rules also enforce write-once at the security layer (create
// allowed only if the doc doesn't already exist; update/delete always
// denied) — the existence check below just avoids an unnecessary
// round-trip and gives the caller a clean "already existed" signal, it
// isn't the only thing preventing an overwrite.
export async function getTournamentSeeds(year) {
  const key = `pfa-tournament-seeds-${year}`;
  if (!firebaseReady) {
    return localGet(key);
  }
  await ensureDb();
  const snap = await fs.getDoc(fs.doc(db, "tournamentSeeds", String(year)));
  return snap.exists() ? snap.data().seeds : null;
}

export async function setTournamentSeeds(year, seeds) {
  const key = `pfa-tournament-seeds-${year}`;
  if (!firebaseReady) {
    if (localGet(key)) return; // already set locally — never overwrite
    localSet(key, seeds);
    return;
  }
  await ensureDb();
  const ref = fs.doc(db, "tournamentSeeds", String(year));
  const existing = await fs.getDoc(ref);
  if (existing.exists()) return;
  await fs.setDoc(ref, { seeds, frozenAt: fs.serverTimestamp() });
}

// ── UFL Pro Bowl (frozen seed snapshot, written once per season) ──
// Same write-once/read-thereafter shape as tournamentSeeds above, just its
// own collection since it's a separate companion event with its own
// 8-team field (top 4 USFL + top 4 XFL) and its own freeze point
// (Week9->Week10 rollover, one week later than the main Tournament's).
export async function getUflProBowlSeeds(year) {
  const key = `pfa-ufl-pro-bowl-seeds-${year}`;
  if (!firebaseReady) {
    return localGet(key);
  }
  await ensureDb();
  const snap = await fs.getDoc(fs.doc(db, "uflProBowlSeeds", String(year)));
  return snap.exists() ? snap.data().seeds : null;
}

export async function setUflProBowlSeeds(year, seeds) {
  const key = `pfa-ufl-pro-bowl-seeds-${year}`;
  if (!firebaseReady) {
    if (localGet(key)) return; // already set locally — never overwrite
    localSet(key, seeds);
    return;
  }
  await ensureDb();
  const ref = fs.doc(db, "uflProBowlSeeds", String(year));
  const existing = await fs.getDoc(ref);
  if (existing.exists()) return;
  await fs.setDoc(ref, { seeds, frozenAt: fs.serverTimestamp() });
}

// ── Available Teams: manual on/off overrides (2026-09-06) ──
// Deterministic key, same reasoning as streakBonusKey above — re-toggling a
// team just overwrites its one doc rather than creating duplicates.
// Scoped per season (tierKey_year_team) since a team's real coach situation
// is a per-season question, not an evergreen one. Entry shape: { tierKey,
// year, team, available } — `available: true` forces a team onto the tab
// even if nothing auto-detects it (a "good"-status coach Troy knows wants
// out); `available: false` forces one off even if it WOULD auto-qualify
// (an interim-tagged team he doesn't want listed for some reason). Absence
// of a doc means "no override — go with whatever auto-detection says."
function availableTeamOverrideKey(tierKey, year, team) {
  return `${tierKey}_${year}_${team}`;
}

export async function setAvailableTeamOverride(tierKey, year, team, available) {
  const key = availableTeamOverrideKey(tierKey, year, team);
  const entry = { tierKey, year, team, available };
  if (!firebaseReady) {
    const all = localGet("pfa-available-teams-overrides") || {};
    all[key] = entry;
    localSet("pfa-available-teams-overrides", all);
    return Object.values(all);
  }
  await ensureDb();
  await fs.setDoc(fs.doc(db, "availableTeamsOverrides", key), entry);
  return null;
}

export function watchAvailableTeamsOverrides(cb) {
  if (!firebaseReady) {
    cb(Object.values(localGet("pfa-available-teams-overrides") || {}));
    return () => {};
  }
  let unsub = () => {};
  ensureDb().then(() => {
    unsub = fs.onSnapshot(fs.collection(db, "availableTeamsOverrides"), (snap) => cb(snap.docs.map((d) => d.data())));
  });
  return () => unsub();
}
