// Bootstrap: runs after options/*.js (see options.html and tests/options-scripts.js).
// Desktop toolbar popup gets the fixed 520x600 box (options.css). Mobile browsers (Firefox Android)
// show the page full screen, so they keep the normal responsive layout. Never decide this with a
// CSS width query: a popup's viewport is its own width, so the query would match inside the popup.
if (/[?&]popup=1/.test(location.search) && !/Android|Mobi/i.test(navigator.userAgent)) {
    document.documentElement.classList.add('is-popup');
}

document.addEventListener('DOMContentLoaded', () => {
    initTabs();
    restoreOptions();
    initHalfFull();
});
document.getElementById('add-site').addEventListener('click', addSite);
document.getElementById('save-config').addEventListener('click', saveOptions);
document.getElementById('add-scheduled-limit-btn').addEventListener('click', () => openScheduledLimitModal(null));
document.getElementById('sl-save-btn').addEventListener('click', saveScheduledLimit);
document.getElementById('sl-cancel-btn').addEventListener('click', closeScheduledLimitModal);
document.getElementById('hf-login-form').addEventListener('submit', (e) => {
    e.preventDefault();
    halfFullSignIn();
});
document.getElementById('hf-logout-btn').addEventListener('click', halfFullSignOut);
document.getElementById('hf-info-btn').addEventListener('click', () => {
    document.getElementById('hf-info-modal').style.display = 'flex';
});
document.getElementById('hf-info-close-btn').addEventListener('click', () => {
    document.getElementById('hf-info-modal').style.display = 'none';
});
