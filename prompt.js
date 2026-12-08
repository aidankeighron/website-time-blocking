// Parse query parameters
const params = new URLSearchParams(window.location.search);

// When the extension redirects to a test-helper URL (https://playwright-ext-prompt.invalid/)
// instead of the real moz-extension:// page, chrome.storage.local and chrome.runtime are
// unavailable in the page context. Use the __extBridge exported by the content script instead.
// On real extension pages (_isExtPage), the normal extension APIs are used directly.
const _isExtPage = location.protocol === 'chrome-extension:' || location.protocol === 'moz-extension:';

function _storageGet(keys) {
    if (_isExtPage) return chrome.storage.local.get(keys);
    return new Promise(resolve => {
        (function poll() {
            if (window.__extBridge) return window.__extBridge('get', JSON.stringify(keys), r => resolve(JSON.parse(r)));
            setTimeout(poll, 50);
        })();
    });
}

function _sendMessage(msg) {
    if (_isExtPage) return new Promise(resolve => chrome.runtime.sendMessage(msg, resolve));
    return new Promise(resolve => {
        (function poll() {
            if (window.__extBridge) return window.__extBridge('sendMessage', JSON.stringify(msg), r => resolve(JSON.parse(r)));
            setTimeout(poll, 50);
        })();
    });
}
function _storageSet(data) {
    if (_isExtPage) return chrome.storage.local.set(data);
    return new Promise(resolve => {
        (function poll() {
            if (window.__extBridge) return window.__extBridge('set', JSON.stringify(data), () => resolve());
            setTimeout(poll, 50);
        })();
    });
}

// Input Delay setting, in seconds. Never-saved means the default (5s); a saved 0 stays 0.
const DEFAULT_INPUT_DELAY = 5;
function inputDelayOf(data) {
    const raw = data ? data.inputDelay : undefined;
    const n = Number(raw);
    return raw != null && Number.isFinite(n) && n >= 0 ? n : DEFAULT_INPUT_DELAY;
}

const intendedUrl = params.get('url');
const cooldownVal = params.get('cooldown');
const msgVal = params.get('msg');
// Use getDomain helper for consistency with background.js
const hostname = intendedUrl ? new URL(intendedUrl).hostname : 'Unknown';

// Replace state to avoid adding to history if possible, or at least mark this entry
if (window.history.replaceState) {
    window.history.replaceState(null, '', window.location.href);
}

function getDomain(url) {
    try {
        const hostname = new URL(url).hostname.replace(/^(www\.|m\.|mobile\.)/, '');
        // Must match background.js's getDomain exactly, including the youtu.be alias — this is
        // what's used to look up the right activeSessions/cooldowns entry for a youtu.be intent.
        if (hostname === 'youtu.be') return 'youtube.com';
        return hostname;
    } catch (e) {
        return null;
    }
}

document.getElementById('target-site-display').textContent = `Accessing: ${hostname}`;

// Rotating tips shown at the bottom of every blocking screen
const TIPS = [
    { text: 'Tip: Use Duration mode to set a timer, the site blocks when time runs out.' },
    { text: 'Tip: Count mode on YouTube lets you limit yourself to a set number of videos.' },
    { text: 'Tip: Scheduled Limits block sites during specific hours, like a daily focus window.' },
    { text: 'Tip: Emergency passes (Settings, Bypass tab) lift any block for a few minutes, a few times a week.' },
    { text: 'Tip: "Finish Video/Post" lets you wrap up what you were watching before locking out.' },
    { text: 'Tip: Input Delay adds a pause before you can confirm, a moment to reconsider.' },
    { text: 'Tip: Add multiple sites to the block list and manage them all from Settings.' },
    { text: 'Tip: Open Settings to adjust cooldown length and input delay.' },
    { text: 'Tip: Block YouTube Shorts, Reels and TikTok in the Shorts tab of Settings. You can hide their links on the page too.' },
    { text: 'Tip: Set a Max Session Length in Settings, longer durations get trimmed down to it.' },
    { text: 'Tip: Set Max Count per Session in Settings to cap how many videos a Count session allows.' },
    { text: 'Tip: During a Scheduled Limit, duration sessions are trimmed to the time you have left.' },
    { text: 'Tip: A Scheduled Limit can be All day, and can cover just the sites you choose.' },
    { text: 'Tip: Turn on Bypass when opened from a link for a site, so a link to one post or video skips this screen. The homepage still asks.' },
    { text: 'Tip: Turn off Ask before opening for a site to use it freely, blocked only by your time limits.' },
    { text: 'Tip: Morning Blocking keeps target sites closed for a while after you first browse each morning.' },
    { text: 'Tip: Changed your mind? Close Tab is always there, even while the input delay counts down.' },
    { text: 'Connect Half Full to make limits conditional on your task list.', hf: true },
    { text: 'Half Full is a task manager, when tasks are done, your limits can lift automatically.', hf: true },
    { text: 'Earn your screen time: link Half Full so limits lift once your tasks are checked off.', hf: true },
];

function appendTipBar() {
    if (document.getElementById('tip-bar')) return;
    const tip = TIPS[Math.floor(Math.random() * TIPS.length)];
    const bar = document.createElement('div');
    bar.id = 'tip-bar';
    if (tip.hf) {
        const logo = document.createElement('img');
        logo.src = 'icons/half-full-logo.png';
        logo.alt = 'Half Full';
        logo.className = 'tip-logo';
        bar.appendChild(logo);
    }
    const text = document.createElement('span');
    text.textContent = tip.text;
    bar.appendChild(text);
    if (tip.hf) {
        const link = document.createElement('a');
        link.href = 'https://halffull.pro';
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = 'Learn more →';
        link.className = 'tip-link';
        bar.appendChild(link);
    }
    document.body.appendChild(bar);
}

// True once this tab has committed to leaving the block screen. Several independent things can
// decide "navigate to intendedUrl now" (a session picker's own submit response, the cooldown
// countdown hitting zero, and — since watchStorageForDomain was added — a reactive storage
// change noticing the same session becoming active from a completely different trigger). Without
// this guard, two of those firing close together race two location.replace calls against each
// other, aborting the first navigation (net::ERR_ABORTED) instead of just being a harmless no-op.
let navigating = false;
function navigateToSite() {
    if (navigating) return;
    navigating = true;
    window.location.replace(intendedUrl);
}

// --- Close Tab ---
// A quiet way out on every block screen: never held back by the input delay. The background
// closes the tab (extension pages can't reliably window.close() a tab they didn't open);
// window.close() is only a fallback.
const CLOSE_TAB_HTML = '<button id="close-tab-btn" type="button">Close Tab</button>';
// Placeholder for the shared emergency override section (see renderEmergencySection). Defined
// before init() runs: the short-form screen renders synchronously from it.
const EMERGENCY_SECTION_HTML = '<div id="emergency-section" class="extension-section emergency-section" hidden></div>';

function wireCloseTabButton() {
    const btn = document.getElementById('close-tab-btn');
    if (!btn) return;
    btn.onclick = async () => {
        btn.disabled = true;
        const r = await _sendMessage({ action: 'closeTab' }).catch(() => null);
        if (!r || !r.success) {
            window.close();
            btn.disabled = false;
        }
    };
}

// Main Logic: Check status immediately
init();

function formatTimeLocal(hour, minute) {
    const period = hour >= 12 ? 'PM' : 'AM';
    const h = hour % 12 || 12;
    return `${h}:${String(minute).padStart(2, '0')} ${period}`;
}

// Escapes text interpolated into an innerHTML template. Needed specifically for Half Full
// pattern names — those come from the user's own Firestore data (effectively externally
// controlled from this extension's point of view) and get built into a template string. MV3's
// CSP blocks inline script execution either way, but this stops arbitrary markup/links from
// rendering on the block screen.
function escapeHtml(str) {
    const div = document.createElement('div');
    div.textContent = str == null ? '' : String(str);
    return div.innerHTML;
}

const SCHEDULED_LIMIT_DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function formatScheduledLimitDaysLocal(days) {
    if (!days || days.length === 0) return 'selected days';
    if (days.length === 7) return 'every day';
    return [...days].sort((a, b) => a - b).map(d => SCHEDULED_LIMIT_DAY_NAMES[d]).join(', ');
}

async function showScheduledLimitBlockUI(limitId) {
    const data = await _storageGet({ scheduledLimits: [] });
    const entry = data.scheduledLimits.find(e => e.id === limitId);
    const hfPattern = entry && entry.halfFullPattern;

    let detailHtml;
    if (entry) {
        // All-day limits run 4:00 AM -> 4:00 AM (background.js ALL_DAY_BOUNDARY_HOUR).
        const allDay = !!entry.allDay;
        const startStr = allDay ? formatTimeLocal(4, 0) : formatTimeLocal(entry.startHour, entry.startMinute);
        const endStr   = allDay ? formatTimeLocal(4, 0) : formatTimeLocal(entry.endHour, entry.endMinute);
        const isOvernight = (entry.endHour * 60 + entry.endMinute) <= (entry.startHour * 60 + entry.startMinute);
        const whenStr = allDay ? `All day (resets ${endStr})` : `${startStr} – ${endStr}${isOvernight ? ' (overnight)' : ''}`;
        const hasMinutes = typeof entry.limitMinutes === 'number' && entry.limitMinutes > 0;
        const hasCount = entry.limitMinutes !== 0 && typeof entry.limitCount === 'number' && entry.limitCount > 0;
        const reason = params.get('reason') || (entry.limitMinutes === 0 ? 'block' : hasMinutes ? 'time' : 'count');
        let reasonLine;
        if (entry.limitMinutes === 0 || reason === 'block') {
            reasonLine = 'This window is fully blocked, no browsing time is allowed.';
        } else if (hasMinutes && hasCount) {
            reasonLine = `${entry.limitMinutes} min or count ${entry.limitCount}: ${reason === 'count' ? 'count' : 'time'} used up.`;
        } else if (hasCount) {
            reasonLine = `Count limit used up (${entry.limitCount} of ${entry.limitCount}).`;
        } else {
            reasonLine = `${entry.limitMinutes}-minute limit used up.`;
        }
        const scopeStr = Array.isArray(entry.sites) && entry.sites.length
            ? `${entry.sites.map(escapeHtml).join(', ')} ${entry.sites.length > 1 ? 'are' : 'is'}`
            : 'All target sites are';
        const waitLine = hfPattern
            ? `This lifts as soon as you finish the "${escapeHtml(hfPattern.pattern)}" task(s) in Half Full — or waits until ${endStr}, whichever comes first.`
            : `This is not a countdown you can wait out early, access resumes at ${endStr}.`;
        detailHtml = `
            <div class="time-range-block-info">
                <p><strong>${formatScheduledLimitDaysLocal(entry.days)} · ${whenStr}</strong></p>
                <p>${reasonLine}</p>
                <p class="small-text">${waitLine}</p>
                <p class="small-text">${scopeStr} blocked until then. Only an emergency override can lift this early.</p>
            </div>
            ${hfPattern ? `
            <div class="extension-section">
                <button id="hf-recheck-btn">Finished? Check again</button>
            </div>` : ''}`;
    } else {
        detailHtml = `
            <div class="time-range-block-info">
                <p>A scheduled limit is active.</p>
                <p class="small-text">This is not a countdown you can wait out early, access resumes when this window ends.</p>
                <p class="small-text">All target sites are blocked until then. Only an emergency override can lift this early.</p>
            </div>`;
    }

    document.body.innerHTML = `
        <div class="container">
            <h1 class="scheduled-limit-block-title">Access Blocked (Scheduled Limit)</h1>
            <p id="target-site-display">You are trying to access ${escapeHtml(hostname)}</p>
            ${detailHtml}
            ${EMERGENCY_SECTION_HTML}
            ${CLOSE_TAB_HTML}
        </div>
    ` + '<link rel="stylesheet" href="prompt.css">';
    wireCloseTabButton();
    renderEmergencySection(document.getElementById('emergency-section'), { delay: await loadInputDelay() });

    if (hfPattern) {
        const recheckBtn = document.getElementById('hf-recheck-btn');
        recheckBtn.addEventListener('click', async () => {
            recheckBtn.disabled = true;
            recheckBtn.textContent = 'Checking…';
            await _sendMessage({ action: 'refreshHalfFullCache' });
            navigateToSite();
        });
    }
}

// --- Morning Blocking ---
// Full block for the first minutes after the day's first browsing (see background.js). The end
// time comes from the background so it always reflects the current settings.
async function showMorningBlockUI() {
    const state = await _sendMessage({ action: 'getMorningBlock' }).catch(() => null);
    if (!state || !(state.endTime > Date.now())) {
        // Already over (or switched off): let the real access check decide.
        navigateToSite();
        return;
    }
    let endTime = state.endTime;
    const minutesLeft = () => Math.max(1, Math.ceil((endTime - Date.now()) / 60000));
    const untilText = () => {
        const d = new Date(endTime);
        return formatTimeLocal(d.getHours(), d.getMinutes());
    };

    document.body.innerHTML = `
        <div class="container">
            <h1 class="morning-block-title">Morning Block Active</h1>
            <p id="target-site-display">You are trying to access ${escapeHtml(hostname)}</p>
            <div class="time-range-block-info">
                <p><strong>Unlocks in <span id="mb-timer">${minutesLeft()}</span> min</strong>, at <span id="mb-until">${untilText()}</span>.</p>
                <p class="small-text">Give your morning a head start. All target sites are blocked until then. Only an emergency override can lift this early.</p>
            </div>
            <div id="reminder" class="reminder" hidden></div>
            ${EMERGENCY_SECTION_HTML}
            ${CLOSE_TAB_HTML}
        </div>
    ` + '<link rel="stylesheet" href="prompt.css">';
    wireCloseTabButton();
    showReminder(currentDomain());
    renderEmergencySection(document.getElementById('emergency-section'), { delay: await loadInputDelay() });

    const timerEl = document.getElementById('mb-timer');
    const untilEl = document.getElementById('mb-until');
    const interval = setInterval(() => {
        if (endTime - Date.now() <= 0) {
            clearInterval(interval);
            navigateToSite();
            return;
        }
        timerEl.textContent = minutesLeft();
    }, 1000);

    // Settings changed (switched off, fewer minutes, earlier end time): re-ask the background.
    if (_isExtPage && chrome.storage && chrome.storage.onChanged) {
        chrome.storage.onChanged.addListener(async (changes, namespace) => {
            if (namespace !== 'local' || navigating) return;
            if (!Object.keys(changes).some(k => k.startsWith('morningBlock'))) return;
            const fresh = await _sendMessage({ action: 'getMorningBlock' }).catch(() => null);
            if (!fresh || !(fresh.endTime > Date.now())) {
                clearInterval(interval);
                navigateToSite();
                return;
            }
            endTime = fresh.endTime;
            timerEl.textContent = minutesLeft();
            untilEl.textContent = untilText();
        });
    }
}

// --- Short-form content block ---
// An outright block chosen in Settings (no session gets past it; an emergency override does).
// Offers a way back to the platform's regular home page, which then goes through the usual checks.
// A function, not a top-level const: init() runs near the top of this file, before later
// top-level consts are initialized, and this screen renders synchronously from it.
function shortFormInfo(kind) {
    const INFO = {
        youtubeShorts:  { name: 'YouTube Shorts',  home: 'https://www.youtube.com/',   homeLabel: 'Go to YouTube Home' },
        instagramReels: { name: 'Instagram Reels', home: 'https://www.instagram.com/', homeLabel: 'Go to Instagram Home' },
        facebookReels:  { name: 'Facebook Reels',  home: 'https://www.facebook.com/',  homeLabel: 'Go to Facebook Home' },
        tiktok:         { name: 'TikTok',          home: null },
    };
    return INFO[kind] || null;
}

function showShortFormBlockUI(kind) {
    const info = shortFormInfo(kind) || { name: 'Short-form content', home: null };
    document.body.innerHTML = `
        <div class="container">
            <h1 class="short-form-block-title">${escapeHtml(info.name)} Blocked</h1>
            <p id="target-site-display">You are trying to access ${escapeHtml(hostname)}</p>
            <div class="time-range-block-info">
                <p><strong>${escapeHtml(info.name)} ${kind === 'tiktok' ? 'is' : 'are'} blocked in Settings.</strong></p>
                <p class="small-text">Short-form feeds are built to keep you scrolling. This block has no timer. Only an emergency override can lift this early.</p>
            </div>
            ${info.home ? `<div class="extension-section"><button id="short-form-home-btn">${escapeHtml(info.homeLabel)}</button></div>` : ''}
            ${EMERGENCY_SECTION_HTML}
            ${CLOSE_TAB_HTML}
        </div>
    ` + '<link rel="stylesheet" href="prompt.css">';
    wireCloseTabButton();
    loadInputDelay().then(delay => renderEmergencySection(document.getElementById('emergency-section'), { delay }));
    const homeBtn = document.getElementById('short-form-home-btn');
    if (homeBtn) {
        homeBtn.addEventListener('click', () => {
            navigating = true;
            window.location.replace(info.home);
        });
    }
}

async function init() {
    // An emergency grant for this domain (made here or in another tab) sends every block
    // screen through to the site (spec 03, path l).
    watchGrantsForDomain(currentDomain());

    if (msgVal === 'SHORT_FORM') {
        showShortFormBlockUI(params.get('kind'));
        appendTipBar();
        return;
    }

    if (msgVal === 'MORNING_BLOCK') {
        await showMorningBlockUI();
        appendTipBar();
        return;
    }

    // Handle scheduled limits before any other UI (highest priority — a full block or an
    // exhausted usage cap overrides even an active session).
    if (msgVal === 'SCHEDULED_LIMIT') {
        const limitId = params.get('limitId');
        await showScheduledLimitBlockUI(limitId);
        appendTipBar();
        return;
    }

    const data = await _storageGet(['cooldowns', 'inputDelay', 'activeSessions']);
    // Normalize domain to match storage key
    const domain = intendedUrl ? getDomain(intendedUrl) : (hostname !== 'Unknown' ? getDomain('http://' + hostname) : null);
    
    if (!domain) {
        setupNormalUI();
        return;
    }
    const now = Date.now();
    // Check Cooldown in Storage (Priority UI check)
    if (data.cooldowns && data.cooldowns[domain]) {
        // New structure: { startTime, duration }
        // Fallback for migration if old number exists
        let endTime;
        if (typeof data.cooldowns[domain] === 'number') {
             endTime = data.cooldowns[domain];
        } else {
             const { startTime, duration } = data.cooldowns[domain];
             endTime = startTime + duration;
        }

        if (endTime > now) {
            const delay = inputDelayOf(data);
            renderCooldownUI(endTime, data.cooldowns[domain], delay);
            watchStorageForDomain(domain);
            return;
        }
    }
    
    // If URL param says cooldown but storage doesn't (weird sync issue), trust params or storage? storage is source of truth.
    // If param says cooldown=5 but storage says expired, we should probably check storage.
    // But for responsiveness, let's trust storage.
    // If NO cooldown in storage, proceed to normal UI.

    if (msgVal) {
        document.getElementById('error-msg').textContent = decodeURIComponent(msgVal);
    }

    const delay = inputDelayOf(data);

    // Check if we already have an active session for this domain.
    // If we do, redirect immediately (handles 'back' button and any spurious re-redirects).
    if (followActiveSessionIfGranting(data.activeSessions, domain)) return;

    setupNormalUI(delay);
    appendTipBar();
    showReminder(domain);
    showActiveLimit();
    watchStorageForDomain(domain);
}

// --- Session caps ---
// Mirrors background.js's getSessionCaps. Background is the source of truth (it trims every
// startSession request itself); this copy just lets the picker show the active limit and trim
// the typed number in place, so what the user sees matches what they'll get.
const DEFAULT_SESSION_CAPS = { maxMinutes: 1440, maxVideos: 100, durationCapMinutes: 1440, limits: [] };
let sessionCapsPromise = null;

function loadSessionCaps() {
    if (!sessionCapsPromise) {
        sessionCapsPromise = _sendMessage({ action: 'getSessionCaps', domain: currentDomain() })
            .then(caps => (caps && typeof caps.durationCapMinutes === 'number') ? caps : DEFAULT_SESSION_CAPS)
            .catch(() => DEFAULT_SESSION_CAPS);
    }
    return sessionCapsPromise;
}

// Count sessions are capped by Max Videos and by any active count limit (background countCap).
function countCapOf(caps) {
    return typeof caps.countCap === 'number' ? caps.countCap : caps.maxVideos;
}

function clampInputValue(input, max) {
    const n = parseInt(input.value, 10);
    if (Number.isFinite(n) && n > max) input.value = String(max);
}

async function showActiveLimit() {
    const caps = await loadSessionCaps();
    const durationInput = document.getElementById('duration-input');
    const countInput = document.getElementById('count-input');
    if (durationInput) {
        durationInput.max = String(caps.durationCapMinutes);
        clampInputValue(durationInput, caps.durationCapMinutes);
    }
    if (countInput) {
        countInput.max = String(countCapOf(caps));
        clampInputValue(countInput, countCapOf(caps));
    }

    const box = document.getElementById('active-limit');
    if (!box || !caps.limits || caps.limits.length === 0) return;
    box.innerHTML = '';
    const title = document.createElement('p');
    title.className = 'active-limit-title';
    title.textContent = caps.limits.length > 1 ? 'Scheduled limits active' : 'Scheduled limit active';
    box.appendChild(title);
    caps.limits.forEach(l => {
        const line = document.createElement('p');
        const parts = [];
        if (l.limitMinutes) parts.push(`${l.remainingMinutes} of ${l.limitMinutes} min`);
        if (l.limitCount) parts.push(`count ${l.remainingCount} of ${l.limitCount}`);
        line.textContent = `${parts.join(' or ')} left, until ${formatTimeLocal(l.endHour, l.endMinute)}.`;
        box.appendChild(line);
    });
    if (caps.limits.some(l => l.capsDuration)) {
        const note = document.createElement('p');
        note.className = 'small-text';
        note.textContent = `Duration sessions max out at ${caps.durationCapMinutes} min.`;
        box.appendChild(note);
    }
    box.hidden = false;
}

function currentDomain() {
    return intendedUrl ? getDomain(intendedUrl) : (hostname !== 'Unknown' ? getDomain('http://' + hostname) : null);
}

// --- Intervention Reminders ---
// One of the user's own reminders, drawn once per page load (shuffle bag, see reminders.js)
// and kept for any later re-render of this same page (e.g. the cooldown screen re-rendering
// after another tab changes the cooldown), so a re-render doesn't skip through the deck or
// count as another visit.
let reminderPromise = null;

function loadReminder(domain) {
    if (reminderPromise) return reminderPromise;
    reminderPromise = (async () => {
        if (typeof WTBReminders === 'undefined' || !domain) return null;
        const data = await _storageGet({ remindersEnabled: false, reminders: [], reminderDeck: [], reminderLast: null, reminderVisits: null });
        if (!data.remindersEnabled) return null;
        const list = (data.reminders || []).filter(r => typeof r === 'string' && r.trim());
        if (list.length === 0) return null;
        const visits = WTBReminders.bumpVisits(data.reminderVisits, domain);
        const { text, deck } = WTBReminders.drawReminder(list, data.reminderDeck, data.reminderLast);
        await _storageSet({ reminderDeck: deck, reminderLast: text, reminderVisits: visits });
        return { text: WTBReminders.fillTags(text, { site: domain, visits: visits.counts[domain] }) };
    })().catch(() => null);
    return reminderPromise;
}

// Shown as plain text, all at once: no reveal animation.
async function showReminder(domain) {
    const r = await loadReminder(domain);
    const box = document.getElementById('reminder');
    if (!r || !box) return;
    box.innerHTML = '';
    const quote = document.createElement('p');
    quote.className = 'reminder-text';
    quote.textContent = r.text;
    box.appendChild(quote);
    box.hidden = false;
}

// True (and navigates) if activeSessions[domain] currently grants access — shared between the
// initial render and the live storage-reconciliation path below.
function followActiveSessionIfGranting(activeSessions, domain) {
    const session = activeSessions && activeSessions[domain];
    if (!session) return false;
    const now = Date.now();
    if (session.type === 'duration' && session.endTime > now) {
        navigateToSite();
        return true;
    } else if (session.type === 'count' && (!session.cooldownEndTime || session.cooldownEndTime < now)) {
        if ((session.videosWatched || 0) < session.targetCount) {
            navigateToSite();
            return true;
        }
    } else if (session.type === 'single_url' && session.origin === 'linkBypass') {
        // Spec 07: a link-bypass grant belongs to the tab that followed the link. Following it
        // here would navigate this tab to a different item, which ends that grant.
        return false;
    } else if (session.type === 'single_url' || session.type === 'free') {
        // 'free' (spec 06): the site is limits-only. If it has since been set back to Always
        // blocked, the background drops the free session on this navigation and shows the picker.
        navigateToSite();
        return true;
    }
    return false;
}

// endTime of the cooldown currently rendered on screen (if any), so reconcileWithStorage can
// tell "cooldown changed, re-render" apart from "same cooldown, unrelated storage write."
let renderedCooldownEndTime = null;

// Emergency Override status from the background:
// { emergency: { enabled, minutes, perWeek, used, remaining, weekKey }, extend: { enabled, seconds } }.
// Fetched fresh on every render: a use spent in another tab must show up here.
// A function, not a top-level const: init() runs before later top-level consts are initialized.
function overrideOff() {
    return { emergency: { enabled: false, minutes: 0, perWeek: 0, used: 0, remaining: 0 }, extend: { enabled: false, seconds: 0 } };
}
function loadOverrideStatus() {
    return _sendMessage({ action: 'getOverrideStatus' })
        .then(st => (st && st.emergency && st.extend) ? st : overrideOff())
        .catch(() => overrideOff());
}

async function loadInputDelay() {
    const data = await _storageGet(['inputDelay']).catch(() => ({}));
    return inputDelayOf(data);
}

// --- Emergency override section (spec 03) ---
// One renderer shared by every block screen (short-form, scheduled limit, morning, cooldown).
// Screens put EMERGENCY_SECTION_HTML (defined above init()) where the section goes and call
// renderEmergencySection.

// `status` is optional (the cooldown screen already fetched it). The button is held back by the
// input delay like the other bypass buttons. Clicking spends one of the week's passes (the
// background decides the length) and goes through to the site; on failure the section is
// re-rendered from fresh status.
async function renderEmergencySection(container, { delay = 0, status = null } = {}) {
    if (!container) return;
    const st = status || await loadOverrideStatus();
    const e = st.emergency;
    if (!container.isConnected || navigating) return;
    container.innerHTML = '';
    container.hidden = false;

    if (!e.enabled) {
        const link = document.createElement('a');
        link.href = '#';
        link.id = 'emergency-settings-link';
        link.className = 'small-text override-note override-settings-link';
        link.textContent = 'Emergency overrides are off · turn on in Settings';
        link.addEventListener('click', (ev) => {
            ev.preventDefault();
            _sendMessage({ action: 'openBypassSettings' }).catch(() => {});
        });
        container.appendChild(link);
        return;
    }

    const note = document.createElement('p');
    note.className = 'small-text override-note';
    if (e.remaining <= 0) {
        note.textContent = 'No emergency overrides left this week. They reset on Monday.';
        container.appendChild(note);
        return;
    }

    const label = `Emergency override · ${e.minutes} min`;
    const btn = document.createElement('button');
    btn.id = 'emergency-btn';
    btn.type = 'button';
    note.textContent = `${e.remaining} of ${e.perWeek} emergency override${e.perWeek === 1 ? '' : 's'} left this week.`;
    container.appendChild(btn);
    container.appendChild(note);

    if (delay > 0) {
        btn.disabled = true;
        let timeLeft = delay;
        btn.textContent = `Wait ${timeLeft}...`;
        const timer = setInterval(() => {
            timeLeft--;
            if (!btn.isConnected) { clearInterval(timer); return; }
            if (timeLeft <= 0) {
                clearInterval(timer);
                btn.disabled = false;
                btn.textContent = label;
            } else {
                btn.textContent = `Wait ${timeLeft}...`;
            }
        }, 1000);
    } else {
        btn.textContent = label;
    }

    btn.addEventListener('click', async () => {
        btn.disabled = true;
        const r = await _sendMessage({ action: 'useEmergencyOverride', url: intendedUrl }).catch(() => null);
        if (r && r.success) {
            navigateToSite();
        } else {
            renderEmergencySection(container, { delay: 0 });
        }
    });
}

// Follows an active emergency grant for `domain` through to the site: checked once now (e.g.
// after Back) and again on every overrideGrants change (a pass used in another tab).
function grantIsActive(grants, domain) {
    const g = grants && grants[domain];
    return !!g && typeof g.endTime === 'number' && Date.now() < g.endTime;
}

function watchGrantsForDomain(domain) {
    if (!domain) return;
    _storageGet(['overrideGrants']).then(data => {
        if (grantIsActive(data && data.overrideGrants, domain)) navigateToSite();
    }).catch(() => {});
    if (!_isExtPage || !chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== 'local' || navigating || !changes.overrideGrants) return;
        if (grantIsActive(changes.overrideGrants.newValue, domain)) navigateToSite();
    });
}

async function renderCooldownUI(endTime, cooldownInfo, delay) {
    renderedCooldownEndTime = endTime;
    // Keep the address bar consistent with what background.js's own cooldown redirect would
    // have produced (?cooldown=<minutesLeft>) — this tab is reconciling itself into that same
    // state without an actual redirect, and the query param is otherwise the only visible record
    // of why this tab is showing a cooldown (e.g. across a manual reload).
    if (window.history.replaceState) {
        const minutesLeft = Math.ceil((endTime - Date.now()) / 60000);
        const u = new URL(window.location.href);
        u.searchParams.set('cooldown', minutesLeft);
        u.searchParams.delete('msg');
        window.history.replaceState(null, '', u.toString());
    }
    const overrides = await loadOverrideStatus();
    if (renderedCooldownEndTime !== endTime || navigating) return; // a newer render took over
    showCooldownUI(endTime, cooldownInfo, delay, overrides);
    appendTipBar();
    showReminder(currentDomain());
}

// This page renders once from a storage snapshot and otherwise only updates itself via its own
// countdown timer (see showCooldownUI) — it has no way to notice a cooldown/session change made
// by ANOTHER tab (e.g. a sibling tab starting a fresh session for the same domain, or a cooldown
// being extended/finished elsewhere) until its own timer happens to expire or the user manually
// reloads. Reacting to storage.onChanged closes that gap: a tab left sitting on this screen
// stays in sync with whatever the rest of the extension just decided for this domain.
function watchStorageForDomain(domain) {
    if (!_isExtPage || !chrome.storage || !chrome.storage.onChanged) return;
    chrome.storage.onChanged.addListener((changes, namespace) => {
        if (namespace !== 'local') return;
        if (!changes.cooldowns && !changes.activeSessions) return;
        reconcileWithStorage(domain).catch(() => {});
    });
}

async function reconcileWithStorage(domain, forceRender = false) {
    if (navigating) return; // already leaving the block screen via some other trigger
    const data = await _storageGet(['cooldowns', 'activeSessions', 'inputDelay']);
    const now = Date.now();

    if (data.cooldowns && data.cooldowns[domain]) {
        const c = data.cooldowns[domain];
        const endTime = typeof c === 'number' ? c : c.startTime + c.duration;
        if (endTime > now) {
            if (forceRender || renderedCooldownEndTime !== endTime) {
                const delay = inputDelayOf(data);
                renderCooldownUI(endTime, c, delay);
            }
            return;
        }
    }

    // No active cooldown (anymore). If a session now grants access, follow it through
    // immediately instead of leaving this tab stuck on a stale cooldown/picker screen.
    followActiveSessionIfGranting(data.activeSessions, domain);
}

function isSpecificContent(url) {
    if (!url) return false;
    try {
        const u = new URL(url);
        // youtu.be short links carry the video ID in the path, not a `v` query param — without
        // this branch "Finish Video" never appears for a youtu.be link (mirrors the same fix in
        // background.js's getYouTubeVideoId).
        if (u.hostname.includes('youtu.be')) {
            if (u.pathname.length > 1) return true;
        } else if (u.hostname.includes('youtube.com')) {
            if (u.pathname.startsWith('/shorts/')) return true;
            if (u.searchParams.get('v')) return true;
        }
        if (u.hostname.includes('reddit.com')) {
            if (u.pathname.match(/\/r\/[\w-]+\/comments\/[\w]+\/?/)) return true;
        }
        if (u.hostname.includes('instagram.com')) {
            if (u.pathname.match(/\/(p|reel|tv)\/[\w-]+\/?/)) return true;
        }
    } catch(e) {}
    return false;
}

function showCooldownUI(endTime, cooldownInfo, delay = 0, overrides = overrideOff()) {
    const minutesLeft = Math.ceil((endTime - Date.now()) / 60000);

    // Quick extend (seconds, duration cooldowns only) has its own switch; emergency passes are
    // rendered by the shared emergency section below.
    const canExtend = overrides.extend.enabled && cooldownInfo.originalType === 'duration' && overrides.extend.seconds > 0;
    const canFinish = isSpecificContent(intendedUrl);

    const extendLabel = `Use for ${overrides.extend.seconds}s`;
    const finishLabel = 'Finish Video/Post';

    // [id, label] of every bypass button, in display order.
    const bypassButtons = [];
    if (canExtend) bypassButtons.push(['extend-btn', extendLabel]);
    if (canFinish) bypassButtons.push(['finish-btn', finishLabel]);

    let bypassHtml = '';
    if (bypassButtons.length > 0) {
        bypassHtml = `
            <div class="extension-section">
                ${bypassButtons.map(([id]) => `<button id="${id}" disabled>${delay > 0 ? `Wait ${delay}...` : ''}</button>`).join('')}
            </div>`;
    }

    document.body.innerHTML = `
        <div class="container">
            <h1 class="cooldown-title">Cooldown Active</h1>
            <p>You cannot access ${escapeHtml(hostname)} for another <span id="cd-timer">${minutesLeft}</span> minutes.</p>
            <p class="small-text">Go do something else!</p>
            <div id="reminder" class="reminder" hidden></div>
            ${bypassHtml}
            ${EMERGENCY_SECTION_HTML}
            ${CLOSE_TAB_HTML}
        </div>
    ` + '<link rel="stylesheet" href="prompt.css">';
    wireCloseTabButton();
    renderEmergencySection(document.getElementById('emergency-section'), { delay, status: overrides });

    const buttons = bypassButtons.map(([id, label]) => {
        const el = document.getElementById(id);
        if (delay <= 0) el.textContent = label;
        return [el, label];
    });

    // The countdown text was computed once at render time and never updated, so a cooldown tab
    // left open showed a number that got progressively wrong and never reached 0. Tick it down
    // for real, and once time's actually up, re-navigate so the real access check (which is the
    // sole source of truth for whether the cooldown has ended) runs instead of the UI just
    // guessing it's over.
    const cdTimerEl = document.getElementById('cd-timer');
    const cdInterval = setInterval(() => {
        const remainingMs = endTime - Date.now();
        if (remainingMs <= 0) {
            clearInterval(cdInterval);
            navigateToSite();
            return;
        }
        cdTimerEl.textContent = Math.ceil(remainingMs / 60000);
    }, 1000);

    if (delay > 0) {
        let timeLeft = delay;
        const timer = setInterval(() => {
            timeLeft--;
            if (timeLeft <= 0) {
                clearInterval(timer);
                buttons.forEach(([el, label]) => { el.disabled = false; el.textContent = label; });
            } else {
                buttons.forEach(([el]) => { el.textContent = `Wait ${timeLeft}...`; });
            }
        }, 1000);
    } else {
        buttons.forEach(([el]) => { el.disabled = false; });
    }

    const extendBtn = document.getElementById('extend-btn');
    const finishBtn = document.getElementById('finish-btn');
    if (extendBtn) {
        extendBtn.addEventListener('click', () => {
            startSession('duration', overrides.extend.seconds / 60, 'extend'); // seconds -> minutes
        });
    }
    if (finishBtn) {
        finishBtn.addEventListener('click', () => {
            startSession('single_url', intendedUrl, 'finish');
        });
    }
}

function setupNormalUI(delay = 0) {
    // show 'Count' only if it is youtube
    if (hostname.includes('youtube.com')) {
        document.getElementById('count-btn').style.display = 'inline-block';
    }

    // Default existing setup
    document.getElementById('view-count').innerHTML = `
        <label for="count-input">Enter number of videos:</label>
        <input type="number" id="count-input" min="1" max="100" placeholder="e.g. 3">
    `;

    // Trim an over-the-cap number as soon as the user leaves the field (and again on confirm).
    document.getElementById('duration-input').addEventListener('change', async (e) => {
        clampInputValue(e.target, (await loadSessionCaps()).durationCapMinutes);
    });
    document.getElementById('count-input').addEventListener('change', async (e) => {
        clampInputValue(e.target, countCapOf(await loadSessionCaps()));
    });

    setupTypeSwitching();
    // updateUnlimitedStatus(); // Removed
    
    const confirmBtn = document.getElementById('confirm-btn');
    confirmBtn.addEventListener('click', handleConfirm);
    wireCloseTabButton();
    
    if (delay > 0) {
        const inputs = document.querySelectorAll('input, button.type-btn');
        inputs.forEach(el => el.disabled = true);
        confirmBtn.disabled = true;
        
        // Also disable any inputs created above (specifically count-input)
        document.getElementById('count-input').disabled = true;
        
        let timeLeft = delay;
        confirmBtn.textContent = `Wait ${timeLeft}...`;
        
        const timer = setInterval(() => {
            timeLeft--;
            if (timeLeft <= 0) {
                clearInterval(timer);
                inputs.forEach(el => el.disabled = false);
                document.getElementById('count-input').disabled = false;
                confirmBtn.disabled = false;
                confirmBtn.textContent = "Continue to Site";
            } else {
                confirmBtn.textContent = `Wait ${timeLeft}...`;
            }
        }, 1000);
    }
}

function setupTypeSwitching() {
    document.querySelectorAll('.type-btn').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('.type-btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            
            document.querySelectorAll('.view').forEach(v => v.classList.remove('active-view'));
            const type = btn.getAttribute('data-type');
            document.getElementById(`view-${type}`).classList.add('active-view');
            
            window.selectedType = type; 
        });
    });
    window.selectedType = 'duration'; // default
    document.getElementById('view-duration').classList.add('active-view');
}


async function handleConfirm() {
    const errorDiv = document.getElementById('error-msg');
    errorDiv.textContent = '';
    const selectedType = window.selectedType || 'duration';
    const caps = await loadSessionCaps();

    if (selectedType === 'duration') {
        const input = document.getElementById('duration-input');
        let minutes = parseInt(input.value, 10);
        if (!minutes || minutes <= 0) {
            errorDiv.textContent = "Please enter a valid positive duration.";
            return;
        }
        minutes = Math.min(minutes, caps.durationCapMinutes);
        input.value = String(minutes);
        startSession('duration', minutes, 'fresh');

    } else if (selectedType === 'count') {
        const input = document.getElementById('count-input');
        let count = parseInt(input.value, 10);
        if (!count || count <= 0) {
            errorDiv.textContent = "Please enter a valid positive number of videos.";
            return;
        }
        count = Math.min(count, countCapOf(caps));
        input.value = String(count);
        startSession('count', count, 'fresh');
    }
}

function startSession(type, value, origin) {
    _sendMessage({
        action: 'startSession',
        url: intendedUrl,
        type: type,
        value: value,
        origin: origin
    }).then(response => {
        if (response && response.success) {
            navigateToSite();
        } else {
            const errorEl = document.getElementById('error-msg');
            if (errorEl) {
                errorEl.textContent = (response && response.error) || "Failed to start session.";
            } else if (origin === 'extend') {
                // Quick extend switched off meanwhile: re-render with fresh status.
                reconcileWithStorage(currentDomain(), true).catch(() => {});
            }
        }
    });
}


