// Sites tab: target website list.


function restoreOptions() {
    chrome.storage.local.get({
        targetSites: ['instagram.com', 'reddit.com', 'youtube.com'],
        cooldownMinutes: null,
        durationCooldown: 30,
        countCooldown: 30,
        inputDelay: 5,
        maxSessionMinutes: MAX_SESSION_MINUTES,
        maxSessionVideos: MAX_SESSION_VIDEOS,
        scheduledLimits: [],
        siteSettings: {},
        globalRules: {},
    }, (items) => {
        siteState.siteSettings = items.siteSettings || {};
        siteState.globalRules = items.globalRules || {};
        renderGlobalRules();
        document.getElementById('max-session-minutes').value = clampSessionCap(items.maxSessionMinutes, MAX_SESSION_MINUTES);
        document.getElementById('max-session-videos').value = clampSessionCap(items.maxSessionVideos, MAX_SESSION_VIDEOS);
        // One cooldown now; users upgrading from two values see the larger of the two.
        const legacy = Math.max(parseInt(items.durationCooldown, 10) || 30, parseInt(items.countCooldown, 10) || 30);
        const single = parseInt(items.cooldownMinutes, 10);
        document.getElementById('cooldown-minutes').value = single >= 1 ? single : legacy;
        document.getElementById('input-delay').value = items.inputDelay;
        const list = document.getElementById('site-list');
        list.innerHTML = '';
        items.targetSites.forEach(site => createSiteElement(site));
        renderScheduledLimitList(items.scheduledLimits);
    });
    restoreReminders();
    restoreMorningBlocking();
    restoreOverride();
    restoreShortForm();
}

// --- Site rows (spec 06) ---
// Each row: domain + sub-label + "Ask before opening" switch (siteSettings[domain].alwaysBlocked).
// Tapping the row expands its extras: "Bypass when opened from a link" (catalog sites only,
// siteSettings[domain].linkBypass; behaviour is spec 07) and Remove. A global rule other than
// 'perSite' disables the switch it overrides and shows the forced value.
// The domain is the row's first child (span.site-main) so `li.childNodes[0].textContent` is it.
const siteState = { siteSettings: {}, globalRules: {} };
const SITE_SUB_ASKS = 'Asks before opening';
const SITE_SUB_FREE = 'Free, blocked only by time limits';
const FORCED_TITLE = 'Set for all sites under Rules for Every Site';

function siteRowId(domain) {
    return 'site-extra-' + domain.replace(/[^a-z0-9]+/gi, '-');
}

function makeSwitch(cls, label) {
    const wrap = document.createElement('label');
    wrap.className = 'switch';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = cls;
    input.setAttribute('role', 'switch');
    input.setAttribute('aria-label', label);
    const track = document.createElement('span');
    track.className = 'switch-track';
    wrap.append(input, track);
    return { wrap, input };
}

function toggleSiteRow(li, open) {
    const extra = li.querySelector('.site-extra');
    const main = li.querySelector('.site-main');
    const next = typeof open === 'boolean' ? open : extra.hidden;
    extra.hidden = !next;
    li.classList.toggle('open', next);
    main.setAttribute('aria-expanded', next ? 'true' : 'false');
}

function createSiteElement(site) {
    const list = document.getElementById('site-list');
    const li = document.createElement('li');
    li.className = 'site-li';
    li.dataset.domain = site;

    const main = document.createElement('span');
    main.className = 'site-main';
    main.textContent = site;
    main.tabIndex = 0;
    main.setAttribute('role', 'button');
    main.setAttribute('aria-expanded', 'false');
    main.setAttribute('aria-controls', siteRowId(site));

    const sub = document.createElement('span');
    sub.className = 'site-sub';

    const ab = makeSwitch('site-ab-toggle', `Ask before opening ${site}`);
    ab.input.addEventListener('change', () => saveSiteSetting(site, 'alwaysBlocked', ab.input.checked));

    const extra = document.createElement('div');
    extra.className = 'site-extra';
    extra.id = siteRowId(site);
    extra.hidden = true;
    if (siteSupportsLinkBypass(site)) {
        const row = document.createElement('div');
        row.className = 'toggle-row';
        const text = document.createElement('span');
        text.textContent = 'Bypass when opened from a link';
        const lb = makeSwitch('site-lb-toggle', `Bypass ${site} when opened from a link`);
        lb.input.addEventListener('change', () => saveSiteSetting(site, 'linkBypass', lb.input.checked));
        row.append(text, lb.wrap);
        extra.appendChild(row);
    }
    const removeBtn = document.createElement('button');
    removeBtn.textContent = 'Remove';
    removeBtn.className = 'remove-btn';
    removeBtn.onclick = () => removeSite(li);
    extra.appendChild(removeBtn);

    li.append(main, sub, ab.wrap, extra);
    li.addEventListener('click', (e) => {
        if (e.target.closest('.switch, .site-extra')) return;
        toggleSiteRow(li);
    });
    main.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        toggleSiteRow(li);
    });
    list.appendChild(li);
    renderSiteRow(li);
}

// Sync one row's switches and sub-label with siteState (effective values after global rules).
function renderSiteRow(li) {
    const domain = li.dataset.domain;
    const eff = resolveSiteSettings(domain, siteState);
    const own = ownSiteSettings(domain, siteState.siteSettings);
    const abForced = globalRuleOf(siteState.globalRules, 'alwaysBlocked') !== 'perSite';
    const lbForced = globalRuleOf(siteState.globalRules, 'linkBypass') !== 'perSite';

    li.querySelector('.site-sub').textContent = eff.alwaysBlocked ? SITE_SUB_ASKS : SITE_SUB_FREE;
    const ab = li.querySelector('.site-ab-toggle');
    ab.checked = abForced ? eff.alwaysBlocked : own.alwaysBlocked;
    ab.disabled = abForced;
    ab.closest('.switch').title = abForced ? FORCED_TITLE : '';
    const lb = li.querySelector('.site-lb-toggle');
    if (lb) {
        lb.checked = lbForced ? eff.linkBypass : own.linkBypass;
        lb.disabled = lbForced;
        lb.closest('.switch').title = lbForced ? FORCED_TITLE : '';
    }
}

function renderAllSiteRows() {
    document.querySelectorAll('#site-list li.site-li').forEach(renderSiteRow);
}

function siteRowFor(domain) {
    return Array.from(document.querySelectorAll('#site-list li.site-li')).find(li => li.dataset.domain === domain) || null;
}

// Saves immediately (read-merge-write so another tab's change to a different site survives).
function saveSiteSetting(domain, key, value) {
    chrome.storage.local.get({ siteSettings: {} }, (items) => {
        const siteSettings = { ...(items.siteSettings || {}) };
        siteSettings[domain] = { ...(siteSettings[domain] || {}), [key]: value };
        chrome.storage.local.set({ siteSettings }, () => {
            siteState.siteSettings = siteSettings;
            const li = siteRowFor(domain);
            if (li) renderSiteRow(li);
            if (key === 'alwaysBlocked') {
                showStatus(value ? `${domain} asks before opening.` : `${domain} is free outside time limits.`);
            } else {
                showStatus(value ? `${domain} opens from links without asking.` : `${domain} asks even when opened from a link.`);
            }
        });
    });
}

function siteListDomains() {
    return Array.from(document.querySelectorAll('#site-list li')).map(li => li.dataset.domain || li.childNodes[0].textContent);
}

function addSite() {
    const input = document.getElementById('new-site');
    const domain = getDomain(input.value);
    if (domain) {
        const currentSites = siteListDomains();
        if (!currentSites.includes(domain)) {
            createSiteElement(domain);
            saveSites();
            input.value = '';
        } else {
            showStatus('Site already in list.', 'error');
        }
    } else {
        showStatus('Invalid domain.', 'error');
    }
}

// Removing a site also drops its siteSettings entry.
function removeSite(li) {
    const domain = li.dataset.domain;
    li.remove();
    chrome.storage.local.get({ siteSettings: {} }, (items) => {
        const siteSettings = { ...(items.siteSettings || {}) };
        delete siteSettings[domain];
        siteState.siteSettings = siteSettings;
        chrome.storage.local.set({ targetSites: siteListDomains(), siteSettings }, () => {
            showStatus('Settings saved.');
        });
    });
}

// Persist only the site list (Configuration has its own Save button).
function saveSites() {
    const targetSites = siteListDomains();
    chrome.storage.local.set({ targetSites }, () => {
        showStatus('Settings saved.');
    });
}

// --- Rules for Every Site (globalRules) ---
function renderGlobalRules() {
    GLOBAL_RULE_KEYS.forEach(key => {
        const value = globalRuleOf(siteState.globalRules, key);
        document.querySelectorAll(`input[name="rule-${key}"]`).forEach(r => { r.checked = r.value === value; });
    });
}

function onGlobalRuleChange(e) {
    const key = e.target.name.replace(/^rule-/, '');
    const value = e.target.value;
    chrome.storage.local.get({ globalRules: {} }, (items) => {
        const globalRules = { ...(items.globalRules || {}), [key]: value };
        chrome.storage.local.set({ globalRules }, () => {
            siteState.globalRules = globalRules;
            renderAllSiteRows();
            const what = key === 'alwaysBlocked' ? 'Ask before opening' : 'Skip the prompt for direct links';
            const how = value === 'on' ? 'forced on for every site' : value === 'off' ? 'forced off for every site' : 'set per site';
            showStatus(`${what}: ${how}.`);
        });
    });
}

GLOBAL_RULE_KEYS.forEach(key => {
    document.querySelectorAll(`input[name="rule-${key}"]`).forEach(r => r.addEventListener('change', onGlobalRuleChange));
});
