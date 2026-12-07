// Configuration tab: session settings + reminders.


function saveOptions() {
    // Fall back to the same defaults restoreOptions/background.js already use elsewhere when a
    // field is cleared before saving — parseInt('') is NaN, and persisting NaN silently breaks
    // every downstream `value * 60 * 1000` computation for that setting until the user notices
    // and re-enters a number.
    const durationCooldown = readIntSetting('duration-cooldown', 30, 1);
    const countCooldown = readIntSetting('count-cooldown', 30, 1);
    const inputDelay = readIntSetting('input-delay', 5, 0);
    // Show what was actually saved, so a corrected value is never a silent surprise.
    document.getElementById('duration-cooldown').value = durationCooldown;
    document.getElementById('count-cooldown').value = countCooldown;
    document.getElementById('input-delay').value = inputDelay;
    const maxSessionMinutes = clampSessionCap(document.getElementById('max-session-minutes').value, MAX_SESSION_MINUTES);
    const maxSessionVideos = clampSessionCap(document.getElementById('max-session-videos').value, MAX_SESSION_VIDEOS);
    document.getElementById('max-session-minutes').value = maxSessionMinutes;
    document.getElementById('max-session-videos').value = maxSessionVideos;
    const targetSites = Array.from(document.querySelectorAll('#site-list li')).map(li => li.childNodes[0].textContent);
    chrome.storage.local.set({ targetSites, durationCooldown, countCooldown, inputDelay, maxSessionMinutes, maxSessionVideos }, () => {
        showStatus('Settings saved.');
    });
}


// --- Intervention Reminders ---
// remindersEnabled (bool, default off) and reminders (string[]) in storage. The switch saves
// immediately; text edits are saved with the Save Reminders button.

function restoreReminders() {
    chrome.storage.local.get({ remindersEnabled: false, reminders: [] }, (items) => {
        document.getElementById('reminders-enabled').checked = !!items.remindersEnabled;
        document.getElementById('reminders-text').value = (items.reminders || []).join('\n');
        document.getElementById('reminders-editor').hidden = !items.remindersEnabled;
        setRemindersDirty(false);
    });
}

function setRemindersDirty(dirty) {
    document.getElementById('reminders-dirty').hidden = !dirty;
}

function onRemindersToggle() {
    const enabled = document.getElementById('reminders-enabled').checked;
    const textarea = document.getElementById('reminders-text');
    document.getElementById('reminders-editor').hidden = !enabled;
    const update = { remindersEnabled: enabled };
    // First time on: prefill with examples (they also show off the tags) and save them, so the
    // feature works right away instead of switching on to an empty list.
    if (enabled && WTBReminders.parseReminders(textarea.value).length === 0) {
        textarea.value = WTBReminders.DEFAULT_REMINDERS.join('\n');
        update.reminders = WTBReminders.DEFAULT_REMINDERS.slice();
        update.reminderDeck = [];
        setRemindersDirty(false);
    }
    chrome.storage.local.set(update, () => {
        showStatus(enabled ? 'Reminders on.' : 'Reminders off.');
    });
}

function saveReminders() {
    const textarea = document.getElementById('reminders-text');
    const reminders = WTBReminders.parseReminders(textarea.value);
    textarea.value = reminders.join('\n');
    // Reset the shuffle bag so edited lines join the rotation straight away.
    chrome.storage.local.set({ reminders, reminderDeck: [] }, () => {
        setRemindersDirty(false);
        showStatus(reminders.length ? 'Reminders saved.' : 'Reminders saved (list is empty).');
    });
}

function insertReminderTag(tag) {
    const ta = document.getElementById('reminders-text');
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? ta.value.length;
    ta.setRangeText(tag, start, end, 'end');
    ta.focus();
    setRemindersDirty(true);
}

document.getElementById('reminders-enabled').addEventListener('change', onRemindersToggle);
document.getElementById('save-reminders').addEventListener('click', saveReminders);
document.getElementById('reminders-text').addEventListener('input', () => setRemindersDirty(true));
document.querySelectorAll('.tag-chip').forEach(btn => {
    // mousedown preventDefault keeps the textarea's caret/selection where the user left it.
    btn.addEventListener('mousedown', e => e.preventDefault());
    btn.addEventListener('click', () => insertReminderTag(btn.dataset.tag));
});
