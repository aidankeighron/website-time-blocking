// Spec 06: per-site "Always blocked" (Ask before opening) + global rules, and metered 'free'
// sessions for limits-only sites (README D4).
const { loadBackground, fireUpdated, fireMessage, setStorage } = require('./helpers');

const YT = 'https://www.youtube.com/';
const RD = 'https://www.reddit.com/';
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

function at(hour, minute = 0, second = 0) { return new Date(2026, 10, 18, hour, minute, second, 0).getTime(); }
function dateKeyFor(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
let clock;
const T = () => globalThis.__wtbTest;

let nextTab = 600;
const updates = () => __mockFns__['tabs.update'].mock.calls;
function promptRedirectFor(tabId) {
    const m = updates().filter(([id, o]) => id === tabId && o && o.url && o.url.includes('prompt.html'));
    return m.length ? m[m.length - 1][1].url : null;
}
async function visit(url) {
    const tabId = nextTab++;
    await fireUpdated(tabId, { url, status: 'loading' }, { id: tabId, url });
    return promptRedirectFor(tabId);
}
const ping = domain => fireMessage({ action: 'scheduledLimitLivenessPing', domain });
const isPicker = u => !!u && u.includes('prompt.html') && !u.includes('msg=') && !u.includes('cooldown=');
const limit = extra => ({ id: 'sl', days: ALL_DAYS, startHour: 0, startMinute: 0, endHour: 23, endMinute: 59, limitMinutes: 30, createdAt: 0, ...extra });
const free = { siteSettings: { 'youtube.com': { alwaysBlocked: false } } };
const usedSeconds = id => {
    const e = __store__.scheduledLimits.find(x => x.id === id);
    const sp = (__store__.scheduledSpans || {})[id] || {};
    return T().computeUsedSeconds(e, __store__.scheduledUsage || {}, sp.start ?? null, sp.lastLiveness ?? null, clock);
};

beforeEach(() => {
    __resetChrome__();
    clock = at(12);
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    loadBackground();
    setStorage({ targetSites: ['instagram.com', 'youtube.com', 'reddit.com'] });
});
afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------------------------
describe('resolveSiteSettings truth table', () => {
    const own = { on: true, off: false, absent: undefined };
    const cases = [];
    for (const [ownName, ownVal] of Object.entries(own)) {
        for (const g of ['perSite', 'on', 'off', undefined]) {
            const expected = g === 'on' ? true : g === 'off' ? false : (ownVal === undefined ? true : ownVal);
            cases.push([ownName, String(g), ownVal, g, expected]);
        }
    }
    test.each(cases)('alwaysBlocked: per-site %s x global %s', (_a, _b, ownVal, g, expected) => {
        const siteSettings = ownVal === undefined ? {} : { 'youtube.com': { alwaysBlocked: ownVal } };
        const globalRules = g === undefined ? {} : { alwaysBlocked: g };
        expect(T().resolveSiteSettings('youtube.com', { siteSettings, globalRules }).alwaysBlocked).toBe(expected);
    });

    const lbCases = [];
    for (const [ownName, ownVal] of Object.entries(own)) {
        for (const g of ['perSite', 'on', 'off']) {
            const expected = g === 'on' ? true : g === 'off' ? false : ownVal === true;
            lbCases.push([ownName, g, ownVal, g, expected]);
        }
    }
    test.each(lbCases)('linkBypass on a catalog site: per-site %s x global %s', (_a, _b, ownVal, g, expected) => {
        const siteSettings = ownVal === undefined ? {} : { 'reddit.com': { linkBypass: ownVal } };
        expect(T().resolveSiteSettings('reddit.com', { siteSettings, globalRules: { linkBypass: g } }).linkBypass).toBe(expected);
    });

    test('linkBypass is never on for a site the catalog cannot bypass', () => {
        const data = { siteSettings: { 'example.com': { linkBypass: true } }, globalRules: { linkBypass: 'on' } };
        expect(T().resolveSiteSettings('example.com', data).linkBypass).toBe(false);
    });

    test('empty / null / junk storage gives the defaults', () => {
        expect(T().resolveSiteSettings('youtube.com', undefined)).toEqual({ alwaysBlocked: true, linkBypass: false });
        expect(T().resolveSiteSettings('youtube.com', { siteSettings: null, globalRules: null })).toEqual({ alwaysBlocked: true, linkBypass: false });
        expect(T().resolveSiteSettings('youtube.com', {
            siteSettings: { 'youtube.com': { alwaysBlocked: 'no' } }, globalRules: { alwaysBlocked: 'maybe' },
        })).toEqual({ alwaysBlocked: true, linkBypass: false });
    });
});

// ---------------------------------------------------------------------------------------------
describe('limits-only site (Always blocked off)', () => {
    test('no active limit: navigation allowed, free session created, no prompt', async () => {
        setStorage(free);
        expect(await visit(YT)).toBeNull();
        expect(__store__.activeSessions['youtube.com']).toEqual({ type: 'free', origin: 'limitsOnly', startTime: clock, lastActive: clock });
        // A second navigation refreshes lastActive, keeps startTime.
        const start = clock;
        clock += 20000;
        expect(await visit(YT + 'watch?v=abc')).toBeNull();
        expect(__store__.activeSessions['youtube.com']).toMatchObject({ type: 'free', startTime: start, lastActive: clock });
        // Other sites unaffected.
        expect(isPicker(await visit(RD))).toBe(true);
    });

    test('full-block limit in window -> SCHEDULED_LIMIT', async () => {
        setStorage({ ...free, scheduledLimits: [limit({ limitMinutes: 0 })] });
        const u = await visit(YT);
        expect(u).toContain('msg=SCHEDULED_LIMIT');
        expect((__store__.activeSessions || {})['youtube.com']).toBeUndefined();
    });

    test('morning block -> MORNING_BLOCK', async () => {
        clock = at(8);
        setStorage({ ...free, morningBlockEnabled: true, morningBlockMinutes: 30, morningBlockEndHour: 11, morningBlockEndMinute: 0 });
        expect(await visit(YT)).toContain('msg=MORNING_BLOCK');
        setStorage({ morningBlock: { dateKey: dateKeyFor(at(8)), startTime: at(8) } });
        clock = at(8, 31);
        expect(await visit(YT)).toBeNull();
        expect(__store__.activeSessions['youtube.com'].type).toBe('free');
    });

    test('1-min cap: heartbeats every 30 s for 70 s -> exhausted -> blocked', async () => {
        setStorage({ ...free, scheduledLimits: [limit({ limitMinutes: 1 })] });
        expect(await visit(YT)).toBeNull();
        for (let i = 0; i < 2; i++) {
            clock += 30000;
            await ping('youtube.com');
        }
        clock += 10000; // t = 70 s
        expect(usedSeconds('sl')).toBeGreaterThanOrEqual(60);
        const u = await visit(YT);
        expect(u).toContain('msg=SCHEDULED_LIMIT');
        expect(u).toContain('reason=time');
    });

    test('1-min cap: no heartbeats (hidden tab) -> not billed beyond the tolerance', async () => {
        setStorage({ ...free, scheduledLimits: [limit({ limitMinutes: 5 })] });
        const t0 = clock;
        expect(await visit(YT)).toBeNull();
        clock = t0 + 10 * 60000; // 10 min with no heartbeat at all
        await ping('reddit.com'); // unrelated activity runs a sync
        expect(usedSeconds('sl')).toBe(90);
        expect(await visit(YT)).toBeNull(); // 90 s of 5 min used: still allowed
        expect(T().isSessionGrantingAccess({ type: 'free', startTime: t0, lastActive: t0 }, t0 + 90000)).toBe(true);
        expect(T().isSessionGrantingAccess({ type: 'free', startTime: t0, lastActive: t0 }, t0 + 90001)).toBe(false);
        expect(T().isSessionFreshlyActive({ type: 'free', startTime: t0, lastActive: t0 }, t0 + 90001)).toBe(false);
    });

    test('heartbeat keeps the free session lastActive fresh', async () => {
        setStorage(free);
        await visit(YT);
        clock += 30000;
        await ping('youtube.com');
        expect(__store__.activeSessions['youtube.com'].lastActive).toBe(clock);
    });

    test('an existing session is replaced by the free session; a leftover cooldown is ignored, not deleted', async () => {
        const cooldown = { startTime: clock - 60000, duration: 30 * 60000 };
        setStorage({
            ...free,
            activeSessions: { 'youtube.com': { type: 'duration', origin: 'fresh', startTime: clock - 60000, endTime: clock + 60000 } },
            cooldowns: { 'youtube.com': cooldown },
        });
        expect(await visit(YT)).toBeNull();
        expect(__store__.activeSessions['youtube.com'].type).toBe('free');
        expect(__store__.cooldowns['youtube.com']).toEqual(cooldown);
    });
});

// ---------------------------------------------------------------------------------------------
describe('global rules', () => {
    test('global off overrides per-site on (limits only everywhere)', async () => {
        setStorage({ siteSettings: { 'youtube.com': { alwaysBlocked: true } }, globalRules: { alwaysBlocked: 'off' } });
        expect(await visit(YT)).toBeNull();
        expect(await visit(RD)).toBeNull();
        expect(__store__.activeSessions['reddit.com'].type).toBe('free');
    });

    test('global on overrides per-site off', async () => {
        setStorage({ ...free, globalRules: { alwaysBlocked: 'on' } });
        expect(isPicker(await visit(YT))).toBe(true);
    });

    test('perSite follows the site value', async () => {
        setStorage({ ...free, globalRules: { alwaysBlocked: 'perSite' } });
        expect(await visit(YT)).toBeNull();
        expect(isPicker(await visit(RD))).toBe(true);
    });
});

// ---------------------------------------------------------------------------------------------
describe('flip back to Always blocked', () => {
    test('picker on the next navigation; the free session is dropped', async () => {
        setStorage(free);
        expect(await visit(YT)).toBeNull();
        setStorage({ siteSettings: { 'youtube.com': { alwaysBlocked: true } } });
        clock += 5000;
        expect(isPicker(await visit(YT))).toBe(true);
        expect(__store__.activeSessions['youtube.com']).toBeUndefined();
    });

    test('a leftover unexpired cooldown -> cooldown screen', async () => {
        setStorage({ ...free, cooldowns: { 'youtube.com': { startTime: clock - 60000, duration: 30 * 60000 } } });
        expect(await visit(YT)).toBeNull();
        setStorage({ siteSettings: {} });
        const u = await visit(YT);
        expect(u).toContain('cooldown=29');
        expect(__store__.activeSessions['youtube.com']).toBeUndefined();
    });

    test('the dropped free session stops billing (span closes)', async () => {
        setStorage({ ...free, scheduledLimits: [limit({ limitMinutes: 30 })] });
        await visit(YT);
        clock += 30000;
        await ping('youtube.com');
        setStorage({ siteSettings: {} });
        clock += 10000;
        await visit(YT); // picker
        expect((__store__.scheduledSpans || {}).sl).toBeUndefined();
        expect(__store__.scheduledUsage.sl.bankedSeconds).toBe(40);
    });
});
