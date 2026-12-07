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
    }, (items) => {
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

function createSiteElement(site) {
    const list = document.getElementById('site-list');
    const li = document.createElement('li');
    li.textContent = site;
    const removeBtn = document.createElement('button');
    removeBtn.textContent = 'Remove';
    removeBtn.className = 'remove-btn';
    removeBtn.onclick = () => { li.remove(); saveSites(); };
    li.appendChild(removeBtn);
    list.appendChild(li);
}

function addSite() {
    const input = document.getElementById('new-site');
    const domain = getDomain(input.value);
    if (domain) {
        const currentSites = Array.from(document.querySelectorAll('#site-list li')).map(li => li.childNodes[0].textContent);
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

// Persist only the site list (Configuration has its own Save button).
function saveSites() {
    const targetSites = Array.from(document.querySelectorAll('#site-list li')).map(li => li.childNodes[0].textContent);
    chrome.storage.local.set({ targetSites }, () => {
        showStatus('Settings saved.');
    });
}
