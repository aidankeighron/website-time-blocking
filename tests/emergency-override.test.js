// Emergency Override: migration of the old extensionDuration (v1.38) and of the single switch
// into two (v2.0, spec 03), the weekly emergency allowance, and that an emergency pass (now a
// grant, not a session) leaves the original cooldown untouched. Every block path is covered in
// emergency-everywhere.test.js.
const { loadBackground, fireMessage, fireAlarm, setStorage } = require('./helpers');

const YT = 'https://www.youtube.com/';

// Wednesday 2026-11-18, 14:00 local; that week starts Monday 2026-11-16.
function at(day, hour = 14) { return new Date(2026, 10, day, hour, 0, 0, 0).getTime(); }
let clock;

beforeEach(() => {
    __resetChrome__();
    clock = at(18);
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    loadBackground();
    setStorage({ targetSites: ['youtube.com'] });
});
afterEach(() => jest.restoreAllMocks());

const installed = (reason) => Promise.all(__listeners__.onInstalled.map(fn => fn({ reason })));
const status = () => fireMessage({ action: 'getOverrideStatus' });
const emergency = () => fireMessage({ action: 'startSession', url: YT, type: 'duration', value: 999, origin: 'emergency' }, { tab: { id: 3 } });

const emergencyUse = () => fireMessage({ action: 'useEmergencyOverride', url: YT }, { tab: { id: 3 } });

describe('migration from the old Extension Duration setting', () => {
    test('a new install: emergency passes on, quick extend off', async () => {
        await installed('install');
        expect(__store__).toMatchObject({ overrideEnabled: false, overrideType: 'emergency', emergencyEnabled: true, quickExtendEnabled: false });
        expect(await status()).toMatchObject({ emergency: { enabled: true }, extend: { enabled: false } });
    });

    test('an existing user keeps their Extend seconds', async () => {
        setStorage({ extensionDuration: 45 });
        await installed('update');
        expect(__store__).toMatchObject({ overrideEnabled: true, overrideType: 'extend', extensionDuration: 45, quickExtendEnabled: true, emergencyEnabled: true });
        expect(await status()).toMatchObject({ extend: { enabled: true, seconds: 45 } });
    });

    test('an existing user who never saved settings keeps the old 30s default', async () => {
        await installed('update');
        expect(__store__).toMatchObject({ overrideEnabled: true, overrideType: 'extend', extensionDuration: 30, quickExtendEnabled: true });
    });

    test('an existing user with Extension Duration 0: quick extend stays off', async () => {
        setStorage({ extensionDuration: 0 });
        await installed('update');
        expect(__store__).toMatchObject({ overrideEnabled: false, overrideType: 'extend', extensionDuration: 30, quickExtendEnabled: false });
        expect((await status()).extend.enabled).toBe(false);
    });

    test('runs once: settings already in the v1.38 format are left alone', async () => {
        setStorage({ overrideEnabled: true, overrideType: 'emergency', extensionDuration: 10 });
        await installed('update');
        expect(__store__).toMatchObject({ overrideEnabled: true, overrideType: 'emergency', extensionDuration: 10, emergencyEnabled: true, quickExtendEnabled: false });
    });

    test('before migration runs, a saved legacy value still decides quick extend', async () => {
        setStorage({ extensionDuration: 20 });
        expect(await status()).toMatchObject({ extend: { enabled: true, seconds: 20 }, emergency: { enabled: true } });
    });
});

describe('emergency passes', () => {
    beforeEach(() => setStorage({ emergencyEnabled: true }));

    test('defaults: 2 passes a week of 5 minutes', async () => {
        expect((await status()).emergency).toMatchObject({ enabled: true, minutes: 5, perWeek: 2, used: 0, remaining: 2, weekKey: '2026-11-16' });
    });

    test('a pass grants the configured minutes and spends one use; no session is created', async () => {
        const res = await emergencyUse();
        expect(res.success).toBe(true);
        expect(__store__.overrideGrants['youtube.com']).toEqual({ startTime: clock, endTime: clock + 5 * 60000 });
        expect(__store__.activeSessions).toBeUndefined();
        expect(__store__.emergencyOverrideUsage).toEqual({ weekKey: '2026-11-16', used: 1 });
        expect((await status()).emergency.remaining).toBe(1);
        expect(__mockFns__['alarms.create']).toHaveBeenCalledWith('override_youtube.com', { when: clock + 5 * 60000 });
    });

    test('the old startSession(origin emergency) message still works (open v1.38 tabs) and ignores the page\'s value', async () => {
        const res = await emergency();
        expect(res.success).toBe(true);
        expect(__store__.overrideGrants['youtube.com'].endTime).toBe(clock + 5 * 60000);
        expect(__store__.activeSessions).toBeUndefined();
    });

    test('a second click while the grant runs does not spend another use', async () => {
        await emergencyUse();
        clock += 60000;
        expect((await emergencyUse()).success).toBe(true);
        expect(__store__.emergencyOverrideUsage.used).toBe(1);
    });

    test('no passes left: refused, nothing granted', async () => {
        await emergencyUse();
        clock += 6 * 60000;
        await emergencyUse();
        clock += 6 * 60000;
        const res = await emergencyUse();
        expect(res.success).toBe(false);
        // Only the second pass's (expired) grant is left: no new one was written.
        expect(__store__.overrideGrants['youtube.com'].endTime).toBeLessThanOrEqual(clock);
        expect(__store__.emergencyOverrideUsage.used).toBe(2);
    });

    test('uses reset on Monday', async () => {
        setStorage({ emergencyOverrideUsage: { weekKey: '2026-11-16', used: 2 } });
        expect((await status()).emergency.remaining).toBe(0);
        clock = at(22, 23); // Sunday night, same week
        expect((await status()).emergency.remaining).toBe(0);
        clock = at(23, 0); // Monday 00:00
        expect((await status()).emergency.remaining).toBe(2);
    });

    test('custom count and length', async () => {
        setStorage({ emergencyOverridesPerWeek: 4, emergencyOverrideMinutes: 15 });
        expect((await status()).emergency).toMatchObject({ perWeek: 4, minutes: 15, remaining: 4 });
        await emergencyUse();
        const g = __store__.overrideGrants['youtube.com'];
        expect(g.endTime - g.startTime).toBe(15 * 60000);
    });

    test('refused when emergency passes are switched off (quick extend on or not)', async () => {
        setStorage({ emergencyEnabled: false });
        expect((await emergencyUse()).success).toBe(false);
        setStorage({ quickExtendEnabled: true });
        expect((await emergencyUse()).success).toBe(false);
        expect(__store__.emergencyOverrideUsage).toBeUndefined();
    });

    test('when the pass ends, the original cooldown is still there, untouched', async () => {
        const cooldown = { startTime: clock - 60000, duration: 30 * 60000, originalType: 'count' };
        setStorage({ cooldowns: { 'youtube.com': cooldown } });
        await emergencyUse();
        clock += 5 * 60000;
        await fireAlarm({ name: 'override_youtube.com' });
        expect(__store__.cooldowns['youtube.com']).toEqual(cooldown);
        expect(__store__.overrideGrants['youtube.com']).toBeUndefined();
        expect(__store__.activeSessions).toBeUndefined();
    });

    test('a v1.38 emergency session still in storage resumes the original cooldown when it ends', async () => {
        const cooldown = { startTime: clock - 60000, duration: 30 * 60000, originalType: 'count' };
        setStorage({
            cooldowns: { 'youtube.com': cooldown },
            activeSessions: { 'youtube.com': { type: 'duration', origin: 'emergency', startTime: clock, endTime: clock + 5 * 60000 } },
        });
        clock += 5 * 60000;
        await fireAlarm({ name: 'session_youtube.com' });
        expect(__store__.cooldowns['youtube.com']).toEqual(cooldown);
        expect(__store__.activeSessions['youtube.com']).toBeUndefined();
    });
});

describe('quick extend', () => {
    const extend = () => fireMessage({ action: 'startSession', url: YT, type: 'duration', value: 0.5, origin: 'extend' }, { tab: { id: 3 } });

    test('starts an extend session only while switched on', async () => {
        setStorage({ quickExtendEnabled: false });
        expect((await extend()).success).toBe(false);
        expect(__store__.activeSessions).toBeUndefined();
        setStorage({ quickExtendEnabled: true });
        expect((await extend()).success).toBe(true);
        expect(__store__.activeSessions['youtube.com']).toMatchObject({ type: 'duration', origin: 'extend' });
    });
});
