// Shorts tab: short-form blocking switches.


// --- Block Short-Form Content ---
// shortFormBlock = { youtubeShorts, instagramReels, facebookReels, tiktok } (all off by
// default). Each switch saves immediately; the background then sends any open tab already on
// newly-blocked content to the block screen.
const SHORT_FORM_NAMES = {
    youtubeShorts: 'YouTube Shorts', instagramReels: 'Instagram Reels',
    facebookReels: 'Facebook Reels', tiktok: 'TikTok',
};

function syncHideRows(block, hide) {
    document.querySelectorAll('.sf-hide-toggle').forEach(cb => {
        const kind = cb.dataset.kind;
        cb.checked = hide[kind] !== false;
        const row = document.getElementById('sf-hide-row-' + kind);
        if (row) row.hidden = !block[kind];
    });
}

function restoreShortForm() {
    chrome.storage.local.get({ shortFormBlock: {}, shortFormHide: {} }, (items) => {
        const map = items.shortFormBlock || {};
        document.querySelectorAll('.sf-toggle').forEach(cb => { cb.checked = !!map[cb.dataset.kind]; });
        syncHideRows(map, items.shortFormHide || {});
    });
}

function onShortFormToggle(e) {
    const cb = e.target;
    chrome.storage.local.get({ shortFormBlock: {}, shortFormHide: {} }, (items) => {
        const shortFormBlock = { ...(items.shortFormBlock || {}), [cb.dataset.kind]: cb.checked };
        chrome.storage.local.set({ shortFormBlock }, () => {
            syncHideRows(shortFormBlock, items.shortFormHide || {});
            showStatus(`${SHORT_FORM_NAMES[cb.dataset.kind]} ${cb.checked ? 'blocked' : 'unblocked'}.`);
            chrome.runtime.sendMessage({ action: 'shortFormChanged' });
        });
    });
}

function onShortFormHideToggle(e) {
    const cb = e.target;
    chrome.storage.local.get({ shortFormHide: {} }, (items) => {
        const shortFormHide = { ...(items.shortFormHide || {}), [cb.dataset.kind]: cb.checked };
        chrome.storage.local.set({ shortFormHide }, () => {
            showStatus(`${SHORT_FORM_NAMES[cb.dataset.kind]} ${cb.checked ? 'hidden on pages' : 'no longer hidden on pages'}.`);
        });
    });
}

document.querySelectorAll('.sf-toggle').forEach(cb => cb.addEventListener('change', onShortFormToggle));
document.querySelectorAll('.sf-hide-toggle').forEach(cb => cb.addEventListener('change', onShortFormHideToggle));
