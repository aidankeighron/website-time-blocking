/**
 * @jest-environment jsdom
 */
// Settings page: the Emergency Override section (switch, Emergency/Extend choice, numbers) and
// the Block Short-Form Content switches.
const fs = require('fs');
const path = require('path');

let store;
function setup(initial = {}) {
    store = { ...initial };
    const pick = (keys) => {
        if (Array.isArray(keys)) return Object.fromEntries(keys.filter(k => k in store).map(k => [k, store[k]]));
        return Object.assign({}, keys, store);
    };
    global.chrome = {
        storage: { local: {
            get: (keys, cb) => { const r = pick(keys); if (cb) { cb(r); return; } return Promise.resolve(r); },
            set: (data, cb) => { Object.assign(store, data); if (cb) cb(); },
        } },
        runtime: { sendMessage: jest.fn((m, cb) => { if (cb) cb({}); }) },
    };
    document.documentElement.innerHTML = fs.readFileSync(path.join(__dirname, '..', 'options.html'), 'utf8');
    // eslint-disable-next-line no-new-func
    new Function(fs.readFileSync(path.join(__dirname, '..', 'reminders.js'), 'utf8'))();
    // eslint-disable-next-line no-new-func
    new Function(require('./options-scripts').readOptionsSource())();
    document.dispatchEvent(new Event('DOMContentLoaded'));
}

const $ = id => document.getElementById(id);
function flip(el, checked) { el.checked = checked; el.dispatchEvent(new Event('change')); }

describe('Emergency Override', () => {
    // Spec 03: two independent switches (Emergency passes, Quick extend) under the section's
    // header switch; the segmented control picks which one's fields are shown.
    test('new install (migrated): emergency passes on by default, 2 x 5 min, quick extend off', () => {
        setup({ overrideEnabled: false, overrideType: 'emergency', emergencyEnabled: true, quickExtendEnabled: false });
        expect($('override-enabled').checked).toBe(true);
        expect($('override-editor').hidden).toBe(false);
        expect($('override-type-emergency').checked).toBe(true);
        expect($('emergency-enabled').checked).toBe(true);
        expect($('quick-extend-enabled').checked).toBe(false);
        expect($('emergency-per-week').value).toBe('2');
        expect($('emergency-minutes').value).toBe('5');
        expect($('override-extend-fields').hidden).toBe(true);
        expect($('emergency-left').textContent).toBe('2 of 2 left this week.');
    });

    test('not migrated yet: emergency passes default on, the v1.38 switch decides quick extend', () => {
        setup({ overrideEnabled: true, overrideType: 'extend', extensionDuration: 45 });
        expect($('emergency-enabled').checked).toBe(true);
        expect($('quick-extend-enabled').checked).toBe(true);
        expect($('extension-duration').value).toBe('45');
        setup({ overrideEnabled: false, overrideType: 'emergency' });
        expect($('emergency-enabled').checked).toBe(true);
        expect($('quick-extend-enabled').checked).toBe(false);
    });

    test('not migrated yet: the pre-1.38 Extension Duration decides quick extend', () => {
        setup({ extensionDuration: 20 });
        expect($('quick-extend-enabled').checked).toBe(true);
        setup({ extensionDuration: 0 });
        expect($('quick-extend-enabled').checked).toBe(false);
    });

    test('only quick extend on: its fields are shown first', () => {
        setup({ emergencyEnabled: false, quickExtendEnabled: true, extensionDuration: 45 });
        expect($('override-enabled').checked).toBe(true);
        expect($('override-type-extend').checked).toBe(true);
        expect($('override-emergency-fields').hidden).toBe(true);
        expect($('override-extend-fields').hidden).toBe(false);
    });

    test('both off: header switch off, editor hidden', () => {
        setup({ emergencyEnabled: false, quickExtendEnabled: false });
        expect($('override-enabled').checked).toBe(false);
        expect($('override-editor').hidden).toBe(true);
    });

    test('each switch saves immediately and independently', () => {
        setup({ emergencyEnabled: true, quickExtendEnabled: false });
        flip($('override-type-extend'), true);
        expect($('override-extend-fields').hidden).toBe(false);
        flip($('quick-extend-enabled'), true);
        expect(store).toMatchObject({ emergencyEnabled: true, quickExtendEnabled: true });
        flip($('emergency-enabled'), false);
        expect(store).toMatchObject({ emergencyEnabled: false, quickExtendEnabled: true });
        expect($('override-enabled').checked).toBe(true);
        flip($('quick-extend-enabled'), false);
        expect(store.quickExtendEnabled).toBe(false);
        expect($('override-enabled').checked).toBe(false);
    });

    test('header switch: off turns both off, on turns emergency passes on', () => {
        setup({ emergencyEnabled: true, quickExtendEnabled: true });
        flip($('override-enabled'), false);
        expect(store).toMatchObject({ emergencyEnabled: false, quickExtendEnabled: false });
        expect($('override-editor').hidden).toBe(true);
        flip($('override-enabled'), true);
        expect(store).toMatchObject({ emergencyEnabled: true, quickExtendEnabled: false });
        expect($('override-editor').hidden).toBe(false);
        expect($('emergency-enabled').checked).toBe(true);
    });

    test('numbers save on change, clamped', () => {
        setup({ emergencyEnabled: true });
        const change = (id, v) => { $(id).value = v; $(id).dispatchEvent(new Event('change')); };
        change('emergency-per-week', '3');
        change('emergency-minutes', '10');
        change('extension-duration', '0');
        expect(store).toMatchObject({ emergencyOverridesPerWeek: 3, emergencyOverrideMinutes: 10, extensionDuration: 1 });
        expect($('emergency-left').textContent).toBe('3 of 3 left this week.');
        change('emergency-per-week', '999');
        change('emergency-minutes', '');
        expect(store).toMatchObject({ emergencyOverridesPerWeek: 100, emergencyOverrideMinutes: 5 });
        expect($('emergency-per-week').value).toBe('100');
        expect($('save-override')).toBeNull();
    });

    test('"N of M left this week" counts this week\'s uses only', () => {
        const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
        const weekKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        setup({ emergencyEnabled: true, emergencyOverridesPerWeek: 3, emergencyOverrideUsage: { weekKey, used: 1 } });
        expect($('emergency-left').textContent).toBe('2 of 3 left this week.');
        setup({ emergencyEnabled: true, emergencyOverridesPerWeek: 3, emergencyOverrideUsage: { weekKey: '2001-01-01', used: 3 } });
        expect($('emergency-left').textContent).toBe('3 of 3 left this week.');
    });

    test('the old Extension Duration field is gone from Configuration', () => {
        setup();
        const config = [...document.querySelectorAll('.section')].find(s => s.textContent.includes('Configuration'));
        expect(config.querySelector('#extension-duration')).toBeNull();
    });
});

describe('Block Short-Form Content', () => {
    test('all off by default', () => {
        setup();
        const toggles = [...document.querySelectorAll('.sf-toggle')];
        expect(toggles.map(t => t.dataset.kind)).toEqual(['youtubeShorts', 'instagramReels', 'facebookReels', 'tiktok']);
        expect(toggles.every(t => !t.checked)).toBe(true);
    });

    test('restores saved switches', () => {
        setup({ shortFormBlock: { tiktok: true, youtubeShorts: true } });
        expect(document.querySelector('[data-kind="tiktok"]').checked).toBe(true);
        expect(document.querySelector('[data-kind="youtubeShorts"]').checked).toBe(true);
        expect(document.querySelector('[data-kind="instagramReels"]').checked).toBe(false);
    });

    test('each switch saves immediately and tells the background', () => {
        setup({ shortFormBlock: { tiktok: true } });
        flip(document.querySelector('[data-kind="youtubeShorts"]'), true);
        expect(store.shortFormBlock).toEqual({ tiktok: true, youtubeShorts: true });
        expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({ action: 'shortFormChanged' });
        flip(document.querySelector('[data-kind="tiktok"]'), false);
        expect(store.shortFormBlock).toEqual({ tiktok: false, youtubeShorts: true });
    });
});

describe('Shorts tab: hide-links switches', () => {
    test('hide row only shows when blocking is on; defaults to hiding', () => {
        setup({ shortFormBlock: { youtubeShorts: true } });
        expect(document.getElementById('sf-hide-row-youtubeShorts').hidden).toBe(false);
        expect(document.getElementById('sf-hide-row-instagramReels').hidden).toBe(true);
        expect(document.querySelector('.sf-hide-toggle[data-kind="youtubeShorts"]').checked).toBe(true);
    });

    test('turning hide off saves shortFormHide[kind] = false', () => {
        setup({ shortFormBlock: { youtubeShorts: true } });
        const cb = document.querySelector('.sf-hide-toggle[data-kind="youtubeShorts"]');
        cb.checked = false;
        cb.dispatchEvent(new Event('change'));
        expect(store.shortFormHide).toEqual({ youtubeShorts: false });
    });
});
