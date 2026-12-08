// background.js

// Site catalog (sites.js). Chrome's service worker loads it here; Firefox lists it before this
// file in background.scripts; jest assigns it to global in tests/setup.js. Read it through
// globalThis.WTBSites.
if (typeof importScripts === 'function' && typeof WTBSites === 'undefined') importScripts('sites.js');

// State management
// We use chrome.storage.local for persistence.

const DEFAULT_TARGETS = ['instagram.com', 'reddit.com', 'youtube.com'];
const processingTabs = new Set(); // Tracks tabs currently being processed (short-lived lock)
const pendingPromptTabs = new Set(); // Tracks tabs redirected to prompt.html, waiting to commit
const tabsCurrentlyAtPrompt = new Set(); // Tracks tabs that have committed to prompt.html
// Which nav key each processingTabs entry's debounce is actually FOR (see getNavKey above).
// The 1-second debounce below exists to swallow duplicate events for the SAME in-flight
// navigation (a site can fire many onUpdated ticks per navigation, or a same-site
// http->https->www redirect chain); it must not also swallow a genuinely different, subsequent
// navigation on the same tab that happens to land inside that window. Two concrete cases this
// must get right:
// - Opening a new tab and typing into the omnibox routes through Chrome's own
//   chrome://newtab/ -> chrome-untrusted://new-tab-page/... -> google.com/search/warmup.html
//   chain before ever reaching the real destination — all as ordinary onUpdated events on ONE
//   tab, not a tab replacement. None of those are target sites, so nothing blocks them, but the
//   debounce they leave behind used to also blindly swallow the real destination's own event if
//   it arrived (as it usually does once caches are warm) within that same second — a live-
//   confirmed miss with zero blocking UI.
// - On a target site's OWN in-page SPA navigation (e.g. clicking the YouTube logo to leave a
//   video for the homepage), YouTube's watch page fires plenty of its own pushState/replaceState
//   calls for in-page UI state (chapters, "Up Next" autoplay prep, etc.) — all still on
//   youtube.com. Keying this purely on domain meant a stray one of those, landing moments before
//   the user's real click, could win the debounce and get embedded as the blocked URL, so
//   completing the blocking flow sent the user back to the stale video instead of forward to
//   where they'd actually navigated. Keying on domain+path+query (not domain alone) still
//   collapses the first case above (different domains) and same-site protocol/www redirect
//   chains (same resolved path), while no longer conflating two genuinely different destinations
//   that happen to share a domain.
const lastCheckedNavKey = new Map();
// Tabs whose real destination chrome.tabs.onReplaced is still waiting to discover (tab.url was
// empty or a transient browser placeholder at swap time — see isTransientBrowserUrl below).
// Deliberately separate from processingTabs/lastCheckedNavKey: while a tab is in here, the
// top-level onUpdated/handleWebNavigationEvent listeners must defer to the retry's own scoped
// listener UNCONDITIONALLY, regardless of domain — domain-based debouncing doesn't apply
// because there IS no domain yet; that's the whole thing being resolved.
const pendingReplacementResolution = new Set();

// Verbose console logging for navigation/session-flow debugging. Leave off in normal use.
const WTB_DEBUG = false;

// --- Half Full Integration ---
//
// Scheduled limits can have an optional `halfFullPattern` field:
//   { id, pattern, type, color }
// When set, the limit is only applied if today has incomplete tasks matching that pattern
// in the user's Half Full account. This lets users set "conditional" limits — e.g. block
// YouTube until all homework tasks are done.

const HF_API_KEY = 'AIzaSyAFllak-Mt7RTf0hFInUMR8-25PeaiHE34';
const HF_PROJECT_ID = 'alchemy-a816c';
const HF_TASK_CACHE_TTL_MS = 2 * 60 * 1000; // 2 min cache for today's tasks
const HF_PATTERN_CACHE_TTL_MS = 30 * 60 * 1000; // 30 min cache for the user's pattern list
const HF_DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

// Mirrors half-full-desktop's dateToWeekNumber (week IDs map to Firestore week docs).
function hfDateToWeekNumber(date) {
    const d = new Date(date);
    d.setHours(0, 0, 0, 0);
    const firstOfJanuary = new Date(d.getFullYear(), 0, 1, 0, 0, 0);
    firstOfJanuary.setHours(0, 0, 0, 0);
    const dayNumber = Math.round(
        (Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) -
         Date.UTC(firstOfJanuary.getFullYear(), firstOfJanuary.getMonth(), firstOfJanuary.getDate())) / 86400000
    ) + 1;
    let weekNumber = Math.ceil((dayNumber + firstOfJanuary.getDay()) / 7);
    if (weekNumber === 1) {
        weekNumber = hfDateToWeekNumber(new Date(d.getFullYear() - 1, 11, 31, 0, 0, 0));
    }
    return weekNumber;
}

// Parse a Firestore REST API typed value into a plain JS value.
function hfParseFirestoreValue(val) {
    if (!val) return null;
    if ('stringValue' in val) return val.stringValue;
    if ('booleanValue' in val) return val.booleanValue;
    if ('integerValue' in val) return parseInt(val.integerValue, 10);
    if ('doubleValue' in val) return val.doubleValue;
    if ('nullValue' in val) return null;
    if ('mapValue' in val) {
        const result = {};
        for (const [k, v] of Object.entries(val.mapValue.fields || {})) {
            result[k] = hfParseFirestoreValue(v);
        }
        return result;
    }
    if ('arrayValue' in val) {
        return (val.arrayValue.values || []).map(hfParseFirestoreValue);
    }
    return null;
}

function hfParseFirestoreDoc(doc) {
    if (!doc || !doc.fields) return null;
    const result = {};
    for (const [key, val] of Object.entries(doc.fields)) {
        result[key] = hfParseFirestoreValue(val);
    }
    return result;
}

// Dedupes concurrent refresh attempts — buildHalfFullPatternMap can call hfGetValidToken for
// several patterns at once with an expired token; without this each call independently hits
// the refresh endpoint and independently writes the result, racing each other.
let hfTokenRefreshInFlight = null;

// Returns a valid Firebase ID token, refreshing it if expired. Returns null if not logged in.
async function hfGetValidToken() {
    const data = await chrome.storage.local.get({ halfFullAuth: null });
    const auth = data.halfFullAuth;
    if (!auth || !auth.refreshToken) return null;
    if (auth.expiresAt && Date.now() < auth.expiresAt - 60000) return auth.idToken;
    if (hfTokenRefreshInFlight) return hfTokenRefreshInFlight;
    hfTokenRefreshInFlight = hfRefreshTokenNow(auth).finally(() => { hfTokenRefreshInFlight = null; });
    return hfTokenRefreshInFlight;
}

async function hfRefreshTokenNow(auth) {
    try {
        const resp = await fetch(
            `https://securetoken.googleapis.com/v1/token?key=${HF_API_KEY}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(auth.refreshToken)}`
            }
        );
        if (!resp.ok) {
            // The server responded (this isn't a network failure) but rejected the refresh —
            // the token is genuinely invalid/revoked, not just temporarily unreachable. Sign
            // out so the UI reflects reality (prompts re-login) instead of silently claiming to
            // be signed in indefinitely while every pattern check quietly no-ops.
            await chrome.storage.local.remove(['halfFullAuth', 'halfFullPatterns', 'halfFullTaskCache']);
            return null;
        }
        const result = await resp.json();
        const updated = {
            ...auth,
            idToken: result.id_token,
            refreshToken: result.refresh_token,
            uid: result.user_id,
            expiresAt: Date.now() + parseInt(result.expires_in, 10) * 1000,
        };
        await chrome.storage.local.set({ halfFullAuth: updated });
        return updated.idToken;
    } catch {
        // Network-level failure (offline, timeout, DNS) — likely transient. Leave auth intact
        // and just report "no valid token right now" for this one check; buildHalfFullPatternMap's
        // own conservative fallback (limit stays active) handles the rest.
        return null;
    }
}

// Fetches today's Half Full tasks (array, possibly empty) using a short cache to avoid hitting
// Firestore on every navigation. Returns null when the answer is indeterminate (no auth, token
// refresh failed, network/server error) — callers treat that conservatively (limit stays active).
async function hfGetTodayTasks(token, auth) {
    if (!token || !auth || !auth.uid) return null;
    const now = Date.now();
    const { halfFullTaskCache: cache } = await chrome.storage.local.get({ halfFullTaskCache: null });
    if (cache && cache.fetchedAt && (now - cache.fetchedAt) < HF_TASK_CACHE_TTL_MS) {
        return Array.isArray(cache.tasks) ? cache.tasks : null;
    }
    try {
        const today = new Date();
        const weekId = `week${hfDateToWeekNumber(today)}`;
        const url = `https://firestore.googleapis.com/v1/projects/${HF_PROJECT_ID}/databases/(default)/documents/users/${auth.uid}/weeks/${weekId}`;
        const resp = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}` },
            signal: AbortSignal.timeout(5000),
        });
        let tasks;
        if (resp.ok) {
            const doc = await resp.json();
            const weekData = hfParseFirestoreDoc(doc);
            const todayName = HF_DAY_NAMES[today.getDay()];
            const dayTasks = weekData && weekData.tasks && weekData.tasks[todayName];
            tasks = dayTasks ? Object.values(dayTasks) : [];
        } else if (resp.status === 404) {
            tasks = [];
        } else {
            // Deliberately NOT falling back to cache.tasks here: this branch is only ever
            // reached when the cache already failed its own freshness check above, so
            // "the cache" could be hours or days old — reusing it isn't a soft fallback,
            // it's silently trusting arbitrarily stale data. Treat as indeterminate instead
            // (limit stays active).
            return null;
        }
        await chrome.storage.local.set({ halfFullTaskCache: { tasks, fetchedAt: now } });
        return tasks;
    } catch {
        return null;
    }
}

// Parses a Firestore `users/{uid}/pattern` collection listing into
// [{ id, pattern, type, color, uuid, visible }]. Same shape as options/limits.js
// refreshHalfFullPatterns writes to `halfFullPatterns`.
function hfParsePatternDocs(data) {
    const docs = (data && data.documents) || [];
    return docs.map(doc => {
        const f = doc.fields || {};
        const id = String(doc.name || '').split('/').pop();
        return {
            id,
            pattern: f.pattern && f.pattern.stringValue || '',
            type: f.type && f.type.stringValue || 'any',
            color: f.color && f.color.stringValue || 'default',
            uuid: f.uuid && f.uuid.stringValue || id,
            visible: f.visible ? f.visible.booleanValue : true,
        };
    }).filter(p => p.pattern);
}

// Returns the user's full Half Full pattern list (cached in `halfFullPatterns`, refreshed every
// HF_PATTERN_CACHE_TTL_MS). Never indeterminate: on fetch failure it returns whatever is cached
// (possibly stale, possibly []) — buildHalfFullPatternMap then still has the limits' own patterns.
async function hfGetPatterns(token, auth) {
    const now = Date.now();
    const stored = await chrome.storage.local.get({ halfFullPatterns: [], halfFullPatternsFetchedAt: 0 });
    const cached = Array.isArray(stored.halfFullPatterns) ? stored.halfFullPatterns : [];
    if (stored.halfFullPatternsFetchedAt && (now - stored.halfFullPatternsFetchedAt) < HF_PATTERN_CACHE_TTL_MS) {
        return cached;
    }
    if (!token || !auth || !auth.uid) return cached;
    try {
        const url = `https://firestore.googleapis.com/v1/projects/${HF_PROJECT_ID}/databases/(default)/documents/users/${auth.uid}/pattern`;
        const resp = await fetch(url, {
            headers: { 'Authorization': `Bearer ${token}` },
            signal: AbortSignal.timeout(5000),
        });
        if (!resp.ok) return cached;
        const patterns = hfParsePatternDocs(await resp.json());
        await chrome.storage.local.set({ halfFullPatterns: patterns, halfFullPatternsFetchedAt: now });
        return patterns;
    } catch {
        return cached;
    }
}

// --- Half Full matching: longest matching pattern wins ---
// Each incomplete task belongs to exactly ONE pattern: the best of every pattern that matches it
// by its own type. Without this, a task "!! pay rent" also matches "!" (startsWith/includes), so
// a "!" limit would stay active as long as any "!!" task is open.

function hfNormType(type) {
    return type === 'start' || type === 'end' ? type : 'contains';
}

function hfPatternKey(p) {
    return `${String(p.pattern).toLowerCase()}|${hfNormType(p.type)}`;
}

function hfMatches(nameLower, p) {
    const pat = String(p.pattern).toLowerCase();
    const type = hfNormType(p.type);
    if (type === 'start') return nameLower.startsWith(pat);
    if (type === 'end') return nameLower.endsWith(pat);
    return nameLower.includes(pat);
}

function hfCompareIds(a, b) {
    const ia = a == null ? null : String(a);
    const ib = b == null ? null : String(b);
    if (ia === ib) return 0;
    if (ia === null) return 1;
    if (ib === null) return -1;
    return ia < ib ? -1 : 1;
}

// Pure. Returns the best-matching candidate pattern for a task name, or null.
// Order: longest pattern text; then start/end over contains; then lowest id; then key.
function hfBestPatternForTask(name, candidates) {
    if (!name) return null;
    const nameLower = String(name).toLowerCase();
    let best = null;
    for (const p of candidates || []) {
        if (!p || !p.pattern || !hfMatches(nameLower, p)) continue;
        if (!best) { best = p; continue; }
        const lenDiff = String(p.pattern).length - String(best.pattern).length;
        if (lenDiff !== 0) { if (lenDiff > 0) best = p; continue; }
        const specP = hfNormType(p.type) === 'contains' ? 0 : 1;
        const specB = hfNormType(best.type) === 'contains' ? 0 : 1;
        if (specP !== specB) { if (specP > specB) best = p; continue; }
        const idCmp = hfCompareIds(p.id, best.id);
        if (idCmp !== 0) { if (idCmp < 0) best = p; continue; }
        if (hfPatternKey(p) < hfPatternKey(best)) best = p;
    }
    return best;
}

// Pure. Set of normalized `text|type` keys that are the best pattern of at least one
// unchecked task.
function hfActivePatternKeys(tasks, candidates) {
    const keys = new Set();
    for (const task of tasks || []) {
        if (!task || !task.name || task.checked) continue;
        const best = hfBestPatternForTask(task.name, candidates);
        if (best) keys.add(hfPatternKey(best));
    }
    return keys;
}

// Pure. Merges the fetched pattern list with the copies stored on limits into one candidate
// list. Fetched patterns win: a limit copy whose id is already present is dropped (its text may
// be stale), and same `text|type` patterns collapse to one entry.
function hfBuildCandidates(fetched, limitPatterns) {
    const byKey = new Map();
    const ids = new Set();
    const add = (p, fromLimit) => {
        if (!p || !p.pattern) return;
        if (fromLimit && p.id != null && ids.has(String(p.id))) return;
        const key = hfPatternKey(p);
        const existing = byKey.get(key);
        if (!existing || hfCompareIds(p.id, existing.id) < 0) byKey.set(key, p);
        if (p.id != null) ids.add(String(p.id));
    };
    (fetched || []).forEach(p => add(p, false));
    (limitPatterns || []).forEach(p => add(p, true));
    return [...byKey.values()];
}

// Pure. The key a limit's stored pattern resolves to: the candidate with the same id (current
// text from Half Full) if there is one, else the limit's own copy.
function hfLimitPatternKey(limitPattern, candidates) {
    if (limitPattern.id != null) {
        const byId = (candidates || []).find(c => c.id != null && String(c.id) === String(limitPattern.id));
        if (byId) return hfPatternKey(byId);
    }
    return hfPatternKey(limitPattern);
}

// Build a map { [limitId]: boolean } for all entries with halfFullPattern that are currently
// in their time window. Entries without halfFullPattern are omitted (treated as always active).
// Conservative: no token / no auth / task fetch failure -> every checked entry stays active.
async function buildHalfFullPatternMap(entries, now = Date.now()) {
    const needsCheck = entries.filter(e => e.halfFullPattern && isWindowActive(e, now));
    if (needsCheck.length === 0) return {};
    const allActive = () => {
        const map = {};
        needsCheck.forEach(e => { map[e.id] = true; });
        return map;
    };
    const token = await hfGetValidToken();
    if (!token) return allActive();
    const stored = await chrome.storage.local.get({ halfFullAuth: null, scheduledLimits: [] });
    const auth = stored.halfFullAuth;
    if (!auth || !auth.uid) return allActive();
    const [tasks, fetched] = await Promise.all([hfGetTodayTasks(token, auth), hfGetPatterns(token, auth)]);
    if (tasks === null) return allActive();
    // Callers sometimes pass a filtered entry list (getSessionCaps) — candidates must still
    // cover every limit's pattern, so read the full list too.
    const limitPatterns = [...(stored.scheduledLimits || []), ...entries]
        .map(e => e && e.halfFullPattern).filter(p => p && p.pattern);
    const candidates = hfBuildCandidates(fetched, limitPatterns);
    const activeKeys = hfActivePatternKeys(tasks, candidates);
    const map = {};
    needsCheck.forEach(e => {
        const p = e.halfFullPattern;
        map[e.id] = !p.pattern ? true : activeKeys.has(hfLimitPatternKey(p, candidates));
    });
    return map;
}

if (typeof jest !== 'undefined') {
    globalThis.__wtbHalfFull = {
        hfBestPatternForTask, hfActivePatternKeys, hfBuildCandidates, hfLimitPatternKey,
        hfParsePatternDocs, hfPatternKey, buildHalfFullPatternMap,
    };
}

// --- Scheduled Limits Helpers ---
//
// A "Scheduled Limit" is { id, days:[0-6], startHour, startMinute, endHour, endMinute,
// limitMinutes, allDay?, limitCount?, sites?, createdAt, halfFullPattern? }.
//   limitMinutes === 0   -> a full/direct block for the whole window (limitCount ignored).
//   limitMinutes > 0     -> a usage-minutes cap that resets each time a new active occurrence of
//                           the window begins.
//   limitMinutes == null -> no time budget (count-only limit).
//   limitCount > 0       -> at most this many unique countable items (YouTube videos, see
//                           WTBSites.isCountable) per occurrence. The limit is exhausted when
//                           EITHER minutes or count is used up, and then blocks its whole scope.
//   allDay               -> whole day, 04:00 -> 04:00 (ALL_DAY_BOUNDARY_HOUR); times ignored.
//   sites                -> null/missing = all target sites; string[] = only these domains.
// Entries saved before v2.0 have none of the new fields: all sites, no count, timed window.
//
// Usage is tracked via SPANS, not incremental accumulation: scheduledSpans[entryId] =
// { start, lastLiveness } marks when the current unbroken stretch of "some session on a site
// in this limit's scope is granting access" began, and the last confirmed "still granting"
// signal within that span. Usage at any moment is computed FRESH from these two absolute
// timestamps (see computeUsedSeconds) — there is no per-session checkpoint that needs to be
// correctly "ticked forward" by every call site, which is what made the previous
// delta-accumulation design fragile.
//
// Before v2.0 there was one global span (scheduledSpanStart / scheduledSpanLastLiveness) billing
// every entry. Those keys are still written, as a derived "any session is granting" mirror
// (downgrade safety; HANDOFF: legacy keys are never deleted), but nothing reads them except the
// fallback in readScheduledSpans when scheduledSpans has never been written.

// Liveness tolerance: if nothing has confirmed "still granting access" within this window, the
// live portion of an open span stops growing at (lastLiveness + this), instead of extending to
// `now` — this is what prevents a closed browser / sleeping machine / evicted service worker
// from silently getting billed as usage. 3x the content-script liveness-ping interval (30s).
const SPAN_TOLERANCE_MS = 90000;

// How long a count/single_url session can go untouched before it's treated as abandoned and
// cleared. Mirrored across isSessionGrantingAccess and checkAccessSerialized — see comments
// at each usage site for why they must stay in sync. "Untouched" is backstopped by the
// scheduledLimitLivenessPing heartbeat (see that message handler), which keeps a session alive
// through long no-navigation stretches (e.g. one long video) — so this only needs to catch
// genuinely abandoned sessions (tab/browser closed), not brief gaps between page loads.
const SESSION_INACTIVITY_TIMEOUT_MS = 2 * 60 * 60 * 1000;

// (Re)schedules the count_inactivity_<domain> proactive backstop alarm for `session` at the
// EARLIER of its two lazy expiry conditions (mirrors checkAccessSerialized's own
// cooldownEndTime-vs-inactivity check, see the count_inactivity_ alarm handler). Using the plain
// lastActive+timeout instant here — without ever consulting cooldownEndTime — would leave a
// short countCooldown (e.g. 5 minutes, shorter than SESSION_INACTIVITY_TIMEOUT_MS) sitting
// unenforced by any alarm until the later inactivity instant, the exact same class of "sits
// there stale until something else happens to revisit it" bug this alarm exists to close.
function scheduleCountInactivityAlarm(domain, session, now = Date.now()) {
    const lastActive = session.lastActive || session.startTime;
    let when = lastActive + SESSION_INACTIVITY_TIMEOUT_MS;
    if (session.cooldownEndTime) when = Math.min(when, session.cooldownEndTime);
    chrome.alarms.create(`count_inactivity_${domain}`, { when });
}

// Backstop for the SESSION_INACTIVITY_TIMEOUT_MS check: lastActive otherwise only moves on
// navigation events, so a single long-lived page (one long video, no navigation) looks
// "abandoned" even while genuinely being watched. Piggybacks on the same 30s
// scheduledLimitLivenessPing heartbeat content.js already sends for span-tracking liveness, so
// a page the user is actually on keeps its count/single_url session alive too.
function refreshSessionLiveness(domain, now = Date.now()) {
    if (!domain) return Promise.resolve();
    return enqueueSessionOp(async () => {
        const data = await chrome.storage.local.get('activeSessions');
        const sessions = data.activeSessions || {};
        const session = sessions[domain];
        if (!session || (session.type !== 'count' && session.type !== 'single_url' && session.type !== 'free')) return;
        // A count session whose cooldown has fully run out is over: open tabs left on its
        // already-granted videos must not keep reviving it, or the session (and its X/N
        // count) never resets and a brand-new video tab inherits it indefinitely.
        if (session.type === 'count' && session.cooldownEndTime && now > session.cooldownEndTime) return;

        session.lastActive = now;
        sessions[domain] = session;
        await chrome.storage.local.set({ activeSessions: sessions });
        if (session.type === 'count') scheduleCountInactivityAlarm(domain, session, now);
    });
}

// All-day limits (spec 05): an all-day occurrence for day D runs D 04:00 -> D+1 04:00 local, the
// same day boundary morning blocking uses (MORNING_EARLIEST_HOUR). It is fed to the window
// helpers below as a start == end window at the boundary, which their overnight branch already
// treats as exactly 24 h (evening part = today, early-morning part = previous day). At the seam of
// two consecutive all-day days one occurrence ends at 04:00 and the next starts at the same
// instant: the date key rolls (usage resets) and a full block stays continuous.
const ALL_DAY_BOUNDARY_HOUR = 4;

// The effective start/end times of `entry`'s window (all-day entries ignore their stored times).
function windowTimes(entry) {
    if (entry && entry.allDay) {
        return { startHour: ALL_DAY_BOUNDARY_HOUR, startMinute: 0, endHour: ALL_DAY_BOUNDARY_HOUR, endMinute: 0 };
    }
    return entry;
}

// Returns true if `entry`'s day-of-week + time-of-day window is active at `now`.
// Overnight windows (end <= start) wrap past midnight: the evening portion checks curDay,
// the early-morning portion (before `end`) checks the PREVIOUS calendar day's inclusion.
function isWindowActive(entry, now = Date.now()) {
    const w = windowTimes(entry);
    if (!entry.days || !entry.days.length) return false;
    const d = new Date(now);
    const curDay = d.getDay();
    const cur = d.getHours() * 60 + d.getMinutes();

    const s = w.startHour * 60 + w.startMinute;
    const e = w.endHour * 60 + w.endMinute;
    const isOvernight = e <= s;

    if (!isOvernight) {
        return cur >= s && cur < e && entry.days.includes(curDay);
    }
    if (cur >= s) {
        return entry.days.includes(curDay);
    }
    const prevDay = (curDay + 6) % 7;
    return cur < e && entry.days.includes(prevDay);
}

// Calendar-date bucket key for usage accounting. Overnight windows whose early-morning
// portion is currently active are bucketed under the PREVIOUS day's date, so usage keeps
// accumulating against the same occurrence rather than resetting at midnight.
function getWindowDateKey(entry, now = Date.now()) {
    const w = windowTimes(entry);
    const d = new Date(now);
    const cur = d.getHours() * 60 + d.getMinutes();
    const s = w.startHour * 60 + w.startMinute;
    const e = w.endHour * 60 + w.endMinute;
    const isOvernight = e <= s;
    const base = (isOvernight && cur < s) ? new Date(now - 86400000) : d;
    return `${base.getFullYear()}-${String(base.getMonth() + 1).padStart(2, '0')}-${String(base.getDate()).padStart(2, '0')}`;
}

// Ms timestamp of the end of the CURRENTLY ACTIVE window. Precondition: isWindowActive(entry, now).
function getWindowEndTimestamp(entry, now = Date.now()) {
    const w = windowTimes(entry);
    const d = new Date(now);
    const cur = d.getHours() * 60 + d.getMinutes();
    const s = w.startHour * 60 + w.startMinute;
    const e = w.endHour * 60 + w.endMinute;
    const isOvernight = e <= s;

    const endDate = new Date(d);
    endDate.setHours(w.endHour, w.endMinute, 0, 0);

    if (!isOvernight) return endDate.getTime();
    // Overnight: evening portion (cur >= s) ends tomorrow; early-morning portion ends today.
    if (cur >= s) endDate.setDate(endDate.getDate() + 1);
    return endDate.getTime();
}

// Ms timestamp of the START of the CURRENTLY ACTIVE window's occurrence. Precondition:
// isWindowActive(entry, now). Mirrors getWindowEndTimestamp's overnight branching, and must
// use the SAME overnight/day bucketing as getWindowDateKey so the two never disagree at the
// overnight seam.
function getCurrentWindowStartTimestamp(entry, now = Date.now()) {
    const w = windowTimes(entry);
    const d = new Date(now);
    const cur = d.getHours() * 60 + d.getMinutes();
    const s = w.startHour * 60 + w.startMinute;
    const e = w.endHour * 60 + w.endMinute;
    const isOvernight = e <= s;

    const startDate = new Date(d);
    startDate.setHours(w.startHour, w.startMinute, 0, 0);

    if (!isOvernight) return startDate.getTime();
    // Overnight: evening portion (cur >= s) started today; early-morning portion (cur < e)
    // started yesterday.
    if (cur >= s) return startDate.getTime();
    startDate.setDate(startDate.getDate() - 1);
    return startDate.getTime();
}

// Next ms timestamp (>= now) at which this entry's window will START. Scans 8 day-offsets
// (0..7 inclusive) so a same-day start time that has already passed today correctly wraps
// to the same weekday next week rather than being skipped.
function getNextWindowStartTimestamp(entry, now = Date.now()) {
    const w = windowTimes(entry);
    if (!entry.days || !entry.days.length) return null;
    const base = new Date(now);
    for (let offset = 0; offset <= 7; offset++) {
        const candidate = new Date(base);
        candidate.setDate(base.getDate() + offset);
        if (!entry.days.includes(candidate.getDay())) continue;
        candidate.setHours(w.startHour, w.startMinute, 0, 0);
        if (candidate.getTime() >= now) return candidate.getTime();
    }
    return null; // unreachable given entry.days.length > 0
}

// The earliest moment `entry` can start accruing live usage: the later of the span's own
// start, the window's current occurrence start (pre-window time never counts), and the
// entry's own creation time (a newly-created entry never retroactively bills browsing that
// happened before it existed — without this, creating a limit mid-session could make it
// appear instantly exhausted based on time nobody could have known to cap).
function effectiveSpanStartFor(entry, spanStart, occurrenceStart) {
    return Math.max(spanStart, occurrenceStart, entry.createdAt || 0);
}

// Pure: usage seconds for `entry` at `now`, given its banked-usage record and THIS ENTRY's span
// (spanFor(spans, entry.id)). Only meaningful while the entry's window is active. The live
// portion of an open span is clipped both to the window's current occurrence (a span that began
// before the window opened doesn't count pre-window time) and to the liveness tolerance horizon
// (a span that's gone quiet doesn't keep accruing phantom time for however long it's been silent).
function computeUsedSeconds(entry, usage, spanStart, lastLiveness, now = Date.now()) {
    const dateKey = getWindowDateKey(entry, now);
    const rec = usage[entry.id];
    const banked = (rec && rec.dateKey === dateKey) ? (rec.bankedSeconds || 0) : 0;

    if (!isWindowActive(entry, now)) return banked;
    if (spanStart == null) return banked;

    const occurrenceStart = getCurrentWindowStartTimestamp(entry, now);
    const effectiveStart = effectiveSpanStartFor(entry, spanStart, occurrenceStart);
    const liveUntil = Math.min(now, (lastLiveness ?? spanStart) + SPAN_TOLERANCE_MS);
    const liveSeconds = Math.max(0, (liveUntil - effectiveStart) / 1000);
    return banked + liveSeconds;
}

// --- Per-limit scope, spans and counts (spec 05) ---

// Does `entry` apply to `domain`? Only target sites are ever managed: a site listed in an
// entry's scope but later removed from targetSites is simply ignored.
function entryAppliesTo(entry, domain, targetSites) {
    if (!domain || !Array.isArray(targetSites) || !targetSites.includes(domain)) return false;
    return Array.isArray(entry.sites) ? entry.sites.includes(domain) : true;
}

function isFullBlockEntry(entry) { return entry.limitMinutes === 0; }
function hasTimeBudget(entry) { return typeof entry.limitMinutes === 'number' && entry.limitMinutes > 0; }
function hasCountBudget(entry) {
    return !isFullBlockEntry(entry) && typeof entry.limitCount === 'number' && entry.limitCount > 0;
}

const CLOSED_SPAN = Object.freeze({ start: null, lastLiveness: null });

function spanFor(spans, entryId) {
    const sp = spans && spans[entryId];
    return (sp && sp.start != null) ? sp : CLOSED_SPAN;
}

// scheduledSpans, or (before it was ever written, i.e. before the '2.0-per-limit-spans'
// migration / first sync) the legacy global span copied to every entry — the old global span
// billed every entry, and every pre-2.0 entry is all-sites, so this is the same usage.
function readScheduledSpans(data, entries) {
    if (data.scheduledSpans && typeof data.scheduledSpans === 'object') return { ...data.scheduledSpans };
    const spans = {};
    if (data.scheduledSpanStart != null) {
        for (const entry of entries || []) {
            spans[entry.id] = { start: data.scheduledSpanStart, lastLiveness: data.scheduledSpanLastLiveness ?? data.scheduledSpanStart };
        }
    }
    return spans;
}

// Unique countable ids already counted in the entry's CURRENT occurrence.
function countedIdsFor(entry, usage, now = Date.now()) {
    const rec = usage[entry.id];
    if (!rec || rec.dateKey !== getWindowDateKey(entry, now) || !Array.isArray(rec.countedIds)) return [];
    return rec.countedIds;
}

function isTimeExhausted(entry, usage, spans, now = Date.now()) {
    if (!hasTimeBudget(entry)) return false;
    const sp = spanFor(spans, entry.id);
    return computeUsedSeconds(entry, usage, sp.start, sp.lastLiveness, now) >= entry.limitMinutes * 60;
}

function isCountExhausted(entry, usage, now = Date.now()) {
    return hasCountBudget(entry) && countedIdsFor(entry, usage, now).length >= entry.limitCount;
}

// Why `entry` blocks right now: 'block' (full block), 'time' (minutes used up), 'count' (count
// used up; see checkScheduledLimits for the already-counted-item exception), or null.
function scheduledBlockReason(entry, usage, spans, now = Date.now()) {
    if (isFullBlockEntry(entry)) return 'block';
    if (isTimeExhausted(entry, usage, spans, now)) return 'time';
    if (isCountExhausted(entry, usage, now)) return 'count';
    return null;
}

// Returns ALL currently-blocking entries (active window AND (full block OR minutes used up OR
// count used up)). Full-block entries are sorted first so callers picking "the" entry for a
// message get the most informative one when a full block and a usage-limit happen to overlap.
// spans: scheduledSpans ({ [entryId]: { start, lastLiveness } }).
// patternActiveMap: optional { [limitId]: boolean } — false means pattern has no active tasks,
// so the limit is skipped. Omitted entries default to active (limit applies).
// opts:
//   domain, targetSites -> only entries whose scope includes `domain` (omit for every entry).
//   contentId           -> the navigation's countable item id (null if none). An exhausted
//                          count still lets an ALREADY-COUNTED item through (reload / SPA re-fire
//                          of the video being watched), like a count session's whitelist.
//   sweep: true         -> alarm sweep: count exhaustion never redirects an open tab (only a new
//                          navigation does); full blocks and used-up minutes do.
function checkScheduledLimits(entries, usage, spans, now = Date.now(), patternActiveMap = {}, opts = {}) {
    const scoped = opts.domain !== undefined;
    const blocking = entries.filter(entry => {
        if (!isWindowActive(entry, now)) return false;
        if (scoped && !entryAppliesTo(entry, opts.domain, opts.targetSites)) return false;
        // Half Full conditional: skip this limit if pattern has no incomplete tasks today.
        if (entry.halfFullPattern && patternActiveMap[entry.id] === false) return false;
        const reason = scheduledBlockReason(entry, usage, spans, now);
        if (reason !== 'count') return reason !== null;
        if (opts.sweep) return false;
        return !(opts.contentId && countedIdsFor(entry, usage, now).includes(opts.contentId));
    });
    blocking.sort((a, b) => (isFullBlockEntry(a) ? 0 : 1) - (isFullBlockEntry(b) ? 0 : 1));
    return blocking;
}

// The countable item id of `url` on `domain` (YouTube video id), or null.
function countableContentId(domain, url) {
    const catalog = globalThis.WTBSites;
    if (!catalog || !catalog.isCountable(domain)) return null;
    return catalog.contentId(url) || null;
}

// The next ms timestamp at which this entry's blocking status could change: its next window
// start if currently inactive; window-end if it's a full block or already exhausted (exhausted
// never resolves to "now" — nothing changes again until the window ends and usage resets);
// otherwise the projected exhaustion moment assuming activity continues uninterrupted, clipped
// to window-end. If activity actually stops before that projection, syncSpanState's close
// transition reschedules correctly at that point — this projection doesn't need its own
// staleness handling.
function computeNextEventTime(entry, usage, spanStart, lastLiveness, now = Date.now()) {
    if (!isWindowActive(entry, now)) return getNextWindowStartTimestamp(entry, now);
    const windowEnd = getWindowEndTimestamp(entry, now);

    // Half-Full-conditional entries can flip blocking state at any moment as the user's tasks
    // are completed/added in an entirely separate app — that's not a schedulable clock event,
    // so instead of trying to predict it, force a periodic recheck at the cache TTL. Without
    // this, an entry whose usage/window-end next-event is hours away would never get proactively
    // re-evaluated if a task un-completes mid-window with no navigation to trigger a lazy check.
    const hfCeiling = entry.halfFullPattern ? now + HF_TASK_CACHE_TTL_MS : Infinity;

    // Full blocks and count-only limits: nothing clock-driven changes before window end (count
    // exhaustion happens on a navigation, which re-evaluates by itself).
    if (!hasTimeBudget(entry)) return Math.min(windowEnd, hfCeiling);

    const budget = entry.limitMinutes * 60;
    const usedNow = computeUsedSeconds(entry, usage, spanStart, lastLiveness, now);
    if (usedNow >= budget) return Math.min(windowEnd, hfCeiling);
    if (spanStart == null) return Math.min(windowEnd, hfCeiling); // nobody browsing; nothing pending

    const dateKey = getWindowDateKey(entry, now);
    const rec = usage[entry.id];
    const banked = (rec && rec.dateKey === dateKey) ? (rec.bankedSeconds || 0) : 0;
    const occurrenceStart = getCurrentWindowStartTimestamp(entry, now);
    const effectiveStart = effectiveSpanStartFor(entry, spanStart, occurrenceStart);

    const projectedExhaustion = effectiveStart + (budget - banked) * 1000;
    return Math.min(projectedExhaustion, windowEnd, hfCeiling);
}

// Schedules (or reschedules) the single self-managing alarm for `entry` at its next event
// time. One-shot `when`-based alarms are self-healing: if an entry is later deleted without
// its alarm being explicitly cleared, the alarm fires once, finds nothing, and never
// reschedules — no leak is possible even in that case.
function scheduleSingleEntryAlarm(entry, usage, spanStart, lastLiveness, now = Date.now()) {
    const when = computeNextEventTime(entry, usage, spanStart, lastLiveness, now);
    if (when == null) return;
    chrome.alarms.create('schedlimit_' + entry.id, { when });
}

// Reconciles chrome.alarms against the current scheduledLimits: clears orphaned schedlimit_
// alarms for deleted entries, and (re)schedules every current entry against whatever span
// state is currently in storage. Does NOT reconcile span state itself (see syncSpanState) —
// callers that need fresh span state should call syncSpanState first.
async function syncScheduledLimitAlarms() {
    const data = await chrome.storage.local.get([
        'scheduledLimits', 'scheduledUsage', 'scheduledSpans', 'scheduledSpanStart', 'scheduledSpanLastLiveness',
    ]);
    const entries = data.scheduledLimits || [];
    const usage = data.scheduledUsage || {};
    const spans = readScheduledSpans(data, entries);
    const now = Date.now();

    const validIds = new Set(entries.map(e => e.id));
    const existing = await chrome.alarms.getAll();
    for (const alarm of existing) {
        if (!alarm.name.startsWith('schedlimit_')) continue;
        const id = alarm.name.slice('schedlimit_'.length);
        if (!validIds.has(id)) await chrome.alarms.clear(alarm.name);
    }

    for (const entry of entries) {
        const sp = spanFor(spans, entry.id);
        scheduleSingleEntryAlarm(entry, usage, sp.start, sp.lastLiveness, now);
    }
}

// Emergency grants (overrideGrants, spec 03) are deliberately NOT sessions and are not checked
// here: time spent under an emergency pass is never billed to scheduled-limit usage (billing it
// would exhaust a cap right after the escape was used).
// Per-type "is this session currently granting the user access to the site" check, used only
// for span open/close decisions — mirrors, but does not modify, checkAccess's own allow-vs-
// redirect conditions for each session type.
function isSessionGrantingAccess(session, now = Date.now()) {
    if (session.type === 'duration') return now < session.endTime;

    if (session.type === 'count') {
        // A count session mid-cooldown can still legitimately access the homepage or rewatch
        // an already-whitelisted video (checkAccess only blocks NEW videos once capped) — so
        // "cooldownEndTime is set" alone does not mean not-granting. Mirror checkAccess's own
        // two expiry conditions instead (cooldown fully expired, or SESSION_INACTIVITY_TIMEOUT_MS
        // of inactivity). This also makes an abandoned under-target session (never hit its cap,
        // tab just closed) self-correcting after the timeout instead of reporting "granting"
        // forever with nothing external to time it out.
        if (session.cooldownEndTime && now > session.cooldownEndTime) return false;
        const lastActive = session.lastActive || session.startTime;
        return (now - lastActive) <= SESSION_INACTIVITY_TIMEOUT_MS;
    }

    if (session.type === 'free') {
        // Spec 06 (limits-only site). No end and no picker choice behind it, so only real
        // heartbeat / navigation evidence bills time: strict SPAN_TOLERANCE_MS, not the 2 h
        // inactivity leniency (a hidden or closed tab stops billing within the tolerance).
        const lastActive = session.lastActive || session.startTime;
        return (now - lastActive) <= SPAN_TOLERANCE_MS;
    }

    if (session.type === 'single_url') {
        // No fixed duration by design — checkAccess itself never times these out; they end
        // only when the user navigates away from the matching URL. For SPAN-tracking purposes
        // only, bound how long an abandoned one (tab closed without navigating away) can keep
        // phantom-crediting usage to unrelated scheduled-limit windows, mirroring count's same
        // SESSION_INACTIVITY_TIMEOUT_MS ceiling. This does not change the single_url feature
        // itself — a real revisit within the window still resumes normally via
        // checkSingleUrlMatch regardless.
        const lastActive = session.lastActive || session.startTime;
        return (now - lastActive) <= SESSION_INACTIVITY_TIMEOUT_MS;
    }

    return false;
}

function isAnySessionGrantingAccess(sessions, now = Date.now()) {
    return Object.values(sessions).some(s => isSessionGrantingAccess(s, now));
}

// Stricter than isSessionGrantingAccess: true only if this session has been touched within the
// last SPAN_TOLERANCE_MS. Used specifically to gate re-opening a span that just closed due to
// staleness. isSessionGrantingAccess's generous "up to SESSION_INACTIVITY_TIMEOUT_MS since last
// touch" leniency for count/single_url sessions is intentional for NOT prematurely ending an
// open span over a brief gap — but using that same leniency to justify OPENING a brand new span
// (i.e. starting to bill again) let an abandoned, idle session (e.g. a count session sitting
// untouched in cooldown) collect a free SPAN_TOLERANCE_MS top-up every time anything else in the
// extension happened to run reconciliation, with zero real usage behind it. Re-opening needs
// genuinely fresh evidence of activity, not just "this session record hasn't technically expired
// yet".
function isSessionFreshlyActive(session, now = Date.now()) {
    if (session.type === 'duration') return now < session.endTime;
    const lastActive = session.lastActive || session.startTime;
    return (now - lastActive) <= SPAN_TOLERANCE_MS;
}

function isAnySessionFreshlyActive(sessions, now = Date.now()) {
    return Object.values(sessions).some(s => isSessionFreshlyActive(s, now));
}

// syncSpanState reads-then-writes span state with no locking of its own. It's called
// from many places (checkAccess, alarms, messages) that can legitimately fire concurrently
// across different domains/tabs — without serializing the calls themselves, two overlapping
// invocations could race (one's write clobbering the other's). We queue it onto the
// globalSessionQueue so it doesn't race against startSessionInternal or other writes.
// opts.livenessDomain: set by the content-script liveness ping (see reconcileEntrySpans).
function syncSpanState(now = Date.now(), opts = {}) {
    return enqueueSessionOp(() => syncSpanStateSerialized(now, opts));
}

// Pure: reconciles ONE span against `sessions` (an { [domain]: session } map of the sessions
// allowed to bill it). Returns { span, closed, transitioned }; `closed` = { start, bankUntil }
// when an open span was just closed (the caller banks it). `refresh` = whether a plain "still
// granting" pass may move lastLiveness forward. `requireFresh` = opening a closed span always
// needs fresh activity (isAnySessionFreshlyActive), not only right after a stale-close.
function reconcileSpan(span, sessions, now, refresh = true, requireFresh = false) {
    let start = span.start ?? null;
    let lastLiveness = span.lastLiveness ?? null;
    const granting = isAnySessionGrantingAccess(sessions, now);
    const stale = start != null && lastLiveness != null && (now - lastLiveness) > SPAN_TOLERANCE_MS;
    // Distinguishes "the span is ending because access genuinely ended" from "the span is
    // ending because we just haven't heard anything in a while, but the session record itself
    // hasn't technically expired" — only the latter needs the stricter re-open check below.
    const closingDueToStalenessAlone = start != null && stale && granting;

    let transitioned = false;
    let closed = null;

    if (start != null && (!granting || stale)) {
        // Close (or close-then-reopen below, if still eligible). The caller banks the live
        // portion up to the liveness horizon — never beyond it, so a stale gap never gets
        // retroactively counted just because we're finally closing it.
        closed = { start, bankUntil: Math.min(now, (lastLiveness ?? start) + SPAN_TOLERANCE_MS) };
        start = null;
        lastLiveness = null;
        transitioned = true;
    }

    // Re-opening right after a stale-close must not lean on the same lenient "granting" signal
    // that just failed to prevent the close in the first place — an abandoned count/single_url
    // session (idle, sitting in cooldown) would otherwise collect a free SPAN_TOLERANCE_MS
    // credit every time ANYTHING else triggers reconciliation, with zero real usage behind it.
    // Require genuinely fresh activity (isAnySessionFreshlyActive) in that specific case; a
    // close driven by real expiry (!granting), or a span that was never open to begin with,
    // still uses the normal "granting" check — a session that just started is by definition
    // freshly active anyway, so this changes nothing for the ordinary open-a-new-span case.
    const canOpen = (closingDueToStalenessAlone || requireFresh) ? isAnySessionFreshlyActive(sessions, now) : granting;

    if (canOpen && start == null) {
        start = now;
        lastLiveness = now;
        transitioned = true;
    }
    // A plain refresh (granting, span already open, not stale) updates lastLiveness but is
    // NOT a "transition" — computeNextEventTime's projection doesn't depend on lastLiveness
    // for entries that aren't already at their exhaustion horizon, so nothing needs
    // rescheduling on every single ping. The existing alarm (scheduled when the span opened
    // or last transitioned) already targets the correct projected exhaustion time.
    else if (granting && start != null && refresh) {
        lastLiveness = now;
    }

    return { span: { start, lastLiveness }, closed, transitioned };
}

// The sessions that can bill `entry`: those on a domain in its scope.
function sessionsInScope(entry, sessions, targetSites) {
    const out = {};
    for (const [domain, session] of Object.entries(sessions)) {
        if (entryAppliesTo(entry, domain, targetSites)) out[domain] = session;
    }
    return out;
}

// Idempotent reconciler: derives each entry's span open/close state from the CURRENT
// activeSessions (only sessions on sites in that entry's scope count), converging storage to
// match observed reality regardless of what happened since the last call. Safe to call from
// anywhere, any number of times, with no risk of double-counting or getting permanently stuck —
// this is what makes the design immune to the "forgot to update a checkpoint somewhere" bug
// class that broke the two previous implementations.
//
// Liveness ping (opts.livenessDomain): a ping from domain X proves the browser is alive and X is
// in use. It refreshes an entry's span only if X is in the entry's scope, or an in-scope session
// needs no page evidence (a running duration session) or was itself just touched. Otherwise an
// idle in-scope count/single_url session (granting for up to SESSION_INACTIVITY_TIMEOUT_MS) would
// keep billing a limit for a site the user isn't on while they browse another site.
async function syncSpanStateSerialized(now = Date.now(), opts = {}) {
    const data = await chrome.storage.local.get({
        activeSessions: {}, scheduledLimits: [], scheduledUsage: {}, scheduledSpans: null,
        scheduledSpanStart: null, scheduledSpanLastLiveness: null, targetSites: DEFAULT_TARGETS,
    });
    const sessions = data.activeSessions || {};
    const entries = data.scheduledLimits || [];
    const targetSites = data.targetSites || DEFAULT_TARGETS;
    const usage = { ...(data.scheduledUsage || {}) };
    const spans = readScheduledSpans(data, entries);
    const livenessDomain = opts && opts.livenessDomain;

    // Clean up orphaned usage records / spans for deleted entries safely under the queue lock
    const validIds = new Set(entries.map(e => e.id));
    for (const key of Object.keys(usage)) if (!validIds.has(key)) delete usage[key];
    for (const key of Object.keys(spans)) if (!validIds.has(key)) delete spans[key];

    const transitionedEntries = [];
    for (const entry of entries) {
        const inScope = sessionsInScope(entry, sessions, targetSites);
        const refresh = !livenessDomain
            || entryAppliesTo(entry, livenessDomain, targetSites)
            || Object.values(inScope).some(s =>
                (s.type === 'duration' && isSessionGrantingAccess(s, now)) || isSessionFreshlyActive(s, now));
        // Per-entry spans only (re)open on fresh activity: an idle count/single_url session that
        // is still "granting" (up to SESSION_INACTIVITY_TIMEOUT_MS) must not re-open a span that
        // went stale while the user was on a site outside this limit's scope.
        const r = reconcileSpan(spanFor(spans, entry.id), inScope, now, refresh, true);

        if (r.closed && !isFullBlockEntry(entry) && isWindowActive(entry, now)) {
            const occurrenceStart = getCurrentWindowStartTimestamp(entry, now);
            const effectiveStart = effectiveSpanStartFor(entry, r.closed.start, occurrenceStart);
            const liveSeconds = Math.max(0, (r.closed.bankUntil - effectiveStart) / 1000);
            if (liveSeconds > 0) {
                const dateKey = getWindowDateKey(entry, now);
                const prev = usage[entry.id];
                const same = !!prev && prev.dateKey === dateKey;
                usage[entry.id] = {
                    dateKey,
                    bankedSeconds: (same ? (prev.bankedSeconds || 0) : 0) + liveSeconds,
                    countedIds: same && Array.isArray(prev.countedIds) ? prev.countedIds : [],
                };
            }
        }

        if (r.span.start != null) spans[entry.id] = r.span;
        else delete spans[entry.id];
        if (r.transitioned) transitionedEntries.push(entry);
    }

    // Legacy global-span mirror ("any session is granting"), see the header comment. Not read
    // for billing.
    const legacy = reconcileSpan(
        { start: data.scheduledSpanStart ?? null, lastLiveness: data.scheduledSpanLastLiveness ?? null },
        sessions, now,
    );

    await chrome.storage.local.set({
        scheduledUsage: usage,
        scheduledSpans: spans,
        scheduledSpanStart: legacy.span.start,
        scheduledSpanLastLiveness: legacy.span.lastLiveness,
    });

    for (const entry of transitionedEntries) {
        if (isWindowActive(entry, now)) {
            const sp = spanFor(spans, entry.id);
            scheduleSingleEntryAlarm(entry, usage, sp.start, sp.lastLiveness, now);
        }
    }

    return { usage, spans, transitioned: transitionedEntries.length > 0 };
}

// --- End Scheduled Limits Helpers ---

// Helper to get domain
function getDomain(url) {
    try {
        const hostname = new URL(url).hostname.replace(/^(www\.|m\.|mobile\.)/, '');
        // youtu.be is YouTube's own short-link domain for the exact same site/videos — without
        // this alias it's treated as an entirely different, non-target domain: isTargetSite
        // never matches it (targetSites only ever contains "youtube.com"), so a youtu.be link
        // silently bypasses blocking, video counting, and any active youtube.com session
        // entirely, regardless of what getYouTubeVideoId can extract from it.
        if (hostname === 'youtu.be') return 'youtube.com';
        return hostname;
    } catch (e) {
        return null;
    }
}

// Debounce key for the navigation-event listeners below: hostname (same protocol/www./m./
// mobile. stripping as getDomain, so a same-site http->https->www redirect chain still
// collapses to one key) + pathname + search. Deliberately NOT just the domain — see
// lastCheckedNavKey's declaration comment for why domain alone is too coarse.
function getNavKey(url) {
    try {
        const u = new URL(url);
        const hostname = u.hostname.replace(/^(www\.|m\.|mobile\.)/, '');
        return hostname + u.pathname + u.search;
    } catch (e) {
        return url;
    }
}

// Redirect a tab to the prompt page and mark it as pending so duplicate events are ignored.
// In Firefox E2E tests, background.js can't redirect to moz-extension:// because Playwright's
// Juggler protocol drops the page when it encounters that scheme. If the storage key
// __testPromptBase is set (by the test fixture), redirect there instead so Playwright can
// observe the navigation normally.
async function redirectToPrompt(tabId, promptUrl) {
    pendingPromptTabs.add(tabId);
    const data = await chrome.storage.local.get('__testPromptBase');
    let finalUrl = promptUrl;
    if (data.__testPromptBase) {
        try {
            const u = new URL(promptUrl);
            finalUrl = data.__testPromptBase + u.search;
        } catch {}
    }
    chrome.tabs.update(tabId, { url: finalUrl });

    // Typing a bare domain (e.g. "youtube.com") triggers the site's own multi-hop redirect
    // chain (http->https, apex->www) that's still in flight at the network layer when we issue
    // the update above, and Chrome sometimes lets that in-progress navigation win instead of
    // our tabs.update() call, silently dropping the block. Verifying this used to rely on a
    // bare setTimeout, but background.js runs as a non-persistent MV3 service worker — a plain
    // timer isn't guaranteed to survive worker eviction, and if dropped, pendingPromptTabs was
    // left stuck forever for that tab (see backstopPendingTab for the replacement approach:
    // verification now piggybacks on the tab's own next real navigation event instead of a
    // detached timer, so it can't be silently lost this way).
}

// Prompt-page URL bases this extension may have redirected a tab to — the real extension URL,
// plus (in Firefox E2E tests) __testPromptBase, since Playwright's Juggler protocol can't
// observe moz-extension:// navigations directly (see redirectToPrompt).
async function getPromptBases() {
    const data = await chrome.storage.local.get('__testPromptBase');
    const bases = [chrome.runtime.getURL('prompt.html')];
    if (data.__testPromptBase) bases.push(data.__testPromptBase);
    return bases;
}

// Dedicated in-flight guard for backstopPendingTab, deliberately separate from
// processingTabs: that Set stays held for a full extra second after an ordinary check
// completes (an artificial debounce against unrelated flicker events, see the onUpdated
// listener below), which would otherwise cause it to still be "locked" — and silently swallow
// a genuine, differently-URLed backstop event — for up to a second after the very redirect
// that armed pendingPromptTabs in the first place. Cleared immediately when the check
// completes, since there's no equivalent flicker concern here: this only runs on settled
// navigations (onUpdated's status:'complete', or onCommitted/onHistoryStateUpdated, both of
// which fire once per resolved navigation, not per intermediate loading tick).
const backstopInFlight = new Set();

// Called whenever a tab we redirected to prompt.html (pendingPromptTabs) generates a further
// real navigation event whose URL is NOT the prompt page — i.e. our redirect may have lost a
// race against the site's own in-flight navigation. Re-runs the REAL access decision for
// whatever the tab is now showing, through the normal queued path. Deliberately not a URL/
// domain string comparison: that can't tell "genuinely still stuck on the site we tried to
// block" apart from "legitimately granted access to that SAME site in the meantime" (e.g.
// Extend/Finish succeeding) — only the real decision logic knows the difference. Driven by the
// browser's own "this navigation settled" signal (onUpdated's status:'complete', or
// onCommitted/onHistoryStateUpdated), so — unlike a detached timer — it can't be silently lost
// to service-worker eviction: if the worker is alive to receive the event, it's alive to
// process it; if it was evicted, pendingPromptTabs was already reset to empty and this function
// is never even reached, since the event just flows through the normal fresh-navigation path.
// `nav`: webNavigation context (spec 07) when called from onCommitted/onHistoryStateUpdated;
// null when called from onUpdated. A link-bypass candidate seen only via onUpdated is left to
// the webNavigation event (which carries the transition data), as in the onUpdated listener.
async function backstopPendingTab(tabId, url, nav = null) {
    if (backstopInFlight.has(tabId)) return;
    const promptBases = await getPromptBases();
    if (promptBases.some(base => url.startsWith(base))) return; // arrived at prompt; nothing to backstop
    if (!nav) {
        if (!linkBypassSnapshot) await linkBypassSnapshotReady;
        if (isLinkBypassCandidate(url, getDomain(url))) return;
    }

    backstopInFlight.add(tabId);
    try {
        const domain = getDomain(url);
        const blocked = domain ? await guardNavigation(tabId, url, domain, nav || {}) : null;
        if (blocked !== null) {
            if (WTB_DEBUG) console.log('[WTB DEBUG] backstopPendingTab: decision', { tabId, url, blocked });
            if (!blocked) pendingPromptTabs.delete(tabId);
        } else {
            if (WTB_DEBUG) console.log('[WTB DEBUG] backstopPendingTab: no longer a target site, clearing', { tabId, url });
            pendingPromptTabs.delete(tabId);
        }
    } finally {
        backstopInFlight.delete(tabId);
    }
}

// Check if url matches target
async function isTargetSite(url) {
    const domain = getDomain(url);
    if (!domain) return false;

    const data = await chrome.storage.local.get({ targetSites: DEFAULT_TARGETS });
    const result = data.targetSites.includes(domain);
    if (WTB_DEBUG) console.log('[WTB DEBUG] isTargetSite', { url, domain, targetSites: data.targetSites, result });
    return result;
}

// --- Short-form content blocking ---
// Outright blocks (no session, no limit) for short-form feeds, chosen per platform in Settings.
// Works on any site, target or not: blocking YouTube Shorts doesn't require putting YouTube
// itself on the target list. Matching is by URL, which covers opening or scrolling into a
// Short/Reel (the in-app SPA route changes come through onHistoryStateUpdated). Shorts/Reels
// that only play inline inside another feed don't change the URL and aren't covered.
const SHORT_FORM_KINDS = ['youtubeShorts', 'instagramReels', 'facebookReels', 'tiktok'];

function shortFormKindOf(url) {
    let u;
    try { u = new URL(url); } catch { return null; }
    if (!/^https?:$/.test(u.protocol)) return null;
    const domain = getDomain(url);
    const path = u.pathname;
    if (domain === 'youtube.com' && /^\/shorts(\/|$)/.test(path)) return 'youtubeShorts';
    // /reel/<id>, the /reels/ feed, and a profile's /<user>/reels/ tab.
    if (domain === 'instagram.com' && /^\/(reels?(\/|$)|[^/]+\/reels\/?$)/.test(path)) return 'instagramReels';
    if (domain === 'facebook.com' && /^\/(reels?(\/|$)|[^/]+\/reels\/?$)/.test(path)) return 'facebookReels';
    if (domain === 'tiktok.com' || (domain && domain.endsWith('.tiktok.com'))) return 'tiktok';
    return null;
}

// The kind of short-form block that applies to `url` right now, or null.
async function shortFormBlockFor(url) {
    const kind = shortFormKindOf(url);
    if (!kind) return null;
    const data = await chrome.storage.local.get({ shortFormBlock: {} });
    return data.shortFormBlock && data.shortFormBlock[kind] ? kind : null;
}

function shortFormPromptUrl(url, kind) {
    return chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=SHORT_FORM&kind=${kind}`);
}

// Sends open tabs already showing newly-blocked short-form content to the block screen.
async function sweepTabsForShortForm() {
    let tabs;
    try { tabs = await chrome.tabs.query({}); } catch { return; }
    const granted = await activeGrantDomains();
    const hasPass = await linkBypassPassChecker();
    await Promise.all(tabs.map(async tab => {
        try {
            if (granted.has(getDomain(tab.url))) return;
            if (hasPass(getDomain(tab.url), tab.url)) return;
            const kind = tab.url && await shortFormBlockFor(tab.url);
            if (kind) await redirectToPrompt(tab.id, shortFormPromptUrl(tab.url, kind));
        } catch (e) {}
    }));
}

// Short-form block for this URL (any site, target or not). Returns true if it redirected the tab.
// Owned by spec 03 (adds the emergency-grant check here) / 08.
async function guardShortForm(tabId, url, domain, nav = {}) {
    const kind = await shortFormBlockFor(url);
    if (kind && await hasActiveGrant(domain)) return false; // emergency grant (spec 03)
    if (kind && await hasLinkBypassPass(tabId, url, domain, nav)) return false; // link bypass (spec 07)
    if (kind) {
        await redirectToPrompt(tabId, shortFormPromptUrl(url, kind));
        return true;
    }
    return false;
}

// The single per-navigation decision: short-form block first (applies everywhere), then the
// normal target-site access check. Returns true if blocked, false if a target site was allowed,
// null if the URL isn't something this extension manages at all.
// `nav` = webNavigation context for the link-bypass stage (spec 07); {} when unknown.
async function guardNavigation(tabId, url, domain, nav = {}) {
    if (await guardShortForm(tabId, url, domain, nav)) return true;
    if (await isTargetSite(url)) return checkAccess(tabId, url, domain, nav);
    return null;
}

// --- Link bypass: navigation source tracking (spec 07) ---
// A deep link (video/post/thread) opened FROM another, non-target website skips the session
// picker and cooldown AND every hard block (short-form, scheduled limits, morning blocking) for
// that one item (stageLinkBypass, hasLinkBypassPass). Decided only from top-frame
// webNavigation.onCommitted data, never from document.referrer (pages can strip/forge it).
//
// Loophole review:
// - Paste/type a deep link -> transition 'typed' (or from_address_bar qualifier) -> blocked.
// - Bookmark -> 'auto_bookmark' -> blocked. Back/forward -> forward_back qualifier -> blocked.
// - Reload of a bypassed page -> 'reload' -> blocked once its single_url session has ended
//   (while it lasts, stageActiveSession allows the same item anyway).
// - Thread opened from the site's own homepage -> same-domain source -> blocked.
// - From another target site (YouTube -> Reddit thread) -> target source -> blocked.
// - In-site SPA navigation (onHistoryStateUpdated) -> never grants (nav.kind 'history').
// - Prerender swap (onReplaced), missing transition data, worker restart with no tab memory and
//   no opener -> no source -> normal blocking (fail safe).
// - Link shorteners / link shims (t.co, l.facebook.com, out.reddit.com, youtube.com/redirect,
//   ...) are transparent: the page BEFORE them is the source, so facebook -> l.facebook.com ->
//   youtube still counts as "from facebook". A page that client-redirected (google.com/url) is
//   skipped the same way, unless it is itself on the target / a target site.
// - From a search engine, chat app, email or news site -> bypass (intended).
// - Accepted residual risk: a self-made link/redirect page on a non-target domain gets bypass.
const LINK_SHORTENER_HOSTS = new Set(['t.co', 'l.facebook.com', 'lm.facebook.com', 'l.instagram.com', 'out.reddit.com']);
const TAB_NAV_STORAGE_KEY = 'wtbTabNav';
const TAB_NAV_MAX_TABS = 200;
const TAB_NAV_MAX_ENTRIES = 4; // per tab, newest last

// tabId -> [{ url }] of recent top-frame commits in that tab (extension pages included, so the
// block screen itself is never mistaken for an external source). Mirrored to
// chrome.storage.session so a suspended service worker keeps it.
const tabSourceMemory = new Map();
let tabSourceMemoryLoaded = !(chrome.storage && chrome.storage.session);
const tabSourceMemoryReady = tabSourceMemoryLoaded ? Promise.resolve() : (async () => {
    try {
        const data = await chrome.storage.session.get(TAB_NAV_STORAGE_KEY);
        const saved = (data && data[TAB_NAV_STORAGE_KEY]) || {};
        for (const [id, entries] of Object.entries(saved)) {
            const tabId = Number(id);
            // Entries recorded by this worker before the read resolved are newer: keep them.
            if (!tabSourceMemory.has(tabId) && Array.isArray(entries)) tabSourceMemory.set(tabId, entries);
        }
    } catch (e) {}
    tabSourceMemoryLoaded = true;
})();

function persistTabSourceMemory() {
    if (!(chrome.storage && chrome.storage.session)) return;
    while (tabSourceMemory.size > TAB_NAV_MAX_TABS) tabSourceMemory.delete(tabSourceMemory.keys().next().value);
    const obj = {};
    for (const [tabId, entries] of tabSourceMemory) obj[tabId] = entries;
    Promise.resolve()
        .then(() => chrome.storage.session.set({ [TAB_NAV_STORAGE_KEY]: obj }))
        .catch(() => {});
}

function forgetTabSource(tabId) {
    if (tabSourceMemory.delete(tabId)) persistTabSourceMemory();
}

// Records a top-frame commit AFTER its bypass decision context was captured. A commit that is a
// client redirect replaces the page that redirected (that page was only a hop).
function recordTabCommit(tabId, url, qualifiers) {
    const prev = tabSourceMemory.get(tabId) || [];
    const entries = prev.slice();
    if ((qualifiers || []).includes('client_redirect') && entries.length > 0) entries.pop();
    if (!(entries.length > 0 && entries[entries.length - 1].url === url)) entries.push({ url });
    while (entries.length > TAB_NAV_MAX_ENTRIES) entries.shift();
    tabSourceMemory.delete(tabId); // re-insert: Map order = least recently used first
    tabSourceMemory.set(tabId, entries);
    persistTabSourceMemory();
}

function isLinkShortener(url) {
    let u;
    try { u = new URL(url); } catch { return false; }
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (LINK_SHORTENER_HOSTS.has(host)) return true;
    return getDomain(url) === 'youtube.com' && /^\/redirect\/?$/.test(u.pathname);
}

// Same site: same getDomain, same catalog entry (aliases), or one a subdomain of the other.
function isSameSiteDomain(a, b) {
    if (!a || !b) return false;
    if (a === b || a.endsWith('.' + b) || b.endsWith('.' + a)) return true;
    const catalog = globalThis.WTBSites;
    const ka = catalog ? catalog.keyFor(a) : null;
    return !!ka && ka === catalog.keyFor(b);
}

// Builds the `nav` passed down to stageLinkBypass for a top-frame onCommitted. Reads tab memory
// as it was BEFORE this commit (the caller records the commit afterwards).
function buildCommitNav(details) {
    const qualifiers = Array.isArray(details.transitionQualifiers) ? details.transitionQualifiers.slice() : [];
    const chain = (tabSourceMemory.get(details.tabId) || []).map(e => e.url).reverse(); // newest first
    return {
        kind: 'commit',
        transitionType: typeof details.transitionType === 'string' ? details.transitionType : null,
        transitionQualifiers: qualifiers,
        clientRedirect: qualifiers.includes('client_redirect'),
        sourceUrl: chain[0] || null,
        sourceChain: chain,
    };
}

// The opener tab's current URL (a link opened in a new tab), or null.
async function openerUrlOf(tabId) {
    try {
        const tab = await chrome.tabs.get(tabId);
        if (!tab || tab.openerTabId == null) return null;
        const opener = await chrome.tabs.get(tab.openerTabId);
        return (opener && opener.url) || null;
    } catch {
        return null;
    }
}

// Walks the source chain (newest first, then the opener) to the page the link was clicked on.
// Returns true only if that page is an http(s) page on a different, non-target site. A page on
// the same site or on any target site anywhere along the way rejects (even if it was a hop).
async function isExternalLinkSource(ctx) {
    const { tabId, domain, targetSites, nav } = ctx;
    const promptBases = await getPromptBases();
    const chain = (nav.sourceChain || []).slice();
    let usedOpener = false;
    for (let i = 0; ; i++) {
        let src = chain[i];
        if (src === undefined) {
            if (usedOpener) return false;
            usedOpener = true;
            src = await openerUrlOf(tabId);
            if (!src) return false;
            chain.push(src);
        }
        if (/^about:blank/i.test(src)) continue; // initial document of a new tab / window.open
        if (!/^https?:/i.test(src)) return false; // extension page, chrome://, file:, ...
        if (promptBases.some(base => src.startsWith(base))) return false;
        const srcDomain = getDomain(src);
        if (!srcDomain) return false;
        if (isSameSiteDomain(srcDomain, domain)) return false;
        if (targetSites.some(t => isSameSiteDomain(srcDomain, t))) return false;
        // Transparent hops: link shorteners, and the page a client redirect came from.
        if (isLinkShortener(src)) continue;
        if (i === 0 && !usedOpener && nav.clientRedirect) continue;
        return true;
    }
}

// Cheap in-memory copy of the settings that decide whether a URL is a link-bypass CANDIDATE
// (site has link bypass on + URL is a catalog content page). onUpdated(loading) often fires
// before onCommitted; for candidates it must not redirect to the picker before the transition
// data arrives. Refreshed from storage.onChanged, re-read lazily after a worker restart.
let linkBypassSnapshot = null;
const linkBypassSnapshotReady = (async () => {
    try {
        const d = await chrome.storage.local.get(['targetSites', 'siteSettings', 'globalRules']);
        if (!linkBypassSnapshot) linkBypassSnapshot = d || {};
    } catch (e) {
        if (!linkBypassSnapshot) linkBypassSnapshot = {};
    }
})();
if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        const keys = ['targetSites', 'siteSettings', 'globalRules'].filter(k => k in changes);
        if (keys.length === 0) return;
        const next = { ...(linkBypassSnapshot || {}) };
        for (const k of keys) next[k] = changes[k].newValue;
        linkBypassSnapshot = next;
    });
}

function isLinkBypassCandidate(url, domain) {
    const snap = linkBypassSnapshot;
    const catalog = globalThis.WTBSites;
    if (!snap || !catalog || !domain) return false;
    const targets = Array.isArray(snap.targetSites) ? snap.targetSites : DEFAULT_TARGETS;
    if (!targets.includes(domain)) return false;
    if (!resolveSiteSettings(domain, snap).linkBypass) return false;
    return catalog.classify(url) === 'content';
}

// Core navigation listener
chrome.tabs.onUpdated.addListener(async (tabId, changeInfo, tab) => {
    if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated fired', { tabId, changeInfo, tabUrl: tab.url });

    // We only care if URL changed or status is loading (initial load)
    if (!changeInfo.url && changeInfo.status !== 'loading') return;

    // Prefer changeInfo.url (the actual new destination) over tab.url, which can be stale
    // when status events fire after a redirect has already been issued.
    const currentUrl = changeInfo.url || tab.url;

    // If the tab has committed to the prompt page, mark it and clear the debounce lock —
    // the redirect is complete, so a later event for this tab should be treated fresh.
    if (currentUrl.startsWith(chrome.runtime.getURL('prompt.html'))) {
        tabsCurrentlyAtPrompt.add(tabId);
        processingTabs.delete(tabId);
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: landed at prompt.html', { tabId });
        return;
    }

    // If the tab was genuinely at prompt.html and is now navigating away (e.g. after
    // starting a session), clear the pending markers and fall through to process it.
    if (tabsCurrentlyAtPrompt.has(tabId)) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: navigating away from prompt.html, clearing pending flags', { tabId, currentUrl });
        tabsCurrentlyAtPrompt.delete(tabId);
        pendingPromptTabs.delete(tabId);
    } else if (pendingPromptTabs.has(tabId)) {
        // Tab was redirected to prompt but hasn't landed there yet. Intermediate `loading`
        // hops (e.g. site.com -> www.site.com mid-chain) are ignored so they don't race a
        // second, competing redirect. Once the navigation actually settles (status:
        // 'complete') somewhere that isn't the prompt page, our redirect lost that race —
        // hand off to the real access-check backstop instead of silently giving up.
        if (changeInfo.status !== 'complete') {
            if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: ignoring intermediate loading hop while pending', { tabId, currentUrl, status: changeInfo.status });
            return;
        }
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: pending tab settled off prompt page', { tabId, currentUrl });
        await backstopPendingTab(tabId, currentUrl);
        return;
    }

    if (pendingReplacementResolution.has(tabId)) {
        // onReplaced's retry (below) is actively waiting for this specific tab's real
        // destination via its own scoped listener — defer to it entirely rather than also
        // acting on this event ourselves, which would double-process it.
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: deferring to onReplaced retry in flight', { tabId, currentUrl });
        return;
    }

    const domain = getDomain(currentUrl);
    if (!domain) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: no resolvable domain, ignoring', { tabId, currentUrl });
        return;
    }

    // Spec 07: a link-bypass candidate (site has link bypass on, URL is a content page) is
    // decided by onCommitted / onHistoryStateUpdated, which carry the transition data. Deciding
    // here (often before the commit) would send an eligible link to the picker. Doesn't take the
    // debounce lock, so the webNavigation event for this same nav key isn't swallowed.
    if (!linkBypassSnapshot) await linkBypassSnapshotReady;
    if (isLinkBypassCandidate(currentUrl, domain)) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: link-bypass candidate, deferring to webNavigation', { tabId, currentUrl });
        return;
    }

    // A rapid duplicate of an in-flight check for this SAME navigation. Sites fire many
    // onUpdated events per navigation (loading/complete, title, favicon, SPA route changes —
    // this is especially aggressive on Firefox and on the exact sites this extension targets),
    // and without this lock each one independently re-issues its own tabs.update() redirect,
    // which itself triggers more onUpdated events — a flicker loop that can take minutes to
    // settle before the block finally sticks. Gated on a normalized nav key, not just tabId or
    // domain, so a genuinely different, subsequent navigation on the same tab isn't swallowed
    // just because it lands inside this window — whether that's a different domain (e.g.
    // Chrome's own chrome://newtab/ -> search-warmup -> destination chain) or the SAME domain
    // but a different destination (e.g. a stray SPA event on a YouTube video page followed
    // moments later by the user actually navigating to the homepage — see lastCheckedNavKey
    // above).
    const navKey = getNavKey(currentUrl);
    if (processingTabs.has(tabId) && lastCheckedNavKey.get(tabId) === navKey) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] onUpdated: skipped, processingTabs locked for same nav key', { tabId, currentUrl, navKey });
        return;
    }

    processingTabs.add(tabId);
    lastCheckedNavKey.set(tabId, navKey);
    try {
        await guardNavigation(tabId, currentUrl, domain);
    } finally {
        // Release the lock after a short delay so the redirect has time to take effect
        // before we listen again — this debounces the event stream.
        setTimeout(() => {
            processingTabs.delete(tabId);
        }, 1000);
    }
});

// Supplementary navigation listener for cases where tabs.onUpdated fires unreliably or not at
// all: Playwright's Juggler protocol in Firefox, and — via onHistoryStateUpdated below — SPA
// route changes (pushState/replaceState) on target sites like YouTube search, video-to-video
// navigation, and Reddit/Instagram in-app routing, none of which are full page navigations.
// `nav` (spec 07): link-bypass context built by the onCommitted wrapper below; {} for SPA
// (onHistoryStateUpdated) navigations, which never grant link bypass.
async function handleWebNavigationEvent({ tabId, url, frameId }, nav = {}) {
    if (WTB_DEBUG) console.log('[WTB DEBUG] handleWebNavigationEvent fired', { tabId, url, frameId });
    if (frameId !== 0) return;
    if (!url) return;
    if (url.startsWith('chrome-extension://') || url.startsWith('moz-extension://')) return;
    // Any ordinary page load (target site or not) counts as the day's browsing activity for
    // morning blocking — e.g. checking email first thing still starts the morning clock.
    if (/^https?:/.test(url)) noteBrowsingActivity(tabId).catch(() => {});
    if (pendingPromptTabs.has(tabId)) {
        // onCommitted/onHistoryStateUpdated only fire once a navigation has resolved to its
        // final URL (no intermediate 'loading' hops to filter, unlike onUpdated above), so any
        // event here for a pending tab means our redirect lost the race — hand off to the real
        // access-check backstop instead of silently giving up.
        if (WTB_DEBUG) console.log('[WTB DEBUG] handleWebNavigationEvent: pending tab settled off prompt page', { tabId, url });
        await backstopPendingTab(tabId, url, nav || {});
        return;
    }
    if (pendingReplacementResolution.has(tabId)) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] handleWebNavigationEvent: deferring to onReplaced retry in flight', { tabId, url });
        return;
    }
    const domain = getDomain(url);
    if (!domain) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] handleWebNavigationEvent: no resolvable domain, ignoring', { tabId, url });
        return;
    }

    // See the matching comment in onUpdated above: only swallow a duplicate for the SAME
    // nav key, not a genuinely different navigation landing inside the debounce window.
    const navKey = getNavKey(url);
    if (processingTabs.has(tabId) && lastCheckedNavKey.get(tabId) === navKey) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] handleWebNavigationEvent: skipped, processingTabs locked for same nav key', { tabId, url, navKey });
        return;
    }

    processingTabs.add(tabId);
    lastCheckedNavKey.set(tabId, navKey);
    try {
        await guardNavigation(tabId, url, domain, nav || {});
    } finally {
        setTimeout(() => { processingTabs.delete(tabId); }, 1000);
    }
}

// Spec 07: every top-frame commit captures the tab's previous pages (the link-bypass source)
// and is then recorded in tab memory, before the usual handling.
async function handleCommittedEvent(details) {
    if (!details || details.frameId !== 0 || !details.url) return handleWebNavigationEvent(details || {});
    if (!tabSourceMemoryLoaded) await tabSourceMemoryReady;
    const nav = buildCommitNav(details);
    recordTabCommit(details.tabId, details.url, nav.transitionQualifiers);
    return handleWebNavigationEvent(details, nav);
}

chrome.webNavigation.onCommitted.addListener(handleCommittedEvent);
// onCommitted never fires for History API (pushState/replaceState) navigations — this is the
// dedicated event for those, needed because YouTube/Reddit/Instagram are SPAs that change the
// URL client-side (e.g. YouTube search, clicking between videos) without a full navigation.
// Chrome reports a transitionType here too; it is ignored (an SPA route change is in-site and
// never grants link bypass).
chrome.webNavigation.onHistoryStateUpdated.addListener(details => handleWebNavigationEvent(details, { kind: 'history' }));

// Tab memory cleanup (spec 07). Separate listeners: the onRemoved/onReplaced handlers below
// belong to the redirect-race machinery.
chrome.tabs.onRemoved.addListener(tabId => forgetTabSource(tabId));
chrome.tabs.onReplaced.addListener((addedTabId, removedTabId) => forgetTabSource(removedTabId));

// activeSessions and cooldowns are global objects in storage. Since we read, modify, and 
// write them back entirely, concurrent operations across DIFFERENT domains can still clobber 
// each other. A global queue ensures all session-mutating operations run strictly sequentially.
let globalSessionQueue = Promise.resolve();

function enqueueSessionOp(opFn) {
    const thisCall = globalSessionQueue.catch(() => {}).then(opFn);
    globalSessionQueue = thisCall.catch(() => {});
    return thisCall;
}

function checkAccess(tabId, url, domain, nav = {}) {
    return enqueueSessionOp(() => checkAccessSerialized(tabId, url, domain, nav));
}

// --- Access decision pipeline ---
// checkAccessSerialized runs an ordered list of stage functions inside the single serialized
// queue op. Each stage gets the shared context `ctx` and returns undefined (no decision, go on to
// the next stage) or a decision, ALLOW or BLOCK, after doing its own redirect / side effects.
// Stages share ctx.sessions / ctx.cooldowns (the objects read once in loadAccessContext) and may
// mutate them, exactly like the single function body they were split out of.
// Parallel specs edit only the stage function marked as theirs.
const ALLOW = Object.freeze({ allow: true });
const BLOCK = Object.freeze({ block: true });

// Per-site settings (spec 06). siteSettings[domain] = { alwaysBlocked, linkBypass } (missing =
// SITE_DEFAULTS); globalRules = { alwaysBlocked, linkBypass }, each 'perSite' (default) | 'on' |
// 'off', and a global 'on'/'off' wins over every site's own value. Copy in options/common.js.
const SITE_DEFAULTS = Object.freeze({ alwaysBlocked: true, linkBypass: false });
// Owned by spec 06. Pure; must work on unmigrated / empty storage (absent = today's behaviour).
function resolveSiteSettings(domain, data) {
    const d = data || {};
    const siteSettings = (d.siteSettings && typeof d.siteSettings === 'object') ? d.siteSettings : {};
    const globalRules = (d.globalRules && typeof d.globalRules === 'object') ? d.globalRules : {};
    const stored = siteSettings[domain] || {};
    const own = { ...SITE_DEFAULTS };
    for (const k of Object.keys(SITE_DEFAULTS)) if (typeof stored[k] === 'boolean') own[k] = stored[k];
    const g = k => globalRules[k] === 'on' ? true : globalRules[k] === 'off' ? false : own[k];
    const catalog = globalThis.WTBSites || null;
    return {
        alwaysBlocked: g('alwaysBlocked'),
        linkBypass: !!(g('linkBypass') && catalog && catalog.supportsLinkBypass(domain)),
    };
}

// Owned by spec 04. A cooldown length in minutes: a positive integer (numeric strings accepted,
// since legacy options builds could store them), else null.
function validCooldownMinutes(v) {
    const n = (typeof v === 'string' && v.trim() !== '') ? Number(v) : v;
    return (typeof n === 'number' && Number.isInteger(n) && n >= 1) ? n : null;
}

// Owned by spec 04. The single cooldown length (minutes). `cooldownMinutes` wins when valid.
// Before the '2.0-single-cooldown' migration has run, fall back to the legacy per-type key
// exactly as the old readers did (`durationCooldown || 30` / `countCooldown || 30`), so
// unmigrated storage behaves identically; with no type, the max of both (what the migration
// writes). Callers keep the legacy keys in their storage.get lists for this fallback.
function cooldownMinutesOf(data, type) {
    const d = data || {};
    const unified = validCooldownMinutes(d.cooldownMinutes);
    if (unified !== null) return unified;
    if (type === 'duration') return d.durationCooldown || 30;
    if (type === 'count') return d.countCooldown || 30;
    return Math.max(d.durationCooldown || 30, d.countCooldown || 30);
}

// Owned by spec 00; pieces may ADD keys to the read list (04 cooldownMinutes, 03 overrideGrants, ...).
// One storage read for the whole decision. `nav` = { transitionType, transitionQualifiers,
// sourceUrl } (filled by spec 07; {} otherwise).
async function loadAccessContext(tabId, url, domain, nav = {}) {
    const data = await chrome.storage.local.get([
        'activeSessions', 'cooldowns', 'countCooldown', 'durationCooldown', 'cooldownMinutes',
        'scheduledLimits', 'scheduledUsage', 'scheduledSpanStart', 'scheduledSpanLastLiveness',
        'scheduledSpans', 'targetSites',
        'siteSettings', 'globalRules', 'overrideGrants',
    ]);
    const catalog = globalThis.WTBSites || null;
    return {
        tabId, url, domain,
        nav: nav || {},
        data,
        now: Date.now(),
        sessions: data.activeSessions || {},
        cooldowns: data.cooldowns || {},
        scheduledLimits: data.scheduledLimits || [],
        scheduledUsage: data.scheduledUsage || {},
        spans: readScheduledSpans(data, data.scheduledLimits || []),
        targetSites: data.targetSites || DEFAULT_TARGETS,
        // Work run only if the final decision is ALLOW (see checkAccessSerialized), e.g.
        // recording a scheduled-limit count for an item the user actually gets to open.
        onAllow: [],
        // Legacy global span (unused by 2.0 decisions; kept for readers that predate spec 05).
        spanStart: data.scheduledSpanStart ?? null,
        lastLiveness: data.scheduledSpanLastLiveness ?? null,
        grants: data.overrideGrants || {},
        site: resolveSiteSettings(domain, data),
        catalogEntry: catalog ? catalog.lookup(domain) : null,
    };
}

// Owned by spec 00. Not a decision: any visit counts as browsing activity for morning blocking. If this visit is
// the day's first, other target-site tabs left open overnight get swept to the block screen too;
// this tab itself is handled by stageMorningBlock. Runs first so every visit is recorded, even
// one a later emergency grant (stage 0) lets through.
async function stageRecordActivity(ctx) {
    if (await recordMorningActivity(ctx.now)) await sweepTabsForMorningBlock(ctx.tabId);
    return undefined;
}

// Owned by spec 03. Emergency grant active for this domain -> ALLOW (bypasses everything below).
// An expired grant is deleted here (we're inside the queue). The grant never touches the
// domain's session or cooldown, so whatever was in force before simply resumes once it ends.
async function stageEmergencyGrant(ctx) {
    const { domain, now, grants } = ctx;
    const grant = grants[domain];
    if (!grant) return undefined;
    if (isGrantActive(grant, now)) return ALLOW;
    delete grants[domain];
    await chrome.storage.local.set({ overrideGrants: grants });
    return undefined;
}

// Owned by spec 05. Scheduled limits whose scope includes this domain (a full block, used-up
// minutes or a used-up count overrides even an active session).
// Count: an in-force, in-scope limit with limitCount counts each NEW countable item (YouTube
// video id) once per occurrence. The Nth item is allowed; after that every navigation in scope
// blocks except reopening an already-counted item. The item is recorded only if this
// navigation is finally allowed (ctx.onAllow), so a video the picker/cooldown then refuses
// doesn't use up the count. Recorded whatever kind of session lets it through.
async function stageScheduledLimits(ctx) {
    if (ctx.hardBypass) return undefined; // link bypass (stageLinkBypass)
    const { tabId, url, domain, now, scheduledLimits, scheduledUsage, spans, targetSites } = ctx;
    const scoped = scheduledLimits.filter(e => entryAppliesTo(e, domain, targetSites));
    if (scoped.length === 0) return undefined;

    const patternActiveMap = await buildHalfFullPatternMap(scoped, now);
    const contentId = countableContentId(domain, url);
    const blocking = checkScheduledLimits(scoped, scheduledUsage, spans, now, patternActiveMap, { domain, targetSites, contentId });
    if (blocking.length > 0) {
        const entry = blocking[0];
        const reason = scheduledBlockReason(entry, scheduledUsage, spans, now) || 'block';
        const promptUrl = chrome.runtime.getURL(
            `prompt.html?url=${encodeURIComponent(url)}&msg=SCHEDULED_LIMIT&limitId=${encodeURIComponent(entry.id)}&reason=${reason}`
        );
        await redirectToPrompt(tabId, promptUrl);
        return BLOCK;
    }

    if (contentId) {
        const counting = scoped.filter(e => hasCountBudget(e) && isWindowActive(e, now)
            && !(e.halfFullPattern && patternActiveMap[e.id] === false)
            && !countedIdsFor(e, scheduledUsage, now).includes(contentId));
        if (counting.length > 0) ctx.onAllow.push(() => recordScheduledCounts(counting, contentId, now));
    }
    return undefined;
}

// Adds `contentId` to each entry's countedIds for its current occurrence (inside the queue).
async function recordScheduledCounts(entries, contentId, now = Date.now()) {
    const data = await chrome.storage.local.get({ scheduledUsage: {} });
    const usage = { ...(data.scheduledUsage || {}) };
    for (const entry of entries) {
        const dateKey = getWindowDateKey(entry, now);
        const prev = usage[entry.id];
        const same = !!prev && prev.dateKey === dateKey;
        const counted = same && Array.isArray(prev.countedIds) ? prev.countedIds : [];
        if (counted.includes(contentId) || counted.length >= entry.limitCount) continue;
        usage[entry.id] = {
            dateKey,
            bankedSeconds: same ? (prev.bankedSeconds || 0) : 0,
            countedIds: [...counted, contentId],
        };
    }
    await chrome.storage.local.set({ scheduledUsage: usage });
}

// Owned by spec 00 (03 needs no change here: its grant check runs earlier, in stage 0).
// Morning blocking: same strength as a full-block scheduled limit (overrides any session) for
// the first minutes after the day's first browsing.
async function stageMorningBlock(ctx) {
    if (ctx.hardBypass) return undefined; // link bypass (stageLinkBypass)
    if (await getActiveMorningBlock(ctx.now)) {
        await redirectToPrompt(ctx.tabId, morningBlockPromptUrl(ctx.url));
        return BLOCK;
    }
    return undefined;
}

// Owned by spec 06. Site mode "limits only" (Always blocked off, after global rules) -> ALLOW +
// metered 'free' session. Emergency, scheduled limits and morning blocking already ran (unless link
// bypass skipped them), so the site is only stopped by those / short-form. The 'free' session has no end: it bills
// scheduled-limit spans only while content.js heartbeats keep lastActive within
// SPAN_TOLERANCE_MS (see isSessionGrantingAccess). Any other session on the domain is replaced
// (the user chose free mode; its timers/count no longer apply). A leftover cooldown is ignored,
// not deleted: if the site goes back to Always blocked it still applies while unexpired.
async function stageSiteMode(ctx) {
    const { domain, now, sessions, site } = ctx;
    if (site.alwaysBlocked) return undefined;
    const prev = sessions[domain];
    if (prev && prev.type === 'free') {
        prev.lastActive = now;
    } else {
        sessions[domain] = { type: 'free', origin: 'limitsOnly', startTime: now, lastActive: now };
    }
    await chrome.storage.local.set({ activeSessions: sessions });
    await syncSpanStateSerialized(now);
    return ALLOW;
}

// Owned by spec 07. Link bypass beats EVERYTHING except the emergency grant's own ALLOW: short-
// form blocks, scheduled limits and morning blocking are skipped for the linked item (ctx.hardBypass
// is read by stageScheduledLimits / stageMorningBlock; guardShortForm uses hasLinkBypassPass).
// Runs first in the pipeline. Eligible only when ALL hold (see the loophole review above
// LINK_SHORTENER_HOSTS):
//   1. the site is a target and its resolved linkBypass is on (per site or global rule; catalog
//      sites only),
//   2. the URL is a catalog *content* page (never home/feed/other),
//   3. a top-frame onCommitted with transitionType 'link' and neither forward_back nor
//      from_address_bar (SPA history updates, onUpdated-only and onReplaced paths never qualify),
//   4. the source page (tab memory, else the opener tab) is http(s), on another site, and that
//      site is not a target site.
// Then: an existing duration/count session (or a single_url one for this same item) still
// decides the session part by itself (stageActiveSession); a "limits only" site is handled by
// stageSiteMode; otherwise the grant replaces any session with a single_url session for just
// this item. A later navigation to the SAME item (reload, SPA re-fire) keeps bypassing via that
// session; leaving the item goes back through normal blocking (cooldown screen if a cooldown is
// still running: the cooldown record is never touched). Billed to time limits like any
// single_url session (it can use a limit up, it just isn't stopped by it).
function isLinkBypassPassSession(session, url) {
    return !!session && session.type === 'single_url' && session.origin === 'linkBypass'
        && !!url && checkSingleUrlMatch(url, session.targetUrl);
}

async function isLinkBypassArrival(ctx) {
    const { url, domain, site, nav, targetSites } = ctx;
    if (!site.linkBypass || !targetSites.includes(domain)) return false;
    if (!nav || nav.kind !== 'commit' || nav.transitionType !== 'link') return false;
    const qualifiers = nav.transitionQualifiers || [];
    if (qualifiers.includes('forward_back') || qualifiers.includes('from_address_bar')) return false;
    const catalog = globalThis.WTBSites;
    if (!catalog || catalog.classify(url) !== 'content') return false;
    return isExternalLinkSource(ctx);
}

// Read-only: does this navigation carry a link-bypass pass (a fresh eligible arrival, or the
// item of a running link-bypass session)? Used by guardShortForm, which runs before the pipeline.
function hasLinkBypassPass(tabId, url, domain, nav = {}) {
    return enqueueSessionOp(async () => {
        const ctx = await loadAccessContext(tabId, url, domain, nav);
        if (ctx.site.linkBypass && isLinkBypassPassSession(ctx.sessions[domain], url)) return true;
        return isLinkBypassArrival(ctx);
    }).catch(() => false);
}

// For tab sweeps: reads activeSessions once; (domain, url) -> true when that tab is showing the
// item of a running link-bypass session.
async function linkBypassPassChecker() {
    let sessions = {};
    try { sessions = (await chrome.storage.local.get({ activeSessions: {} })).activeSessions || {}; } catch (e) {}
    return (domain, url) => isLinkBypassPassSession(sessions[domain], url);
}

async function stageLinkBypass(ctx) {
    const { url, domain, now, sessions, site } = ctx;
    const existing = sessions[domain];

    if (site.linkBypass && isLinkBypassPassSession(existing, url)) {
        existing.lastActive = now;
        await chrome.storage.local.set({ activeSessions: sessions });
        ctx.hardBypass = true;
        return ALLOW;
    }

    if (!(await isLinkBypassArrival(ctx))) return undefined;
    ctx.hardBypass = true; // skips scheduled limits + morning blocking below

    if (!site.alwaysBlocked) return undefined; // limits-only site: stageSiteMode allows + meters
    if (existing && (existing.type === 'duration' || existing.type === 'count')) return undefined;
    if (existing && existing.type === 'single_url' && checkSingleUrlMatch(url, existing.targetUrl)) return undefined;

    sessions[domain] = { type: 'single_url', origin: 'linkBypass', targetUrl: url, startTime: now, lastActive: now };
    await chrome.storage.local.set({ activeSessions: sessions });
    await syncSpanStateSerialized(now);
    return ALLOW;
}

// Owned by spec 00 (04 swaps the cooldown-minutes reads; 06 adds the 'free' session case).
// Active session (duration / count / single_url).
async function stageActiveSession(ctx) {
    const { tabId, url, domain, now, data, sessions, cooldowns } = ctx;

    // Spec 06: a 'free' session only exists while the site is limits-only (stageSiteMode allows
    // before this stage). Reaching here with one means the site is Always blocked again: drop
    // it and continue to the cooldown / picker as if there were no session.
    if (sessions[domain] && sessions[domain].type === 'free') {
        delete sessions[domain];
        await chrome.storage.local.set({ activeSessions: sessions });
        await syncSpanStateSerialized(now);
    }

    // 1. Check Active Session (Priority over Cooldown for Unlimited)
    if (sessions[domain]) {
        const session = sessions[domain];

        // Validation Logic per type
        if (session.type === 'duration') {
            const endTime = session.endTime;
            const cooldownDuration = cooldownMinutesOf(data, 'duration');
            const cooldownEndTime = endTime + (cooldownDuration * 60 * 1000);

            if (now > cooldownEndTime) {
                 // Session exited AND Cooldown exited while browser was closed
                 delete sessions[domain];
                 await chrome.storage.local.set({ activeSessions: sessions });
                 await syncSpanStateSerialized(now);

                 const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=Session%20Expired`);
                 await redirectToPrompt(tabId, promptUrl);
                 return BLOCK;
            } else if (now > endTime) {
                // Expired -> Start Cooldown (Backdated to actual end time) -> Redirect
                await endSessionAndStartCooldownInternal(domain, 'duration', endTime, isCooldownBypassOrigin(session.origin));
                await syncSpanStateSerialized(now);
                const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=Time%20Up`);
                await redirectToPrompt(tabId, promptUrl);
                return BLOCK;
            }
            return ALLOW; // Allow access

        } else if (session.type === 'count') {
            // YouTube specific: Check video ID
            const videoId = getYouTubeVideoId(url);

            // Initialize array if missing (migration)
            if (!session.watchedVideoIds) session.watchedVideoIds = [];
            if (session.lastVideoId && !session.watchedVideoIds.includes(session.lastVideoId)) {
                 session.watchedVideoIds.push(session.lastVideoId); // migrates old single ID
            }

            // A video already on the whitelist stays reachable even once this session's clock
            // has fully run out below — only a genuinely NEW video needs to force the user back
            // through the block screen. Without this, every already-granted video retroactively
            // gets blocked the moment the cooldown ends (or the inactivity window lapses), even
            // though nothing changed about that specific video's access.
            //
            // Deliberately NOT extended to non-video pages (e.g. the homepage, search, the
            // subscriptions feed): those have no videoId, so a blanket "no ID = known content"
            // rule let a stale/expired session silently keep serving them with no prompt at all,
            // while the very next click into an actual (new) video still correctly ended the
            // session and threw up the block screen — the user only found out the session had
            // expired after already queuing up videos to watch, not the moment they landed on
            // the site. A non-video page must re-trigger the same expiry/prompt flow a new video
            // would.
            const isKnownContent = !!videoId && session.watchedVideoIds.includes(videoId);

            // Check Expiry first
            if (session.cooldownEndTime && now > session.cooldownEndTime) {
                 if (isKnownContent) return ALLOW; // Allow: already-granted content, cooldown already fully served

                 delete sessions[domain];
                 await chrome.storage.local.set({ activeSessions: sessions });
                 await syncSpanStateSerialized(now);

                 const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=Session%20Expired`);
                 await redirectToPrompt(tabId, promptUrl);
                 return BLOCK;
            }

            // Check for inactivity (similar to unlimited) — but only when there's no cooldown
            // clock already governing this session. A session with a still-pending
            // cooldownEndTime (even a long one) must have ITS end time stay authoritative for
            // whether a genuinely new video is allowed, not get short-circuited into an early
            // "Session Expired" reset just because the user happened to be away longer than this
            // shorter, unrelated timeout — that would let a new video jump the remaining cooldown.
            if (!session.cooldownEndTime && now - (session.lastActive || session.startTime) > SESSION_INACTIVITY_TIMEOUT_MS) {
                 if (isKnownContent) return ALLOW; // Allow: same already-granted content, just a stale timestamp

                 // Session Expired due to inactivity
                 delete sessions[domain];
                 await chrome.storage.local.set({ activeSessions: sessions });
                 await syncSpanStateSerialized(now);

                 const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=Session%20Expired`);
                 await redirectToPrompt(tabId, promptUrl);
                 return BLOCK;
            }

            if (videoId && !session.watchedVideoIds.includes(videoId)) {
                // New unique video detected
                session.videosWatched = (session.videosWatched || 0) + 1;

                if (session.videosWatched > session.targetCount) {
                    // Start Cooldown / Limit Reached
                    if (!session.cooldownEndTime) {
                         const cooldownDuration = cooldownMinutesOf(data, 'count');
                         const cooldownEnd = now + (cooldownDuration * 60 * 1000);
                         session.cooldownEndTime = cooldownEnd;

                         cooldowns[domain] = {
                             startTime: now,
                             duration: cooldownDuration * 60 * 1000
                         };

                         sessions[domain] = session;
                         await chrome.storage.local.set({ activeSessions: sessions, cooldowns: cooldowns });
                         // This can be the very first place cooldownEndTime is ever set for this
                         // session (e.g. targetCount 0, or opening straight into an over-cap
                         // video) — pull the alarm in to match it, in case it's sooner than
                         // whatever inactivity-only timing was previously scheduled.
                         scheduleCountInactivityAlarm(domain, session, now);
                    }

                    await syncSpanStateSerialized(now);
                    const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=Limit%20Reached`);
                    await redirectToPrompt(tabId, promptUrl);
                    return BLOCK;
                } else {
                     // Add to whitelist
                     session.watchedVideoIds.push(videoId);
                     session.lastActive = now;

                     // Check if we just hit the limit (Nth video) — cooldown starts NOW even
                     // though this navigation (the Nth video itself) is still allowed through.
                     if (session.videosWatched === session.targetCount) {
                         const cooldownDuration = cooldownMinutesOf(data, 'count'); // default 30 min
                         // Start cooldown NOW
                         const cooldownEnd = now + (cooldownDuration * 60 * 1000);
                         session.cooldownEndTime = cooldownEnd;

                         cooldowns[domain] = {
                             startTime: now,
                             duration: cooldownDuration * 60 * 1000
                         };
                     }

                    // After any cooldownEndTime this navigation may have just set above, so a
                    // short countCooldown gets scheduled against, not just the longer
                    // inactivity-only fallback.
                    scheduleCountInactivityAlarm(domain, session, now);
                    sessions[domain] = session;
                    await chrome.storage.local.set({ activeSessions: sessions, cooldowns: cooldowns });
                }
            } else {
                 // Watching a known/whitelisted video OR not a video page
                 if (!session.lastActive || now - session.lastActive > 5000) { // 5s throttle
                     session.lastActive = now;
                     scheduleCountInactivityAlarm(domain, session, now);
                     sessions[domain] = session;
                     await chrome.storage.local.set({ activeSessions: sessions });
                 }
            }

            // This navigation itself may have just started a cooldown (the Nth-video case
            // above) — resync so the span correctly closes even though this call still
            // allows access.
            await syncSpanStateSerialized(now);
            return ALLOW; // Allow access
        } else if (session.type === 'single_url') {
            if (checkSingleUrlMatch(url, session.targetUrl)) {
                 // Keep lastActive fresh so isSessionGrantingAccess's span-tracking-only
                 // liveness bound (see above) doesn't time out an actively-revisited session.
                 session.lastActive = now;
                 sessions[domain] = session;
                 await chrome.storage.local.set({ activeSessions: sessions });
                 return ALLOW; // Allow access
            } else {
                 // Navigated away. End this single_url session.
                 delete sessions[domain];
                 await chrome.storage.local.set({ activeSessions: sessions });
                 await syncSpanStateSerialized(now);

                 const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=Finished`);
                 await redirectToPrompt(tabId, promptUrl);
                 return BLOCK;
            }
        }
    }

    return undefined;
}

// Owned by spec 00. Cooldown (no active session decided above).
async function stageCooldown(ctx) {
    const { tabId, url, domain, now, cooldowns } = ctx;

    // 2. Check Cooldown (If no active session)
    if (cooldowns[domain]) {
        const { startTime, duration } = cooldowns[domain];
        const endTime = startTime + duration; // Calculate end time dynamically

        if (endTime > now) {
            const minutesLeft = Math.ceil((endTime - now) / 60000);
            const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&cooldown=${minutesLeft}`);
            await redirectToPrompt(tabId, promptUrl);
            return BLOCK;
        } else {
            // Expired, clean up
            delete cooldowns[domain];
            await chrome.storage.local.set({ cooldowns });
        }
    }

    return undefined;
}

// Owned by spec 00. No session and no cooldown -> session picker. Always decides.
async function stagePicker(ctx) {
    const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(ctx.url)}`);
    await redirectToPrompt(ctx.tabId, promptUrl);
    return BLOCK;
}

const ACCESS_STAGES = [
    stageRecordActivity,   // not a decision; records morning activity
    stageLinkBypass,       // 07: grants a pass that skips stages 2-3 (and short-form, see guardShortForm)
    stageEmergencyGrant,   // 03
    stageScheduledLimits,  // 05
    stageMorningBlock,
    stageSiteMode,         // 06
    stageActiveSession,
    stageCooldown,
    stagePicker,
];

// Returns true if this call blocked/redirected the tab, false if access was allowed (the tab's
// own navigation proceeds normally). Callers that re-run this against a tab already sitting on
// prompt.html (see syncOtherPromptTabs) use the return value to know whether they still need to
// actively navigate it forward — "allowed" alone doesn't move a tab that isn't mid-navigation.
// `nav` is optional (spec 07 passes webNavigation transition data).
async function checkAccessSerialized(tabId, url, domain, nav = {}) {
    // Reconcile span state from current reality before making the blocking decision.
    await syncSpanStateSerialized(Date.now());

    const ctx = await loadAccessContext(tabId, url, domain, nav);
    if (WTB_DEBUG) console.log('[WTB DEBUG] checkAccessSerialized', { tabId, url, domain, activeSessions: ctx.sessions, cooldowns: ctx.cooldowns });

    for (const stage of ACCESS_STAGES) {
        const r = await stage(ctx);
        if (r) {
            if (r.allow === true) {
                for (const fn of ctx.onAllow) await fn();
            }
            return r.block === true;
        }
    }
    return true; // unreachable: stagePicker always decides
}

// Same item: identical URL, or the same catalog site (aliases such as youtu.be / old.reddit.com
// included) and the same content id (sites.js contentId: YouTube video id incl. shorts/live/
// youtu.be, Reddit post id, Instagram post/reel id, X status, ...). Query/slug differences don't
// matter; anything without a content id (homepage, feed, unknown site) only matches itself.
function checkSingleUrlMatch(currentUrl, targetUrl) {
    if (!currentUrl || !targetUrl) return false;
    if (currentUrl === targetUrl) return true;
    const catalog = globalThis.WTBSites;
    if (!catalog) return false;
    const siteOf = u => {
        const d = getDomain(u);
        return d ? (catalog.keyFor(d) || d) : null;
    };
    const currSite = siteOf(currentUrl);
    if (!currSite || currSite !== siteOf(targetUrl)) return false;
    const currId = catalog.contentId(currentUrl);
    return !!currId && currId === catalog.contentId(targetUrl);
}

function getYouTubeVideoId(url) {
    try {
        const u = new URL(url);
        // youtu.be short links carry the video ID in the path (youtu.be/VIDEO_ID), not a `v`
        // query param — without this branch every youtu.be link resolves to no ID at all.
        if (u.hostname.includes('youtu.be')) {
            return u.pathname.slice(1).split('/')[0] || null;
        }
        if (u.hostname.includes('youtube.com')) {
            if (u.pathname.startsWith('/shorts/')) {
                return u.pathname.split('/shorts/')[1].split('/')[0];
            }
            return u.searchParams.get('v');
        }
    } catch(e) {}
    return null;
}

async function endSessionAndStartCooldownInternal(domain, type, overrideStartTime = null, isExtend = false) {
    const data = await chrome.storage.local.get(['activeSessions', 'cooldowns', 'durationCooldown', 'countCooldown', 'cooldownMinutes']);
    const sessions = data.activeSessions || {};
    const cooldowns = data.cooldowns || {};

    delete sessions[domain];

    // An Extend grant ending should resume the ORIGINAL cooldown it was carved out of, not
    // start a brand-new full-length one — starting an Extend session never touches
    // cooldowns[domain] (see startSessionInternal), so the original record is still sitting
    // here untouched. Overwriting it here was the bug: every Extend click was silently pushing
    // the real cooldown further into the future by a full cooldown length, directly
    // contradicting the UI's own "grants a brief extra window without resetting your cooldown."
    if (!isExtend) {
        const durationMinutes = cooldownMinutesOf(data, type === 'duration' ? 'duration' : 'count');

        // New Structure: Store start time and duration
        cooldowns[domain] = {
            startTime: overrideStartTime || Date.now(),
            duration: durationMinutes * 60 * 1000,
            originalType: type
        };
    }

    await chrome.storage.local.set({ activeSessions: sessions, cooldowns: cooldowns });
}

function endSessionAndStartCooldown(domain, type, overrideStartTime = null, isExtend = false) {
    return enqueueSessionOp(() => endSessionAndStartCooldownInternal(domain, type, overrideStartTime, isExtend));
}

// Handle Alarms for Duration Expiry
chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name.startsWith('session_')) {
        const domain = alarm.name.split('session_')[1];
        // Session expired.
        // Get active tabs for this domain and redirect them.
        const tabs = await chrome.tabs.query({});
        const data = await chrome.storage.local.get(['activeSessions']);

        // Verify session is still active and duration type
        if (data.activeSessions && data.activeSessions[domain] && data.activeSessions[domain].type === 'duration') {
             const session = data.activeSessions[domain];
             await endSessionAndStartCooldown(domain, 'duration', session.endTime, isCooldownBypassOrigin(session.origin));

             // This alarm ends a session with zero navigation involved — if it was the sole
             // granting session, the span must close here, or it would stay open indefinitely
             // until some unrelated event happens to touch it.
             await syncSpanState(Date.now());

             // Redirect pages immediately (not while an emergency grant covers the domain).
             const granted = await activeGrantDomains();
             await Promise.all(tabs.map(async tab => {
                 try {
                     if (getDomain(tab.url) === domain && !granted.has(domain)) {
                          const promptUrl = chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(tab.url)}&msg=Time%20Up`);
                          await redirectToPrompt(tab.id, promptUrl);
                     }
                 } catch(e) {}
             }));
        }
    } else if (alarm.name.startsWith('count_inactivity_')) {
        const domain = alarm.name.slice('count_inactivity_'.length);

        // Proactive backstop for the span-tracking system (scheduled limits): makes sure a span
        // that this count session was keeping open gets closed promptly once the session's
        // cooldown/inactivity clock runs out, even if the domain never gets another navigation
        // event at all (e.g. browser closed for the day) for the lazy checks to run against.
        //
        // This must NOT delete the session itself, and must NOT forcibly navigate any open tab.
        // Deleting here would throw away session.watchedVideoIds — the whitelist that lets a tab
        // sitting on an already-granted video keep watching it uninterrupted once the cooldown
        // ends, instead of retroactively getting blocked. That decision needs the URL of the
        // specific navigation being checked (to tell "still-known content" apart from "a
        // genuinely new video"), which only checkAccessSerialized's lazy, per-navigation check
        // has — so finalizing (deleting) an expired count session is left entirely to that lazy
        // path, the same way blocking itself is enforced lazily, only on a tab's own next real
        // navigation (reload, a new video, a new tab), exactly like every other access decision
        // in this file.
        await syncSpanState(Date.now());
    } else if (alarm.name.startsWith('schedlimit_')) {
        const limitId = alarm.name.slice('schedlimit_'.length);
        const now = Date.now();

        // Reconcile span state from current reality first — don't trust whatever was true
        // when this alarm was originally scheduled.
        const { usage, spans } = await syncSpanState(now);

        const data = await chrome.storage.local.get({ scheduledLimits: [], targetSites: DEFAULT_TARGETS });
        const entries = data.scheduledLimits;

        const patternActiveMap = await buildHalfFullPatternMap(entries, now);
        // Full blocks and used-up minutes only: count exhaustion blocks new navigations, it
        // never cuts off the item already open.
        const blocking = checkScheduledLimits(entries, usage, spans, now, patternActiveMap, { sweep: true });
        if (blocking.length > 0) {
            const targetSites = data.targetSites;
            const tabs = await chrome.tabs.query({});
            const granted = await activeGrantDomains(now);
            const hasPass = await linkBypassPassChecker();
            await Promise.all(tabs.map(async tab => {
                try {
                    const tabDomain = getDomain(tab.url);
                    // Only tabs on a site in the blocking entry's scope (and without a grant or
                    // a link-bypass pass for the item the tab is showing).
                    const entry = tabDomain && !granted.has(tabDomain) && !hasPass(tabDomain, tab.url)
                        ? blocking.find(e => entryAppliesTo(e, tabDomain, targetSites)) : null;
                    if (entry) {
                        const reason = scheduledBlockReason(entry, usage, spans, now) || 'block';
                        const promptUrl = chrome.runtime.getURL(
                            `prompt.html?url=${encodeURIComponent(tab.url)}&msg=SCHEDULED_LIMIT&limitId=${encodeURIComponent(entry.id)}&reason=${reason}`
                        );
                        await redirectToPrompt(tab.id, promptUrl);
                    }
                } catch (e) {}
            }));
        }

        // Reschedule this entry's next event (window-start if now inactive, exhaustion/
        // window-end if still active), if it still exists.
        const stillExists = entries.find(e => e.id === limitId);
        if (stillExists) {
            const sp = spanFor(spans, stillExists.id);
            scheduleSingleEntryAlarm(stillExists, usage, sp.start, sp.lastLiveness, now);
        }
    } else if (alarm.name.startsWith('override_')) {
        await endEmergencyGrant(alarm.name.slice('override_'.length));
    }
});

// Handle Messages from Prompt or Content Script
chrome.tabs.onRemoved.addListener((tabId) => {
    pendingPromptTabs.delete(tabId);
    tabsCurrentlyAtPrompt.delete(tabId);
    processingTabs.delete(tabId);
    lastCheckedNavKey.delete(tabId);
    pendingReplacementResolution.delete(tabId);
});

// Shared by chrome.tabs.onReplaced's immediate-success and retry paths below.
async function processTabForAccessById(tabId, url) {
    const domain = getDomain(url);
    if (!domain) return;
    await guardNavigation(tabId, url, domain);
}

// A swapped-in tab's URL passes through several of the browser's OWN internal placeholder
// pages before reaching the site the user actually typed/selected — e.g. opening a new tab
// and typing a search legitimately transitions chrome://newtab/ -> chrome-untrusted://
// new-tab-page/... -> https://www.google.com/search/warmup.html -> the real destination, all
// as real onUpdated events with a genuinely non-empty tab.url at each step. Treating the FIRST
// non-empty URL as "resolved" (as an earlier version of the onReplaced retry below did) means
// resolving on chrome://newtab/ itself — which isn't a target site, so the access check runs,
// finds nothing to block, and the whole retry considers itself done, while the REAL destination
// arrives moments later as an ordinary event that's now ignored (processingTabs still briefly
// held) with nothing left waiting to catch it. Confirmed via a live repro: exactly this
// sequence preceded a real "no blocking UI at all" miss on a fresh YouTube navigation.
function isTransientBrowserUrl(url) {
    if (!url) return true;
    return /^(chrome|chrome-untrusted|edge|chrome-search|about):/i.test(url);
}

// Chrome's "Preload pages for faster browsing" (Settings > Performance) can prerender a
// high-confidence omnibox/autocomplete destination in the background, then swap it into the
// visible tab the instant you press Enter — as a tab REPLACEMENT (new internal tab ID), not a
// normal navigation. None of the navigation listeners above fire for that: there's no loading
// phase to intercept, since the page is already fully rendered before it appears. This is why
// blocking silently never happens for autocomplete-selected navigations specifically, while a
// typed-out URL or a reload (both normal navigations) work fine.
chrome.tabs.onReplaced.addListener(async (addedTabId, removedTabId) => {
    if (WTB_DEBUG) console.log('[WTB DEBUG] onReplaced fired', { addedTabId, removedTabId });
    pendingPromptTabs.delete(removedTabId);
    tabsCurrentlyAtPrompt.delete(removedTabId);
    processingTabs.delete(removedTabId);
    lastCheckedNavKey.delete(removedTabId);
    pendingReplacementResolution.delete(removedTabId);

    if (pendingReplacementResolution.has(addedTabId)) {
        if (WTB_DEBUG) console.log('[WTB DEBUG] onReplaced: skipped, already resolving', { addedTabId });
        return;
    }
    // Held for the entire retry window below, not just the immediate-success path — this is
    // what guarantees the scoped onUpdated listener in the retry branch is the only thing that
    // acts on the URL-populating event it's waiting for (the top-level onUpdated/
    // handleWebNavigationEvent listeners both defer unconditionally to
    // pendingReplacementResolution.has(tabId), regardless of domain).
    pendingReplacementResolution.add(addedTabId);
    try {
        let tab;
        try {
            tab = await chrome.tabs.get(addedTabId);
        } catch {
            return; // tab already gone
        }
        if (!isTransientBrowserUrl(tab.url)) {
            if (WTB_DEBUG) console.log('[WTB DEBUG] onReplaced: real destination populated immediately', { addedTabId, removedTabId, url: tab.url });
            await processTabForAccessById(addedTabId, tab.url);
            return;
        }

        // tab.url is empty or still a transient browser-internal placeholder — the swapped-in
        // tab hasn't reached its real destination yet. There is no other listener expected to
        // catch this navigation type (see comment above), so wait instead of silently giving
        // up: keep watching this specific tab's onUpdated events until a real destination
        // shows up, with a bounded fallback poll in case no further event ever arrives.
        if (WTB_DEBUG) console.log('[WTB DEBUG] onReplaced: no real destination yet, arming retry', { addedTabId, removedTabId, sawUrl: tab.url });
        await new Promise((resolve) => {
            let done = false;
            const finish = async (url) => {
                if (done) return;
                done = true;
                clearTimeout(fallbackTimer);
                chrome.tabs.onUpdated.removeListener(scopedListener);
                if (url) {
                    if (WTB_DEBUG) console.log('[WTB DEBUG] onReplaced retry: resolved', { addedTabId, url });
                    await processTabForAccessById(addedTabId, url);
                } else if (WTB_DEBUG) {
                    console.log('[WTB DEBUG] onReplaced retry: gave up, no real destination ever seen', { addedTabId });
                }
                resolve();
            };
            const scopedListener = (tabId, changeInfo, updatedTab) => {
                if (tabId !== addedTabId) return;
                const url = changeInfo.url || updatedTab.url;
                if (!isTransientBrowserUrl(url)) finish(url);
            };
            chrome.tabs.onUpdated.addListener(scopedListener);
            const fallbackTimer = setTimeout(async () => {
                try {
                    const polledTab = await chrome.tabs.get(addedTabId);
                    finish(isTransientBrowserUrl(polledTab.url) ? null : polledTab.url);
                } catch {
                    finish(null); // tab gone
                }
            }, 2500);
        });
    } finally {
        setTimeout(() => pendingReplacementResolution.delete(addedTabId), 1000);
    }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === 'useEmergencyOverride') {
        const originTabId = sender.tab ? sender.tab.id : null;
        useEmergencyOverride(message.url, originTabId)
            .then(r => sendResponse(r))
            .catch(err => sendResponse({ success: false, error: err.message }));
        return true;
    } else if (message.action === 'startSession') {
        const originTabId = sender.tab ? sender.tab.id : null;
        startSession(message.url, message.type, message.value, message.origin, originTabId).then((success) => {
            sendResponse({ success: success });
        }).catch(err => sendResponse({ success: false, error: err.message }));
        return true;
    } else if (message.action === 'getSessionCaps') {
        getSessionCaps(Date.now(), message.domain || null)
            .then(caps => sendResponse(caps))
            .catch(() => sendResponse(null));
        return true;
    } else if (message.action === 'scheduledLimitLivenessPing') {
        const now = Date.now();
        Promise.all([
            syncSpanState(now, { livenessDomain: message.domain || null }),
            refreshSessionLiveness(message.domain, now),
        ])
            .then(() => sendResponse({}))
            .catch(() => sendResponse({}));
        return true;
    } else if (message.action === 'scheduledLimitsChanged') {
        // Reconcile span state first — otherwise a newly-saved/deleted entry's alarm could get
        // scheduled against a stale span left over from before this edit.
        syncSpanState(Date.now())
            .then(() => syncScheduledLimitAlarms())
            .then(() => sendResponse({}))
            .catch(() => sendResponse({}));
        return true;
    } else if (message.action === 'halfFullAuthChanged') {
        // Clear the task cache (and expire the pattern list) so the next check fetches fresh data.
        chrome.storage.local.remove(['halfFullTaskCache', 'halfFullPatternsFetchedAt']).finally(() => sendResponse({}));
        return true;
    } else if (message.action === 'refreshHalfFullCache') {
        // "Check again" button on a Half-Full-conditional block screen — clear the cache so the
        // navigation that follows re-fetches today's tasks instead of reusing the up-to-2-minute-
        // old cached result.
        chrome.storage.local.remove(['halfFullTaskCache', 'halfFullPatternsFetchedAt']).finally(() => sendResponse({}));
        return true;
    } else if (message.action === 'getOverrideStatus') {
        getOverrideStatus(Date.now())
            .then(status => sendResponse(status))
            .catch(() => sendResponse(null));
        return true;
    } else if (message.action === 'shortFormChanged') {
        sweepTabsForShortForm().finally(() => sendResponse({}));
        return true;
    } else if (message.action === 'getMorningBlock') {
        getActiveMorningBlock(Date.now())
            .then(state => sendResponse(state))
            .catch(() => sendResponse(null));
        return true;
    } else if (message.action === 'openBypassSettings') {
        // "Emergency overrides are off · turn on in Settings" link on the block screens.
        new Promise(resolve => resolve(chrome.tabs.create({ url: chrome.runtime.getURL('options.html#bypass') })))
            .then(() => sendResponse({ success: true }))
            .catch(() => sendResponse({ success: false }));
        return true;
    } else if (message.action === 'closeTab') {
        // "Close Tab" button on the block screen. Extension pages can't reliably window.close()
        // a tab they didn't open, so the background closes the sender's tab instead.
        if (!sender.tab || sender.tab.id == null) { sendResponse({ success: false }); return; }
        Promise.resolve(chrome.tabs.remove(sender.tab.id))
            .then(() => sendResponse({ success: true }))
            .catch(() => sendResponse({ success: false }));
        return true;
    } else if (message.action === 'ensureHalfFullToken') {
        // options.js defers to this instead of doing its own independent token refresh, so
        // there's a single source of truth for halfFullAuth writes — see hfGetValidToken.
        hfGetValidToken().then(token => sendResponse({ token })).catch(() => sendResponse({ token: null }));
        return true;
    }
});

// --- Storage migrations ---
// Named, idempotent, order-independent. Pieces APPEND entries with their fixed id; never
// renumber, reorder or remove one. `run(data, reason)` gets a fresh full storage snapshot and
// returns the keys to set (or nothing). Each migration's result and the updated
// `migrationsDone` list are written in ONE storage.set, so a crash never leaves a migration
// half-recorded. Rule for every reader: work before the migration ran (fall back to legacy keys).
// On reason 'install' migrations still run and must write correct defaults for empty storage.
const MIGRATIONS = [
    // Spec 04: one cooldown for duration and count sessions. Takes the longer of the two legacy
    // values (invalid/missing count as 30) so nobody's cooldown gets shorter. Legacy keys stay.
    // Fresh install (empty storage) -> 30. An already-valid cooldownMinutes is left alone.
    {
        id: '2.0-single-cooldown',
        run: async (data) => {
            if (validCooldownMinutes(data.cooldownMinutes) !== null) return undefined;
            return {
                cooldownMinutes: Math.max(
                    validCooldownMinutes(data.durationCooldown) ?? 30,
                    validCooldownMinutes(data.countCooldown) ?? 30,
                ),
            };
        },
    },
    // Spec 03: Emergency passes and Quick extend become two independent switches.
    // quickExtendEnabled = the v1.38 switch was on with type 'extend';
    // emergencyEnabled   = (on with type 'emergency') || EMERGENCY_DEFAULT_ON (README Q1: on).
    // A key the user already saved (options writes the new keys) is left alone. Legacy keys stay.
    {
        id: '2.0-override-split',
        run: async (data) => {
            const legacy = legacyOverrideSettings(data);
            const out = {};
            if (typeof data.quickExtendEnabled !== 'boolean') {
                out.quickExtendEnabled = legacy.enabled && legacy.type === 'extend';
            }
            if (typeof data.emergencyEnabled !== 'boolean') {
                out.emergencyEnabled = (legacy.enabled && legacy.type === 'emergency') || EMERGENCY_DEFAULT_ON;
            }
            return out;
        },
    },
    // Spec 05: one usage span per scheduled limit (scheduledSpans) instead of the global
    // scheduledSpanStart / scheduledSpanLastLiveness. A legacy span that is open is copied to
    // every entry: the old span billed every entry, and every pre-2.0 entry is all-sites, so used
    // seconds are identical before and after. Legacy keys stay (still written as a mirror).
    {
        id: '2.0-per-limit-spans',
        run: async (data) => {
            if (data.scheduledSpans && typeof data.scheduledSpans === 'object') return undefined;
            return { scheduledSpans: readScheduledSpans(data, data.scheduledLimits || []) };
        },
    },
];

// Call inside enqueueSessionOp so it can't interleave with access checks. Ids already in
// migrationsDone are skipped; unknown ids there (e.g. from a newer version) are kept untouched.
// A migration that throws is not recorded and is retried next time; the rest still run.
async function runMigrations(reason) {
    for (const migration of MIGRATIONS) {
        const data = await chrome.storage.local.get(null);
        const done = Array.isArray(data.migrationsDone) ? data.migrationsDone : [];
        if (done.includes(migration.id)) continue;
        let result;
        try {
            result = await migration.run(data, reason);
        } catch (e) {
            console.error('[WTB] migration failed', migration.id, e);
            continue;
        }
        await chrome.storage.local.set({ ...(result || {}), migrationsDone: [...done, migration.id] });
    }
}

// Survive browser restarts / extension (re)installs: reconcile span state (this is what
// bounds any downtime while the browser was fully closed — the liveness-tolerance formula in
// computeUsedSeconds handles it automatically, no special-casing needed here) and alarms.
chrome.runtime.onInstalled.addListener(async (details) => {
    await migrateOverrideSettings(details && details.reason).catch(() => {});
    await enqueueSessionOp(() => runMigrations(details && details.reason)).catch(() => {});
    await syncSpanState(Date.now());
    await syncScheduledLimitAlarms();
});

chrome.runtime.onStartup.addListener(async () => {
    await enqueueSessionOp(() => runMigrations('startup')).catch(() => {});
    await syncSpanState(Date.now());
    await syncScheduledLimitAlarms();
    // Opening the browser is browsing activity too (morning blocking), even before any page
    // loads; restored target-site tabs get swept to the morning block screen.
    await noteBrowsingActivity(null).catch(() => {});
});

// Finds every OTHER tab currently sitting on prompt.html for `domain` (skipping `excludeTabId`,
// which handles its own redirect via startSession's response) and re-runs the exact same access
// check against each one's original intended URL — as if that tab had just been reloaded. This
// is what makes a fresh session "sync": a count session correctly consumes a slot per already-
// open blocked tab (and sends any tab beyond the target to the cooldown/limit screen, same as it
// would on a real reload), while a duration session simply lets everyone through. Tabs that
// already have real access are never touched, since we only look at tabs whose current URL IS
// prompt.html. Must be awaited directly (not via checkAccess/enqueueSessionOp) — this runs
// inside a call that's already occupying the single session-op queue slot; enqueuing more work
// onto that same queue from within it would deadlock (the outer call can't finish until the
// queue advances, but the queue can't advance until the outer call finishes).
async function syncOtherPromptTabs(domain, excludeTabId) {
    const promptBases = await getPromptBases();

    let tabs;
    try {
        tabs = await chrome.tabs.query({});
    } catch { return; }

    for (const tab of tabs) {
        if (tab.id === excludeTabId) continue;
        if (!tab.url || !promptBases.some(base => tab.url.startsWith(base))) continue;

        let intendedUrl;
        try {
            intendedUrl = new URL(tab.url).searchParams.get('url');
        } catch { continue; }
        if (!intendedUrl) continue;

        const tabDomain = getDomain(intendedUrl);
        if (tabDomain !== domain) continue;

        const blocked = await checkAccessSerialized(tab.id, intendedUrl, tabDomain);
        if (!blocked) {
            // Allowed, but this tab isn't mid-navigation (it's sitting still on prompt.html) —
            // checkAccessSerialized has no reason to move it on its own, so send it through.
            chrome.tabs.update(tab.id, { url: intendedUrl });
        }
    }
}

// --- Session caps ---
// Hard ceilings that no setting can raise: they only exist to stop absurd entries (a typo like
// 99999 minutes). Anything above is silently trimmed down, no warning.
const HARD_MAX_SESSION_MINUTES = 24 * 60;
const HARD_MAX_SESSION_VIDEOS = 100;

function clampSetting(value, hardMax) {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n) || n <= 0) return hardMax;
    return Math.min(n, hardMax);
}

// Everything that caps how big a fresh session can be right now: the user's own max-length /
// max-videos settings (themselves capped by the hard ceilings), plus every currently-active
// usage-capped scheduled limit whose scope includes `domain` (all limits when no domain is
// given). A scheduled limit with less budget left than the time until its window ends would cut
// a longer duration session off anyway, so duration sessions are trimmed to that budget up front
// (durationCapMinutes). A limit whose window ends before its budget runs out doesn't cap
// anything: once the window is over it stops counting. Count limits cap a count session's
// number the same way (countCap; the picker only offers count sessions on countable sites).
async function getSessionCaps(now = Date.now(), domain = null) {
    const data = await chrome.storage.local.get([
        'maxSessionMinutes', 'maxSessionVideos', 'targetSites',
        'scheduledLimits', 'scheduledUsage', 'scheduledSpans', 'scheduledSpanStart', 'scheduledSpanLastLiveness',
    ]);
    const maxMinutes = clampSetting(data.maxSessionMinutes ?? HARD_MAX_SESSION_MINUTES, HARD_MAX_SESSION_MINUTES);
    const maxVideos = clampSetting(data.maxSessionVideos ?? HARD_MAX_SESSION_VIDEOS, HARD_MAX_SESSION_VIDEOS);
    const targetSites = data.targetSites || DEFAULT_TARGETS;
    const usage = data.scheduledUsage || {};
    const allEntries = data.scheduledLimits || [];
    const spans = readScheduledSpans(data, allEntries);

    const entries = allEntries.filter(e => (hasTimeBudget(e) || hasCountBudget(e)) && isWindowActive(e, now)
        && (!domain || entryAppliesTo(e, domain, targetSites)));
    const patternActiveMap = entries.length ? await buildHalfFullPatternMap(entries, now) : {};
    const limits = [];
    let scheduledCap = null;
    let countCap = maxVideos;
    for (const entry of entries) {
        if (entry.halfFullPattern && patternActiveMap[entry.id] === false) continue;
        const windowEndTime = getWindowEndTimestamp(entry, now);
        const w = windowTimes(entry);
        const item = {
            id: entry.id,
            limitMinutes: hasTimeBudget(entry) ? entry.limitMinutes : null,
            remainingMinutes: null,
            limitCount: hasCountBudget(entry) ? entry.limitCount : null,
            remainingCount: null,
            windowEndTime,
            endHour: w.endHour,
            endMinute: w.endMinute,
            allDay: !!entry.allDay,
            capsDuration: false,
        };
        if (hasTimeBudget(entry)) {
            const sp = spanFor(spans, entry.id);
            const used = computeUsedSeconds(entry, usage, sp.start, sp.lastLiveness, now);
            const remainingSeconds = Math.max(0, entry.limitMinutes * 60 - used);
            item.remainingMinutes = Math.max(1, Math.ceil(remainingSeconds / 60));
            item.capsDuration = remainingSeconds * 1000 < windowEndTime - now;
            if (item.capsDuration) scheduledCap = scheduledCap == null ? item.remainingMinutes : Math.min(scheduledCap, item.remainingMinutes);
        }
        if (hasCountBudget(entry)) {
            item.remainingCount = Math.max(0, entry.limitCount - countedIdsFor(entry, usage, now).length);
            countCap = Math.min(countCap, Math.max(1, item.remainingCount));
        }
        limits.push(item);
    }

    const durationCapMinutes = scheduledCap == null ? maxMinutes : Math.min(maxMinutes, scheduledCap);
    return { maxMinutes, maxVideos, durationCapMinutes, countCap, limits };
}

// --- Emergency Override (spec 03) ---
// Two independent ways out, each with its own switch (v2.0; before that one switch + a type):
//   - Emergency passes (emergencyEnabled, default ON): a few passes a week
//     (emergencyOverridesPerWeek x emergencyOverrideMinutes), usable from EVERY block screen
//     (short-form, scheduled limit, morning block, cooldown). Weeks start Monday.
//     A pass is NOT a session: it writes overrideGrants[domain] = { startTime, endTime } plus an
//     alarm `override_<domain>`. Stage 0 of the access pipeline and every tab sweep let a granted
//     domain through. It never touches activeSessions / cooldowns, so when it ends whatever was
//     in force (limit, morning block, cooldown, picker, or a still-valid session) takes over.
//     Not billed to scheduled-limit usage (see isSessionGrantingAccess).
//   - Quick extend (quickExtendEnabled): the old Extend button, "Use for N seconds"
//     (extensionDuration), unlimited, only on a duration cooldown. A short duration session with
//     origin 'extend'; when it ends the ORIGINAL cooldown resumes (see isCooldownBypassOrigin).
// Storage: emergencyEnabled, quickExtendEnabled, extensionDuration, emergencyOverrideMinutes,
// emergencyOverridesPerWeek, emergencyOverrideUsage = { weekKey, used },
// overrideGrants = { [domain]: { startTime, endTime } }.
// Legacy (kept, read as fallback before the '2.0-override-split' migration): overrideEnabled,
// overrideType ('extend' | 'emergency').
const OVERRIDE_DEFAULTS = {
    overrideEnabled: false,
    overrideType: 'emergency',
    extensionDuration: 30,
    emergencyOverrideMinutes: 5,
    emergencyOverridesPerWeek: 2,
};
// README open question 1 (recommended answer): emergency passes are on for everyone in 2.0.
const EMERGENCY_DEFAULT_ON = true;
const HARD_MAX_EMERGENCY_MINUTES = 24 * 60;
const HARD_MAX_EMERGENCY_PER_WEEK = 100;

// 'emergency' stays for v1.38 emergency sessions still sitting in storage after an update.
function isCooldownBypassOrigin(origin) {
    return origin === 'extend' || origin === 'emergency';
}

// Date key of the Monday that starts the week containing `ms`.
function weekStartKey(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return localDateKey(d.getTime());
}

// Pure: the v1.38 single-switch settings, { enabled, type }. Before v1.38 there was only
// extensionDuration (0 = off); with nothing saved at all it's off.
function legacyOverrideSettings(data) {
    let enabled = data.overrideEnabled;
    let type = data.overrideType;
    if (typeof enabled !== 'boolean') {
        const legacy = data.extensionDuration;
        enabled = typeof legacy === 'number' && legacy > 0;
        if (enabled) type = 'extend';
    }
    return { enabled, type: type === 'extend' ? 'extend' : 'emergency' };
}

// Pure: the effective override settings. New keys win; before the migration has run, the
// legacy keys decide Quick extend and emergency passes default to on.
function resolveOverrideSettings(data) {
    const legacy = legacyOverrideSettings(data);
    const emergencyEnabled = typeof data.emergencyEnabled === 'boolean'
        ? data.emergencyEnabled
        : ((legacy.enabled && legacy.type === 'emergency') || EMERGENCY_DEFAULT_ON);
    const quickExtendEnabled = typeof data.quickExtendEnabled === 'boolean'
        ? data.quickExtendEnabled
        : (legacy.enabled && legacy.type === 'extend');
    const extensionSeconds = Number.isFinite(Number(data.extensionDuration)) && Number(data.extensionDuration) > 0
        ? Number(data.extensionDuration) : OVERRIDE_DEFAULTS.extensionDuration;
    return {
        emergencyEnabled,
        quickExtendEnabled,
        extensionSeconds,
        emergencyMinutes: clampSetting(data.emergencyOverrideMinutes ?? OVERRIDE_DEFAULTS.emergencyOverrideMinutes, HARD_MAX_EMERGENCY_MINUTES),
        perWeek: clampSetting(data.emergencyOverridesPerWeek ?? OVERRIDE_DEFAULTS.emergencyOverridesPerWeek, HARD_MAX_EMERGENCY_PER_WEEK),
    };
}

// { emergency: { enabled, minutes, perWeek, used, remaining, weekKey }, extend: { enabled, seconds } }
async function getOverrideStatus(now = Date.now()) {
    const data = await chrome.storage.local.get([
        'overrideEnabled', 'overrideType', 'emergencyEnabled', 'quickExtendEnabled', 'extensionDuration',
        'emergencyOverrideMinutes', 'emergencyOverridesPerWeek', 'emergencyOverrideUsage',
    ]);
    const settings = resolveOverrideSettings(data);
    const weekKey = weekStartKey(now);
    const usage = data.emergencyOverrideUsage;
    const used = usage && usage.weekKey === weekKey ? (Number(usage.used) || 0) : 0;
    return {
        emergency: {
            enabled: settings.emergencyEnabled,
            minutes: settings.emergencyMinutes,
            perWeek: settings.perWeek,
            used,
            remaining: Math.max(0, settings.perWeek - used),
            weekKey,
        },
        extend: { enabled: settings.quickExtendEnabled, seconds: settings.extensionSeconds },
    };
}

// --- Emergency grants ---
function isGrantActive(grant, now = Date.now()) {
    return !!grant && typeof grant.endTime === 'number' && now < grant.endTime;
}

// Pure: Set of domains whose grant is still running.
function grantedDomainsIn(grants, now = Date.now()) {
    const set = new Set();
    for (const [domain, grant] of Object.entries(grants || {})) {
        if (isGrantActive(grant, now)) set.add(domain);
    }
    return set;
}

// For tab sweeps: read overrideGrants once per sweep.
async function activeGrantDomains(now = Date.now()) {
    const data = await chrome.storage.local.get({ overrideGrants: {} });
    return grantedDomainsIn(data.overrideGrants, now);
}

async function hasActiveGrant(domain, now = Date.now()) {
    if (!domain) return false;
    return (await activeGrantDomains(now)).has(domain);
}

// Spends one of the week's passes and grants `minutes` of unrestricted access to the URL's
// domain. Allowed during any block (short-form, scheduled limit, morning block, cooldown).
// A domain whose grant is still running is just let through again without spending a use.
async function useEmergencyOverrideInternal(url, originTabId) {
    const domain = getDomain(url);
    if (!domain) return { success: false, error: 'Invalid URL.' };
    const now = Date.now();
    const data = await chrome.storage.local.get({ overrideGrants: {} });
    const grants = data.overrideGrants || {};
    for (const d of Object.keys(grants)) {
        if (!isGrantActive(grants[d], now)) delete grants[d];
    }
    if (grants[domain]) return { success: true, endTime: grants[domain].endTime };

    const { emergency } = await getOverrideStatus(now);
    if (!emergency.enabled) return { success: false, error: 'Emergency overrides are off.' };
    if (emergency.remaining <= 0) return { success: false, error: 'No emergency overrides left this week.' };

    const endTime = now + emergency.minutes * 60 * 1000;
    grants[domain] = { startTime: now, endTime };
    await chrome.storage.local.set({
        overrideGrants: grants,
        emergencyOverrideUsage: { weekKey: emergency.weekKey, used: emergency.used + 1 },
    });
    chrome.alarms.create(`override_${domain}`, { when: endTime });
    return { success: true, endTime };
}

function useEmergencyOverride(url, originTabId) {
    return enqueueSessionOp(() => useEmergencyOverrideInternal(url, originTabId));
}

// Alarm `override_<domain>`: drop the grant, then re-check every tab on that domain so whatever
// block is in force takes over (a still-valid session simply allows). The re-checks run after
// the queue op, not inside it (guardNavigation enqueues its own check).
async function endEmergencyGrant(domain) {
    const ended = await enqueueSessionOp(async () => {
        const now = Date.now();
        const data = await chrome.storage.local.get({ overrideGrants: {} });
        const grants = data.overrideGrants || {};
        const grant = grants[domain];
        if (!grant) return true;
        if (isGrantActive(grant, now + 1000)) {
            // Fired early (or a newer grant replaced it): wait for the real end.
            chrome.alarms.create(`override_${domain}`, { when: grant.endTime });
            return false;
        }
        delete grants[domain];
        await chrome.storage.local.set({ overrideGrants: grants });
        return true;
    });
    if (!ended) return;
    let tabs;
    try { tabs = await chrome.tabs.query({}); } catch { return; }
    for (const tab of tabs) {
        try {
            if (tab.url && getDomain(tab.url) === domain) await guardNavigation(tab.id, tab.url, domain);
        } catch (e) {}
    }
}

// v1.38 migration of the pre-1.38 extensionDuration into the legacy single-switch keys; runs
// from onInstalled BEFORE runMigrations, whose '2.0-override-split' then derives
// quickExtendEnabled / emergencyEnabled from these. New installs: switch off. Existing users
// (any other reason: update, browser update, reload) keep their Extend seconds, or off if
// they'd set Extension Duration to 0. Runs once: skipped when the legacy keys already exist.
async function migrateOverrideSettings(reason) {
    const data = await chrome.storage.local.get(['overrideEnabled', 'extensionDuration']);
    if (typeof data.overrideEnabled === 'boolean') return;
    if (reason === 'install') {
        await chrome.storage.local.set({ overrideEnabled: false, overrideType: 'emergency' });
        return;
    }
    const legacy = typeof data.extensionDuration === 'number' ? data.extensionDuration : 30;
    await chrome.storage.local.set({
        overrideEnabled: legacy > 0,
        overrideType: 'extend',
        extensionDuration: legacy > 0 ? legacy : 30,
    });
}

// --- Morning Blocking ---
// "After you wake up, no target sites for X minutes." There's no API for "the user just woke
// up", so the first browsing of the day stands in for it: the first top-level page load (any
// site, not just target sites) or browser startup on a new calendar day. From that moment every
// target site is fully blocked (like a full-block scheduled limit: no session can bypass it)
// until morningBlockMinutes have passed, or until the end time (e.g. 11:00 AM), whichever comes
// first. First browsing at or after the end time skips morning blocking for that day.
// Browsing before MORNING_EARLIEST_HOUR (4 AM, not a setting) never counts: that's a late night,
// not a morning, so staying up past midnight doesn't start the block at 1 AM.
//
// Storage:
//   settings: morningBlockEnabled (bool, default off), morningBlockMinutes,
//             morningBlockEndHour, morningBlockEndMinute
//   state:    morningBlock = { dateKey, startTime }. startTime is the day's first browsing
//             moment, or null for "today already counted, nothing to block" (written by the
//             settings switch so turning it on doesn't instantly block the rest of today).
// Only the start moment is stored; the end is computed from the CURRENT settings each time, so
// a settings change applies straight away.
const MORNING_BLOCK_DEFAULTS = {
    morningBlockEnabled: false,
    morningBlockMinutes: 30,
    morningBlockEndHour: 11,
    morningBlockEndMinute: 0,
};
const HARD_MAX_MORNING_BLOCK_MINUTES = 24 * 60;
const MORNING_EARLIEST_HOUR = ALL_DAY_BOUNDARY_HOUR; // shared with all-day scheduled limits

function localDateKey(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Today's end-of-morning cutoff as a timestamp (same calendar day as `ms`).
function morningCutoffTimestamp(settings, ms) {
    const d = new Date(ms);
    d.setHours(Number(settings.morningBlockEndHour) || 0, Number(settings.morningBlockEndMinute) || 0, 0, 0);
    return d.getTime();
}

// Today's 4 AM: the earliest moment that counts as waking up.
function morningEarliestTimestamp(ms) {
    const d = new Date(ms);
    d.setHours(MORNING_EARLIEST_HOUR, 0, 0, 0);
    return d.getTime();
}

// Pure: { startTime, endTime } if morning blocking is blocking right now, else null.
function getMorningBlockState(settings, record, now = Date.now()) {
    if (!settings || !settings.morningBlockEnabled) return null;
    if (!record || record.dateKey !== localDateKey(now) || typeof record.startTime !== 'number') return null;
    const cutoff = morningCutoffTimestamp(settings, now);
    if (record.startTime >= cutoff || record.startTime < morningEarliestTimestamp(now)) return null;
    const minutes = clampSetting(settings.morningBlockMinutes, HARD_MAX_MORNING_BLOCK_MINUTES);
    const endTime = Math.min(record.startTime + minutes * 60 * 1000, cutoff);
    return now < endTime ? { startTime: record.startTime, endTime } : null;
}

async function getActiveMorningBlock(now = Date.now()) {
    const data = await chrome.storage.local.get({ ...MORNING_BLOCK_DEFAULTS, morningBlock: null });
    return getMorningBlockState(data, data.morningBlock, now);
}

// Day already recorded (in memory), so the common case (every navigation after the first one
// of the day) skips the storage read entirely. Lost when the service worker sleeps, which only
// costs one extra read.
let morningRecordedDateKey = null;
let morningActivityInFlight = null;
// Known "switched off" (most users): skip the storage read on every access check. Cleared on
// any change to the setting.
let morningKnownDisabled = false;
if (chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && ('morningBlockEnabled' in changes || 'morningBlock' in changes)) {
            morningKnownDisabled = false;
            if ('morningBlock' in changes) morningRecordedDateKey = null;
        }
    });
}

// Records the first browsing of the day. Returns the block state if THIS call is what started
// today's morning block (so the caller can sweep tabs that were already open), else null.
function recordMorningActivity(now = Date.now()) {
    const dateKey = localDateKey(now);
    if (morningRecordedDateKey === dateKey || morningKnownDisabled) return Promise.resolve(null);
    // Still last night: nothing is recorded, so the first browsing after 4 AM starts the day.
    if (now < morningEarliestTimestamp(now)) return Promise.resolve(null);
    // Serialize so two simultaneous first navigations can't both "start" the morning, and only
    // the caller that actually started it gets the state back (so open tabs are swept once).
    if (morningActivityInFlight) return morningActivityInFlight.then(() => null, () => null);
    morningActivityInFlight = (async () => {
        const data = await chrome.storage.local.get({ ...MORNING_BLOCK_DEFAULTS, morningBlock: null });
        if (!data.morningBlockEnabled) { // nothing is recorded while it's off
            morningKnownDisabled = true;
            return null;
        }
        if (data.morningBlock && data.morningBlock.dateKey === dateKey) {
            morningRecordedDateKey = dateKey;
            return null;
        }
        const record = { dateKey, startTime: now };
        await chrome.storage.local.set({ morningBlock: record });
        morningRecordedDateKey = dateKey;
        return getMorningBlockState(data, record, now);
    })().finally(() => { morningActivityInFlight = null; });
    return morningActivityInFlight;
}

function morningBlockPromptUrl(url) {
    return chrome.runtime.getURL(`prompt.html?url=${encodeURIComponent(url)}&msg=MORNING_BLOCK`);
}

// Sends every open target-site tab (except excludeTabId) to the morning block screen. Used when
// the morning block starts from a non-target navigation or a browser restart, so a target site
// left open overnight doesn't stay usable.
async function sweepTabsForMorningBlock(excludeTabId = null) {
    const data = await chrome.storage.local.get({ targetSites: DEFAULT_TARGETS, overrideGrants: {} });
    const granted = grantedDomainsIn(data.overrideGrants, Date.now());
    const hasPass = await linkBypassPassChecker();
    let tabs;
    try { tabs = await chrome.tabs.query({}); } catch { return; }
    await Promise.all(tabs.map(async tab => {
        if (tab.id === excludeTabId) return;
        try {
            const tabDomain = getDomain(tab.url);
            if (tabDomain && data.targetSites.includes(tabDomain) && !granted.has(tabDomain) && !hasPass(tabDomain, tab.url)) {
                await redirectToPrompt(tab.id, morningBlockPromptUrl(tab.url));
            }
        } catch (e) {}
    }));
}

async function noteBrowsingActivity(excludeTabId = null, now = Date.now()) {
    const started = await recordMorningActivity(now);
    if (started) await sweepTabsForMorningBlock(excludeTabId);
}

async function startSessionInternal(url, type, value, origin, originTabId) {
    const domain = getDomain(url);
    if (!domain) return false;

    // Back-compat for block screens rendered by v1.38 (still open after the update): an
    // emergency "session" is now a grant, exempt from every block below.
    if (origin === 'emergency') return (await useEmergencyOverrideInternal(url, originTabId)).success;

    // No session of any kind can start during morning blocking. A tab can only get here from a
    // block screen rendered before the morning block began; send it to the morning screen.
    if (await getActiveMorningBlock()) {
        if (originTabId != null) await checkAccessSerialized(originTabId, url, domain).catch(() => {});
        return false;
    }

    // Quick extend only while it's switched on (a stale cooldown screen may still show it).
    if (origin === 'extend' && !(await getOverrideStatus()).extend.enabled) return false;

    // Silently trim oversized requests (see getSessionCaps). Extend/Finish grants are tiny
    // one-off windows from the cooldown screen and only get the hard ceilings.
    if (type === 'duration' || type === 'count') {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0) return false;
        if (origin === 'fresh') {
            const caps = await getSessionCaps(Date.now(), domain);
            value = type === 'duration' ? Math.min(n, caps.durationCapMinutes) : Math.min(Math.floor(n), caps.countCap);
        } else {
            value = type === 'duration' ? Math.min(n, HARD_MAX_SESSION_MINUTES) : Math.min(Math.floor(n), HARD_MAX_SESSION_VIDEOS);
        }
    }

    const data = await chrome.storage.local.get(['activeSessions', 'cooldowns']);
    const sessions = data.activeSessions || {};
    const cooldowns = data.cooldowns || {};

    // A fresh session pick (the initial duration/count picker) should only ever be possible
    // when nothing is currently active for this domain. If a cooldown has since started
    // elsewhere, this tab is a stale copy of the block screen rendered before that cooldown
    // began — letting it silently create a session here would overwrite/bypass that cooldown
    // for the ENTIRE domain, not just this tab. Extend/Finish are exempt: those are only ever
    // reachable from the cooldown screen itself, so they're meant to act during a cooldown.
    if (origin === 'fresh' && cooldowns[domain] && (cooldowns[domain].startTime + cooldowns[domain].duration) > Date.now()) {
        if (originTabId != null) {
            // Push this tab to reflect reality (the actual cooldown screen) instead of leaving
            // it stuck showing an outdated picker with just a generic error.
            await checkAccessSerialized(originTabId, url, domain).catch(() => {});
        }
        return false;
    }

    const cooldownData = await chrome.storage.local.get(['durationCooldown', 'cooldownMinutes']);
    const durationCooldown = cooldownMinutesOf(cooldownData, 'duration');

    const session = {
        type: type,
        origin: origin,
        startTime: Date.now(),
    };

    if (type === 'duration') {
        session.durationMinutes = value;
        session.endTime = Date.now() + (value * 60 * 1000);
        // Calculate and save cooldown end time based on scheduled end time
        session.cooldownEndTime = session.endTime + (durationCooldown * 60 * 1000);

        // Create Alarm
        chrome.alarms.create(`session_${domain}`, { when: session.endTime });

    } else if (type === 'count') {
        session.targetCount = value;
        session.videosWatched = 0;
        session.watchedVideoIds = [];
        const vid = getYouTubeVideoId(url);
        if (vid) {
             session.videosWatched = 1;
             session.watchedVideoIds.push(vid);
        }

        // Proactive backstop for the lazy inactivity check in checkAccessSerialized: without
        // this, an abandoned session (e.g. browser closed for the day, no navigation event ever
        // fires again) just sits in storage forever showing stale progress, since nothing else
        // ever revisits it. Rescheduled (via the same alarm name) every time lastActive moves.
        scheduleCountInactivityAlarm(domain, session);
    } else if (type === 'single_url') {
        session.targetUrl = value;
    }

    sessions[domain] = session;
    await chrome.storage.local.set({ activeSessions: sessions });

    // Only a genuinely fresh session pick (the initial duration/count picker on the block
    // screen) syncs to other blocked tabs. Extend and Finish Video/Post — both of which can
    // also produce 'duration'/'single_url' session objects — stay exclusive to the tab that
    // clicked them, per explicit design: those are deliberate, minimal, one-off grants, not a
    // "keep browsing" decision meant to cascade to every other blocked tab.
    if (origin === 'fresh' && (type === 'duration' || type === 'count')) {
        await syncOtherPromptTabs(domain, originTabId);
    }

    return true;
}

function startSession(url, type, value, origin, originTabId) {
    return enqueueSessionOp(() => startSessionInternal(url, type, value, origin, originTabId));
}

// Test-only hooks (jest). Never defined in the browser.
if (typeof jest !== 'undefined') {
    globalThis.__wtbTest = {
        ACCESS_STAGES, MIGRATIONS, runMigrations, resolveSiteSettings, SITE_DEFAULTS,
        checkSingleUrlMatch, isLinkBypassCandidate, isLinkShortener, isSameSiteDomain, tabSourceMemory,
        isSessionGrantingAccess, isSessionFreshlyActive,
        loadAccessContext, checkAccessSerialized, guardShortForm,
        cooldownMinutesOf,
        resolveOverrideSettings, getOverrideStatus, useEmergencyOverride, endEmergencyGrant,
        grantedDomainsIn,
        ALL_DAY_BOUNDARY_HOUR, isWindowActive, getWindowDateKey, getWindowEndTimestamp,
        getCurrentWindowStartTimestamp, getNextWindowStartTimestamp, computeUsedSeconds,
        entryAppliesTo, readScheduledSpans, spanFor, checkScheduledLimits, getSessionCaps,
    };
}
