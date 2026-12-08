/**
 * @jest-environment jsdom
 */
// Spec 06, Sites tab: per-site "Ask before opening" switch + sub-label, expandable extras (link
// bypass on catalog sites only, Remove), "Rules for Every Site" tri-state controls.
const fs = require('fs');
const path = require('path');

function setup(initial = {}) {
    const store = { targetSites: ['youtube.com', 'example.com'], ...initial };
    global.chrome = {
        storage: { local: {
            get: (keys, cb) => { const r = Object.assign({}, keys, JSON.parse(JSON.stringify(store))); if (cb) { cb(r); return; } return Promise.resolve(r); },
            set: (d, cb) => { Object.assign(store, JSON.parse(JSON.stringify(d))); if (cb) cb(); },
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

const row = d => Array.from(document.querySelectorAll('#site-list li')).find(li => li.dataset.domain === d);
const abSwitch = d => row(d).querySelector('.site-ab-toggle');
const lbSwitch = d => row(d).querySelector('.site-lb-toggle');
const sub = d => row(d).querySelector('.site-sub').textContent;
function toggle(input) { input.checked = !input.checked; input.dispatchEvent(new Event('change', { bubbles: true })); }
function pickRule(key, value) {
    const r = document.querySelector(`input[name="rule-${key}"][value="${value}"]`);
    r.checked = true;
    r.dispatchEvent(new Event('change', { bubbles: true }));
}

test('rows show the domain first, the sub-label and an on switch by default', () => {
    setup();
    const li = row('youtube.com');
    expect(li.childNodes[0].textContent).toBe('youtube.com');
    expect(li.classList.contains('site-li')).toBe(true);
    expect(abSwitch('youtube.com').checked).toBe(true);
    expect(sub('youtube.com')).toBe('Asks before opening');
});

test('switch writes siteSettings and flips the sub-label', () => {
    const store = setup();
    toggle(abSwitch('youtube.com'));
    expect(store.siteSettings).toEqual({ 'youtube.com': { alwaysBlocked: false } });
    expect(sub('youtube.com')).toBe('Free, blocked only by time limits');
    toggle(abSwitch('youtube.com'));
    expect(store.siteSettings['youtube.com'].alwaysBlocked).toBe(true);
    expect(sub('youtube.com')).toBe('Asks before opening');
});

test('restores a saved off switch', () => {
    setup({ siteSettings: { 'example.com': { alwaysBlocked: false } } });
    expect(abSwitch('example.com').checked).toBe(false);
    expect(sub('example.com')).toBe('Free, blocked only by time limits');
    expect(abSwitch('youtube.com').checked).toBe(true);
});

test('tapping the row expands extras: link bypass only on catalog sites, plus Remove', () => {
    setup();
    const yt = row('youtube.com');
    const extra = yt.querySelector('.site-extra');
    expect(extra.hidden).toBe(true);
    yt.querySelector('.site-main').click();
    expect(extra.hidden).toBe(false);
    expect(yt.querySelector('.site-main').getAttribute('aria-expanded')).toBe('true');
    expect(extra.textContent).toContain('Bypass when opened from a link');
    expect(extra.querySelector('.remove-btn')).not.toBeNull();
    // Toggling the switch does not collapse/expand the row.
    abSwitch('youtube.com').click();
    expect(extra.hidden).toBe(false);
    yt.querySelector('.site-sub').click();
    expect(extra.hidden).toBe(true);

    const ex = row('example.com');
    expect(lbSwitch('example.com')).toBeNull();
    expect(ex.querySelector('.site-extra').textContent).not.toContain('Bypass');
    expect(ex.querySelector('.site-extra .remove-btn')).not.toBeNull();
});

test('link bypass switch writes siteSettings[domain].linkBypass', () => {
    const store = setup({ siteSettings: { 'youtube.com': { alwaysBlocked: false } } });
    expect(lbSwitch('youtube.com').checked).toBe(false);
    toggle(lbSwitch('youtube.com'));
    expect(store.siteSettings['youtube.com']).toEqual({ alwaysBlocked: false, linkBypass: true });
});

test('removing a site removes its siteSettings entry', () => {
    const store = setup({ siteSettings: { 'youtube.com': { alwaysBlocked: false }, 'example.com': { alwaysBlocked: false } } });
    row('youtube.com').querySelector('.remove-btn').click();
    expect(store.targetSites).toEqual(['example.com']);
    expect(store.siteSettings).toEqual({ 'example.com': { alwaysBlocked: false } });
    expect(row('youtube.com')).toBeUndefined();
});

test('adding a site writes no siteSettings entry and defaults to on', () => {
    const store = setup();
    document.getElementById('new-site').value = 'reddit.com';
    document.getElementById('add-site').click();
    expect(store.targetSites).toEqual(['youtube.com', 'example.com', 'reddit.com']);
    expect(store.siteSettings).toBeUndefined();
    expect(abSwitch('reddit.com').checked).toBe(true);
    expect(lbSwitch('reddit.com')).not.toBeNull();
});

test('Rules for Every Site: section, labels and explanations', () => {
    setup();
    const sec = document.getElementById('global-rules');
    expect(sec.querySelector('h2').textContent).toBe('Rules for Every Site');
    expect(sec.querySelector('h2').nextElementSibling.classList.contains('rule-block')).toBe(true); // no intro paragraph
    expect(document.getElementById('panel-sites').contains(sec)).toBe(true);
    expect(sec.compareDocumentPosition(document.getElementById('site-list')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    for (const key of ['alwaysBlocked', 'linkBypass']) {
        const opts = Array.from(sec.querySelectorAll(`input[name="rule-${key}"]`));
        expect(opts.map(o => o.value)).toEqual(['perSite', 'on', 'off']);
        expect(opts.map(o => o.parentElement.textContent)).toEqual(['Per site', 'Force on', 'Force off']);
        expect(opts.every(o => o.parentElement.classList.contains('seg-opt'))).toBe(true);
        expect(opts[0].checked).toBe(true);
    }
    const text = sec.textContent;
    expect(text).toContain('Ask before opening');
    expect(text).toContain('Skip the prompt for direct links');
    const hints = Array.from(sec.querySelectorAll('.hint')).map(h => h.textContent);
    expect(hints).toEqual([
        'On: every visit asks how long you want to stay. Off: the site is free to use and is only blocked during time limits.',
        'Opening a specific post or video from search or a chat skips the prompt. The homepage still asks. Only works on supported sites such as YouTube, Reddit and Instagram.',
    ]);
    expect(document.getElementById('panel-sites').textContent).not.toMatch(/—/);
});

test('global segmented control writes globalRules and disables the per-site switches', () => {
    const store = setup({ siteSettings: { 'example.com': { alwaysBlocked: false } } });
    pickRule('alwaysBlocked', 'off');
    expect(store.globalRules).toEqual({ alwaysBlocked: 'off' });
    for (const d of ['youtube.com', 'example.com']) {
        expect(abSwitch(d).disabled).toBe(true);
        expect(abSwitch(d).checked).toBe(false);
        expect(sub(d)).toBe('Free, blocked only by time limits');
    }
    expect(lbSwitch('youtube.com').disabled).toBe(false);

    pickRule('alwaysBlocked', 'on');
    expect(abSwitch('example.com').checked).toBe(true);
    expect(sub('example.com')).toBe('Asks before opening');

    pickRule('alwaysBlocked', 'perSite');
    expect(store.globalRules.alwaysBlocked).toBe('perSite');
    expect(abSwitch('example.com').disabled).toBe(false);
    expect(abSwitch('example.com').checked).toBe(false); // own value again
    expect(store.siteSettings).toEqual({ 'example.com': { alwaysBlocked: false } }); // untouched

    pickRule('linkBypass', 'on');
    expect(store.globalRules).toEqual({ alwaysBlocked: 'perSite', linkBypass: 'on' });
    expect(lbSwitch('youtube.com').disabled).toBe(true);
    expect(lbSwitch('youtube.com').checked).toBe(true);
    expect(abSwitch('youtube.com').disabled).toBe(false);
});

test('restores saved global rules', () => {
    setup({ globalRules: { alwaysBlocked: 'off', linkBypass: 'off' } });
    expect(document.querySelector('input[name="rule-alwaysBlocked"][value="off"]').checked).toBe(true);
    expect(document.querySelector('input[name="rule-linkBypass"][value="off"]').checked).toBe(true);
    expect(abSwitch('youtube.com').disabled).toBe(true);
    expect(lbSwitch('youtube.com').disabled).toBe(true);
});
