// Shorts tab: short-form blocking switches.


// --- Block Short-Form Content ---
// shortFormBlock = { youtubeShorts, instagramReels, facebookReels, tiktok } (all off by
// default). Each switch saves immediately; the background then sends any open tab already on
// newly-blocked content to the block screen.
const SHORT_FORM_NAMES = {
    youtubeShorts: 'YouTube Shorts', instagramReels: 'Instagram Reels',
    facebookReels: 'Facebook Reels', tiktok: 'TikTok',
};

function restoreShortForm() {
    chrome.storage.local.get({ shortFormBlock: {} }, (items) => {
        const map = items.shortFormBlock || {};
        document.querySelectorAll('.sf-toggle').forEach(cb => { cb.checked = !!map[cb.dataset.kind]; });
    });
}

function onShortFormToggle(e) {
    const cb = e.target;
    chrome.storage.local.get({ shortFormBlock: {} }, (items) => {
        const shortFormBlock = { ...(items.shortFormBlock || {}), [cb.dataset.kind]: cb.checked };
        chrome.storage.local.set({ shortFormBlock }, () => {
            showStatus(`${SHORT_FORM_NAMES[cb.dataset.kind]} ${cb.checked ? 'blocked' : 'unblocked'}.`);
            chrome.runtime.sendMessage({ action: 'shortFormChanged' });
        });
    });
}

document.querySelectorAll('.sf-toggle').forEach(cb => cb.addEventListener('change', onShortFormToggle));

