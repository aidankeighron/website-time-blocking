// shortform-hide.js: content script that hides short-form entry points (Shorts shelves, Reels
// tabs, ...) inside YouTube / Instagram / Facebook pages so they never tempt you. Cosmetic only:
// URL blocking is done by the background script. Rules live in sites.js (SHORT_FORM_HIDE).
//
// Hiding is active for a kind iff shortFormBlock[kind] && shortFormHide[kind] !== false.
(function (root) {
    const STYLE_ID = 'wtb-sf-hide';
    const ATTR = 'data-wtb-sf-hidden';

    function activeKinds(block, hide, hostname, rules) {
        const host = String(hostname || '').toLowerCase().replace(/^(www\.|m\.|mobile\.)/, '');
        return Object.keys(rules).filter(kind => {
            const r = rules[kind];
            return r.hosts.some(h => host === h || host.endsWith('.' + h))
                && !!(block && block[kind]) && !(hide && hide[kind] === false);
        });
    }

    function cssFor(kinds, rules) {
        const selectors = [];
        kinds.forEach(k => selectors.push(...rules[k].css));
        return selectors.length ? selectors.join(',\n') + ' { display: none !important; }' : '';
    }

    function observerRulesFor(kinds, rules) {
        const out = [];
        kinds.forEach(k => out.push(...(rules[k].observer || [])));
        return out;
    }

    function applyObserverRules(doc, rules, pathname) {
        rules.forEach(rule => {
            if (rule.path && !String(pathname).startsWith(rule.path)) return;
            doc.querySelectorAll(rule.selector).forEach(el => {
                if (rule.text && !rule.text.test(el.textContent || '')) return;
                el.setAttribute(ATTR, '');
            });
        });
    }

    function clearMarks(doc) {
        doc.querySelectorAll('[' + ATTR + ']').forEach(el => el.removeAttribute(ATTR));
    }

    const api = { activeKinds, cssFor, observerRulesFor, applyObserverRules, clearMarks, STYLE_ID, ATTR };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    root.WTBShortFormHide = api;

    // ---- Browser runtime ----
    if (typeof chrome === 'undefined' || !chrome.storage || !root.document || !root.WTBSites) return;
    const rules = root.WTBSites.SHORT_FORM_HIDE;
    let observer = null;
    let raf = 0;

    function update(items) {
        const doc = root.document;
        const kinds = activeKinds(items.shortFormBlock, items.shortFormHide, root.location.hostname, rules);
        let style = doc.getElementById(STYLE_ID);
        const css = cssFor(kinds, rules);
        if (css) {
            if (!style) {
                style = doc.createElement('style');
                style.id = STYLE_ID;
                (doc.head || doc.documentElement).appendChild(style);
            }
            if (style.textContent !== css) style.textContent = css;
        } else if (style) {
            style.remove();
        }
        const obsRules = observerRulesFor(kinds, rules);
        if (observer) { observer.disconnect(); observer = null; }
        clearMarks(doc);
        if (!obsRules.length) return;
        const run = () => { raf = 0; applyObserverRules(doc, obsRules, root.location.pathname); };
        run();
        observer = new MutationObserver(() => { if (!raf) raf = root.requestAnimationFrame(run); });
        observer.observe(doc.documentElement, { childList: true, subtree: true });
    }

    function load() {
        chrome.storage.local.get({ shortFormBlock: {}, shortFormHide: {} }, update);
    }
    load();
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area === 'local' && (changes.shortFormBlock || changes.shortFormHide)) load();
    });

    // Marked elements are hidden through the same stylesheet via the attribute selector.
    const markStyle = root.document.createElement('style');
    markStyle.textContent = '[' + ATTR + '] { display: none !important; }';
    (root.document.head || root.document.documentElement).appendChild(markStyle);
})(typeof globalThis !== 'undefined' ? globalThis : this);
