// Sites tab: target website list.


function restoreOptions() {
    chrome.storage.local.get({
        targetSites: ['instagram.com', 'reddit.com', 'youtube.com'],
        durationCooldown: 30,
        countCooldown: 30,
        inputDelay: 5,
        maxSessionMinutes: MAX_SESSION_MINUTES,
        maxSessionVideos: MAX_SESSION_VIDEOS,
        scheduledLimits: [],
    }, (items) => {
        document.getElementById('max-session-minutes').value = clampSessionCap(items.maxSessionMinutes, MAX_SESSION_MINUTES);
        document.getElementById('max-session-videos').value = clampSessionCap(items.maxSessionVideos, MAX_SESSION_VIDEOS);
        document.getElementById('duration-cooldown').value = items.durationCooldown;
        document.getElementById('count-cooldown').value = items.countCooldown;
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
    removeBtn.onclick = () => { li.remove(); saveOptions(); };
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
            saveOptions();
            input.value = '';
        } else {
            showStatus('Site already in list.', 'error');
        }
    } else {
        showStatus('Invalid domain.', 'error');
    }
}
