// Contract test for the popup sizing rules in options.css. Real layout is checked in
// tests/e2e/popup-layout.spec.js; this fast test stops the rules being deleted by accident.
const fs = require('fs');
const path = require('path');
const css = fs.readFileSync(path.join(__dirname, '..', 'options.css'), 'utf8');
const rule = (sel) => {
    const i = css.indexOf(sel + ' {');
    return i < 0 ? '' : css.slice(i, css.indexOf('}', i));
};

test('popup has one fixed width and height', () => {
    const r = rule('html.is-popup, html.is-popup body');
    expect(r).toMatch(/width:\s*480px/);
    expect(r).toMatch(/min-width:\s*480px/);
    expect(r).toMatch(/max-width:\s*480px/);
    expect(r).toMatch(/height:\s*600px/);
});

test('only the panel area scrolls, with a reserved scrollbar gutter', () => {
    const r = rule('html.is-popup .panels');
    expect(r).toMatch(/overflow-y:\s*auto/);
    expect(r).toMatch(/scrollbar-gutter:\s*stable/);
});

test('narrow screens (Firefox Android) switch the fixed box off', () => {
    expect(css).toMatch(/@media \(max-width: 480px\)[\s\S]*html\.is-popup[\s\S]*height:\s*auto/);
});

test('the manifest opens the popup with ?popup=1 and options.js adds the class', () => {
    const m = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'manifest.json'), 'utf8'));
    expect(m.action.default_popup).toBe('options.html?popup=1');
    expect(fs.readFileSync(path.join(__dirname, '..', 'options.js'), 'utf8')).toMatch(/popup=1[\s\S]*is-popup/);
});
