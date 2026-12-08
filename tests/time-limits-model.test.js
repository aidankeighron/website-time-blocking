// Spec 05: scheduled limits get all-day windows (4:00 AM -> 4:00 AM), a per-limit site scope
// with one usage span per limit (scheduledSpans), and a count dimension (limitCount, unique
// YouTube videos per occurrence), plus the '2.0-per-limit-spans' migration.
const { loadBackground, fireUpdated, fireMessage, fireAlarm, setStorage } = require('./helpers');

const YT = 'https://www.youtube.com/';
const IG = 'https://www.instagram.com/';
const vid = id => `https://www.youtube.com/watch?v=${id}`;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const WED = 3;

// Wednesday 2026-11-18 (+ dayOffset), local time.
function at(hour, minute = 0, dayOffset = 0) { return new Date(2026, 10, 18 + dayOffset, hour, minute, 0, 0).getTime(); }
let clock;
const T = () => globalThis.__wtbTest;

let nextTab = 900;
const updates = () => __mockFns__['tabs.update'].mock.calls;
function promptRedirectFor(tabId) {
    const m = updates().filter(([id, o]) => id === tabId && o && o.url && o.url.includes('prompt.html'));
    return m.length ? m[m.length - 1][1].url : null;
}
// Navigate a fresh tab to `url`; returns the prompt URL it was redirected to, or null (allowed).
async function visit(url) {
    const tabId = nextTab++;
    await fireUpdated(tabId, { url, status: 'loading' }, { id: tabId, url });
    return promptRedirectFor(tabId);
}
const isLimitBlock = u => !!u && u.includes('msg=SCHEDULED_LIMIT');
const ping = domain => fireMessage({ action: 'scheduledLimitLivenessPing', domain });

function limit(extra = {}) {
    return { id: 'sl', days: ALL_DAYS, startHour: 0, startMinute: 0, endHour: 23, endMinute: 59, limitMinutes: 30, createdAt: 0, ...extra };
}
function allDay(extra = {}) {
    return limit({ allDay: true, startHour: 4, startMinute: 0, endHour: 4, endMinute: 0, ...extra });
}
const duration = (start = clock) => ({ type: 'duration', startTime: start, endTime: start + 6 * 60 * 60000 });

beforeEach(() => {
    __resetChrome__();
    clock = at(12);
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    loadBackground();
    setStorage({ targetSites: ['instagram.com', 'youtube.com', 'reddit.com'] });
});
afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------------------------
describe('all-day limits (4:00 AM -> 4:00 AM)', () => {
    test('window helpers: active 04:00, 12:00 and 03:59 next day; not on an unselected day after 04:00', () => {
        const e = allDay({ days: [WED] });
        expect(T().isWindowActive(e, at(4, 0))).toBe(true);
        expect(T().isWindowActive(e, at(12, 0))).toBe(true);
        expect(T().isWindowActive(e, at(3, 59, 1))).toBe(true);
        expect(T().isWindowActive(e, at(4, 0, 1))).toBe(false); // Thursday not selected
        expect(T().isWindowActive(e, at(3, 59))).toBe(false);   // still Tuesday's day
    });

    test('date key rolls at 04:00; start/end/next-start agree at the seam', () => {
        const e = allDay();
        expect(T().getWindowDateKey(e, at(3, 59))).toBe('2026-11-17');
        expect(T().getWindowDateKey(e, at(4, 0))).toBe('2026-11-18');
        expect(T().getWindowDateKey(e, at(3, 59, 1))).toBe('2026-11-18');
        expect(T().getCurrentWindowStartTimestamp(e, at(12))).toBe(at(4));
        expect(T().getWindowEndTimestamp(e, at(12))).toBe(at(4, 0, 1));
        expect(T().getCurrentWindowStartTimestamp(e, at(3, 30, 1))).toBe(at(4));
        expect(T().getWindowEndTimestamp(e, at(3, 30, 1))).toBe(at(4, 0, 1));
        const wedOnly = allDay({ days: [WED] });
        expect(T().getNextWindowStartTimestamp(wedOnly, at(4, 0, 1))).toBe(at(4, 0, 7));
    });

    test('stored times are ignored for an all-day entry', () => {
        const e = allDay({ startHour: 13, startMinute: 0, endHour: 14, endMinute: 0 });
        expect(T().isWindowActive(e, at(9))).toBe(true);
        expect(T().getWindowEndTimestamp(e, at(9))).toBe(at(4, 0, 1));
    });

    test('full-block all-day limit blocks across the day, only on selected days', async () => {
        setStorage({ scheduledLimits: [allDay({ id: 'sl_ad', days: [WED], limitMinutes: 0 })] });
        for (const t of [at(4), at(12), at(23, 59), at(3, 59, 1)]) {
            clock = t;
            const u = await visit(YT);
            expect(u).toContain('limitId=sl_ad');
            expect(u).toContain('reason=block');
        }
        clock = at(4, 0, 1);
        expect(isLimitBlock(await visit(YT))).toBe(false);
        clock = at(3, 59);
        expect(isLimitBlock(await visit(YT))).toBe(false);
    });

    test('a capped all-day limit resets at 04:00, not at midnight', async () => {
        setStorage({
            scheduledLimits: [allDay({ id: 'sl_cap', limitMinutes: 1 })],
            scheduledUsage: { sl_cap: { dateKey: '2026-11-17', bankedSeconds: 999 } },
        });
        clock = at(3, 30);
        expect(isLimitBlock(await visit(YT))).toBe(true);
        clock = at(4, 0);
        expect(isLimitBlock(await visit(YT))).toBe(false);
    });

    test('full block + all day + Half Full condition = blocked until the task is done (signed out = active)', async () => {
        setStorage({ scheduledLimits: [allDay({ id: 'sl_hf', limitMinutes: 0, halfFullPattern: { id: 'p1', pattern: 'study', type: 'contains' } })] });
        expect(await visit(YT)).toContain('limitId=sl_hf');
        clock = at(2, 0, 1);
        expect(await visit(IG)).toContain('limitId=sl_hf');
    });

    test('the alarm is scheduled at the 04:00 seam (full block and exhausted cap)', async () => {
        setStorage({
            scheduledLimits: [allDay({ id: 'sl_full', limitMinutes: 0 }), allDay({ id: 'sl_used', limitMinutes: 1 })],
            scheduledUsage: { sl_used: { dateKey: '2026-11-18', bankedSeconds: 120 } },
        });
        await fireMessage({ action: 'scheduledLimitsChanged' });
        const whenOf = name => __mockFns__['alarms.create'].mock.calls.filter(([n]) => n === name).pop()[1].when;
        expect(whenOf('schedlimit_sl_full')).toBe(at(4, 0, 1));
        expect(whenOf('schedlimit_sl_used')).toBe(at(4, 0, 1));
    });

    test('the seam alarm re-evaluates: next day the cap is fresh and the tab is left alone', async () => {
        setStorage({
            scheduledLimits: [allDay({ id: 'sl_used', limitMinutes: 1 })],
            scheduledUsage: { sl_used: { dateKey: '2026-11-18', bankedSeconds: 120 } },
        });
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: YT }]);
        clock = at(4, 0, 1);
        await fireAlarm({ name: 'schedlimit_sl_used' });
        expect(promptRedirectFor(1)).toBeNull();
        const when = __mockFns__['alarms.create'].mock.calls.filter(([n]) => n === 'schedlimit_sl_used').pop()[1].when;
        expect(when).toBe(at(4, 0, 2));
    });

    test('getSessionCaps reports an all-day limit as ending at 4:00 AM', async () => {
        setStorage({ scheduledLimits: [allDay({ id: 'sl_cap', limitMinutes: 30 })] });
        const caps = await fireMessage({ action: 'getSessionCaps' });
        expect(caps.limits[0]).toMatchObject({ id: 'sl_cap', allDay: true, endHour: 4, endMinute: 0, windowEndTime: at(4, 0, 1) });
    });
});

// ---------------------------------------------------------------------------------------------
describe('per-limit site scope', () => {
    test('youtube-only limit exhausted: youtube blocked, instagram allowed', async () => {
        setStorage({
            scheduledLimits: [limit({ id: 'sl_yt', limitMinutes: 1, sites: ['youtube.com'] })],
            scheduledUsage: { sl_yt: { dateKey: '2026-11-18', bankedSeconds: 120 } },
            activeSessions: { 'instagram.com': duration(), 'youtube.com': duration() },
        });
        expect(await visit(YT)).toContain('limitId=sl_yt');
        expect(await visit(IG)).toBeNull();
    });

    test('a scoped site that is no longer a target site is ignored', async () => {
        setStorage({
            targetSites: ['instagram.com'],
            scheduledLimits: [limit({ id: 'sl_yt', limitMinutes: 0, sites: ['youtube.com', 'instagram.com'] })],
        });
        expect(await visit(YT)).toBeNull(); // not managed at all
        expect(await visit(IG)).toContain('limitId=sl_yt');
    });

    test('instagram session time does not bill a youtube-only limit; an all-sites limit is billed', async () => {
        setStorage({
            scheduledLimits: [limit({ id: 'sl_all' }), limit({ id: 'sl_yt', sites: ['youtube.com'] })],
            activeSessions: { 'instagram.com': duration() },
        });
        await visit(IG);
        expect(__store__.scheduledSpans.sl_all).toBeDefined();
        expect(__store__.scheduledSpans.sl_yt).toBeUndefined();
        for (let i = 0; i < 4; i++) { clock += 60000; await ping('instagram.com'); }
        const caps = await fireMessage({ action: 'getSessionCaps' });
        const byId = Object.fromEntries(caps.limits.map(l => [l.id, l]));
        expect(byId.sl_all.remainingMinutes).toBe(26);
        expect(byId.sl_yt.remainingMinutes).toBe(30);
    });

    test('an all-sites limit is billed by sessions on either site', async () => {
        setStorage({
            scheduledLimits: [limit({ id: 'sl_all' })],
            activeSessions: { 'youtube.com': duration() },
        });
        await visit(YT);
        clock += 60000; await ping('youtube.com');
        clock += 60000;
        __store__.activeSessions['youtube.com'].endTime = clock; // youtube ends, instagram starts
        __store__.activeSessions['instagram.com'] = duration();
        await ping('instagram.com');
        clock += 60000;
        await ping('instagram.com');
        const caps = await fireMessage({ action: 'getSessionCaps' });
        expect(caps.limits[0].remainingMinutes).toBe(27);
    });

    test('two overlapping scoped limits with different sessions keep independent usage', async () => {
        setStorage({
            scheduledLimits: [limit({ id: 'sl_yt', sites: ['youtube.com'] }), limit({ id: 'sl_ig', sites: ['instagram.com'] })],
            activeSessions: { 'youtube.com': duration() },
        });
        await visit(YT);
        clock += 60000; await ping('youtube.com');
        clock += 60000; await ping('youtube.com');
        __store__.activeSessions['instagram.com'] = duration(clock);
        await visit(IG);
        clock += 60000; await ping('youtube.com'); await ping('instagram.com');
        clock += 60000; await ping('youtube.com'); await ping('instagram.com');
        const caps = await fireMessage({ action: 'getSessionCaps' });
        const byId = Object.fromEntries(caps.limits.map(l => [l.id, l]));
        expect(byId.sl_yt.remainingMinutes).toBe(26); // 4 min used
        expect(byId.sl_ig.remainingMinutes).toBe(28); // 2 min used
    });

    test('getSessionCaps with a domain only lists limits in scope (prompt passes the domain)', async () => {
        setStorage({ scheduledLimits: [limit({ id: 'sl_yt', sites: ['youtube.com'], limitMinutes: 10 }), limit({ id: 'sl_all', limitMinutes: 20 })] });
        const ig = await fireMessage({ action: 'getSessionCaps', domain: 'instagram.com' });
        expect(ig.limits.map(l => l.id)).toEqual(['sl_all']);
        expect(ig.durationCapMinutes).toBe(20);
        const yt = await fireMessage({ action: 'getSessionCaps', domain: 'youtube.com' });
        expect(yt.durationCapMinutes).toBe(10);
        const res = await fireMessage({ action: 'startSession', url: IG, type: 'duration', value: 60, origin: 'fresh' }, { tab: { id: 5 } });
        expect(res.success).toBe(true);
        expect(__store__.activeSessions['instagram.com'].durationMinutes).toBe(20);
    });

    test('the schedlimit_ sweep only redirects tabs on sites in the blocking limit\'s scope', async () => {
        setStorage({
            scheduledLimits: [limit({ id: 'sl_yt', limitMinutes: 1, sites: ['youtube.com'] })],
            scheduledUsage: { sl_yt: { dateKey: '2026-11-18', bankedSeconds: 120 } },
        });
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: YT }, { id: 2, url: IG }]);
        await fireAlarm({ name: 'schedlimit_sl_yt' });
        expect(promptRedirectFor(1)).toContain('reason=time');
        expect(promptRedirectFor(2)).toBeNull();
    });

    test('a ping from another site does not keep an idle in-scope single_url session billing', async () => {
        const post = 'https://www.instagram.com/p/abc/';
        setStorage({
            scheduledLimits: [limit({ id: 'sl_ig', sites: ['instagram.com'] })],
            activeSessions: { 'instagram.com': { type: 'single_url', startTime: clock, lastActive: clock, targetUrl: post } },
        });
        await visit(post);
        expect(__store__.scheduledSpans.sl_ig).toBeDefined();
        for (let i = 0; i < 4; i++) { clock += 60000; await ping('youtube.com'); }
        expect(__store__.scheduledSpans.sl_ig).toBeUndefined();
        expect(__store__.scheduledUsage.sl_ig.bankedSeconds).toBeLessThanOrEqual(150);
    });

    test('a ping from a site in scope keeps the span live', async () => {
        const post = 'https://www.instagram.com/p/abc/';
        setStorage({
            scheduledLimits: [limit({ id: 'sl_ig', sites: ['instagram.com'] })],
            activeSessions: { 'instagram.com': { type: 'single_url', startTime: clock, lastActive: clock, targetUrl: post } },
        });
        await visit(post);
        const start = __store__.scheduledSpans.sl_ig.start;
        for (let i = 0; i < 4; i++) { clock += 60000; await ping('instagram.com'); }
        expect(__store__.scheduledSpans.sl_ig).toEqual({ start, lastLiveness: clock });
    });
});

// ---------------------------------------------------------------------------------------------
describe('count limits', () => {
    const countLimit = (extra = {}) => allDay({ id: 'sl_n', limitMinutes: null, limitCount: 2, ...extra });
    const counted = () => ((__store__.scheduledUsage || {}).sl_n || {}).countedIds || [];
    const withSessions = () => setStorage({ activeSessions: { 'youtube.com': duration(), 'instagram.com': duration() } });

    test('limitCount 2: A and B allowed, C blocked, A reload allowed, homepage and instagram blocked', async () => {
        setStorage({ scheduledLimits: [countLimit()] });
        withSessions();
        expect(await visit(IG)).toBeNull(); // count-only never blocks a non-countable site before exhaustion
        expect(await visit(vid('aaa'))).toBeNull();
        expect(await visit(vid('bbb'))).toBeNull();
        expect(counted()).toEqual(['aaa', 'bbb']);
        const blocked = await visit(vid('ccc'));
        expect(blocked).toContain('limitId=sl_n');
        expect(blocked).toContain('reason=count');
        expect(counted()).toEqual(['aaa', 'bbb']);
        expect(await visit(vid('aaa'))).toBeNull();
        expect(isLimitBlock(await visit(YT))).toBe(true);
        expect(isLimitBlock(await visit(IG))).toBe(true);
    });

    test('counts reset with the next occurrence (04:00)', async () => {
        setStorage({ scheduledLimits: [countLimit()], scheduledUsage: { sl_n: { dateKey: '2026-11-18', bankedSeconds: 0, countedIds: ['aaa', 'bbb'] } } });
        withSessions();
        expect(isLimitBlock(await visit(vid('ccc')))).toBe(true);
        clock = at(4, 0, 1);
        __store__.activeSessions = { 'youtube.com': duration(), 'instagram.com': duration() };
        expect(await visit(vid('ccc'))).toBeNull();
        expect(counted()).toEqual(['ccc']);
        expect(__store__.scheduledUsage.sl_n.dateKey).toBe('2026-11-19');
    });

    test('a video the picker then refuses is not counted', async () => {
        setStorage({ scheduledLimits: [countLimit()] }); // no session -> picker
        const u = await visit(vid('aaa'));
        expect(u).not.toBeNull();
        expect(isLimitBlock(u)).toBe(false);
        expect(counted()).toEqual([]);
    });

    test('counts are recorded under any session type (count session)', async () => {
        setStorage({
            scheduledLimits: [countLimit()],
            activeSessions: { 'youtube.com': { type: 'count', startTime: clock, lastActive: clock, targetCount: 5, videosWatched: 0, watchedVideoIds: [] } },
        });
        expect(await visit(vid('aaa'))).toBeNull();
        expect(counted()).toEqual(['aaa']);
    });

    test('out-of-scope limits do not count', async () => {
        setStorage({ scheduledLimits: [countLimit({ sites: ['instagram.com'] })] });
        withSessions();
        expect(await visit(vid('aaa'))).toBeNull();
        expect(counted()).toEqual([]);
    });

    test('10 min or count 5: time used up blocks with no videos counted', async () => {
        setStorage({
            scheduledLimits: [allDay({ id: 'sl_both', limitMinutes: 10, limitCount: 5 })],
            scheduledUsage: { sl_both: { dateKey: '2026-11-18', bankedSeconds: 600, countedIds: [] } },
        });
        withSessions();
        const u = await visit(vid('aaa'));
        expect(u).toContain('limitId=sl_both');
        expect(u).toContain('reason=time');
    });

    test('10 min or count 5: count used up blocks with time left', async () => {
        setStorage({
            scheduledLimits: [allDay({ id: 'sl_both', limitMinutes: 10, limitCount: 5 })],
            scheduledUsage: { sl_both: { dateKey: '2026-11-18', bankedSeconds: 60, countedIds: ['a1', 'a2', 'a3', 'a4', 'a5'] } },
        });
        withSessions();
        const u = await visit(vid('a6'));
        expect(u).toContain('reason=count');
        expect(await visit(vid('a3'))).toBeNull();
    });

    test('banking time keeps the counted ids', async () => {
        setStorage({
            scheduledLimits: [allDay({ id: 'sl_both', limitMinutes: 10, limitCount: 5 })],
            scheduledUsage: { sl_both: { dateKey: '2026-11-18', bankedSeconds: 0, countedIds: ['a1'] } },
            activeSessions: { 'youtube.com': duration() },
        });
        await visit(YT);
        clock += 60000;
        __store__.activeSessions['youtube.com'].endTime = clock - 1;
        await fireMessage({ action: 'scheduledLimitsChanged' });
        expect(__store__.scheduledUsage.sl_both).toEqual({ dateKey: '2026-11-18', bankedSeconds: 60, countedIds: ['a1'] });
    });

    test('count exhaustion does not sweep open tabs (only new navigations block)', async () => {
        setStorage({ scheduledLimits: [countLimit()], scheduledUsage: { sl_n: { dateKey: '2026-11-18', bankedSeconds: 0, countedIds: ['aaa', 'bbb'] } } });
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: vid('bbb') }, { id: 2, url: IG }]);
        await fireAlarm({ name: 'schedlimit_sl_n' });
        expect(promptRedirectFor(1)).toBeNull();
        expect(promptRedirectFor(2)).toBeNull();
    });

    test('getSessionCaps reports remainingCount and caps a fresh count session', async () => {
        setStorage({ scheduledLimits: [countLimit({ limitCount: 5 })], scheduledUsage: { sl_n: { dateKey: '2026-11-18', bankedSeconds: 0, countedIds: ['a', 'b'] } } });
        const caps = await fireMessage({ action: 'getSessionCaps', domain: 'youtube.com' });
        expect(caps.limits[0]).toMatchObject({ id: 'sl_n', limitCount: 5, remainingCount: 3, limitMinutes: null });
        expect(caps.countCap).toBe(3);
        expect(caps.durationCapMinutes).toBe(1440);
        await fireMessage({ action: 'startSession', url: YT, type: 'count', value: 10, origin: 'fresh' }, { tab: { id: 5 } });
        expect(__store__.activeSessions['youtube.com'].targetCount).toBe(3);
    });
});

// ---------------------------------------------------------------------------------------------
describe("migration '2.0-per-limit-spans'", () => {
    const migration = () => T().MIGRATIONS.find(m => m.id === '2.0-per-limit-spans');

    test('a legacy open span is copied to every entry, used seconds identical before and after', async () => {
        const entries = [limit({ id: 'sl_a' }), limit({ id: 'sl_b', limitMinutes: 45 })];
        setStorage({
            scheduledLimits: entries,
            scheduledUsage: { sl_a: { dateKey: '2026-11-18', bankedSeconds: 100 } },
            scheduledSpanStart: clock - 10 * 60000,
            scheduledSpanLastLiveness: clock - 30000,
        });
        const usedBefore = entries.map(e => {
            const sp = T().spanFor(T().readScheduledSpans(__store__, entries), e.id);
            return T().computeUsedSeconds(e, __store__.scheduledUsage, sp.start, sp.lastLiveness, clock);
        });
        const capsBefore = await fireMessage({ action: 'getSessionCaps' });

        await T().runMigrations('update');

        const span = { start: clock - 10 * 60000, lastLiveness: clock - 30000 };
        expect(__store__.scheduledSpans).toEqual({ sl_a: span, sl_b: span });
        expect(__store__.migrationsDone).toContain('2.0-per-limit-spans');
        expect(__store__.scheduledSpanStart).toBe(clock - 10 * 60000); // legacy keys are kept
        const usedAfter = entries.map(e => {
            const sp = T().spanFor(__store__.scheduledSpans, e.id);
            return T().computeUsedSeconds(e, __store__.scheduledUsage, sp.start, sp.lastLiveness, clock);
        });
        expect(usedAfter).toEqual(usedBefore);
        expect(usedAfter[0]).toBe(100 + 600);
        expect(await fireMessage({ action: 'getSessionCaps' })).toEqual(capsBefore);
    });

    test('closed legacy span -> empty spans; already-written scheduledSpans is left alone', async () => {
        expect(await migration().run({ scheduledLimits: [limit()], scheduledSpanStart: null })).toEqual({ scheduledSpans: {} });
        expect(await migration().run({ scheduledLimits: [limit()], scheduledSpans: { sl: { start: 1, lastLiveness: 2 } }, scheduledSpanStart: 5 })).toBeUndefined();
        expect(await migration().run({})).toEqual({ scheduledSpans: {} });
    });

    test('unmigrated storage: the first sync derives per-entry spans from the legacy keys', async () => {
        setStorage({
            scheduledLimits: [limit({ id: 'sl_a', limitMinutes: 1 })],
            activeSessions: { 'youtube.com': duration(clock - 90000) },
            scheduledSpanStart: clock - 90000,
            scheduledSpanLastLiveness: clock,
        });
        expect(await visit(YT)).toContain('limitId=sl_a');
        expect(__store__.scheduledSpans.sl_a.start).toBe(clock - 90000);
    });

    test('entryAppliesTo: legacy entries (no sites) = every target site', () => {
        const targets = ['youtube.com', 'instagram.com'];
        expect(T().entryAppliesTo(limit(), 'instagram.com', targets)).toBe(true);
        expect(T().entryAppliesTo(limit(), 'reddit.com', targets)).toBe(false);
        expect(T().entryAppliesTo(limit({ sites: ['youtube.com'] }), 'instagram.com', targets)).toBe(false);
        expect(T().entryAppliesTo(limit({ sites: ['youtube.com'] }), 'youtube.com', targets)).toBe(true);
    });
});
