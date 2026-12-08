/**
 * @jest-environment jsdom
 */
const fs = require('fs');
const path = require('path');
const sites = require('../sites.js');
const sf = require('../shortform-hide.js');

const RULES = sites.SHORT_FORM_HIDE;
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', 'shortform', name), 'utf8');

function hiddenBySelectors(kinds) {
    const sels = kinds.flatMap(k => RULES[k].css);
    return Array.from(document.querySelectorAll('*')).filter(el => sels.some(s => { try { return el.matches(s); } catch (e) { return false; } })).map(el => el.id).filter(Boolean);
}

test('activeKinds requires block on, hide not false, and a matching host', () => {
    expect(sf.activeKinds({ youtubeShorts: true }, {}, 'www.youtube.com', RULES)).toEqual(['youtubeShorts']);
    expect(sf.activeKinds({ youtubeShorts: true }, { youtubeShorts: false }, 'youtube.com', RULES)).toEqual([]);
    expect(sf.activeKinds({}, {}, 'youtube.com', RULES)).toEqual([]);
    expect(sf.activeKinds({ youtubeShorts: true }, {}, 'reddit.com', RULES)).toEqual([]);
    expect(sf.activeKinds({ instagramReels: true }, {}, 'm.instagram.com', RULES)).toEqual(['instagramReels']);
});

test('YouTube selectors hide Shorts entries but not the player, home nav or normal videos', () => {
    document.body.innerHTML = fixture('youtube.html');
    const ids = hiddenBySelectors(['youtubeShorts']);
    expect(ids).toEqual(expect.arrayContaining(['nav-shorts', 'shelf', 'short-card']));
    expect(ids).not.toEqual(expect.arrayContaining(['nav-home']));
    expect(ids).not.toContain('video-card');
    expect(ids).not.toContain('player');
});

test('YouTube chip rule marks only the Shorts chip', () => {
    document.body.innerHTML = fixture('youtube.html');
    sf.applyObserverRules(document, sf.observerRulesFor(['youtubeShorts'], RULES), '/');
    expect(document.getElementById('chip-shorts').hasAttribute(sf.ATTR)).toBe(true);
    expect(document.getElementById('chip-music').hasAttribute(sf.ATTR)).toBe(false);
    sf.clearMarks(document);
    expect(document.querySelector('[' + sf.ATTR + ']')).toBeNull();
});

test('Instagram: Reels tab hidden; explore reel items only marked on /explore', () => {
    document.body.innerHTML = fixture('instagram.html');
    expect(hiddenBySelectors(['instagramReels'])).toContain('reels-tab');
    expect(hiddenBySelectors(['instagramReels'])).not.toContain('home-tab');
    const rules = sf.observerRulesFor(['instagramReels'], RULES);
    sf.applyObserverRules(document, rules, '/');
    expect(document.getElementById('reel-item').hasAttribute(sf.ATTR)).toBe(false);
    sf.applyObserverRules(document, rules, '/explore/');
    expect(document.getElementById('reel-item').hasAttribute(sf.ATTR)).toBe(true);
    expect(document.getElementById('post-item').hasAttribute(sf.ATTR)).toBe(false);
});

test('cssFor is empty when nothing is active', () => {
    expect(sf.cssFor([], RULES)).toBe('');
    expect(sf.cssFor(['youtubeShorts'], RULES)).toContain('display: none !important');
});

test('every catalog selector is syntactically valid', () => {
    Object.values(RULES).forEach(r => r.css.forEach(s => expect(() => document.createElement('div').matches(s)).not.toThrow()));
});
