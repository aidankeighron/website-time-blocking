// Time Limits tab: Half Full integration, scheduled limits (+ modal), morning blocking.


// Day-of-week toggle buttons: mirror checked state onto the label for styling.
document.querySelectorAll('.day-cb').forEach(cb => {
    cb.addEventListener('change', () => {
        cb.closest('.day-label').classList.toggle('selected', cb.checked);
    });
});

// Day presets: one click for the common day sets.
const DAY_PRESETS = { weekdays: [1, 2, 3, 4, 5], weekends: [0, 6], all: [0, 1, 2, 3, 4, 5, 6] };
document.querySelectorAll('.day-presets [data-preset]').forEach(btn => {
    btn.addEventListener('click', () => setSelectedDays(DAY_PRESETS[btn.dataset.preset]));
});

function setSelectedDays(days) {
    document.querySelectorAll('.day-cb').forEach(cb => {
        cb.checked = days.includes(parseInt(cb.value, 10));
        cb.closest('.day-label').classList.toggle('selected', cb.checked);
    });
}

// Time pickers. Mouse: never open the picker on click (in desktop Chrome an open picker
// swallows typed digits, so a PC user who clicks the field and types "0930" got nothing).
// Mouse users type directly, or use the browser's own clock icon. Keyboard input is never
// blocked (PC Firefox has no picker at all, see v1.24).
//
// Touch/pen: the mobile browser already opens its own picker as the tap's default action.
// Calling showPicker() on top of that queued a SECOND picker, so pressing Cancel closed the
// first one and the second popped straight back up (Cancel had to be pressed once or twice).
// A tap is now left entirely to the browser: exactly one picker, and Cancel closes it.
// showPicker() is only used where nothing else opens a picker: a click with no pointer info,
// and the start -> end chain below.
function openTimePicker(el) {
    try { el.showPicker(); } catch (_) {}
}

['sl-start', 'sl-end'].forEach(id => {
    const el = document.getElementById(id);
    let lastPointerType = null;
    el.addEventListener('pointerdown', (e) => { lastPointerType = e.pointerType; });
    el.addEventListener('click', () => {
        const type = lastPointerType;
        lastPointerType = null;
        if (type === 'mouse') return;
        // Only a tap on start arms the start -> end chain. A tap on end (e.g. after cancelling
        // the start picker) disarms a chain left over from that cancelled start picker.
        startOpenedByTouch = id === 'sl-start';
        if (type === 'touch' || type === 'pen') return; // the browser opens its own picker
        openTimePicker(el);
    });
});

// Flow: tap start -> pick -> OK -> end picker opens -> pick -> OK -> done.
// Tapping end directly opens only the end picker and closes on OK (never loops back).
// 'change' fires only when the picker is confirmed with OK (Cancel doesn't fire it), and the
// end field never re-opens anything, so the sequence is strictly start -> end -> finish.
let startOpenedByTouch = false;
document.getElementById('sl-start').addEventListener('change', () => {
    if (!startOpenedByTouch) return;
    startOpenedByTouch = false;
    openTimePicker(document.getElementById('sl-end'));
});

// Limit type: "Allow" (Time and/or Count) vs "Block fully". Block hides both fields and saves
// limitMinutes 0 (count ignored).
document.querySelectorAll('input[name="sl-mode"]').forEach(r => r.addEventListener('change', syncSlMode));

function syncSlMode() {
    const block = document.getElementById('sl-mode-block').checked;
    document.getElementById('sl-cap-wrap').hidden = block;
    document.getElementById('sl-limit-hint').textContent = block
        ? 'No access to the selected sites in this window.'
        : 'Use either or both, whichever runs out first blocks. Count only applies on YouTube.';
    updateSlCountWarning();
}

// All day: hides the time row. Runs 4:00 AM to 4:00 AM (background.js ALL_DAY_BOUNDARY_HOUR).
document.getElementById('sl-all-day').addEventListener('change', syncSlAllDay);

function syncSlAllDay() {
    const allDay = document.getElementById('sl-all-day').checked;
    document.getElementById('sl-time-row').hidden = allDay;
    document.getElementById('sl-all-day-hint').hidden = !allDay;
    if (allDay) document.getElementById('sl-all-day-suggest').hidden = true;
    updateSlOvernightHint();
}

document.getElementById('sl-all-day-suggest-btn').addEventListener('click', () => {
    document.getElementById('sl-all-day').checked = true;
    syncSlAllDay();
});

// Sites: "All target sites" (saved as sites: null) or a checklist of the current target sites.
document.querySelectorAll('input[name="sl-sites-mode"]').forEach(r => r.addEventListener('change', syncSlSitesMode));

function syncSlSitesMode() {
    document.getElementById('sl-sites-list').hidden = !document.getElementById('sl-sites-choose').checked;
    updateSlCountWarning();
}

['sl-limit', 'sl-count'].forEach(id => document.getElementById(id).addEventListener('input', updateSlCountWarning));

// Count only applies to countable sites (YouTube in v2.0, see sites.js isCountable).
function isCountableSite(domain) {
    if (typeof WTBSites !== 'undefined' && WTBSites && typeof WTBSites.isCountable === 'function') {
        return WTBSites.isCountable(domain);
    }
    return domain === 'youtube.com';
}

// Target sites shown in the Sites checklist (filled when the dialog opens).
let slTargetSites = [];

function selectedSlSites() {
    if (!document.getElementById('sl-sites-choose').checked) return null;
    return Array.from(document.querySelectorAll('.sl-site-cb:checked')).map(cb => cb.value);
}

// A count-only limit doesn't touch sites it can't count until the count is used up.
function updateSlCountWarning() {
    const warn = document.getElementById('sl-count-warning');
    const allow = !document.getElementById('sl-mode-block').checked;
    const minutesEmpty = document.getElementById('sl-limit').value.trim() === '';
    const count = parseInt(document.getElementById('sl-count').value, 10);
    const scope = selectedSlSites() || slTargetSites;
    const uncounted = scope.filter(d => !isCountableSite(d));
    if (allow && minutesEmpty && count > 0 && uncounted.length) {
        warn.textContent = `${uncounted.join(', ')} ${uncounted.length > 1 ? 'have' : 'has'} no time limit here until the count is used up. Add minutes to cap ${uncounted.length > 1 ? 'them' : 'it'}.`;
        warn.hidden = false;
    } else {
        warn.textContent = '';
        warn.hidden = true;
    }
}

function renderSlSitesList(targetSites, selected) {
    const list = document.getElementById('sl-sites-list');
    list.innerHTML = '';
    targetSites.forEach(domain => {
        const label = document.createElement('label');
        label.className = 'sl-site-opt';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'sl-site-cb';
        cb.value = domain;
        cb.checked = !!selected && selected.includes(domain);
        cb.addEventListener('change', updateSlCountWarning);
        label.appendChild(cb);
        label.appendChild(document.createTextNode(domain));
        list.appendChild(label);
    });
    if (!targetSites.length) {
        const p = document.createElement('p');
        p.className = 'field-note';
        p.textContent = 'No target sites yet. Add some in the Sites tab.';
        list.appendChild(p);
    }
}

// Track which entry is being edited (null = new entry)
let editingLimitId = null;


// --- Scheduled Limit Functions ---

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// Half Full pattern color → background chip color. Darkened/adjusted from half-full-desktop's
// raw brand hues so white text on top always clears WCAG AA (4.5:1) — the original hex values
// (e.g. purple #7036E2, darkPurple #3B00B2, blue #0060E5) are too light/saturated to read as
// plain text on this app's dark backgrounds, so pattern colors are rendered as solid chips
// (colored background + white text) instead, verified to clear >=4.5:1 individually.
const HF_PATTERN_COLORS = {
    red: '#a51d1d', yellow: '#7f6c0a', green: '#1b7e1b', purple: '#5a23c7',
    orange: '#9b6508', darkPurple: '#330a7b', blue: '#0b5bcb', default: '#5c5c5c',
};

function hfPatternColor(colorName) {
    return HF_PATTERN_COLORS[colorName] || HF_PATTERN_COLORS.default;
}

function formatTime(hour, minute) {
    const period = hour >= 12 ? 'PM' : 'AM';
    const h = hour % 12 || 12;
    return `${h}:${String(minute).padStart(2, '0')} ${period}`;
}

function formatScheduledLimitDays(days) {
    if (!days || days.length === 0) return 'No days';
    if (days.length === 7) return 'Every day';
    return [...days].sort((a, b) => a - b).map(d => DAY_NAMES[d]).join(', ');
}

// "45 min", "Full block", "10 min or Count 5", "Count 5".
function formatLimitDetail(entry) {
    if (entry.limitMinutes === 0) return 'Full block';
    const parts = [];
    if (typeof entry.limitMinutes === 'number' && entry.limitMinutes > 0) parts.push(`${entry.limitMinutes} min`);
    if (typeof entry.limitCount === 'number' && entry.limitCount > 0) parts.push(`Count ${entry.limitCount}`);
    return parts.join(' or ') || 'Full block';
}

function formatLimitWhen(entry) {
    if (entry.allDay) return 'All day';
    const isOvernight = (entry.endHour * 60 + entry.endMinute) <= (entry.startHour * 60 + entry.startMinute);
    return `${formatTime(entry.startHour, entry.startMinute)} – ${formatTime(entry.endHour, entry.endMinute)}${isOvernight ? ' (overnight)' : ''}`;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const ICON_PATHS = {
    edit: ['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z'],
    remove: ['M3 6h18', 'M8 6V4h8v2', 'M19 6l-1 14H6L5 6', 'M10 11v6', 'M14 11v6'],
};

function iconButton(kind, label, text, className, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `icon-btn ${className}`;
    btn.setAttribute('aria-label', label);
    btn.title = label;
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    ICON_PATHS[kind].forEach(d => {
        const path = document.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', d);
        svg.appendChild(path);
    });
    btn.appendChild(svg);
    const sr = document.createElement('span');
    sr.className = 'sr-only';
    sr.textContent = text;
    btn.appendChild(sr);
    btn.onclick = onClick;
    return btn;
}

// Each limit is a card: bold title (days + time), limit detail, sites line, condition badge,
// with Edit (top) and Remove (below) icon buttons stacked on the right.
function renderScheduledLimitList(entries) {
    const list = document.getElementById('scheduled-limit-list');
    list.innerHTML = '';
    if (!entries || entries.length === 0) return;
    entries.forEach(entry => {
        const li = document.createElement('li');
        li.className = 'limit-card';

        const body = document.createElement('div');
        body.className = 'limit-body';

        const title = document.createElement('p');
        title.className = 'limit-title';
        title.textContent = `${formatScheduledLimitDays(entry.days)} · ${formatLimitWhen(entry)}`;
        body.appendChild(title);

        const detail = document.createElement('p');
        detail.className = 'limit-detail';
        detail.textContent = formatLimitDetail(entry);
        body.appendChild(detail);

        const sites = document.createElement('p');
        sites.className = 'limit-sites';
        sites.textContent = Array.isArray(entry.sites) ? entry.sites.join(', ') : 'All target sites';
        body.appendChild(sites);

        if (entry.halfFullPattern) {
            const patBadge = document.createElement('span');
            patBadge.className = 'hf-pattern-badge';
            patBadge.style.backgroundColor = hfPatternColor(entry.halfFullPattern.color);
            patBadge.style.color = '#fff';
            patBadge.textContent = `⊕ if "${entry.halfFullPattern.pattern}"`;
            patBadge.title = `Only active when tasks matching "${entry.halfFullPattern.pattern}" are incomplete`;
            body.appendChild(patBadge);
        }

        li.appendChild(body);

        const actions = document.createElement('div');
        actions.className = 'limit-actions';
        actions.appendChild(iconButton('edit', 'Edit limit', 'Edit', 'btn-secondary', () => openScheduledLimitModal(entry)));
        actions.appendChild(iconButton('remove', 'Remove limit', 'Remove', 'remove-btn', () => deleteScheduledLimit(entry.id)));
        li.appendChild(actions);
        list.appendChild(li);
    });
}

function deleteScheduledLimit(id) {
    chrome.storage.local.get({ scheduledLimits: [] }, (data) => {
        const updated = data.scheduledLimits.filter(e => e.id !== id);
        chrome.storage.local.set({ scheduledLimits: updated }, () => {
            renderScheduledLimitList(updated);
            showStatus('Scheduled limit removed.');
            chrome.runtime.sendMessage({ action: 'scheduledLimitsChanged' });
        });
    });
}

function updateSlOvernightHint() {
    const start = document.getElementById('sl-start').value;
    const end   = document.getElementById('sl-end').value;
    const show = !document.getElementById('sl-all-day').checked && start && end && end <= start;
    document.getElementById('sl-overnight-hint').style.display = show ? 'block' : 'none';
}

// Populate the Half Full pattern dropdown from stored patterns.
// fallbackPattern: the entry-being-edited's OWN stored halfFullPattern object, if any. If that
// pattern's id isn't in the current halfFullPatterns cache (deleted in Half Full since this
// limit was created, or just not fetched yet), synthesize an option for it from its own stored
// fields. Without this, editing a limit for a completely unrelated reason (e.g. only the time)
// silently selected "Always active" and saveScheduledLimit persisted that as if the user had
// deliberately removed the condition.
function populatePatternDropdown(selectedPatternId = '', fallbackPattern = null) {
    chrome.storage.local.get({ halfFullPatterns: [], halfFullAuth: null }, (data) => {
        const select = document.getElementById('sl-hf-pattern');
        const hint   = document.getElementById('sl-hf-pattern-hint');

        // Clear all options except the "no condition" placeholder
        select.innerHTML = '<option value="">Always active</option>';

        const patterns = (data.halfFullPatterns || []).slice();
        if (fallbackPattern && !patterns.some(p => p.id === fallbackPattern.id)) {
            patterns.push({ ...fallbackPattern, _stale: true });
        }

        patterns.forEach(p => {
            const opt = document.createElement('option');
            opt.value = p.id;
            // Show the pattern keyword and its match type in the dropdown
            const typeLabel = p.type === 'start' ? 'starts with' : p.type === 'end' ? 'ends with' : 'contains';
            opt.textContent = p._stale
                ? `${p.pattern}  (${typeLabel}) — no longer available`
                : `${p.pattern}  (${typeLabel})`;
            opt.style.backgroundColor = hfPatternColor(p.color);
            opt.style.color = '#fff';
            if (p.id === selectedPatternId) opt.selected = true;
            select.appendChild(opt);
        });

        if (!data.halfFullAuth) {
            hint.style.display = 'block';
            hint.textContent = 'Connect your Half Full account below to add pattern-based conditions.';
            return;
        }

        hint.style.display = 'block';
        hint.textContent = 'This limit only applies when you have incomplete tasks matching the selected pattern today.';
    });
}

function openScheduledLimitModal(existingEntry) {
    editingLimitId = existingEntry ? existingEntry.id : null;
    document.getElementById('sl-modal-title').textContent = existingEntry ? 'Edit Scheduled Limit' : 'New Scheduled Limit';

    setSelectedDays(existingEntry ? existingEntry.days : []);

    document.getElementById('sl-start').value = existingEntry
        ? `${String(existingEntry.startHour).padStart(2,'0')}:${String(existingEntry.startMinute).padStart(2,'0')}`
        : '';
    document.getElementById('sl-end').value = existingEntry
        ? `${String(existingEntry.endHour).padStart(2,'0')}:${String(existingEntry.endMinute).padStart(2,'0')}`
        : '';
    const isFullBlock = !!existingEntry && existingEntry.limitMinutes === 0;
    document.getElementById('sl-mode-block').checked = isFullBlock;
    document.getElementById('sl-mode-cap').checked = !isFullBlock;
    document.getElementById('sl-limit').value = existingEntry && !isFullBlock && typeof existingEntry.limitMinutes === 'number'
        ? existingEntry.limitMinutes : '';
    document.getElementById('sl-count').value = existingEntry && !isFullBlock && existingEntry.limitCount > 0
        ? existingEntry.limitCount : '';
    document.getElementById('sl-error').textContent = '';
    document.getElementById('sl-overnight-hint').style.display = 'none';
    document.getElementById('sl-start').oninput = updateSlOvernightHint;
    document.getElementById('sl-end').oninput   = updateSlOvernightHint;

    document.getElementById('sl-all-day').checked = !!(existingEntry && existingEntry.allDay);
    // One-time nicety for the pre-2.0 workaround (4:00 AM -> 3:xx AM): offer All day.
    document.getElementById('sl-all-day-suggest').hidden = !(existingEntry && !existingEntry.allDay
        && existingEntry.startHour === 4 && existingEntry.startMinute === 0 && existingEntry.endHour === 3);
    syncSlAllDay();

    const scopedSites = existingEntry && Array.isArray(existingEntry.sites) ? existingEntry.sites : null;
    document.getElementById('sl-sites-choose').checked = !!scopedSites;
    document.getElementById('sl-sites-all').checked = !scopedSites;
    chrome.storage.local.get({ targetSites: ['instagram.com', 'reddit.com', 'youtube.com'] }, (data) => {
        slTargetSites = Array.isArray(data.targetSites) ? data.targetSites : [];
        renderSlSitesList(slTargetSites, scopedSites);
        syncSlSitesMode();
    });
    syncSlMode();

    const selectedPatternId = existingEntry && existingEntry.halfFullPattern ? existingEntry.halfFullPattern.id : '';
    populatePatternDropdown(selectedPatternId, existingEntry ? existingEntry.halfFullPattern : null);

    document.getElementById('scheduled-limit-modal').style.display = 'flex';
}

function closeScheduledLimitModal() {
    editingLimitId = null;
    document.getElementById('scheduled-limit-modal').style.display = 'none';
}

function saveScheduledLimit() {
    const errorEl  = document.getElementById('sl-error');
    const startVal = document.getElementById('sl-start').value;
    const endVal   = document.getElementById('sl-end').value;
    const days     = Array.from(document.querySelectorAll('.day-cb:checked')).map(cb => parseInt(cb.value, 10));
    const allDay   = document.getElementById('sl-all-day').checked;
    const fullBlock = document.getElementById('sl-mode-block').checked;
    const minutesRaw = document.getElementById('sl-limit').value.trim();
    const countRaw   = document.getElementById('sl-count').value.trim();
    const selectedPatternId = document.getElementById('sl-hf-pattern').value;
    const sitesSel = selectedSlSites();

    if (days.length === 0) { errorEl.textContent = 'Please select at least one day.'; return; }
    if (!allDay) {
        if (!startVal || !endVal) { errorEl.textContent = 'Please set both start and end times.'; return; }
        if (startVal === endVal) { errorEl.textContent = 'Start and end times cannot be the same. For a whole day, turn on All day.'; return; }
    }

    // limitMinutes: 0 = full block (count ignored), > 0 = minutes, null = no time budget
    // (count-only). "Allow 0 min" with no count still means a full block, as before.
    let limitVal = 0;
    let limitCount = null;
    if (!fullBlock) {
        const minutes = minutesRaw === '' ? null : Number(minutesRaw);
        const count = countRaw === '' ? null : Number(countRaw);
        if (minutes !== null && (!Number.isInteger(minutes) || minutes < 0)) {
            errorEl.textContent = 'Enter minutes allowed (0 or more), a count, or choose Block fully.';
            return;
        }
        if (count !== null && (!Number.isInteger(count) || count < 0)) {
            errorEl.textContent = 'Count must be a whole number, 1 or more.';
            return;
        }
        limitCount = count > 0 ? count : null;
        if (minutes === null && limitCount === null) {
            errorEl.textContent = 'Enter minutes allowed (0 or more), a count, or choose Block fully.';
            return;
        }
        if (minutes === 0 && limitCount !== null) {
            errorEl.textContent = '0 minutes blocks fully. Leave Time empty for a count-only limit.';
            return;
        }
        limitVal = minutes;
        if (limitVal === 0) limitCount = null;
    }
    if (sitesSel && sitesSel.length === 0) {
        errorEl.textContent = 'Pick at least one site, or choose All target sites.';
        return;
    }

    // All-day entries keep whatever times were typed (used again if All day is switched off);
    // the background ignores them.
    const parseTime = (v, fallback) => {
        const [h, m] = (v || '').split(':').map(Number);
        return Number.isInteger(h) && Number.isInteger(m) ? [h, m] : fallback;
    };
    const [startHour, startMinute] = parseTime(startVal, [4, 0]);
    const [endHour, endMinute]     = parseTime(endVal, [4, 0]);

    chrome.storage.local.get({ scheduledLimits: [], halfFullPatterns: [], targetSites: slTargetSites }, (data) => {
        // Only current target sites can be in a limit's scope.
        const sites = sitesSel ? sitesSel.filter(d => (data.targetSites || []).includes(d)) : null;
        if (sites && sites.length === 0) {
            errorEl.textContent = 'Pick at least one site, or choose All target sites.';
            return;
        }
        // Build the halfFullPattern field from the selected pattern
        let halfFullPattern = null;
        if (selectedPatternId) {
            const pat = data.halfFullPatterns.find(p => p.id === selectedPatternId);
            if (pat) {
                halfFullPattern = { id: pat.id, pattern: pat.pattern, type: pat.type, color: pat.color };
            } else if (editingLimitId) {
                // Not in the fresh local cache — this is the "stale" case populatePatternDropdown
                // synthesizes an option for (pattern deleted in Half Full, or not fetched yet). If
                // the selection still matches this entry's own previously-saved pattern, preserve
                // it verbatim instead of treating "not in the fresh cache" as "user cleared it".
                const existing = data.scheduledLimits.find(e => e.id === editingLimitId);
                if (existing && existing.halfFullPattern && existing.halfFullPattern.id === selectedPatternId) {
                    halfFullPattern = existing.halfFullPattern;
                }
            }
        }

        if (editingLimitId) {
            // Update existing entry (preserve id and createdAt)
            const updated = data.scheduledLimits.map(e => {
                if (e.id !== editingLimitId) return e;
                return { ...e, days, allDay, startHour, startMinute, endHour, endMinute, limitMinutes: limitVal, limitCount, sites, halfFullPattern };
            });
            chrome.storage.local.set({ scheduledLimits: updated }, () => {
                renderScheduledLimitList(updated);
                closeScheduledLimitModal();
                showStatus('Scheduled limit updated.');
                chrome.runtime.sendMessage({ action: 'scheduledLimitsChanged' });
            });
        } else {
            const newEntry = {
                id: `sl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
                days, allDay, startHour, startMinute, endHour, endMinute,
                limitMinutes: limitVal,
                limitCount,
                sites,
                createdAt: Date.now(),
                halfFullPattern,
            };
            const updated = [...data.scheduledLimits, newEntry];
            chrome.storage.local.set({ scheduledLimits: updated }, () => {
                renderScheduledLimitList(updated);
                closeScheduledLimitModal();
                showStatus('Scheduled limit saved.');
                chrome.runtime.sendMessage({ action: 'scheduledLimitsChanged' });
            });
        }
    });
}

// --- Half Full Integration ---

const HF_API_KEY = 'AIzaSyAFllak-Mt7RTf0hFInUMR8-25PeaiHE34';
const HF_PROJECT_ID = 'alchemy-a816c';

function initHalfFull() {
    chrome.storage.local.get({ halfFullAuth: null }, (data) => {
        if (data.halfFullAuth && data.halfFullAuth.email) {
            showHalfFullLoggedIn(data.halfFullAuth.email);
            refreshHalfFullPatterns(data.halfFullAuth);
        } else {
            showHalfFullLoggedOut();
        }
    });
}

function showHalfFullLoggedIn(email) {
    document.getElementById('hf-logged-out').style.display = 'none';
    document.getElementById('hf-logged-in').style.display = 'block';
    document.getElementById('hf-user-label').textContent = `Signed in as ${email}`;
}

function showHalfFullLoggedOut() {
    document.getElementById('hf-logged-in').style.display = 'none';
    document.getElementById('hf-logged-out').style.display = 'block';
}

async function halfFullSignIn() {
    const email    = document.getElementById('hf-email').value.trim();
    const password = document.getElementById('hf-password').value;
    const errorEl  = document.getElementById('hf-login-error');
    const btn      = document.getElementById('hf-login-btn');
    errorEl.textContent = '';
    if (!email || !password) { errorEl.textContent = 'Enter your email and password.'; return; }
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    try {
        const resp = await fetch(
            `https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${HF_API_KEY}`,
            {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email, password, returnSecureToken: true }),
            }
        );
        const result = await resp.json();
        if (!resp.ok) {
            const msg = result.error && result.error.message;
            errorEl.textContent = msg === 'INVALID_LOGIN_CREDENTIALS'
                ? 'Incorrect email or password.' : (msg || 'Sign-in failed.');
            return;
        }
        const auth = {
            email,
            idToken: result.idToken,
            refreshToken: result.refreshToken,
            uid: result.localId,
            expiresAt: Date.now() + parseInt(result.expiresIn, 10) * 1000,
        };
        await chrome.storage.local.set({ halfFullAuth: auth });
        chrome.runtime.sendMessage({ action: 'halfFullAuthChanged' });
        showHalfFullLoggedIn(email);
        document.getElementById('hf-password').value = '';
        await refreshHalfFullPatterns(auth);
        showStatus('Signed in to Half Full.');
    } catch (err) {
        errorEl.textContent = 'Network error. Check your connection.';
    } finally {
        btn.disabled = false;
        btn.textContent = 'Sign In with Half Full';
    }
}

async function halfFullSignOut() {
    await chrome.storage.local.remove(['halfFullAuth', 'halfFullPatterns', 'halfFullTaskCache']);
    chrome.runtime.sendMessage({ action: 'halfFullAuthChanged' });
    showHalfFullLoggedOut();
    showStatus('Signed out of Half Full.');
}

// Fetch patterns from Firestore and store them locally for dropdown use.
// Token refresh itself is NOT duplicated here — it defers to background.js's hfGetValidToken
// via a message. Two independent refresh implementations (this one used to do its own fetch
// against securetoken.googleapis.com) can race: each does an unlocked read-modify-write of the
// whole halfFullAuth object, so options.js refreshing from a snapshot read minutes earlier could
// overwrite a newer token background.js had already refreshed. Routing through one place removes
// the race entirely and reuses hfGetValidToken's sign-out-on-invalid-refresh handling for free.
async function refreshHalfFullPatterns(auth) {
    if (!auth || !auth.uid) return;
    const response = await new Promise(resolve => chrome.runtime.sendMessage({ action: 'ensureHalfFullToken' }, resolve));
    const token = response && response.token;
    if (!token) return; // not signed in, or refresh failed — background.js already handles sign-out if needed

    try {
        const url = `https://firestore.googleapis.com/v1/projects/${HF_PROJECT_ID}/databases/(default)/documents/users/${auth.uid}/pattern`;
        const resp = await fetch(url, { headers: { 'Authorization': `Bearer ${token}` } });
        if (!resp.ok) return;
        const data = await resp.json();
        const docs = data.documents || [];
        const patterns = docs.map(doc => {
            const f = doc.fields || {};
            const id = doc.name.split('/').pop();
            return {
                id,
                pattern: f.pattern && f.pattern.stringValue || '',
                type: f.type && f.type.stringValue || 'any',
                color: f.color && f.color.stringValue || 'default',
                uuid: f.uuid && f.uuid.stringValue || id,
                visible: f.visible ? f.visible.booleanValue : true,
            };
        }).filter(p => p.pattern);
        await chrome.storage.local.set({ halfFullPatterns: patterns });
    } catch { /* silently fail */ }
}


// --- Morning Blocking ---
// morningBlockEnabled saves as soon as the switch flips; minutes and end time are saved with
// the Save button. Defaults mirror background.js's MORNING_BLOCK_DEFAULTS.
const MORNING_DEFAULT_MINUTES = 30;
const MORNING_MAX_MINUTES = 24 * 60;
const MORNING_DEFAULT_END = { hour: 11, minute: 0 };


function restoreMorningBlocking() {
    chrome.storage.local.get({
        morningBlockEnabled: false,
        morningBlockMinutes: MORNING_DEFAULT_MINUTES,
        morningBlockEndHour: MORNING_DEFAULT_END.hour,
        morningBlockEndMinute: MORNING_DEFAULT_END.minute,
    }, (items) => {
        document.getElementById('morning-enabled').checked = !!items.morningBlockEnabled;
        document.getElementById('morning-editor').hidden = !items.morningBlockEnabled;
        document.getElementById('morning-minutes').value = items.morningBlockMinutes;
        document.getElementById('morning-end').value =
            `${String(items.morningBlockEndHour).padStart(2, '0')}:${String(items.morningBlockEndMinute).padStart(2, '0')}`;
    });
}

function onMorningToggle() {
    const enabled = document.getElementById('morning-enabled').checked;
    document.getElementById('morning-editor').hidden = !enabled;
    chrome.storage.local.get({ morningBlock: null }, (data) => {
        const update = { morningBlockEnabled: enabled };
        // Turning it on counts today as already started, so it kicks in with tomorrow's first
        // browsing instead of blocking everything the moment the switch flips.
        const today = localDateKey(Date.now());
        if (enabled && !(data.morningBlock && data.morningBlock.dateKey === today)) {
            update.morningBlock = { dateKey: today, startTime: null };
        }
        chrome.storage.local.set(update, () => {
            showStatus(enabled ? 'Morning blocking on, starting tomorrow morning.' : 'Morning blocking off.');
        });
    });
}

function saveMorningBlocking() {
    const minutes = Math.min(readIntSetting('morning-minutes', MORNING_DEFAULT_MINUTES, 1), MORNING_MAX_MINUTES);
    document.getElementById('morning-minutes').value = minutes;
    const endInput = document.getElementById('morning-end');
    let [endHour, endMinute] = (endInput.value || '').split(':').map(Number);
    if (!Number.isInteger(endHour) || !Number.isInteger(endMinute)) {
        endHour = MORNING_DEFAULT_END.hour;
        endMinute = MORNING_DEFAULT_END.minute;
    }
    endInput.value = `${String(endHour).padStart(2, '0')}:${String(endMinute).padStart(2, '0')}`;
    chrome.storage.local.set({
        morningBlockMinutes: minutes,
        morningBlockEndHour: endHour,
        morningBlockEndMinute: endMinute,
    }, () => showStatus('Morning blocking saved.'));
}

document.getElementById('morning-enabled').addEventListener('change', onMorningToggle);
document.getElementById('save-morning').addEventListener('click', saveMorningBlocking);
