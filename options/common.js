// Shared helpers for every settings tab.


function getDomain(url) {
    try {
        if (!url.startsWith('http')) url = 'https://' + url;
        const hostname = new URL(url).hostname;
        // Must match background.js/prompt.js's own getDomain exactly — those strip m./mobile.
        // in addition to www. when matching a real navigation's hostname. A target site saved
        // here without this normalization (e.g. typing "m.youtube.com") could never match a
        // real navigation, since the actual traffic always gets normalized down to "youtube.com".
        return hostname.replace(/^(www\.|m\.|mobile\.)/, '');
    } catch (e) {
        return null;
    }
}

// Hard ceilings, mirrored from background.js (HARD_MAX_SESSION_MINUTES / _VIDEOS). The settings
// can lower them but never raise them; empty or invalid falls back to the ceiling.
const MAX_SESSION_MINUTES = 24 * 60;
const MAX_SESSION_VIDEOS = 100;

function clampSessionCap(value, hardMax) {
    const n = parseInt(value, 10);
    if (!Number.isFinite(n) || n <= 0) return hardMax;
    return Math.min(n, hardMax);
}


// Read a whole-number setting. Only an empty/invalid field falls back to the default:
// `parseInt(...) || fallback` also replaced a deliberate 0 (e.g. Extension Duration 0 =
// "no extend button") with the fallback, so saving 0 silently stored 30 again. Values below
// the field's minimum are raised to it.
function readIntSetting(id, fallback, min) {
    const n = parseInt(document.getElementById(id).value, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(n, min);
}


function showStatus(msg, type = 'success') {
    const status = document.getElementById('status');
    status.textContent = msg;
    status.className = type;
    setTimeout(() => { status.textContent = ''; status.className = ''; }, 2000);
}


function formatTime(hour, minute) {
    const period = hour >= 12 ? 'PM' : 'AM';
    const h = hour % 12 || 12;
    return `${h}:${String(minute).padStart(2, '0')} ${period}`;
}


function localDateKey(ms) {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}


// --- Tab switching ---
const TAB_KEYS = ['sites', 'config', 'limits', 'shorts', 'bypass'];
const HASH_ALIASES = { configuration: 'config', 'time-limits': 'limits', timelimits: 'limits' };

function selectTab(key, persist = true) {
    if (!TAB_KEYS.includes(key)) key = 'sites';
    TAB_KEYS.forEach(k => {
        const tab = document.getElementById('tab-' + k);
        const panel = document.getElementById('panel-' + k);
        if (!tab || !panel) return;
        const on = k === key;
        tab.setAttribute('aria-selected', on ? 'true' : 'false');
        tab.tabIndex = on ? 0 : -1;
        panel.hidden = !on;
    });
    if (persist) { try { localStorage.setItem('wtb.lastTab', key); } catch (e) { /* ignore */ } }
}

function initialTab() {
    const hash = (location.hash || '').replace('#', '').toLowerCase();
    const fromHash = HASH_ALIASES[hash] || hash;
    if (TAB_KEYS.includes(fromHash)) return fromHash;
    try {
        const saved = localStorage.getItem('wtb.lastTab');
        if (TAB_KEYS.includes(saved)) return saved;
    } catch (e) { /* ignore */ }
    return 'sites';
}

function initTabs() {
    const tabs = document.querySelectorAll('.tabs .tab');
    tabs.forEach((btn) => {
        btn.addEventListener('click', () => selectTab(btn.dataset.tab));
        btn.addEventListener('keydown', (e) => {
            if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
            const i = TAB_KEYS.indexOf(btn.dataset.tab);
            const next = TAB_KEYS[(i + (e.key === 'ArrowRight' ? 1 : TAB_KEYS.length - 1)) % TAB_KEYS.length];
            selectTab(next);
            const nb = document.getElementById('tab-' + next);
            if (nb) nb.focus();
        });
    });
    window.addEventListener('hashchange', () => selectTab(initialTab(), false));
    selectTab(initialTab(), false);
}


// --- Per-site settings (spec 06) ---
// Copy of background.js resolveSiteSettings: siteSettings[domain] = { alwaysBlocked, linkBypass }
// (missing = defaults); globalRules = { alwaysBlocked, linkBypass }, each 'perSite' | 'on' | 'off',
// where 'on'/'off' wins over every site's own value.
const SITE_DEFAULTS = Object.freeze({ alwaysBlocked: true, linkBypass: false });
const GLOBAL_RULE_KEYS = ['alwaysBlocked', 'linkBypass'];

function siteSupportsLinkBypass(domain) {
    return typeof WTBSites !== 'undefined' && !!WTBSites.supportsLinkBypass(domain);
}

function ownSiteSettings(domain, siteSettings) {
    const stored = (siteSettings && siteSettings[domain]) || {};
    const own = { ...SITE_DEFAULTS };
    for (const k of Object.keys(SITE_DEFAULTS)) if (typeof stored[k] === 'boolean') own[k] = stored[k];
    return own;
}

function globalRuleOf(globalRules, key) {
    const v = globalRules && globalRules[key];
    return v === 'on' || v === 'off' ? v : 'perSite';
}

function resolveSiteSettings(domain, data) {
    const d = data || {};
    const own = ownSiteSettings(domain, d.siteSettings);
    const g = k => { const r = globalRuleOf(d.globalRules, k); return r === 'on' ? true : r === 'off' ? false : own[k]; };
    return {
        alwaysBlocked: g('alwaysBlocked'),
        linkBypass: g('linkBypass') && siteSupportsLinkBypass(domain),
    };
}
