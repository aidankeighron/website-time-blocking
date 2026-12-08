// Spec 02: Half Full "longest matching pattern wins". Each incomplete task belongs to exactly
// one pattern (the longest matching one, across the user's whole pattern list plus the copies
// stored on limits), and a limit's Half Full condition is active only if some incomplete task's
// best pattern is that limit's pattern.
const { loadBackground, fireUpdated, fireMessage, setStorage, NOW } = require('./helpers');

const TAB = 91;
const YT_HOME = 'https://www.youtube.com/';
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

const P_BANG = { id: 'p_bang', pattern: '!', type: 'start', color: 'red' };
const P_BANG2 = { id: 'p_bang2', pattern: '!!', type: 'start', color: 'blue' };

const LIMIT_BANG = {
    id: 'sl_bang', days: ALL_DAYS, startHour: 0, startMinute: 0, endHour: 23, endMinute: 59,
    limitMinutes: 0, halfFullPattern: P_BANG,
};
const LIMIT_BANG2 = {
    id: 'sl_bang2', days: ALL_DAYS, startHour: 0, startMinute: 0, endHour: 23, endMinute: 59,
    limitMinutes: 10, halfFullPattern: P_BANG2,
};

function hf() { return globalThis.__wtbHalfFull; }

function dateKeyFor(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function weekDoc(tasks) {
    const day = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][new Date().getDay()];
    const taskFields = {};
    tasks.forEach((t, i) => {
        taskFields[`t${i}`] = { mapValue: { fields: { name: { stringValue: t.name }, checked: { booleanValue: !!t.checked } } } };
    });
    return { fields: { tasks: { mapValue: { fields: { [day]: { mapValue: { fields: taskFields } } } } } } };
}

function patternDocs(patterns) {
    return {
        documents: patterns.map(p => ({
            name: `projects/x/databases/(default)/documents/users/u1/pattern/${p.id}`,
            fields: { pattern: { stringValue: p.pattern }, type: { stringValue: p.type }, color: { stringValue: p.color || 'default' } },
        })),
    };
}

function jsonResp(body, status = 200) {
    return { ok: status >= 200 && status < 300, status, json: async () => body };
}

// Routes Firestore calls: /weeks/ -> tasks doc, /pattern -> pattern list.
function mockFirestore({ tasks, patterns = [], weekStatus = 200, patternStatus = 200, throwAll = false }) {
    global.fetch = jest.fn(async (url) => {
        if (throwAll) throw new Error('offline');
        if (url.includes('/weeks/')) return jsonResp(weekStatus === 200 ? weekDoc(tasks) : {}, weekStatus);
        if (url.endsWith('/pattern')) return jsonResp(patternStatus === 200 ? patternDocs(patterns) : {}, patternStatus);
        throw new Error(`unexpected fetch ${url}`);
    });
}

function signIn() {
    setStorage({ halfFullAuth: { uid: 'u1', idToken: 'tok', refreshToken: 'r', expiresAt: Date.now() + 3600 * 1000 } });
}

async function navRedirectUrl() {
    await fireUpdated(TAB, { url: YT_HOME }, { url: YT_HOME, status: 'loading' });
    const calls = __mockFns__['tabs.update'].mock.calls;
    return calls.length ? calls[calls.length - 1][1].url : '';
}

beforeEach(() => {
    __resetChrome__();
    loadBackground();
    setStorage({ targetSites: ['youtube.com'] });
});

afterEach(() => { delete global.fetch; });

// ── Pure matching ───────────────────────────────────────────────────────────

describe('hfBestPatternForTask', () => {
    const work = { id: 'a', pattern: 'work', type: 'contains' };
    const workout = { id: 'b', pattern: 'workout', type: 'contains' };
    test.each([
        ['workout legs', 'workout'],
        ['homework', 'work'],
        ['work on workout plan', 'workout'],
        ['WORKOUT legs', 'workout'],
        ['read a book', null],
    ])('work/workout: %s -> %s', (name, expected) => {
        const best = hf().hfBestPatternForTask(name, [work, workout]);
        expect(best ? best.pattern : null).toBe(expected);
    });

    test.each([
        ['!! a', '!!'],
        ['! a', '!'],
        ['!!! a', '!!'],
        ['a !', null],
    ])('!/!! (start): %s -> %s', (name, expected) => {
        const best = hf().hfBestPatternForTask(name, [P_BANG, P_BANG2]);
        expect(best ? best.pattern : null).toBe(expected);
    });

    test('same length: start/end beats contains, then lowest id', () => {
        const contains = { id: 'a', pattern: 'hw', type: 'contains' };
        const start = { id: 'z', pattern: 'hw', type: 'start' };
        expect(hf().hfBestPatternForTask('hw math', [contains, start])).toBe(start);
        const s1 = { id: 'b', pattern: 'ab', type: 'start' };
        const e1 = { id: 'a', pattern: 'ab', type: 'end' };
        expect(hf().hfBestPatternForTask('ab x ab', [s1, e1])).toBe(e1);
    });

    test("type 'any', 'contains' and missing type all mean contains", () => {
        for (const type of ['any', 'contains', undefined]) {
            expect(hf().hfBestPatternForTask('do homework', [{ id: 'x', pattern: 'home', type }])).not.toBeNull();
        }
        expect(hf().hfBestPatternForTask('do homework', [{ id: 'x', pattern: 'home', type: 'start' }])).toBeNull();
    });
});

test('hfActivePatternKeys ignores checked tasks and dedupes by text|type', () => {
    const candidates = hf().hfBuildCandidates([P_BANG, P_BANG2], [{ id: 'other', pattern: '!', type: 'start' }]);
    expect(candidates).toHaveLength(2);
    const keys = hf().hfActivePatternKeys([{ name: '! a', checked: true }, { name: '!! b', checked: false }], candidates);
    expect([...keys]).toEqual(['!!|start']);
});

test('a limit whose pattern id is in the fetched list resolves to the current fetched text', () => {
    const fetched = [{ id: 'p1', pattern: 'homework', type: 'contains' }];
    const stale = { id: 'p1', pattern: 'hw', type: 'contains' };
    const candidates = hf().hfBuildCandidates(fetched, [stale]);
    expect(candidates).toHaveLength(1);
    expect(hf().hfLimitPatternKey(stale, candidates)).toBe('homework|contains');
});

// ── End-to-end through navigation ───────────────────────────────────────────

describe('the ! / !! scenario', () => {
    const tasks = [{ name: '! a', checked: true }, { name: '!! b', checked: false }];

    test('both limits configured, !! budget unused: ! full block does NOT apply, nothing blocks', async () => {
        signIn();
        mockFirestore({ tasks, patterns: [P_BANG, P_BANG2] });
        setStorage({ scheduledLimits: [LIMIT_BANG, LIMIT_BANG2], scheduledUsage: {} });
        const url = await navRedirectUrl();
        expect(url).not.toContain('limitId=sl_bang&');
        expect(url).not.toMatch(/limitId=sl_bang($|&)/);
        expect(url).not.toContain('SCHEDULED_LIMIT');
    });

    test('both limits configured, !! 10 min used: blocked by the !! limit, not the ! one', async () => {
        signIn();
        mockFirestore({ tasks, patterns: [P_BANG, P_BANG2] });
        setStorage({
            scheduledLimits: [LIMIT_BANG, LIMIT_BANG2],
            scheduledUsage: { sl_bang2: { dateKey: dateKeyFor(NOW), bankedSeconds: 10 * 60 } },
        });
        const url = await navRedirectUrl();
        expect(url).toContain('SCHEDULED_LIMIT');
        expect(url).toMatch(/limitId=sl_bang2($|&)/);
    });

    test('pattern list fetch fails, cache empty: still longest-match among limit patterns', async () => {
        signIn();
        mockFirestore({ tasks, patternStatus: 500 });
        setStorage({ scheduledLimits: [LIMIT_BANG, LIMIT_BANG2], scheduledUsage: {} });
        const url = await navRedirectUrl();
        expect(url).not.toContain('SCHEDULED_LIMIT');
    });

    test('an open ! task keeps the ! full block active', async () => {
        signIn();
        mockFirestore({ tasks: [{ name: '! a', checked: false }, { name: '!! b', checked: false }], patterns: [P_BANG, P_BANG2] });
        setStorage({ scheduledLimits: [LIMIT_BANG, LIMIT_BANG2], scheduledUsage: {} });
        const url = await navRedirectUrl();
        expect(url).toMatch(/limitId=sl_bang($|&)/);
    });

    test('only the ! limit configured, !! exists in the fetched pattern list: ! inactive', async () => {
        signIn();
        mockFirestore({ tasks, patterns: [P_BANG, P_BANG2] });
        setStorage({ scheduledLimits: [LIMIT_BANG] });
        const url = await navRedirectUrl();
        expect(url).not.toContain('SCHEDULED_LIMIT');
        expect(global.fetch.mock.calls.some(([u]) => u.endsWith('/pattern'))).toBe(true);
        expect(__store__.halfFullPatterns.map(p => p.pattern).sort()).toEqual(['!', '!!']);
        expect(__store__.halfFullPatternsFetchedAt).toBeGreaterThan(0);
    });

    test('only the ! limit configured, !! only in a fresh pattern cache: ! inactive, no pattern refetch', async () => {
        signIn();
        mockFirestore({ tasks, patterns: [] });
        setStorage({ scheduledLimits: [LIMIT_BANG], halfFullPatterns: [P_BANG, P_BANG2], halfFullPatternsFetchedAt: Date.now() });
        const url = await navRedirectUrl();
        expect(url).not.toContain('SCHEDULED_LIMIT');
        expect(global.fetch.mock.calls.some(([u]) => u.endsWith('/pattern'))).toBe(false);
    });
});

describe('conservative fallbacks', () => {
    test('task fetch network error -> limit stays active', async () => {
        signIn();
        mockFirestore({ tasks: [], throwAll: true });
        setStorage({ scheduledLimits: [LIMIT_BANG] });
        expect(await navRedirectUrl()).toMatch(/limitId=sl_bang($|&)/);
    });

    test('task fetch server error -> limit stays active', async () => {
        signIn();
        mockFirestore({ tasks: [], weekStatus: 503, patterns: [P_BANG] });
        setStorage({ scheduledLimits: [LIMIT_BANG] });
        expect(await navRedirectUrl()).toMatch(/limitId=sl_bang($|&)/);
    });

    test('not signed in -> limit stays active, no fetch', async () => {
        global.fetch = jest.fn();
        setStorage({ scheduledLimits: [LIMIT_BANG] });
        expect(await navRedirectUrl()).toMatch(/limitId=sl_bang($|&)/);
        expect(global.fetch).not.toHaveBeenCalled();
    });

    test('no incomplete tasks at all (404 week doc) -> limit inactive', async () => {
        signIn();
        mockFirestore({ tasks: [], weekStatus: 404, patterns: [P_BANG] });
        setStorage({ scheduledLimits: [LIMIT_BANG] });
        expect(await navRedirectUrl()).not.toContain('SCHEDULED_LIMIT');
    });
});

test.each(['halfFullAuthChanged', 'refreshHalfFullCache'])('%s clears task cache and pattern cache timestamp', async (action) => {
    setStorage({ halfFullTaskCache: { tasks: [], fetchedAt: Date.now() }, halfFullPatterns: [P_BANG], halfFullPatternsFetchedAt: Date.now() });
    await fireMessage({ action });
    expect(__store__.halfFullTaskCache).toBeUndefined();
    expect(__store__.halfFullPatternsFetchedAt).toBeUndefined();
    expect(__store__.halfFullPatterns).toEqual([P_BANG]); // list kept for the options dropdown
});

test('getSessionCaps-style filtered entry list still sees every limit pattern as a candidate', async () => {
    signIn();
    mockFirestore({ tasks: [{ name: '!! b', checked: false }], patterns: [] });
    setStorage({ scheduledLimits: [LIMIT_BANG, LIMIT_BANG2] });
    // Only the ! entry passed in (as a filtered caller would); !! comes from storage.
    const map = await hf().buildHalfFullPatternMap([LIMIT_BANG], Date.now());
    expect(map).toEqual({ sl_bang: false });
});
