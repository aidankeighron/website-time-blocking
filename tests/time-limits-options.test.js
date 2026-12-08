/**
 * @jest-environment jsdom
 */
// Spec 05, Time Limits tab: the scheduled-limit dialog's All day switch, Time (minutes) + Count
// fields, Sites scope, validation and the count-only warning; the list cards (title, detail,
// sites line, condition badge, Edit/Remove icon buttons). Block screen lines: time-limits-prompt.test.js.
const fs = require('fs');
const path = require('path');

function setupChrome(store = {}) {
    global.chrome = {
        storage: {
            local: {
                get: (defaults, cb) => {
                    const result = Object.assign({}, defaults, store);
                    if (cb) { cb(result); return; }
                    return Promise.resolve(result);
                },
                set: (data, cb) => { Object.assign(store, data); if (cb) cb(); },
            },
        },
        alarms: { clear: jest.fn() },
        runtime: { sendMessage: jest.fn((msg, cb) => { if (cb) cb({}); }) },
    };
    return store;
}

function loadOptionsPage() {
    document.documentElement.innerHTML = fs.readFileSync(path.join(__dirname, '..', 'options.html'), 'utf8');
    ['sl-start', 'sl-end'].forEach(id => { document.getElementById(id).showPicker = jest.fn(); });
    // eslint-disable-next-line no-new-func
    new Function(require('./options-scripts').readOptionsSource())();
}

const $ = id => document.getElementById(id);
const TARGETS = ['instagram.com', 'reddit.com', 'youtube.com'];

function open(store) {
    const s = setupChrome({ targetSites: TARGETS, ...store });
    loadOptionsPage();
    document.dispatchEvent(new Event('DOMContentLoaded'));
    return s;
}

function newLimit({ days = [1], start = '09:00', end = '17:00', minutes = '', count = '' } = {}) {
    $('add-scheduled-limit-btn').click();
    days.forEach(d => document.querySelector(`.day-cb[value="${d}"]`).click());
    $('sl-start').value = start;
    $('sl-end').value = end;
    $('sl-limit').value = minutes;
    $('sl-count').value = count;
}

function setChecked(el, on = true) {
    el.checked = on;
    el.dispatchEvent(new Event('change'));
}

function chooseSites(domains) {
    setChecked($('sl-sites-choose'));
    document.querySelectorAll('.sl-site-cb').forEach(cb => setChecked(cb, domains.includes(cb.value)));
}

afterEach(() => jest.restoreAllMocks());

describe('dialog', () => {
    test('All day hides the time row, needs no times, and saves allDay', () => {
        const store = open();
        newLimit({ start: '', end: '', minutes: '30' });
        setChecked($('sl-all-day'));
        expect($('sl-time-row').hidden).toBe(true);
        expect($('sl-all-day-hint').hidden).toBe(false);
        expect($('sl-overnight-hint').style.display).toBe('none');
        $('sl-save-btn').click();
        expect($('sl-error').textContent).toBe('');
        expect(store.scheduledLimits[0]).toMatchObject({
            allDay: true, days: [1], limitMinutes: 30, limitCount: null, sites: null,
            startHour: 4, startMinute: 0, endHour: 4, endMinute: 0,
        });
    });

    test('a timed limit saves allDay false, sites null and limitCount null (legacy shape + new keys)', () => {
        const store = open();
        newLimit({ minutes: '45' });
        $('sl-save-btn').click();
        expect(store.scheduledLimits[0]).toMatchObject({ allDay: false, startHour: 9, endHour: 17, limitMinutes: 45, limitCount: null, sites: null });
    });

    test('Sites: Choose shows the target-site checklist and saves the picked sites', () => {
        const store = open();
        newLimit({ minutes: '20' });
        expect($('sl-sites-list').hidden).toBe(true);
        expect([...document.querySelectorAll('.sl-site-cb')].map(cb => cb.value)).toEqual(TARGETS);
        chooseSites(['youtube.com']);
        expect($('sl-sites-list').hidden).toBe(false);
        $('sl-save-btn').click();
        expect(store.scheduledLimits[0].sites).toEqual(['youtube.com']);
    });

    test('Sites: Choose with nothing picked is rejected', () => {
        const store = open();
        newLimit({ minutes: '20' });
        chooseSites([]);
        $('sl-save-btn').click();
        expect($('sl-error').textContent).toMatch(/at least one site/i);
        expect(store.scheduledLimits).toBeUndefined();
    });

    test('count-only: empty Time + Count saves limitMinutes null and limitCount', () => {
        const store = open();
        newLimit({ count: '5' });
        $('sl-save-btn').click();
        expect($('sl-error').textContent).toBe('');
        expect(store.scheduledLimits[0]).toMatchObject({ limitMinutes: null, limitCount: 5 });
    });

    test('Time and Count together are both saved', () => {
        const store = open();
        newLimit({ minutes: '10', count: '5' });
        $('sl-save-btn').click();
        expect(store.scheduledLimits[0]).toMatchObject({ limitMinutes: 10, limitCount: 5 });
    });

    test('validation: nothing entered, 0 min with a count, a bad count', () => {
        open();
        newLimit({});
        $('sl-save-btn').click();
        expect($('sl-error').textContent).toMatch(/0 or more/);
        newLimit({ minutes: '0', count: '3' });
        $('sl-save-btn').click();
        expect($('sl-error').textContent).toMatch(/count-only/);
        newLimit({ minutes: '10', count: '-2' });
        $('sl-save-btn').click();
        expect($('sl-error').textContent).toMatch(/Count must be/);
    });

    test('Block fully hides Time and Count and ignores the count', () => {
        const store = open();
        newLimit({ count: '4' });
        setChecked($('sl-mode-block'));
        expect($('sl-cap-wrap').hidden).toBe(true);
        $('sl-save-btn').click();
        expect(store.scheduledLimits[0]).toMatchObject({ limitMinutes: 0, limitCount: null });
    });

    test('warning when a count-only limit covers sites it cannot count', () => {
        open();
        newLimit({ count: '5' });
        $('sl-count').dispatchEvent(new Event('input'));
        expect($('sl-count-warning').hidden).toBe(false);
        expect($('sl-count-warning').textContent).toBe(
            'instagram.com, reddit.com have no time limit here until the count is used up. Add minutes to cap them.');
        chooseSites(['youtube.com']);
        expect($('sl-count-warning').hidden).toBe(true);
        chooseSites(['youtube.com', 'reddit.com']);
        expect($('sl-count-warning').textContent).toBe(
            'reddit.com has no time limit here until the count is used up. Add minutes to cap it.');
        $('sl-limit').value = '15';
        $('sl-limit').dispatchEvent(new Event('input'));
        expect($('sl-count-warning').hidden).toBe(true);
    });

    test('UI text says Count, never videos', () => {
        open();
        const dialog = $('scheduled-limit-modal').textContent;
        expect(dialog).toMatch(/Time \(minutes\)/);
        expect(dialog).toMatch(/Count/);
        expect(dialog).not.toMatch(/video/i);
    });

    test('editing an all-day scoped count limit restores every field and keeps id/createdAt', () => {
        const store = open({ scheduledLimits: [{
            id: 'sl_1', days: [0, 6], allDay: true, startHour: 4, startMinute: 0, endHour: 4, endMinute: 0,
            limitMinutes: 10, limitCount: 3, sites: ['youtube.com', 'reddit.com'], createdAt: 123,
        }] });
        document.querySelector('#scheduled-limit-list .btn-secondary').click();
        expect($('sl-all-day').checked).toBe(true);
        expect($('sl-time-row').hidden).toBe(true);
        expect($('sl-limit').value).toBe('10');
        expect($('sl-count').value).toBe('3');
        expect($('sl-sites-choose').checked).toBe(true);
        expect([...document.querySelectorAll('.sl-site-cb:checked')].map(cb => cb.value)).toEqual(['reddit.com', 'youtube.com']);
        $('sl-save-btn').click();
        expect(store.scheduledLimits[0]).toMatchObject({ id: 'sl_1', createdAt: 123, allDay: true, limitCount: 3, sites: ['reddit.com', 'youtube.com'] });
    });

    test('editing a legacy entry keeps it all-sites with no count', () => {
        const store = open({ scheduledLimits: [{ id: 'sl_old', days: [1], startHour: 9, startMinute: 0, endHour: 17, endMinute: 0, limitMinutes: 20 }] });
        document.querySelector('#scheduled-limit-list .btn-secondary').click();
        expect($('sl-sites-all').checked).toBe(true);
        expect($('sl-all-day').checked).toBe(false);
        expect($('sl-count').value).toBe('');
        $('sl-save-btn').click();
        expect(store.scheduledLimits[0]).toMatchObject({ limitMinutes: 20, limitCount: null, sites: null, allDay: false });
    });

    test('a pre-2.0 4:00 AM -> 3:00 AM entry offers "Switch to All day?"', () => {
        open({ scheduledLimits: [{ id: 'sl_w', days: [1], startHour: 4, startMinute: 0, endHour: 3, endMinute: 0, limitMinutes: 0 }] });
        document.querySelector('#scheduled-limit-list .btn-secondary').click();
        expect($('sl-all-day-suggest').hidden).toBe(false);
        $('sl-all-day-suggest-btn').click();
        expect($('sl-all-day').checked).toBe(true);
        expect($('sl-all-day-suggest').hidden).toBe(true);
        expect($('sl-time-row').hidden).toBe(true);
    });
});

describe('list cards', () => {
    const entries = [
        { id: 'a', days: [1, 3, 5], startHour: 9, startMinute: 0, endHour: 17, endMinute: 0, limitMinutes: 45 },
        { id: 'b', days: [0, 1, 2, 3, 4, 5, 6], allDay: true, startHour: 4, startMinute: 0, endHour: 4, endMinute: 0,
            limitMinutes: 10, limitCount: 5, sites: ['youtube.com'], halfFullPattern: { id: 'p', pattern: 'study', type: 'contains', color: 'red' } },
        { id: 'c', days: [6], allDay: true, startHour: 4, startMinute: 0, endHour: 4, endMinute: 0, limitMinutes: null, limitCount: 3, sites: null },
        { id: 'd', days: [0], startHour: 22, startMinute: 0, endHour: 6, endMinute: 0, limitMinutes: 0 },
    ];

    test('title, detail, sites line and condition badge', () => {
        open({ scheduledLimits: entries });
        const cards = [...document.querySelectorAll('#scheduled-limit-list .limit-card')];
        expect(cards).toHaveLength(4);
        const text = (card, cls) => card.querySelector(cls).textContent;
        expect(text(cards[0], '.limit-title')).toBe('Mon, Wed, Fri · 9:00 AM – 5:00 PM');
        expect(text(cards[0], '.limit-detail')).toBe('45 min');
        expect(text(cards[0], '.limit-sites')).toBe('All target sites');
        expect(cards[0].querySelector('.hf-pattern-badge')).toBeNull();
        expect(text(cards[1], '.limit-title')).toBe('Every day · All day');
        expect(text(cards[1], '.limit-detail')).toBe('10 min or Count 5');
        expect(text(cards[1], '.limit-sites')).toBe('youtube.com');
        expect(text(cards[1], '.hf-pattern-badge')).toContain('study');
        expect(text(cards[2], '.limit-detail')).toBe('Count 3');
        expect(text(cards[3], '.limit-title')).toBe('Sun · 10:00 PM – 6:00 AM (overnight)');
        expect(text(cards[3], '.limit-detail')).toBe('Full block');
    });

    test('Edit (top) and Remove (below) are labelled icon buttons with inline SVG', () => {
        const store = open({ scheduledLimits: entries.slice(0, 1) });
        const btns = [...document.querySelectorAll('#scheduled-limit-list .limit-actions .icon-btn')];
        expect(btns.map(b => b.getAttribute('aria-label'))).toEqual(['Edit limit', 'Remove limit']);
        btns.forEach(b => expect(b.querySelector('svg')).not.toBeNull());
        btns[0].click();
        expect($('scheduled-limit-modal').style.display).toBe('flex');
        expect($('sl-modal-title').textContent).toBe('Edit Scheduled Limit');
        btns[1].click();
        expect(store.scheduledLimits).toEqual([]);
    });

    test('options.css styles the card classes', () => {
        const css = fs.readFileSync(path.join(__dirname, '..', 'options.css'), 'utf8');
        for (const cls of ['.limit-card', '.limit-body', '.limit-title', '.limit-detail', '.limit-sites', '.limit-actions', '.icon-btn']) {
            expect(css).toContain(`${cls} {`);
        }
        expect(css).toMatch(/\.icon-btn \{[^}]*width: 40px;[^}]*height: 40px;/);
    });
});
