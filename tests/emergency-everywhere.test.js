// Spec 03: an emergency pass works on EVERY block. One test per block path (a-i in the spec's
// audit table), plus the morning-session refusal, grant expiry, refusals, tab sweeps, no span
// billing, cooldown survival, the '2.0-override-split' migration table, and the four block
// screens' emergency section (jsdom, at the bottom).
const fs = require('fs');
const path = require('path');
const { loadBackground, fireUpdated, fireCommitted, fireMessage, fireAlarm, setStorage } = require('./helpers');

const YT = 'https://www.youtube.com/';
const VIDEO = 'https://www.youtube.com/watch?v=abc123';
const VIDEO_NEW = 'https://www.youtube.com/watch?v=new999';
const SHORT = 'https://www.youtube.com/shorts/xyz789';
const TIKTOK = 'https://www.tiktok.com/@someone/video/1';
const IG = 'https://www.instagram.com/';
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// Wednesday 2026-11-18, 08:00 local (inside a morning block window); week starts 2026-11-16.
function at(hour, minute = 0) { return new Date(2026, 10, 18, hour, minute, 0, 0).getTime(); }
const WEEK = '2026-11-16';
const DATE_KEY = '2026-11-18';
let clock;

let nextTab = 500;
const freshTab = () => nextTab++;

beforeEach(() => {
    __resetChrome__();
    clock = at(8);
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    loadBackground();
    setStorage({ targetSites: ['instagram.com', 'youtube.com'], emergencyEnabled: true });
});
afterEach(() => jest.restoreAllMocks());

const updates = () => __mockFns__['tabs.update'].mock.calls;
const promptRedirectFor = (tabId) => {
    const m = updates().filter(([id, o]) => id === tabId && o && o.url && o.url.includes('prompt.html'));
    return m.length ? m[m.length - 1][1].url : null;
};

// Navigate a fresh tab to `url`; returns the prompt URL it was redirected to, or null.
async function visit(url) {
    const tabId = freshTab();
    await fireUpdated(tabId, { url, status: 'loading' }, { id: tabId, url });
    return promptRedirectFor(tabId);
}

const useEmergency = (url = YT, tabId = 42) => fireMessage({ action: 'useEmergencyOverride', url }, { tab: { id: tabId } });
const used = () => (__store__.emergencyOverrideUsage && __store__.emergencyOverrideUsage.weekKey === WEEK)
    ? __store__.emergencyOverrideUsage.used : 0;

const fullBlock = (extra = {}) => ({ id: 'sl_full', days: ALL_DAYS, startHour: 0, startMinute: 0, endHour: 23, endMinute: 59, limitMinutes: 0, ...extra });
const capLimit = (extra = {}) => ({ id: 'sl_cap', days: ALL_DAYS, startHour: 0, startMinute: 0, endHour: 23, endMinute: 59, limitMinutes: 1, ...extra });

// The spec's acceptance shape for each path: blocked first (screen matched by `expectBlocked`),
// emergency succeeds, same URL then loads with no prompt redirect, one weekly use spent.
async function expectEmergencyLifts(url, expectBlocked) {
    const before = await visit(url);
    expect(before).not.toBeNull();
    expectBlocked(before);
    expect(await useEmergency(url)).toMatchObject({ success: true });
    expect(await visit(url)).toBeNull();
    expect(used()).toBe(1);
}

describe('every block path lets an emergency pass through', () => {
    test('a: short-form block (YouTube Shorts on a target site)', async () => {
        setStorage({ shortFormBlock: { youtubeShorts: true } });
        await expectEmergencyLifts(SHORT, u => expect(u).toContain('msg=SHORT_FORM'));
    });

    test('a: short-form block on a non-target site (TikTok)', async () => {
        setStorage({ shortFormBlock: { tiktok: true } });
        await expectEmergencyLifts(TIKTOK, u => expect(u).toContain('msg=SHORT_FORM'));
        expect(__store__.overrideGrants['tiktok.com']).toBeDefined();
    });

    test('b: scheduled limit, full block (beats an active session too)', async () => {
        setStorage({ scheduledLimits: [fullBlock()] });
        await expectEmergencyLifts(YT, u => expect(u).toContain('msg=SCHEDULED_LIMIT'));
    });

    test('c: scheduled limit, time cap exhausted', async () => {
        setStorage({
            scheduledLimits: [capLimit()],
            scheduledUsage: { sl_cap: { dateKey: DATE_KEY, bankedSeconds: 120 } },
        });
        await expectEmergencyLifts(YT, u => expect(u).toContain('limitId=sl_cap'));
    });

    // Spec 05 count limits: stage 0 (the grant) runs before stageScheduledLimits, and an item
    // opened under a grant is not counted.
    test('d: scheduled limit, count exhausted', async () => {
        setStorage({
            scheduledLimits: [{ id: 'sl_count', days: ALL_DAYS, allDay: true, startHour: 4, startMinute: 0, endHour: 4, endMinute: 0,
                limitMinutes: null, limitCount: 1, sites: ['youtube.com'] }],
            scheduledUsage: { sl_count: { dateKey: DATE_KEY, bankedSeconds: 0, countedIds: ['abc123'] } },
        });
        await expectEmergencyLifts(VIDEO_NEW, u => expect(u).toContain('limitId=sl_count'));
        expect(__store__.scheduledUsage.sl_count.countedIds).toEqual(['abc123']);
    });

    test('e: all-day limit', async () => {
        setStorage({ scheduledLimits: [fullBlock({ id: 'sl_allday', allDay: true, startHour: 9, startMinute: 0, endHour: 10, endMinute: 0 })] });
        await expectEmergencyLifts(YT, u => expect(u).toContain('limitId=sl_allday'));
    });

    test('f: Half Full conditional limit (signed out = condition active)', async () => {
        setStorage({ scheduledLimits: [fullBlock({ id: 'sl_hf', halfFullPattern: { id: 'p1', pattern: '!', type: 'start' } })] });
        await expectEmergencyLifts(YT, u => expect(u).toContain('limitId=sl_hf'));
    });

    test('g: morning block', async () => {
        setStorage({ morningBlockEnabled: true, morningBlockMinutes: 30, morningBlockEndHour: 11, morningBlockEndMinute: 0,
            morningBlock: { dateKey: DATE_KEY, startTime: at(7, 50) } });
        await expectEmergencyLifts(YT, u => expect(u).toContain('msg=MORNING_BLOCK'));
    });

    test('h: duration cooldown', async () => {
        setStorage({ cooldowns: { 'youtube.com': { startTime: clock - 60000, duration: 30 * 60000, originalType: 'duration' } } });
        await expectEmergencyLifts(YT, u => expect(u).toContain('cooldown='));
    });

    test('i: count session over its cap (Limit Reached) and the count cooldown after it', async () => {
        setStorage({ activeSessions: { 'youtube.com': {
            type: 'count', origin: 'fresh', startTime: clock - 60000, lastActive: clock - 1000,
            targetCount: 1, videosWatched: 1, watchedVideoIds: ['abc123'],
        } } });
        await expectEmergencyLifts(VIDEO_NEW, u => expect(u).toContain('Limit%20Reached'));
        // The count session is left exactly as the block left it (grant doesn't count videos).
        expect(__store__.activeSessions['youtube.com'].videosWatched).toBe(2);
        expect(await visit('https://www.youtube.com/watch?v=another')).toBeNull();
        expect(__store__.activeSessions['youtube.com'].videosWatched).toBe(2);
    });

    test('i: count cooldown screen', async () => {
        setStorage({ cooldowns: { 'youtube.com': { startTime: clock - 60000, duration: 30 * 60000, originalType: 'count' } } });
        await expectEmergencyLifts(YT, u => expect(u).toContain('cooldown='));
    });
});

describe('morning block and sessions', () => {
    beforeEach(() => setStorage({ morningBlockEnabled: true, morningBlockMinutes: 30, morningBlockEndHour: 11, morningBlockEndMinute: 0,
        morningBlock: { dateKey: DATE_KEY, startTime: at(7, 50) } }));

    test('a fresh session is still refused; emergency is allowed', async () => {
        const fresh = await fireMessage({ action: 'startSession', url: YT, type: 'duration', value: 10, origin: 'fresh' }, { tab: { id: 9 } });
        expect(fresh.success).toBe(false);
        expect(__store__.activeSessions).toBeUndefined();
        expect((await useEmergency()).success).toBe(true);
        // The v1.38 message shape is exempt from the refusal too.
        setStorage({ overrideGrants: {} });
        const legacy = await fireMessage({ action: 'startSession', url: IG, type: 'duration', value: 5, origin: 'emergency' }, { tab: { id: 9 } });
        expect(legacy.success).toBe(true);
        expect(__store__.overrideGrants['instagram.com']).toBeDefined();
    });
});

describe('grant expiry', () => {
    test('the override_ alarm deletes the grant and sends the tab to the block in force', async () => {
        setStorage({ scheduledLimits: [fullBlock()] });
        await useEmergency();
        expect(await visit(VIDEO)).toBeNull();
        __mockFns__['tabs.update'].mockClear();
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 7, url: VIDEO }, { id: 8, url: 'https://example.com/' }]);
        clock += 5 * 60000;
        await fireAlarm({ name: 'override_youtube.com' });
        expect(__store__.overrideGrants['youtube.com']).toBeUndefined();
        const url = promptRedirectFor(7);
        expect(url).toContain('msg=SCHEDULED_LIMIT');
        expect(url).toContain('limitId=sl_full');
        expect(promptRedirectFor(8)).toBeNull();
    });

    test('a still-valid session simply keeps allowing after the grant ends', async () => {
        setStorage({ activeSessions: { 'youtube.com': { type: 'duration', origin: 'fresh', startTime: clock, endTime: clock + 60 * 60000 } } });
        await useEmergency();
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 7, url: VIDEO }]);
        clock += 5 * 60000;
        await fireAlarm({ name: 'override_youtube.com' });
        expect(promptRedirectFor(7)).toBeNull();
    });

    test('an early alarm keeps the grant and re-arms for the real end', async () => {
        await useEmergency();
        __mockFns__['alarms.create'].mockClear();
        clock += 60000;
        await fireAlarm({ name: 'override_youtube.com' });
        expect(__store__.overrideGrants['youtube.com']).toBeDefined();
        expect(__mockFns__['alarms.create']).toHaveBeenCalledWith('override_youtube.com', { when: at(8, 5) });
    });

    test('an expired grant found by a navigation is deleted and the block applies', async () => {
        setStorage({ scheduledLimits: [fullBlock()], overrideGrants: { 'youtube.com': { startTime: clock - 10 * 60000, endTime: clock - 60000 } } });
        expect(await visit(YT)).toContain('msg=SCHEDULED_LIMIT');
        expect(__store__.overrideGrants['youtube.com']).toBeUndefined();
    });
});

describe('refusals', () => {
    test('no passes left: refused, no grant', async () => {
        setStorage({ scheduledLimits: [fullBlock()], emergencyOverrideUsage: { weekKey: WEEK, used: 2 } });
        const r = await useEmergency();
        expect(r.success).toBe(false);
        expect(__store__.overrideGrants).toBeUndefined();
        expect(await visit(YT)).toContain('msg=SCHEDULED_LIMIT');
        expect(used()).toBe(2);
    });

    test('switched off: refused, no grant', async () => {
        setStorage({ scheduledLimits: [fullBlock()], emergencyEnabled: false });
        expect((await useEmergency()).success).toBe(false);
        expect(__store__.overrideGrants).toBeUndefined();
        expect(used()).toBe(0);
    });
});

describe('tab sweeps skip granted domains', () => {
    test('schedlimit_ alarm: granted domain not redirected, others are', async () => {
        setStorage({ scheduledLimits: [fullBlock()] });
        await useEmergency();
        __mockFns__['tabs.update'].mockClear();
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: VIDEO }, { id: 2, url: IG }]);
        await fireAlarm({ name: 'schedlimit_sl_full' });
        expect(promptRedirectFor(1)).toBeNull();
        expect(promptRedirectFor(2)).toContain('msg=SCHEDULED_LIMIT');
    });

    test('morning block sweep (day\'s first browsing): granted domain not redirected', async () => {
        setStorage({ morningBlockEnabled: true, morningBlockMinutes: 30, morningBlockEndHour: 11, morningBlockEndMinute: 0,
            overrideGrants: { 'youtube.com': { startTime: clock, endTime: clock + 5 * 60000 } } });
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: VIDEO }, { id: 2, url: IG }]);
        // First browsing of the day, on a non-target site: starts the morning block and sweeps.
        await fireCommitted({ tabId: 3, url: 'https://example.com/' });
        await new Promise(r => setTimeout(r, 20));
        expect(__store__.morningBlock).toMatchObject({ dateKey: DATE_KEY });
        expect(promptRedirectFor(1)).toBeNull();
        expect(promptRedirectFor(2)).toContain('msg=MORNING_BLOCK');
    });

    test('short-form sweep (switch turned on): granted domain not redirected', async () => {
        setStorage({ shortFormBlock: { youtubeShorts: true, instagramReels: true },
            overrideGrants: { 'youtube.com': { startTime: clock, endTime: clock + 5 * 60000 } } });
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: SHORT }, { id: 2, url: 'https://www.instagram.com/reels/' }]);
        await fireMessage({ action: 'shortFormChanged' });
        expect(promptRedirectFor(1)).toBeNull();
        expect(promptRedirectFor(2)).toContain('msg=SHORT_FORM');
    });

    test('session_ alarm: a granted domain is not sent to Time Up', async () => {
        setStorage({ activeSessions: { 'youtube.com': { type: 'duration', origin: 'fresh', startTime: clock - 60000, endTime: clock } } });
        await useEmergency();
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 1, url: VIDEO }]);
        await fireAlarm({ name: 'session_youtube.com' });
        expect(promptRedirectFor(1)).toBeNull();
        expect(__store__.cooldowns['youtube.com']).toBeDefined(); // the session still ended normally
    });
});

describe('no billing', () => {
    test('a grant does not open a span or add scheduled-limit usage', async () => {
        setStorage({ scheduledLimits: [capLimit({ limitMinutes: 30 })] });
        await useEmergency();
        await visit(YT);
        clock += 4 * 60000;
        await visit(VIDEO);
        await fireMessage({ action: 'scheduledLimitLivenessPing', domain: 'youtube.com' });
        expect(__store__.scheduledSpanStart ?? null).toBeNull();
        const usage = (__store__.scheduledUsage || {}).sl_cap;
        expect(usage ? usage.bankedSeconds : 0).toBe(0);
    });
});

describe('cooldown survives an emergency pass', () => {
    test('cooldown active -> emergency -> alarm -> cooldown screen with the same endTime', async () => {
        const cooldown = { startTime: clock - 60000, duration: 30 * 60000, originalType: 'duration' };
        setStorage({ cooldowns: { 'youtube.com': cooldown } });
        await useEmergency();
        expect(await visit(VIDEO)).toBeNull();
        __mockFns__['tabs.query'].mockResolvedValue([{ id: 7, url: VIDEO }]);
        clock += 5 * 60000;
        await fireAlarm({ name: 'override_youtube.com' });
        expect(__store__.cooldowns['youtube.com']).toEqual(cooldown);
        const url = promptRedirectFor(7);
        expect(url).toContain('cooldown=');
        const minutesLeft = Math.ceil((cooldown.startTime + cooldown.duration - clock) / 60000);
        expect(url).toContain(`cooldown=${minutesLeft}`);
    });
});

describe("migration '2.0-override-split'", () => {
    const install = (reason) => Promise.all(__listeners__.onInstalled.map(fn => fn({ reason })));
    // [legacy storage, reason, expected new keys]
    const table = [
        [{ overrideEnabled: true, overrideType: 'emergency' }, 'update', { emergencyEnabled: true, quickExtendEnabled: false }],
        [{ overrideEnabled: true, overrideType: 'extend' }, 'update', { emergencyEnabled: true, quickExtendEnabled: true }],
        [{ overrideEnabled: false, overrideType: 'emergency' }, 'update', { emergencyEnabled: true, quickExtendEnabled: false }],
        [{ overrideEnabled: false, overrideType: 'extend' }, 'update', { emergencyEnabled: true, quickExtendEnabled: false }],
        [{ extensionDuration: 45 }, 'update', { emergencyEnabled: true, quickExtendEnabled: true }],
        [{ extensionDuration: 0 }, 'update', { emergencyEnabled: true, quickExtendEnabled: false }],
        [{}, 'update', { emergencyEnabled: true, quickExtendEnabled: true }], // pre-1.38 default 30s Extend
        [{ overrideEnabled: true, overrideType: 'emergency' }, 'install', { emergencyEnabled: true, quickExtendEnabled: false }],
        [{ overrideEnabled: true, overrideType: 'extend' }, 'install', { emergencyEnabled: true, quickExtendEnabled: true }],
        [{ overrideEnabled: false, overrideType: 'extend' }, 'install', { emergencyEnabled: true, quickExtendEnabled: false }],
        [{}, 'install', { emergencyEnabled: true, quickExtendEnabled: false }],
        // Keys already saved by the new settings UI are left alone.
        [{ overrideEnabled: true, overrideType: 'extend', emergencyEnabled: false, quickExtendEnabled: false }, 'update', { emergencyEnabled: false, quickExtendEnabled: false }],
    ];
    test.each(table)('%j on %s -> %j', async (legacy, reason, expected) => {
        delete __store__.emergencyEnabled;
        setStorage(legacy);
        await install(reason);
        expect(__store__).toMatchObject(expected);
        expect(__store__.migrationsDone).toContain('2.0-override-split');
        // Legacy keys stay.
        for (const k of Object.keys(legacy)) expect(k in __store__).toBe(true);
    });

    test('runs once: a later change by the user is not overwritten on startup', async () => {
        delete __store__.emergencyEnabled;
        await install('install');
        setStorage({ emergencyEnabled: false });
        await Promise.all(__listeners__.onStartup.map(fn => fn()));
        expect(__store__.emergencyEnabled).toBe(false);
    });

    test('readers work unmigrated: emergency defaults on, legacy decides quick extend', async () => {
        delete __store__.emergencyEnabled;
        setStorage({ overrideEnabled: true, overrideType: 'extend', extensionDuration: 12 });
        const st = await fireMessage({ action: 'getOverrideStatus' });
        expect(st).toMatchObject({ emergency: { enabled: true, minutes: 5, perWeek: 2, remaining: 2, weekKey: WEEK }, extend: { enabled: true, seconds: 12 } });
    });
});

describe('getOverrideStatus / openBypassSettings', () => {
    test('status shape', async () => {
        setStorage({ emergencyOverrideUsage: { weekKey: WEEK, used: 1 }, quickExtendEnabled: false });
        expect(await fireMessage({ action: 'getOverrideStatus' })).toEqual({
            emergency: { enabled: true, minutes: 5, perWeek: 2, used: 1, remaining: 1, weekKey: WEEK },
            extend: { enabled: false, seconds: 30 },
        });
    });

    test('the Settings link opens the Bypass tab', async () => {
        chrome.tabs.create = jest.fn(async () => ({}));
        try {
            expect(await fireMessage({ action: 'openBypassSettings' })).toEqual({ success: true });
            expect(chrome.tabs.create).toHaveBeenCalledWith({ url: 'chrome-extension://fakeid/options.html#bypass' });
        } finally {
            delete chrome.tabs.create;
        }
    });
});

// ---------------------------------------------------------------------------------------------
// prompt.js: each of the 4 block screens renders the shared emergency section.
// prompt.js is loaded into jsdom on a plain http page, so it talks to the extension through
// window.__extBridge (the same path the Firefox E2E test page uses).
// ---------------------------------------------------------------------------------------------
describe('prompt.js emergency section', () => {
    const { JSDOM } = require('jsdom');
    const PROMPT_HTML = fs.readFileSync(path.join(__dirname, '..', 'prompt.html'), 'utf8');
    const PROMPT_JS = fs.readFileSync(path.join(__dirname, '..', 'prompt.js'), 'utf8');

    const ON = { emergency: { enabled: true, minutes: 5, perWeek: 2, used: 0, remaining: 2, weekKey: WEEK }, extend: { enabled: false, seconds: 30 } };
    const NONE_LEFT = { emergency: { ...ON.emergency, used: 2, remaining: 0 }, extend: { enabled: false, seconds: 30 } };
    const OFF = { emergency: { ...ON.emergency, enabled: false }, extend: { enabled: false, seconds: 30 } };

    const settle = () => new Promise(r => setTimeout(r, 30));

    // Renders prompt.html?query with `storage` and `status`; returns { window, messages }.
    async function render(query, { status = ON, storage = {}, respond = {} } = {}) {
        const dom = new JSDOM(PROMPT_HTML.replace(/<script[^>]*><\/script>/g, ''), {
            url: `http://localhost/prompt.html?${query}`,
            runScripts: 'outside-only',
        });
        const { window } = dom;
        const messages = [];
        window.__extBridge = (op, dataStr, cb) => {
            const data = dataStr == null ? null : JSON.parse(dataStr);
            let r = {};
            if (op === 'get') {
                const keys = Array.isArray(data) ? data : Object.keys(data || {});
                r = {};
                for (const k of keys) {
                    if (k in storage) r[k] = storage[k];
                    else if (data && !Array.isArray(data)) r[k] = data[k];
                }
            } else if (op === 'sendMessage') {
                messages.push(data);
                if (data.action === 'getOverrideStatus') r = status;
                else if (data.action === 'getMorningBlock') r = { startTime: Date.now() - 60000, endTime: Date.now() + 20 * 60000 };
                else if (data.action in respond) r = respond[data.action];
            }
            setTimeout(() => cb(JSON.stringify(r)), 0);
        };
        windows.push(window);
        window.eval(PROMPT_JS);
        await settle();
        return { window, messages, doc: window.document };
    }

    // Every rendered page is closed after its test (the block screens run 1 s intervals).
    const windows = [];
    beforeEach(() => jest.restoreAllMocks()); // real Date.now for the page's timers
    afterEach(() => { while (windows.length) windows.pop().close(); });

    const SCREENS = [
        ['short-form', `url=${encodeURIComponent(SHORT)}&msg=SHORT_FORM&kind=youtubeShorts`, {}],
        ['scheduled limit', `url=${encodeURIComponent(YT)}&msg=SCHEDULED_LIMIT&limitId=sl_full`, { scheduledLimits: [fullBlock()] }],
        ['morning block', `url=${encodeURIComponent(YT)}&msg=MORNING_BLOCK`, {}],
        ['cooldown', `url=${encodeURIComponent(YT)}&cooldown=29`, { cooldowns: { 'youtube.com': { startTime: Date.now() - 60000, duration: 30 * 60000, originalType: 'duration' } } }],
    ];

    test.each(SCREENS)('%s screen: enabled -> button + "N of M left"', async (_name, query, storage) => {
        const { doc } = await render(query, { storage: { ...storage, inputDelay: 0 } });
        const btn = doc.getElementById('emergency-btn');
        expect(btn).not.toBeNull();
        expect(btn.textContent).toBe('Emergency override · 5 min');
        expect(btn.disabled).toBe(false);
        expect(doc.getElementById('emergency-section').textContent).toContain('2 of 2 emergency overrides left this week.');
        expect(doc.body.textContent).not.toMatch(/no session can bypass|no override/i);
        expect(doc.getElementById('emergency-settings-link')).toBeNull();
    });

    test.each(SCREENS)('%s screen: disabled -> Settings link, no button', async (_name, query, storage) => {
        const { doc, messages } = await render(query, { status: OFF, storage: { ...storage, inputDelay: 0 } });
        expect(doc.getElementById('emergency-btn')).toBeNull();
        const link = doc.getElementById('emergency-settings-link');
        expect(link.textContent).toBe('Emergency overrides are off · turn on in Settings');
        link.click();
        await settle();
        expect(messages).toContainEqual({ action: 'openBypassSettings' });
    });

    test('none left -> note, no button', async () => {
        const { doc } = await render(SCREENS[1][1], { status: NONE_LEFT, storage: SCREENS[1][2] });
        expect(doc.getElementById('emergency-btn')).toBeNull();
        expect(doc.getElementById('emergency-section').textContent).toBe('No emergency overrides left this week. They reset on Monday.');
    });

    test('the button waits out the input delay', async () => {
        const { doc } = await render(SCREENS[1][1], { storage: { ...SCREENS[1][2], inputDelay: 3 } });
        const btn = doc.getElementById('emergency-btn');
        expect(btn.disabled).toBe(true);
        expect(btn.textContent).toMatch(/^Wait \d\.\.\.$/);
    });

    test('click sends useEmergencyOverride with the intended URL; failure re-renders from fresh status', async () => {
        const { doc, messages } = await render(SCREENS[1][1], {
            storage: { ...SCREENS[1][2], inputDelay: 0 },
            respond: { useEmergencyOverride: { success: false } },
        });
        doc.getElementById('emergency-btn').click();
        await settle();
        expect(messages).toContainEqual({ action: 'useEmergencyOverride', url: YT });
        expect(messages.filter(m => m.action === 'getOverrideStatus').length).toBe(2);
        expect(doc.getElementById('emergency-btn')).not.toBeNull();
    });

    test('cooldown screen: Extend only when quick extend is on', async () => {
        const storage = { ...SCREENS[3][2], inputDelay: 0 };
        let r = await render(SCREENS[3][1], { storage });
        expect(r.doc.getElementById('extend-btn')).toBeNull();
        r = await render(SCREENS[3][1], { storage, status: { ...ON, extend: { enabled: true, seconds: 30 } } });
        expect(r.doc.getElementById('extend-btn').textContent).toBe('Use for 30s');
        expect(r.doc.getElementById('emergency-btn')).not.toBeNull();
    });
});
