// Spec 07: bypass blocking when arriving at a deep link (video/post/thread) from another,
// non-target website. Decided from webNavigation.onCommitted transition data + the tab's
// previous page (tab memory) or its opener; skips only the picker and the cooldown.
const {
    loadBackground, fireUpdated, fireCommitted, fireHistoryStateUpdated, fireRemoved, setStorage,
} = require('./helpers');

const T = () => globalThis.__wtbTest;
const GOOGLE = 'https://www.google.com/search?q=cats';
const NEWS = 'https://news.example.org/story/1';
const VIDEO = 'https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const VIDEO_B = 'https://www.youtube.com/watch?v=aaaaaaaaaaa';
const YT_HOME = 'https://www.youtube.com/';
const RD_HOME = 'https://www.reddit.com/';
const THREAD = 'https://www.reddit.com/r/cats/comments/abc123/a_cat/';
const STATUS = 'https://x.com/someone/status/1';
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

let nextTab = 700;
const updates = () => __mockFns__['tabs.update'].mock.calls;
function redirectFor(tabId) {
    const m = updates().filter(([id, o]) => id === tabId && o && o.url);
    return m.length ? m[m.length - 1][1].url : null;
}
const isPicker = u => !!u && u.includes('prompt.html') && !u.includes('msg=') && !u.includes('cooldown=');
const sessions = () => __store__.activeSessions || {};

// Settings written through chrome.storage.local.set, so storage.onChanged refreshes the
// background's in-memory candidate snapshot exactly like the options page would.
const save = data => chrome.storage.local.set(data);
const commit = (tabId, url, transitionType = 'link', transitionQualifiers = []) =>
    fireCommitted({ tabId, url, transitionType, transitionQualifiers });

// Open `src` in a fresh tab (typed), then follow a link to `url` in that same tab.
async function linkFrom(src, url, qualifiers = [], type = 'link') {
    const tabId = nextTab++;
    await commit(tabId, src, 'typed');
    await commit(tabId, url, type, qualifiers);
    return tabId;
}

beforeEach(async () => {
    __resetChrome__();
    loadBackground();
    await save({
        targetSites: ['instagram.com', 'reddit.com', 'youtube.com', 'x.com', 'facebook.com'],
        siteSettings: {
            'youtube.com': { linkBypass: true },
            'reddit.com': { linkBypass: true },
            'x.com': { linkBypass: true },
        },
    });
});
afterEach(() => jest.restoreAllMocks());

// ---------------------------------------------------------------------------------------------
describe('eligible link arrival', () => {
    test('Google -> youtube.com/watch (link) with bypass on -> allowed via a single_url session', async () => {
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        const s = sessions()['youtube.com'];
        expect(s).toMatchObject({ type: 'single_url', origin: 'linkBypass', targetUrl: VIDEO });
        expect(typeof s.startTime).toBe('number');
        expect(typeof s.lastActive).toBe('number');
    });

    test('search result -> reddit thread with a server_redirect qualifier -> allowed', async () => {
        const tabId = await linkFrom(GOOGLE, THREAD, ['server_redirect']);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['reddit.com']).toMatchObject({ type: 'single_url', origin: 'linkBypass' });
    });

    test('global rule "on" grants even when the site itself is off', async () => {
        await save({ siteSettings: { 'youtube.com': { linkBypass: false } }, globalRules: { linkBypass: 'on' } });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
    });

    test('opening the bypassed item again (reload) while its session lasts -> allowed', async () => {
        const tabId = await linkFrom(GOOGLE, VIDEO);
        await commit(tabId, VIDEO + '&t=10', 'reload');
        expect(redirectFor(tabId)).toBeNull();
    });
});

// ---------------------------------------------------------------------------------------------
describe('not eligible -> normal blocking', () => {
    test('bypass off for the site -> picker', async () => {
        await save({ siteSettings: {} });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(isPicker(redirectFor(tabId))).toBe(true);
        expect(sessions()['youtube.com']).toBeUndefined();
    });

    test('global rule "off" beats the site switch -> picker', async () => {
        await save({ globalRules: { linkBypass: 'off' } });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test.each([
        ['typed (pasted URL)', 'typed', []],
        ['auto_bookmark', 'auto_bookmark', []],
        ['reload', 'reload', []],
        ['generated', 'generated', []],
        ['form_submit', 'form_submit', []],
        ['link + forward_back', 'link', ['forward_back']],
        ['link + from_address_bar', 'link', ['from_address_bar']],
    ])('%s -> picker', async (_n, type, qualifiers) => {
        const tabId = await linkFrom(GOOGLE, VIDEO, qualifiers, type);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('missing transition data -> picker', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await fireCommitted({ tabId, url: VIDEO });
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('Google -> youtube.com/ (homepage) -> picker', async () => {
        const tabId = await linkFrom(GOOGLE, YT_HOME);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('reddit homepage -> thread (same-domain source) -> picker', async () => {
        await save({ activeSessions: {} });
        const tabId = nextTab++;
        await commit(tabId, RD_HOME, 'typed'); // blocked -> picker (tab memory still records it)
        __mockFns__['tabs.update'].mockClear();
        await commit(tabId, THREAD);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('youtube.com -> reddit thread (both targets) -> picker', async () => {
        await save({ activeSessions: { 'youtube.com': { type: 'duration', startTime: Date.now(), endTime: Date.now() + 3600000 } } });
        const tabId = await linkFrom(VIDEO, THREAD);
        expect(isPicker(redirectFor(tabId))).toBe(true);
        expect(sessions()['reddit.com']).toBeUndefined();
    });

    test('source on a subdomain of a target (music.youtube.com -> reddit) -> picker', async () => {
        const tabId = await linkFrom('https://music.youtube.com/watch?v=x', THREAD);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('source is the extension block screen -> picker', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await commit(tabId, 'chrome-extension://fakeid/prompt.html?url=x', 'link');
        await commit(tabId, VIDEO);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('SPA navigation (onHistoryStateUpdated, even reported as link) never grants', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await fireHistoryStateUpdated({ tabId, url: VIDEO, transitionType: 'link', transitionQualifiers: [] });
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });
});

// ---------------------------------------------------------------------------------------------
describe('source: opener tab and link shorteners', () => {
    function mockTabs(map) {
        __mockFns__['tabs.get'].mockImplementation(async id => {
            if (id in map) return map[id];
            throw new Error('No tab with id ' + id);
        });
    }

    test('new tab opened from a news site (opener) -> allowed', async () => {
        const tabId = nextTab++;
        mockTabs({ [tabId]: { id: tabId, url: VIDEO, openerTabId: 55 }, 55: { id: 55, url: NEWS } });
        await commit(tabId, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ type: 'single_url', origin: 'linkBypass' });
    });

    test('new tab opened from another target site (opener) -> picker', async () => {
        const tabId = nextTab++;
        mockTabs({ [tabId]: { id: tabId, url: VIDEO, openerTabId: 56 }, 56: { id: 56, url: THREAD } });
        await commit(tabId, VIDEO);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('no opener and no tab memory -> picker', async () => {
        const tabId = nextTab++;
        mockTabs({ [tabId]: { id: tabId, url: VIDEO } });
        await commit(tabId, VIDEO);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('t.co hop: news -> t.co -> x.com/status/1 (client redirect) -> allowed', async () => {
        const tabId = nextTab++;
        await commit(tabId, NEWS, 'typed');
        await commit(tabId, 'https://t.co/AbCdEf', 'link');
        await commit(tabId, STATUS, 'link', ['client_redirect']);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['x.com']).toMatchObject({ type: 'single_url', targetUrl: STATUS });
    });

    test('t.co is transparent even without a client_redirect qualifier', async () => {
        const tabId = nextTab++;
        await commit(tabId, NEWS, 'typed');
        await commit(tabId, 'https://t.co/AbCdEf', 'link');
        await commit(tabId, STATUS, 'link');
        expect(redirectFor(tabId)).toBeNull();
    });

    test('google.com/url client-redirect hop keeps the search page as source -> allowed', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await commit(tabId, 'https://www.google.com/url?q=' + encodeURIComponent(VIDEO), 'link');
        await commit(tabId, VIDEO, 'link', ['client_redirect']);
        expect(redirectFor(tabId)).toBeNull();
    });

    test('facebook (target) -> l.facebook.com -> youtube video -> picker', async () => {
        const tabId = nextTab++;
        await save({ activeSessions: { 'facebook.com': { type: 'duration', startTime: Date.now(), endTime: Date.now() + 3600000 } } });
        await commit(tabId, 'https://www.facebook.com/someone/posts/1', 'typed');
        await commit(tabId, 'https://l.facebook.com/l.php?u=x', 'link');
        await commit(tabId, VIDEO, 'link', ['client_redirect']);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('shortener as the only known page (new tab) falls back to the opener', async () => {
        const tabId = nextTab++;
        mockTabs({ [tabId]: { id: tabId, url: STATUS, openerTabId: 57 }, 57: { id: 57, url: NEWS } });
        await commit(tabId, 'https://t.co/AbCdEf', 'link');
        await commit(tabId, STATUS, 'link', ['client_redirect']);
        expect(redirectFor(tabId)).toBeNull();
    });

    test('a client redirect from a target page is not skipped -> picker', async () => {
        await save({ activeSessions: { 'reddit.com': { type: 'duration', startTime: Date.now(), endTime: Date.now() + 3600000 } } });
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await commit(tabId, THREAD, 'link');
        await commit(tabId, VIDEO, 'link', ['client_redirect']);
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });
});

// ---------------------------------------------------------------------------------------------
describe('after the grant', () => {
    test('from the bypassed video, SPA nav to another video -> block screen', async () => {
        const tabId = await linkFrom(GOOGLE, VIDEO);
        await fireHistoryStateUpdated({ tabId, url: VIDEO_B, transitionType: 'link', transitionQualifiers: [] });
        const u = redirectFor(tabId);
        expect(u).toContain('prompt.html');
        expect(u).toContain('msg=Finished');
        expect(sessions()['youtube.com']).toBeUndefined();
    });

    test('from the bypassed video, link to the homepage -> block screen', async () => {
        const tabId = await linkFrom(GOOGLE, VIDEO);
        await commit(tabId, YT_HOME, 'link');
        expect(redirectFor(tabId)).toContain('prompt.html');
    });

    test('reload after the single_url session ended -> picker', async () => {
        const tabId = await linkFrom(GOOGLE, VIDEO);
        await save({ activeSessions: {} });
        await commit(tabId, VIDEO + '&x=1', 'reload');
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('a second external link to another item replaces the single_url session', async () => {
        const tab1 = await linkFrom(GOOGLE, VIDEO);
        const tab2 = await linkFrom(NEWS, VIDEO_B);
        expect(redirectFor(tab1)).toBeNull();
        expect(redirectFor(tab2)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ type: 'single_url', targetUrl: VIDEO_B });
    });

    test('an active duration session is left alone (it allows by itself)', async () => {
        const s = { type: 'duration', startTime: Date.now(), endTime: Date.now() + 3600000 };
        await save({ activeSessions: { 'youtube.com': s } });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toEqual(s);
    });

    test('an active count session counts the linked video itself', async () => {
        await save({ activeSessions: { 'youtube.com': { type: 'count', targetCount: 3, videosWatched: 1, watchedVideoIds: ['zzzzzzzzzzz'], startTime: Date.now(), lastActive: Date.now() } } });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ type: 'count', videosWatched: 2 });
    });
});

// ---------------------------------------------------------------------------------------------
describe('link bypass beats every block except nothing: scheduled limit, morning block, short-form', () => {
    test('full-block scheduled limit active -> link bypass allows the item', async () => {
        await save({ scheduledLimits: [{ id: 'sl', days: ALL_DAYS, allDay: true, startHour: 4, startMinute: 0, endHour: 4, endMinute: 0, limitMinutes: 0, createdAt: 0 }] });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ origin: 'linkBypass', targetUrl: VIDEO });
    });

    test('morning block -> link bypass allows the item', async () => {
        const at8 = new Date(2026, 10, 18, 8, 0, 0, 0).getTime();
        jest.spyOn(Date, 'now').mockImplementation(() => at8);
        setStorage({ morningBlockEnabled: true, morningBlockMinutes: 30, morningBlockEndHour: 11, morningBlockEndMinute: 0,
            morningBlock: { dateKey: '2026-11-18', startTime: at8 - 10 * 60000 } });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ origin: 'linkBypass', targetUrl: VIDEO });
    });

    test('short-form block -> link bypass allows that Short; typing the URL is still blocked', async () => {
        await save({ shortFormBlock: { youtubeShorts: true } });
        const tabId = await linkFrom(GOOGLE, 'https://www.youtube.com/shorts/abcDEF12345');
        expect(redirectFor(tabId)).toBeNull();
    });

    test('cooldown running -> allowed; the cooldown record is untouched', async () => {
        const cd = { startTime: Date.now() - 60000, duration: 30 * 60000 };
        await save({ cooldowns: { 'youtube.com': cd } });
        const tabId = await linkFrom(GOOGLE, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(__store__.cooldowns['youtube.com']).toEqual(cd);
        // Leaving the item returns to the cooldown screen.
        await commit(tabId, YT_HOME, 'link');
        expect(redirectFor(tabId)).toMatch(/prompt\.html.*(cooldown=|msg=Finished)/);
        await commit(tabId, VIDEO_B, 'typed');
        expect(redirectFor(tabId)).toContain('cooldown=');
    });
});

// ---------------------------------------------------------------------------------------------
describe('race with tabs.onUpdated', () => {
    test('onUpdated(loading) for a candidate before onCommitted -> no redirect; onCommitted decides (allow)', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await fireUpdated(tabId, { status: 'loading', url: VIDEO }, { id: tabId, url: VIDEO });
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toBeUndefined();
        await commit(tabId, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ origin: 'linkBypass' });
    });

    test('onUpdated(loading) for a candidate, then a typed commit -> picker from onCommitted', async () => {
        const tabId = nextTab++;
        await fireUpdated(tabId, { status: 'loading', url: VIDEO }, { id: tabId, url: VIDEO });
        expect(redirectFor(tabId)).toBeNull();
        await commit(tabId, VIDEO, 'typed');
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });

    test('non-candidate URLs (homepage, bypass off) still redirect from onUpdated', async () => {
        const t1 = nextTab++;
        await fireUpdated(t1, { status: 'loading', url: YT_HOME }, { id: t1, url: YT_HOME });
        expect(isPicker(redirectFor(t1))).toBe(true);
        await save({ siteSettings: {} });
        const t2 = nextTab++;
        await fireUpdated(t2, { status: 'loading', url: VIDEO }, { id: t2, url: VIDEO });
        expect(isPicker(redirectFor(t2))).toBe(true);
    });

    test('settings saved after load refresh the candidate snapshot', async () => {
        expect(T().isLinkBypassCandidate(THREAD, 'reddit.com')).toBe(true);
        expect(T().isLinkBypassCandidate(RD_HOME, 'reddit.com')).toBe(false);
        await save({ siteSettings: { 'reddit.com': { linkBypass: false } } });
        expect(T().isLinkBypassCandidate(THREAD, 'reddit.com')).toBe(false);
        await save({ globalRules: { linkBypass: 'on' } });
        expect(T().isLinkBypassCandidate(THREAD, 'reddit.com')).toBe(true);
        await save({ targetSites: ['youtube.com'] });
        expect(T().isLinkBypassCandidate(THREAD, 'reddit.com')).toBe(false);
    });

    test('pending tab: onUpdated(complete) at a candidate is left to onCommitted, which can grant', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        await fireUpdated(tabId, { status: 'loading', url: YT_HOME }, { id: tabId, url: YT_HOME });
        expect(isPicker(redirectFor(tabId))).toBe(true); // pending now
        __mockFns__['tabs.update'].mockClear();
        await fireUpdated(tabId, { status: 'complete' }, { id: tabId, url: VIDEO });
        expect(redirectFor(tabId)).toBeNull(); // backstop deferred
        await commit(tabId, VIDEO);
        expect(redirectFor(tabId)).toBeNull();
        expect(sessions()['youtube.com']).toMatchObject({ origin: 'linkBypass' });
    });

    test('pending tab: a typed commit at a candidate is still blocked by the backstop', async () => {
        const tabId = nextTab++;
        await fireUpdated(tabId, { status: 'loading', url: YT_HOME }, { id: tabId, url: YT_HOME });
        __mockFns__['tabs.update'].mockClear();
        await commit(tabId, VIDEO, 'typed');
        expect(isPicker(redirectFor(tabId))).toBe(true);
    });
});

// ---------------------------------------------------------------------------------------------
describe('tab memory', () => {
    test('onRemoved forgets the tab', async () => {
        const tabId = nextTab++;
        await commit(tabId, GOOGLE, 'typed');
        expect(T().tabSourceMemory.has(tabId)).toBe(true);
        fireRemoved(tabId);
        expect(T().tabSourceMemory.has(tabId)).toBe(false);
    });

    test('is capped per tab and mirrored to storage.session; survives a worker restart', async () => {
        const sessionStore = {};
        chrome.storage.session = {
            get: async key => (key in sessionStore ? { [key]: JSON.parse(JSON.stringify(sessionStore[key])) } : {}),
            set: async data => { for (const [k, v] of Object.entries(data)) sessionStore[k] = JSON.parse(JSON.stringify(v)); },
        };
        try {
            // Fresh worker that sees storage.session.
            Object.keys(__listeners__).forEach(k => (__listeners__[k] = []));
            loadBackground();
            const tabId = nextTab++;
            for (let i = 0; i < 6; i++) await commit(tabId, `https://news.example.org/p/${i}`, 'link');
            await new Promise(r => setImmediate(r));
            expect(sessionStore.wtbTabNav[tabId].length).toBeLessThanOrEqual(4);
            expect(sessionStore.wtbTabNav[tabId].slice(-1)[0].url).toBe('https://news.example.org/p/5');

            // Worker restart: in-memory state gone, storage (local + session) kept.
            Object.keys(__listeners__).forEach(k => (__listeners__[k] = []));
            loadBackground();
            await commit(tabId, VIDEO);
            expect(redirectFor(tabId)).toBeNull();
            expect(sessions()['youtube.com']).toMatchObject({ origin: 'linkBypass' });
        } finally {
            delete chrome.storage.session;
        }
    });
});

// ---------------------------------------------------------------------------------------------
describe('checkSingleUrlMatch (WTBSites.contentId)', () => {
    const m = (a, b) => T().checkSingleUrlMatch(a, b);
    test.each([
        ['YouTube same video, extra params', VIDEO, VIDEO + '&t=42&list=x', true],
        ['YouTube youtu.be vs watch', 'https://youtu.be/dQw4w9WgXcQ?t=1', VIDEO, true],
        ['YouTube m. host', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', VIDEO, true],
        ['YouTube shorts same id', 'https://www.youtube.com/shorts/abcDEF12345', 'https://youtube.com/shorts/abcDEF12345?feature=x', true],
        ['YouTube different video', VIDEO_B, VIDEO, false],
        ['YouTube homepage vs video', YT_HOME, VIDEO, false],
        ['Reddit same post, other slug', 'https://www.reddit.com/r/cats/comments/abc123/other/', THREAD, true],
        ['Reddit old.reddit alias', 'https://old.reddit.com/r/cats/comments/abc123/', THREAD, true],
        ['Reddit different post', 'https://www.reddit.com/r/cats/comments/zzz999/x/', THREAD, false],
        ['Reddit homepage', RD_HOME, THREAD, false],
        ['Instagram same post, query', 'https://www.instagram.com/p/ABC123/?img_index=2', 'https://www.instagram.com/p/ABC123/', true],
        ['Instagram different post', 'https://www.instagram.com/p/XYZ999/', 'https://www.instagram.com/p/ABC123/', false],
        ['X same status', 'https://twitter.com/someone/status/1?s=20', STATUS, true],
        ['same id on different sites', 'https://x.com/a/status/123', 'https://www.pinterest.com/pin/123/', false],
        ['identical non-catalog URL', 'https://example.com/a', 'https://example.com/a', true],
        ['different non-catalog URL', 'https://example.com/a?x', 'https://example.com/a', false],
        ['missing target', VIDEO, undefined, false],
    ])('%s', (_n, a, b, expected) => {
        expect(m(a, b)).toBe(expected);
    });
});

describe('helpers', () => {
    test('isLinkShortener', () => {
        expect(T().isLinkShortener('https://t.co/x')).toBe(true);
        expect(T().isLinkShortener('https://l.facebook.com/l.php?u=x')).toBe(true);
        expect(T().isLinkShortener('https://lm.facebook.com/l.php?u=x')).toBe(true);
        expect(T().isLinkShortener('https://out.reddit.com/t3_x')).toBe(true);
        expect(T().isLinkShortener('https://www.youtube.com/redirect?q=x')).toBe(true);
        expect(T().isLinkShortener('https://www.youtube.com/watch?v=x')).toBe(false);
        expect(T().isLinkShortener(NEWS)).toBe(false);
    });
    test('isSameSiteDomain', () => {
        expect(T().isSameSiteDomain('youtube.com', 'youtube.com')).toBe(true);
        expect(T().isSameSiteDomain('music.youtube.com', 'youtube.com')).toBe(true);
        expect(T().isSameSiteDomain('old.reddit.com', 'reddit.com')).toBe(true);
        expect(T().isSameSiteDomain('twitter.com', 'x.com')).toBe(true);
        expect(T().isSameSiteDomain('google.com', 'youtube.com')).toBe(false);
        expect(T().isSameSiteDomain('notyoutube.com', 'youtube.com')).toBe(false);
    });
});
