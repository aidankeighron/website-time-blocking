/**
 * @jest-environment jsdom
 */
// Configuration tab: one cooldown field, legacy two-value upgrade display, sites saved separately.
const fs = require('fs');
const path = require('path');

function setup(initial = {}) {
    const store = { ...initial };
    global.chrome = {
        storage: { local: {
            get: (keys, cb) => { const r = Object.assign({}, keys, store); if (cb) { cb(r); return; } return Promise.resolve(r); },
            set: (d, cb) => { Object.assign(store, d); if (cb) cb(); },
        } },
        runtime: { sendMessage: jest.fn((m, cb) => { if (cb) cb({}); }) },
    };
    document.documentElement.innerHTML = fs.readFileSync(path.join(__dirname, '..', 'options.html'), 'utf8');
    // eslint-disable-next-line no-new-func
    new Function(fs.readFileSync(path.join(__dirname, '..', 'reminders.js'), 'utf8'))();
    // eslint-disable-next-line no-new-func
    new Function(require('./options-scripts').readOptionsSource())();
    document.dispatchEvent(new Event('DOMContentLoaded'));
    return store;
}

test('no old per-type cooldown inputs remain', () => {
    setup();
    expect(document.getElementById('duration-cooldown')).toBeNull();
    expect(document.getElementById('count-cooldown')).toBeNull();
    expect(document.getElementById('cooldown-minutes')).not.toBeNull();
});

test('shows cooldownMinutes when set', () => {
    setup({ cooldownMinutes: 12, durationCooldown: 30, countCooldown: 45 });
    expect(document.getElementById('cooldown-minutes').value).toBe('12');
});

test('legacy users see the larger of the two old cooldowns', () => {
    setup({ durationCooldown: 20, countCooldown: 45 });
    expect(document.getElementById('cooldown-minutes').value).toBe('45');
});

test('Save writes cooldownMinutes and does not write the legacy keys or targetSites', () => {
    const store = setup();
    document.getElementById('cooldown-minutes').value = '15';
    document.getElementById('save-config').click();
    expect(store.cooldownMinutes).toBe(15);
    expect(store.durationCooldown).toBeUndefined();
    expect(store.countCooldown).toBeUndefined();
    expect(store.targetSites).toBeUndefined();
});

test('adding a site saves only targetSites', () => {
    const store = setup({ targetSites: [] });
    document.getElementById('new-site').value = 'example.com';
    document.getElementById('add-site').click();
    expect(store.targetSites).toEqual(['example.com']);
    expect(store.cooldownMinutes).toBeUndefined();
});

test('clearing a max field stores the hard max', () => {
    const store = setup();
    document.getElementById('max-session-minutes').value = '';
    document.getElementById('max-session-videos').value = '';
    document.getElementById('save-config').click();
    expect(store.maxSessionMinutes).toBe(1440);
    expect(store.maxSessionVideos).toBe(100);
});
