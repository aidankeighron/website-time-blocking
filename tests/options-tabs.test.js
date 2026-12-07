/**
 * @jest-environment jsdom
 */
// Tabbed settings shell: one panel visible at a time, hash deep links, last-tab memory,
// and every pre-existing element id still exists exactly once.
const fs = require('fs');
const path = require('path');

function setup(hash = '') {
    global.chrome = {
        storage: { local: { get: (k, cb) => { const r = Object.assign({}, k); if (cb) cb(r); return Promise.resolve(r); }, set: (d, cb) => { if (cb) cb(); } } },
        runtime: { sendMessage: jest.fn((m, cb) => { if (cb) cb({}); }) },
    };
    window.location.hash = hash;
    document.documentElement.innerHTML = fs.readFileSync(path.join(__dirname, '..', 'options.html'), 'utf8');
    // eslint-disable-next-line no-new-func
    new Function(fs.readFileSync(path.join(__dirname, '..', 'reminders.js'), 'utf8'))();
    // eslint-disable-next-line no-new-func
    new Function(require('./options-scripts').readOptionsSource())();
    document.dispatchEvent(new Event('DOMContentLoaded'));
}

const KEYS = ['sites', 'config', 'limits', 'shorts', 'bypass'];
const visible = () => KEYS.filter(k => !document.getElementById('panel-' + k).hidden);

beforeEach(() => { localStorage.clear(); });

test('defaults to Sites with exactly one panel visible', () => {
    setup();
    expect(visible()).toEqual(['sites']);
    expect(document.getElementById('tab-sites').getAttribute('aria-selected')).toBe('true');
});

test.each(KEYS)('clicking %s shows only that panel', (k) => {
    setup();
    document.getElementById('tab-' + k).click();
    expect(visible()).toEqual([k]);
});

test('hash deep link opens that tab', () => {
    setup('#bypass');
    expect(visible()).toEqual(['bypass']);
});

test('last tab is remembered', () => {
    setup();
    document.getElementById('tab-shorts').click();
    setup();
    expect(visible()).toEqual(['shorts']);
});

test('arrow keys move between tabs', () => {
    setup();
    document.getElementById('tab-sites').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(visible()).toEqual(['config']);
});

test('all legacy ids exist exactly once', () => {
    setup();
    const legacy = ['new-site', 'add-site', 'site-list', 'save-config', 'override-enabled', 'morning-enabled', 'reminders-enabled',
        'reminders-text', 'scheduled-limit-list', 'add-scheduled-limit-btn', 'scheduled-limit-modal', 'hf-login-form', 'hf-info-modal', 'status'];
    legacy.forEach(id => expect(document.querySelectorAll('#' + id).length).toBe(1));
});
