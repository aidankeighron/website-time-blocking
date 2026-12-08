// Bypass tab: emergency passes / quick extend (spec 03).


// --- Emergency Override ---
// Two independent switches (v2.0): emergencyEnabled (N passes a week of M minutes, usable from
// every block screen; on by default) and quickExtendEnabled (the old Extend button, N seconds,
// unlimited, duration cooldowns only). The segmented control picks which one you're editing.
// The header switch is "any of them on": off turns both off, on turns emergency passes on.
// Switches save immediately, numbers on change. Defaults mirror background.js's
// OVERRIDE_DEFAULTS / resolveOverrideSettings.
const OVERRIDE_DEFAULTS = { extensionDuration: 30, emergencyOverrideMinutes: 5, emergencyOverridesPerWeek: 2 };
const OVERRIDE_KEYS = ['overrideEnabled', 'overrideType', 'emergencyEnabled', 'quickExtendEnabled', 'extensionDuration',
    'emergencyOverrideMinutes', 'emergencyOverridesPerWeek', 'emergencyOverrideUsage'];

// Mirrors background.js resolveOverrideSettings: new keys win; before the '2.0-override-split'
// migration has run, the v1.38 switch (or the pre-1.38 Extension Duration) decides Quick extend
// and emergency passes default to on.
function resolveOverrideSwitches(items) {
    let enabled = items.overrideEnabled;
    let type = items.overrideType;
    if (typeof enabled !== 'boolean') {
        enabled = typeof items.extensionDuration === 'number' && items.extensionDuration > 0;
        if (enabled) type = 'extend';
    }
    return {
        emergency: typeof items.emergencyEnabled === 'boolean' ? items.emergencyEnabled : true,
        extend: typeof items.quickExtendEnabled === 'boolean' ? items.quickExtendEnabled : (enabled && type === 'extend'),
    };
}

// Date key of the Monday that starts the week containing `ms` (same as background.js).
function overrideWeekKey(ms) {
    const d = new Date(ms);
    d.setHours(0, 0, 0, 0);
    d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return localDateKey(d.getTime());
}

let overrideUsage = null;

function renderEmergencyLeft() {
    const perWeek = Math.min(readIntSetting('emergency-per-week', OVERRIDE_DEFAULTS.emergencyOverridesPerWeek, 1), 100);
    const used = overrideUsage && overrideUsage.weekKey === overrideWeekKey(Date.now()) ? (Number(overrideUsage.used) || 0) : 0;
    const left = Math.max(0, perWeek - used);
    document.getElementById('emergency-left').textContent = `${left} of ${perWeek} left this week.`;
}

function selectedOverrideType() {
    return document.getElementById('override-type-extend').checked ? 'extend' : 'emergency';
}

function syncOverrideFields() {
    const extend = selectedOverrideType() === 'extend';
    document.getElementById('override-extend-fields').hidden = !extend;
    document.getElementById('override-emergency-fields').hidden = extend;
}

function syncMasterSwitch() {
    const any = document.getElementById('emergency-enabled').checked || document.getElementById('quick-extend-enabled').checked;
    document.getElementById('override-enabled').checked = any;
}

function restoreOverride() {
    chrome.storage.local.get(OVERRIDE_KEYS, (items) => {
        const on = resolveOverrideSwitches(items);
        document.getElementById('emergency-enabled').checked = on.emergency;
        document.getElementById('quick-extend-enabled').checked = on.extend;
        syncMasterSwitch();
        document.getElementById('override-editor').hidden = !(on.emergency || on.extend);
        // Show the kind that's on (emergency first when both or neither are).
        document.getElementById(`override-type-${!on.emergency && on.extend ? 'extend' : 'emergency'}`).checked = true;
        const secs = items.extensionDuration;
        document.getElementById('extension-duration').value = typeof secs === 'number' && secs > 0 ? secs : OVERRIDE_DEFAULTS.extensionDuration;
        document.getElementById('emergency-minutes').value = items.emergencyOverrideMinutes ?? OVERRIDE_DEFAULTS.emergencyOverrideMinutes;
        document.getElementById('emergency-per-week').value = items.emergencyOverridesPerWeek ?? OVERRIDE_DEFAULTS.emergencyOverridesPerWeek;
        overrideUsage = items.emergencyOverrideUsage || null;
        syncOverrideFields();
        renderEmergencyLeft();
    });
}

function onMasterToggle() {
    const enabled = document.getElementById('override-enabled').checked;
    document.getElementById('override-editor').hidden = !enabled;
    if (enabled) {
        document.getElementById('emergency-enabled').checked = true;
        document.getElementById('override-type-emergency').checked = true;
        syncOverrideFields();
        chrome.storage.local.set({ emergencyEnabled: true }, () => showStatus('Emergency passes on.'));
    } else {
        document.getElementById('emergency-enabled').checked = false;
        document.getElementById('quick-extend-enabled').checked = false;
        chrome.storage.local.set({ emergencyEnabled: false, quickExtendEnabled: false }, () => showStatus('Emergency override off.'));
    }
}

function onEmergencyToggle() {
    const on = document.getElementById('emergency-enabled').checked;
    syncMasterSwitch();
    chrome.storage.local.set({ emergencyEnabled: on }, () => showStatus(on ? 'Emergency passes on.' : 'Emergency passes off.'));
}

function onQuickExtendToggle() {
    const on = document.getElementById('quick-extend-enabled').checked;
    syncMasterSwitch();
    chrome.storage.local.set({ quickExtendEnabled: on }, () => showStatus(on ? 'Quick extend on.' : 'Quick extend off.'));
}

// One number field changed: clamp it and save just that key.
function saveOverrideNumber(id, key, fallback, max) {
    const value = Math.min(readIntSetting(id, fallback, 1), max);
    document.getElementById(id).value = value;
    if (key === 'emergencyOverridesPerWeek') renderEmergencyLeft();
    chrome.storage.local.set({ [key]: value }, () => showStatus('Emergency override saved.'));
}

document.getElementById('override-enabled').addEventListener('change', onMasterToggle);
document.getElementById('emergency-enabled').addEventListener('change', onEmergencyToggle);
document.getElementById('quick-extend-enabled').addEventListener('change', onQuickExtendToggle);
document.querySelectorAll('input[name="override-type"]').forEach(r => r.addEventListener('change', syncOverrideFields));
document.getElementById('emergency-per-week').addEventListener('change',
    () => saveOverrideNumber('emergency-per-week', 'emergencyOverridesPerWeek', OVERRIDE_DEFAULTS.emergencyOverridesPerWeek, 100));
document.getElementById('emergency-minutes').addEventListener('change',
    () => saveOverrideNumber('emergency-minutes', 'emergencyOverrideMinutes', OVERRIDE_DEFAULTS.emergencyOverrideMinutes, 24 * 60));
document.getElementById('extension-duration').addEventListener('change',
    () => saveOverrideNumber('extension-duration', 'extensionDuration', OVERRIDE_DEFAULTS.extensionDuration, 24 * 60 * 60));

// Live "N of M left": a pass spent on a block screen while Settings is open.
if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local' || !changes.emergencyOverrideUsage) return;
        overrideUsage = changes.emergencyOverrideUsage.newValue || null;
        renderEmergencyLeft();
    });
}
