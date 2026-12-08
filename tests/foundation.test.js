// Spec 00 (foundation): site catalog, migration runner, access-pipeline stage order, resolver stub.
const { loadBackground, fireUpdated, setStorage } = require('./helpers');
const S = require('../sites.js');

describe('WTBSites catalog', () => {
    test('is available globally (tests/setup.js) and to background.js', () => {
        expect(global.WTBSites).toBeDefined();
        expect(global.WTBSites.classify).toBe(S.classify);
    });

    // [url, expected classification]
    const TABLE = {
        'youtube.com': {
            home: ['https://www.youtube.com/', 'https://m.youtube.com/', 'https://www.youtube.com/feed/subscriptions',
                   'https://www.youtube.com/results?search_query=cats', 'https://www.youtube.com/@somechannel'],
            content: ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ',
                      'https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/shorts/abcDEF12345',
                      'https://www.youtube.com/live/abcDEF12345'],
        },
        'reddit.com': {
            home: ['https://www.reddit.com/', 'https://www.reddit.com/r/programming/', 'https://www.reddit.com/r/all',
                   'https://www.reddit.com/popular/', 'https://old.reddit.com/', 'https://old.reddit.com/r/aww/'],
            content: ['https://www.reddit.com/r/programming/comments/abc123/some_title/', 'https://www.reddit.com/comments/abc123',
                      'https://www.reddit.com/r/aww/s/XyZ987', 'https://old.reddit.com/r/aww/comments/def456/x/'],
        },
        'instagram.com': {
            home: ['https://www.instagram.com/', 'https://www.instagram.com/explore/', 'https://www.instagram.com/reels/'],
            content: ['https://www.instagram.com/p/CxYz123/', 'https://www.instagram.com/reel/CxYz123/',
                      'https://www.instagram.com/tv/CxYz123/?igsh=abc'],
        },
        'x.com': {
            home: ['https://x.com/', 'https://x.com/home', 'https://twitter.com/explore', 'https://mobile.twitter.com/home'],
            content: ['https://x.com/jack/status/20', 'https://twitter.com/jack/status/20', 'https://x.com/someone/status/1234567890/photo/1'],
        },
        'tiktok.com': {
            home: ['https://www.tiktok.com/', 'https://www.tiktok.com/foryou', 'https://www.tiktok.com/following'],
            content: ['https://www.tiktok.com/@user/video/7234567890123456789', 'https://m.tiktok.com/@a.b/video/1',
                      'https://www.tiktok.com/@user/video/42?is_from_webapp=1'],
        },
        'facebook.com': {
            home: ['https://www.facebook.com/', 'https://www.facebook.com/?sk=h_chr', 'https://www.facebook.com/watch/',
                   'https://m.facebook.com/home.php'],
            content: ['https://www.facebook.com/somepage/posts/pfbid0abc', 'https://www.facebook.com/permalink.php?story_fbid=1&id=2',
                      'https://m.facebook.com/story.php?story_fbid=1', 'https://www.facebook.com/groups/123/posts/456/',
                      'https://www.facebook.com/watch/?v=123456', 'https://www.facebook.com/share/p/abc/'],
        },
        'twitch.tv': {
            home: ['https://www.twitch.tv/', 'https://www.twitch.tv/directory', 'https://www.twitch.tv/directory/category/chess'],
            content: ['https://www.twitch.tv/videos/123456', 'https://www.twitch.tv/streamer/clip/FunnyClip-abc',
                      'https://m.twitch.tv/videos/99'],
        },
        'pinterest.com': {
            home: ['https://www.pinterest.com/', 'https://www.pinterest.com/ideas/', 'https://www.pinterest.com/ideas/food/918530398158/'],
            content: ['https://www.pinterest.com/pin/123456789/', 'https://pinterest.com/pin/1', 'https://www.pinterest.com/pin/42/?nic=1'],
        },
        'linkedin.com': {
            home: ['https://www.linkedin.com/', 'https://www.linkedin.com/feed/', 'https://www.linkedin.com/feed?trk=x'],
            content: ['https://www.linkedin.com/posts/someone_activity-123', 'https://www.linkedin.com/feed/update/urn:li:activity:1/',
                      'https://www.linkedin.com/pulse/some-article', 'https://www.linkedin.com/jobs/view/123/'],
        },
        'news.ycombinator.com': {
            home: ['https://news.ycombinator.com/', 'https://news.ycombinator.com/news?p=2', 'https://news.ycombinator.com/newest',
                   'https://news.ycombinator.com/front?day=2026-12-01'],
            content: ['https://news.ycombinator.com/item?id=1', 'https://news.ycombinator.com/item?id=424242',
                      'https://news.ycombinator.com/item?id=9&p=2'],
        },
    };

    test('every catalog site has a table entry', () => {
        expect(Object.keys(TABLE).sort()).toEqual(Object.keys(S.SITES).sort());
    });

    for (const [site, { home, content }] of Object.entries(TABLE)) {
        test(`${site}: >=3 home and >=3 content URLs classify correctly`, () => {
            expect(home.length).toBeGreaterThanOrEqual(3);
            expect(content.length).toBeGreaterThanOrEqual(3);
            for (const url of home) expect([url, S.classify(url)]).toEqual([url, 'home']);
            for (const url of content) expect([url, S.classify(url)]).toEqual([url, 'content']);
        });
    }

    test('non-home, non-content pages of catalog sites are "other"', () => {
        expect(S.classify('https://www.reddit.com/user/someone')).toBe('other');
        expect(S.classify('https://x.com/jack')).toBe('other');
        expect(S.classify('https://www.instagram.com/someuser/')).toBe('other');
        expect(S.classify('https://www.linkedin.com/in/someone')).toBe('other');
    });

    test('URLs outside the catalog classify as null', () => {
        expect(S.classify('https://example.com/')).toBeNull();
        expect(S.classify('https://music.youtube.com/watch?v=x')).toBeNull();
        expect(S.classify('chrome://newtab/')).toBeNull();
        expect(S.classify('not a url')).toBeNull();
    });

    test('old.reddit.com: getDomain keeps it as-is, so the catalog aliases it to reddit.com', () => {
        // getDomain only strips www./m./mobile., so old.reddit.com is its own domain string.
        expect(new URL('https://old.reddit.com/').hostname.replace(/^(www\.|m\.|mobile\.)/, '')).toBe('old.reddit.com');
        expect(S.lookup('old.reddit.com')).toBe(S.SITES['reddit.com']);
        expect(S.keyFor('old.reddit.com')).toBe('reddit.com');
    });

    test('lookup handles exact keys, aliases and prefixed hosts', () => {
        expect(S.lookup('youtube.com').name).toBe('YouTube');
        expect(S.lookup('youtu.be').name).toBe('YouTube');
        expect(S.lookup('twitter.com').name).toBe('X');
        expect(S.lookup('www.x.com').name).toBe('X');
        expect(S.lookup('example.com')).toBeNull();
        expect(S.lookup('')).toBeNull();
        expect(S.lookup(null)).toBeNull();
    });

    test('contentId extracts stable ids and is null off content pages', () => {
        expect(S.contentId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5')).toBe('dQw4w9WgXcQ');
        expect(S.contentId('https://youtu.be/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
        expect(S.contentId('https://www.youtube.com/shorts/abcDEF12345')).toBe('abcDEF12345');
        expect(S.contentId('https://www.reddit.com/r/x/comments/abc123/t/')).toBe('abc123');
        expect(S.contentId('https://www.instagram.com/reel/CxYz123/')).toBe('CxYz123');
        expect(S.contentId('https://x.com/jack/status/20')).toBe('20');
        expect(S.contentId('https://www.tiktok.com/@u/video/77')).toBe('77');
        expect(S.contentId('https://news.ycombinator.com/item?id=42')).toBe('42');
        expect(S.contentId('https://www.youtube.com/')).toBeNull();
        expect(S.contentId('https://www.facebook.com/x/posts/1')).toBeNull(); // no extractor
        expect(S.contentId('https://example.com/watch?v=1')).toBeNull();
    });

    test('isCountable / supportsLinkBypass', () => {
        expect(S.isCountable('youtube.com')).toBe(true);
        expect(S.isCountable('instagram.com')).toBe(false);
        expect(S.isCountable('reddit.com')).toBe(false);
        expect(S.isCountable('example.com')).toBe(false);
        for (const key of Object.keys(S.SITES)) expect(S.supportsLinkBypass(key)).toBe(true);
        expect(S.supportsLinkBypass('old.reddit.com')).toBe(true);
        expect(S.supportsLinkBypass('example.com')).toBe(false);
    });
});

describe('background foundation', () => {
    let T;
    beforeEach(() => {
        __resetChrome__();
        loadBackground();
        T = globalThis.__wtbTest;
    });

    describe('runMigrations', () => {
        // These test the runner itself, so drop the real registered migrations (04, 03, 05 ...).
        beforeEach(() => { T.MIGRATIONS.length = 0; });

        test('runs each migration once, in order, writing result + migrationsDone together', async () => {
            const calls = [];
            T.MIGRATIONS.push(
                { id: 't-a', run: async (data, reason) => { calls.push(['t-a', reason]); return { a: 1 }; } },
                { id: 't-b', run: async (data) => { calls.push(['t-b', data.a]); return { b: 2 }; } },
            );
            await T.runMigrations('update');
            expect(calls).toEqual([['t-a', 'update'], ['t-b', 1]]);
            expect(__store__).toMatchObject({ a: 1, b: 2, migrationsDone: ['t-a', 't-b'] });

            await T.runMigrations('startup');
            expect(calls).toHaveLength(2); // second call is a no-op
            expect(__store__.migrationsDone).toEqual(['t-a', 't-b']);
        });

        test('unknown ids in migrationsDone are ignored and kept', async () => {
            setStorage({ migrationsDone: ['9.9-future'] });
            const run = jest.fn(async () => ({ x: true }));
            T.MIGRATIONS.push({ id: 't-c', run });
            await T.runMigrations('update');
            expect(run).toHaveBeenCalledTimes(1);
            expect(__store__.migrationsDone).toEqual(['9.9-future', 't-c']);
            expect(__store__.x).toBe(true);
        });

        test('already-done ids are skipped; a throwing migration is not recorded and others still run', async () => {
            setStorage({ migrationsDone: ['t-done'] });
            const done = jest.fn();
            const after = jest.fn(async () => undefined);
            jest.spyOn(console, 'error').mockImplementation(() => {});
            T.MIGRATIONS.push(
                { id: 't-done', run: done },
                { id: 't-throws', run: async () => { throw new Error('boom'); } },
                { id: 't-after', run: after },
            );
            await T.runMigrations('update');
            expect(done).not.toHaveBeenCalled();
            expect(after).toHaveBeenCalledTimes(1);
            expect(__store__.migrationsDone).toEqual(['t-done', 't-after']);
            console.error.mockRestore();
        });

        test('runs on install with empty storage, and from onInstalled / onStartup', async () => {
            const run = jest.fn(async (data, reason) => ({ seenReason: reason }));
            T.MIGRATIONS.push({ id: 't-install', run });
            await Promise.all(__listeners__.onInstalled.map(fn => fn({ reason: 'install' })));
            expect(run).toHaveBeenCalledTimes(1);
            expect(__store__).toMatchObject({ seenReason: 'install', migrationsDone: ['t-install'] });
            await Promise.all(__listeners__.onStartup.map(fn => fn()));
            expect(run).toHaveBeenCalledTimes(1);
        });

        test('with no migrations registered nothing is written', async () => {
            expect(T.MIGRATIONS).toHaveLength(0);
            await T.runMigrations('update');
            expect(__store__).toEqual({});
        });
    });

    describe('access pipeline', () => {
        test('stage order matches the plan', () => {
            expect(T.ACCESS_STAGES.map(f => f.name)).toEqual([
                'stageRecordActivity', 'stageEmergencyGrant', 'stageScheduledLimits', 'stageMorningBlock',
                'stageSiteMode', 'stageLinkBypass', 'stageActiveSession', 'stageCooldown', 'stagePicker',
            ]);
        });

        test('first deciding stage wins; later stages do not run', async () => {
            setStorage({ targetSites: ['youtube.com'] });
            const later = jest.fn();
            const original = T.ACCESS_STAGES.slice();
            T.ACCESS_STAGES.splice(1, 0, async () => ({ allow: true }), later);
            try {
                const blocked = await T.checkAccessSerialized(1, 'https://www.youtube.com/', 'youtube.com');
                expect(blocked).toBe(false);
                expect(later).not.toHaveBeenCalled();
                expect(__mockFns__['tabs.update']).not.toHaveBeenCalled();
            } finally {
                T.ACCESS_STAGES.splice(0, T.ACCESS_STAGES.length, ...original);
            }
        });

        test('with no session the picker decides (block) and the 4th nav arg is optional', async () => {
            setStorage({ targetSites: ['youtube.com'] });
            expect(await T.checkAccessSerialized(1, 'https://www.youtube.com/', 'youtube.com')).toBe(true);
            expect(await T.checkAccessSerialized(2, 'https://www.youtube.com/', 'youtube.com', { transitionType: 'link' })).toBe(true);
            const url = __mockFns__['tabs.update'].mock.calls[0][1].url;
            expect(url).toBe(`chrome-extension://fakeid/prompt.html?url=${encodeURIComponent('https://www.youtube.com/')}`);
        });

        test('a real navigation still reaches the picker', async () => {
            setStorage({ targetSites: ['youtube.com'] });
            await fireUpdated(5, { url: 'https://www.youtube.com/' }, { url: 'https://www.youtube.com/' });
            expect(__mockFns__['tabs.update']).toHaveBeenCalledWith(5, expect.objectContaining({
                url: expect.stringContaining('prompt.html?url='),
            }));
        });

        test('loadAccessContext attaches resolved site settings and catalog entry', async () => {
            setStorage({ siteSettings: { 'youtube.com': { alwaysBlocked: false } }, globalRules: { alwaysBlocked: 'off' } });
            const ctx = await T.loadAccessContext(1, 'https://www.youtube.com/', 'youtube.com');
            expect(ctx.site).toEqual({ alwaysBlocked: true, linkBypass: false }); // stub until spec 06
            expect(ctx.catalogEntry.name).toBe('YouTube');
            expect(ctx.nav).toEqual({});
            expect(ctx.data.siteSettings).toBeDefined();
        });
    });

    test('resolveSiteSettings stub returns a fresh copy of the defaults', () => {
        const a = T.resolveSiteSettings('youtube.com', {});
        a.alwaysBlocked = false;
        expect(T.resolveSiteSettings('youtube.com', {})).toEqual({ alwaysBlocked: true, linkBypass: false });
    });
});
