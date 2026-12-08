// Spec 04 steps A + B: single `cooldownMinutes` (background reads + '2.0-single-cooldown' migration).
// Legacy-key fallback is covered unchanged by youtube/reddit/instagram tests.
const { loadBackground, fireUpdated, fireAlarm, setStorage, NOW } = require('./helpers');

const TAB = 21;
const YT_HOME = 'https://www.youtube.com/';
const VIDEO_A = 'https://www.youtube.com/watch?v=aaa111';
const VIDEO_B = 'https://www.youtube.com/watch?v=bbb222';
const MIN = 60 * 1000;

function nav(url) {
    return fireUpdated(TAB, { url }, { url, status: 'loading' });
}

let T;
beforeEach(() => {
    __resetChrome__();
    loadBackground();
    T = globalThis.__wtbTest;
    setStorage({ targetSites: ['youtube.com', 'reddit.com'] });
});

describe("migration '2.0-single-cooldown'", () => {
    const migration = () => T.MIGRATIONS.find(m => m.id === '2.0-single-cooldown');

    test('is registered', () => {
        expect(migration()).toBeDefined();
    });

    // [label, stored data, expected result of run()]
    const TABLE = [
        ['none (fresh install)', {}, { cooldownMinutes: 30 }],
        ['only durationCooldown', { durationCooldown: 45 }, { cooldownMinutes: 45 }],
        ['only countCooldown (shorter than default)', { countCooldown: 5 }, { cooldownMinutes: 30 }],
        ['only countCooldown (longer)', { countCooldown: 90 }, { cooldownMinutes: 90 }],
        ['both: count longer', { durationCooldown: 10, countCooldown: 20 }, { cooldownMinutes: 20 }],
        ['both: duration longer', { durationCooldown: 60, countCooldown: 15 }, { cooldownMinutes: 60 }],
        ['both below default', { durationCooldown: 5, countCooldown: 10 }, { cooldownMinutes: 10 }],
        ['numeric strings', { durationCooldown: '40', countCooldown: '12' }, { cooldownMinutes: 40 }],
        ['invalid: 0 / negative', { durationCooldown: 0, countCooldown: -5 }, { cooldownMinutes: 30 }],
        ['invalid: NaN / fraction', { durationCooldown: NaN, countCooldown: 2.5 }, { cooldownMinutes: 30 }],
        ['invalid: junk types', { durationCooldown: 'abc', countCooldown: null }, { cooldownMinutes: 30 }],
        ['one invalid, one valid', { durationCooldown: 'abc', countCooldown: 50 }, { cooldownMinutes: 50 }],
        ['Infinity is invalid', { durationCooldown: Infinity, countCooldown: 7 }, { cooldownMinutes: 30 }],
        ['already migrated', { cooldownMinutes: 3, durationCooldown: 60, countCooldown: 90 }, undefined],
        ['invalid cooldownMinutes is replaced', { cooldownMinutes: 0, durationCooldown: 45 }, { cooldownMinutes: 45 }],
    ];
    test.each(TABLE)('%s', async (_label, data, expected) => {
        expect(await migration().run(data, 'update')).toEqual(expected);
    });

    test('through the runner: writes cooldownMinutes, keeps legacy keys, runs once', async () => {
        setStorage({ durationCooldown: 15, countCooldown: 25 });
        await T.runMigrations('update');
        expect(__store__.cooldownMinutes).toBe(25);
        expect(__store__.durationCooldown).toBe(15);
        expect(__store__.countCooldown).toBe(25);
        expect(__store__.migrationsDone).toContain('2.0-single-cooldown');

        __store__.cooldownMinutes = 8; // user edits later
        await T.runMigrations('startup');
        expect(__store__.cooldownMinutes).toBe(8);
    });

    test('install on empty storage -> 30', async () => {
        await Promise.all(__listeners__.onInstalled.map(fn => fn({ reason: 'install' })));
        expect(__store__.cooldownMinutes).toBe(30);
        expect(__store__.migrationsDone).toContain('2.0-single-cooldown');
    });

    test('already migrated: existing value untouched', async () => {
        setStorage({ cooldownMinutes: 12, durationCooldown: 60 });
        await T.runMigrations('update');
        expect(__store__.cooldownMinutes).toBe(12);
        expect(__store__.migrationsDone).toContain('2.0-single-cooldown');
    });
});

describe('cooldownMinutesOf', () => {
    test('valid cooldownMinutes wins for both types', () => {
        const d = { cooldownMinutes: 7, durationCooldown: 60, countCooldown: 90 };
        expect(T.cooldownMinutesOf(d, 'duration')).toBe(7);
        expect(T.cooldownMinutesOf(d, 'count')).toBe(7);
        expect(T.cooldownMinutesOf(d)).toBe(7);
    });

    test('unmigrated: per-type legacy key exactly as before, default 30', () => {
        const d = { durationCooldown: 60, countCooldown: 5 };
        expect(T.cooldownMinutesOf(d, 'duration')).toBe(60);
        expect(T.cooldownMinutesOf(d, 'count')).toBe(5);
        expect(T.cooldownMinutesOf(d)).toBe(60);
        expect(T.cooldownMinutesOf({}, 'duration')).toBe(30);
        expect(T.cooldownMinutesOf({}, 'count')).toBe(30);
        expect(T.cooldownMinutesOf(undefined)).toBe(30);
    });

    test('invalid cooldownMinutes falls back to legacy keys', () => {
        expect(T.cooldownMinutesOf({ cooldownMinutes: 0, countCooldown: 9 }, 'count')).toBe(9);
        expect(T.cooldownMinutesOf({ cooldownMinutes: 'x', durationCooldown: 11 }, 'duration')).toBe(11);
    });
});

describe('background reads use cooldownMinutes when set', () => {
    test('count cooldown: reaching the cap uses cooldownMinutes, not countCooldown', async () => {
        setStorage({
            activeSessions: {
                'youtube.com': {
                    type: 'count', startTime: NOW - MIN, targetCount: 1, videosWatched: 0,
                    watchedVideoIds: [], lastActive: NOW - MIN,
                },
            },
            cooldownMinutes: 7,
            countCooldown: 30,
        });
        await nav(VIDEO_A);
        const session = __store__.activeSessions['youtube.com'];
        const cd = __store__.cooldowns['youtube.com'];
        expect(cd.duration).toBe(7 * MIN);
        expect(session.cooldownEndTime - cd.startTime).toBe(7 * MIN);
    });

    test('count cooldown: going over the cap uses cooldownMinutes', async () => {
        setStorage({
            activeSessions: {
                'youtube.com': {
                    type: 'count', startTime: NOW - MIN, targetCount: 1, videosWatched: 1,
                    watchedVideoIds: ['aaa111'], lastActive: NOW - MIN,
                },
            },
            cooldownMinutes: 4,
            countCooldown: 30,
        });
        await nav(VIDEO_B);
        const cd = __store__.cooldowns['youtube.com'];
        expect(cd.duration).toBe(4 * MIN);
        expect(__store__.activeSessions['youtube.com'].cooldownEndTime - cd.startTime).toBe(4 * MIN);
    });

    test('duration cooldown: expiry start (backdated) uses cooldownMinutes', async () => {
        const endTime = NOW - 2 * MIN;
        setStorage({
            activeSessions: { 'youtube.com': { type: 'duration', startTime: NOW - 20 * MIN, endTime } },
            cooldownMinutes: 9,
            durationCooldown: 60,
        });
        await nav(YT_HOME);
        expect(__store__.activeSessions['youtube.com']).toBeUndefined();
        expect(__store__.cooldowns['youtube.com']).toMatchObject({
            startTime: endTime, duration: 9 * MIN, originalType: 'duration',
        });
    });

    test('duration cooldown: session + cooldown both elapsed is judged with cooldownMinutes', async () => {
        // Ended 10 min ago: inside a 60 min legacy cooldown, past a 5 min cooldownMinutes.
        setStorage({
            activeSessions: { 'youtube.com': { type: 'duration', startTime: NOW - 30 * MIN, endTime: NOW - 10 * MIN } },
            cooldownMinutes: 5,
            durationCooldown: 60,
        });
        await nav(YT_HOME);
        expect(__store__.activeSessions['youtube.com']).toBeUndefined();
        expect(__mockFns__['tabs.update'].mock.calls.some(([, o]) => o.url.includes('Session%20Expired'))).toBe(true);
        expect((__store__.cooldowns || {})['youtube.com']).toBeUndefined();
    });

    test('session alarm (endSessionAndStartCooldown) uses cooldownMinutes', async () => {
        const endTime = NOW - 1000;
        setStorage({
            activeSessions: { 'youtube.com': { type: 'duration', startTime: NOW - 10 * MIN, endTime } },
            cooldownMinutes: 6,
            durationCooldown: 60,
            countCooldown: 90,
        });
        await fireAlarm({ name: 'session_youtube.com' });
        expect(__store__.cooldowns['youtube.com'].duration).toBe(6 * MIN);
    });

    test('startSession (duration) stamps cooldownEndTime from cooldownMinutes', async () => {
        setStorage({ cooldownMinutes: 3, durationCooldown: 60 });
        const response = await new Promise((resolve) => {
            __listeners__.onMessage.forEach(fn =>
                fn({ action: 'startSession', url: YT_HOME, type: 'duration', value: 10 }, { tab: { id: TAB } }, resolve));
        });
        expect(response.success).toBe(true);
        const s = __store__.activeSessions['youtube.com'];
        expect(s.cooldownEndTime - s.endTime).toBe(3 * MIN);
    });

    test('unmigrated storage still uses the per-type legacy key (fallback)', async () => {
        setStorage({
            activeSessions: {
                'youtube.com': {
                    type: 'count', startTime: NOW - MIN, targetCount: 1, videosWatched: 0,
                    watchedVideoIds: [], lastActive: NOW - MIN,
                },
            },
            durationCooldown: 60,
            countCooldown: 5,
        });
        await nav(VIDEO_A);
        const cd = __store__.cooldowns['youtube.com'];
        expect(cd.duration).toBe(5 * MIN);
        expect(__store__.activeSessions['youtube.com'].cooldownEndTime - cd.startTime).toBe(5 * MIN);
    });
});
