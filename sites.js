// sites.js — Built-in site catalog, shared by background (Chrome importScripts / Firefox
// background.scripts), options and content scripts. Pure data plus tiny helpers, no chrome.*
// calls, so it is unit-testable under jest.
//
// Keys are the getDomain() form of a host (www./m./mobile. stripped). `aliases` are other hosts
// that are the same site (youtu.be, twitter.com, old.reddit.com).
//
// Pattern lists are tested against URL.pathname, and also against pathname + search so a pattern
// may include a query (e.g. Facebook's /watch?v=). `content` is checked before `home`, so a
// URL that matches both (facebook.com/watch?v=1 vs /watch) is content.
//   home     doomscroll surfaces (feeds, front pages, search results)
//   content  a single item (video, post, thread); link bypass is only ever offered for these
//   contentId(url) -> stable id of the item, or null
//   countable  what a count limit counts on this site (only YouTube videos in v2.0)
//   shortForm  short-form kinds (background.js SHORT_FORM_KINDS) that belong to this site
//
// Ownership: spec 00 owns the shape, 07 may refine content patterns, 08 adds SHORT_FORM_HIDE.
(function (root) {
    function firstMatch(re, str, group = 1) {
        const m = re.exec(str);
        return m ? m[group] : null;
    }

    function youtubeVideoId(url) {
        // Mirrors background.js getYouTubeVideoId (plus /live/<id>).
        try {
            const u = new URL(url);
            if (u.hostname.includes('youtu.be')) {
                return u.pathname.slice(1).split('/')[0] || null;
            }
            if (u.hostname.includes('youtube.com')) {
                if (u.pathname.startsWith('/shorts/')) {
                    return u.pathname.split('/shorts/')[1].split('/')[0] || null;
                }
                if (u.pathname.startsWith('/live/')) {
                    return u.pathname.split('/live/')[1].split('/')[0] || null;
                }
                return u.searchParams.get('v');
            }
        } catch (e) {}
        return null;
    }

    function pathOf(url) {
        try { return new URL(url).pathname; } catch (e) { return ''; }
    }

    const SITES = {
        'youtube.com': {
            name: 'YouTube',
            aliases: ['youtu.be'],
            home: [/^\/$/, /^\/feed\//, /^\/results/, /^\/@[^/]+\/?$/],
            content: [/^\/watch$/, /^\/live\/[\w-]+/, /^\/shorts\/[\w-]+/, /^\/[\w-]{11}$/ /* youtu.be */],
            contentId: youtubeVideoId,
            countable: 'video',
            shortForm: ['youtubeShorts'],
        },
        'reddit.com': {
            name: 'Reddit',
            aliases: ['old.reddit.com', 'new.reddit.com'],
            home: [/^\/$/, /^\/r\/[^/]+\/?$/, /^\/(best|hot|new|top|rising|popular|all)\/?$/],
            content: [/^\/r\/[^/]+\/comments\/\w+/, /^\/comments\/\w+/, /^\/r\/[^/]+\/s\/\w+/],
            contentId: url => firstMatch(/\/comments\/(\w+)/, pathOf(url)),
        },
        'instagram.com': {
            name: 'Instagram',
            home: [/^\/$/, /^\/explore(\/|$)/, /^\/reels\/?$/],
            content: [/^\/(p|reel|tv)\/[\w-]+/],
            contentId: url => firstMatch(/^\/(?:p|reel|tv)\/([\w-]+)/, pathOf(url)),
            shortForm: ['instagramReels'],
        },
        'x.com': {
            name: 'X',
            aliases: ['twitter.com'],
            home: [/^\/$/, /^\/home/, /^\/explore/],
            content: [/^\/[^/]+\/status\/\d+/],
            contentId: url => firstMatch(/^\/[^/]+\/status\/(\d+)/, pathOf(url)),
        },
        'tiktok.com': {
            name: 'TikTok',
            home: [/^\/$/, /^\/foryou/, /^\/following/, /^\/explore/],
            content: [/^\/@[^/]+\/video\/\d+/],
            contentId: url => firstMatch(/^\/@[^/]+\/video\/(\d+)/, pathOf(url)),
            shortForm: ['tiktok'],
        },
        'facebook.com': {
            name: 'Facebook',
            home: [/^\/$/, /^\/home\.php/, /^\/watch\/?$/],
            content: [/^\/[^/]+\/posts\//, /^\/permalink\.php/, /^\/story\.php/, /^\/groups\/[^/]+\/posts\//,
                      /^\/watch\/?\?v=/ /* pathname+search */, /^\/share\//],
            contentId: null,
            shortForm: ['facebookReels'],
        },
        'twitch.tv': {
            name: 'Twitch',
            home: [/^\/$/, /^\/directory/],
            content: [/^\/videos\/\d+/, /^\/[^/]+\/clip\/[\w-]+/],
            contentId: url => {
                const p = pathOf(url);
                return firstMatch(/^\/videos\/(\d+)/, p) || firstMatch(/^\/[^/]+\/clip\/([\w-]+)/, p);
            },
        },
        'pinterest.com': {
            name: 'Pinterest',
            home: [/^\/$/, /^\/ideas/],
            content: [/^\/pin\/\d+/],
            contentId: url => firstMatch(/^\/pin\/(\d+)/, pathOf(url)),
        },
        'linkedin.com': {
            name: 'LinkedIn',
            home: [/^\/$/, /^\/feed\/?$/],
            content: [/^\/posts\//, /^\/feed\/update\//, /^\/pulse\//, /^\/jobs\/view\//],
            contentId: null,
        },
        'news.ycombinator.com': {
            name: 'Hacker News',
            home: [/^\/$/, /^\/news/, /^\/newest/, /^\/front/],
            content: [/^\/item$/ /* ?id= */],
            contentId: url => {
                try { return new URL(url).searchParams.get('id'); } catch (e) { return null; }
            },
        },
    };

    // alias host -> catalog key
    const ALIAS_INDEX = {};
    for (const [key, entry] of Object.entries(SITES)) {
        for (const alias of entry.aliases || []) ALIAS_INDEX[alias] = key;
    }

    function normalizeHost(host) {
        // Same stripping as background.js getDomain (kept separate: getDomain is not touched).
        return String(host || '').toLowerCase().replace(/^(www\.|m\.|mobile\.)/, '');
    }

    function keyFor(domain) {
        const d = normalizeHost(domain);
        if (!d) return null;
        if (SITES[d]) return d;
        if (ALIAS_INDEX[d]) return ALIAS_INDEX[d];
        return null;
    }

    function lookup(domain) {
        const key = keyFor(domain);
        return key ? SITES[key] : null;
    }

    function parseHttp(url) {
        try {
            const u = new URL(url);
            return /^https?:$/.test(u.protocol) ? u : null;
        } catch (e) { return null; }
    }

    function matchesAny(patterns, u) {
        const path = u.pathname;
        const pathSearch = u.pathname + u.search;
        return (patterns || []).some(re => re.test(path) || re.test(pathSearch));
    }

    // 'home' | 'content' | 'other' for a catalog site; null when the URL is not in the catalog.
    function classify(url) {
        const u = parseHttp(url);
        if (!u) return null;
        const entry = lookup(u.hostname);
        if (!entry) return null;
        if (matchesAny(entry.content, u)) return 'content';
        if (matchesAny(entry.home, u)) return 'home';
        return 'other';
    }

    function contentId(url) {
        const u = parseHttp(url);
        if (!u) return null;
        const entry = lookup(u.hostname);
        if (!entry || typeof entry.contentId !== 'function') return null;
        if (!matchesAny(entry.content, u)) return null;
        return entry.contentId(url) || null;
    }

    function isCountable(domain) {
        const entry = lookup(domain);
        return !!(entry && entry.countable);
    }

    function supportsLinkBypass(domain) {
        const entry = lookup(domain);
        return !!(entry && entry.content && entry.content.length > 0);
    }

    // --- SHORT_FORM_HIDE (spec 08) ---------------------------------------------------------
    // Cosmetic hiding of short-form entry points inside pages, per short-form kind. `css` are plain
    // selectors hidden with display:none (several strategies so one markup change does not break
    // all of them). `observer` rules need a text/path check, so shortform-hide.js evaluates them
    // in a MutationObserver: { selector, text?: RegExp (element text must match), path?: string
    // (location.pathname must start with it) }. Selectors written from the sites' markup as of
    // 2026-12; verify live in a browser and prune any that match nothing.
    const SHORT_FORM_HIDE = {
        youtubeShorts: {
            hosts: ['youtube.com'],
            css: [
                'ytd-guide-entry-renderer:has(a[title="Shorts"])',
                'ytd-mini-guide-entry-renderer[aria-label="Shorts"]',
                'ytd-reel-shelf-renderer',
                'ytd-rich-shelf-renderer[is-shorts]',
                'ytd-rich-section-renderer:has(ytd-rich-shelf-renderer[is-shorts])',
                'ytd-video-renderer:has(a[href^="/shorts/"])',
                'ytd-grid-video-renderer:has(a[href^="/shorts/"])',
                'ytd-rich-item-renderer:has(a[href^="/shorts/"])',
                'grid-shelf-view-model:has(a[href^="/shorts/"])',
                'ytm-shorts-lockup-view-model',
                'yt-tab-shape[tab-title="Shorts"]',
                'ytm-reel-shelf-renderer',
                'ytm-pivot-bar-item-renderer:has(.pivot-shorts)',
                'ytm-video-with-context-renderer:has(a[href^="/shorts/"])',
                'ytm-rich-section-renderer:has(ytm-reel-shelf-renderer)',
            ],
            observer: [{ selector: 'yt-chip-cloud-chip-renderer', text: /^\s*Shorts\s*$/i }],
        },
        instagramReels: {
            hosts: ['instagram.com'],
            css: [
                'a[href="/reels/"]',
                'a[href^="/reels/"]',
                'a:has(svg[aria-label="Reels"])',
                'a[href$="/reels/"]',
            ],
            observer: [{ selector: 'a[href^="/reel/"]', path: '/explore' }],
        },
        facebookReels: {
            hosts: ['facebook.com'],
            css: [
                'a[href*="/reel/"]',
                'a[aria-label="Reels"]',
                '[aria-label="Reels"][role="region"]',
                'a[href*="/reels/"]',
            ],
            observer: [],
        },
    };

    const api = { SITES, SHORT_FORM_HIDE, lookup, keyFor, classify, contentId, isCountable, supportsLinkBypass };
    root.WTBSites = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
