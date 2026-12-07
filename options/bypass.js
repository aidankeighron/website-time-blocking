// Bypass tab: emergency override / quick extend.


// --- Emergency Override ---
// One switch, two kinds: 'emergency' (N passes a week of M minutes) or 'extend' (the old
// Extend button, N seconds, unlimited). The switch and the kind save immediately; the numbers
// are saved with the Save button. Defaults mirror background.js's OVERRIDE_DEFAULTS.
const OVERRIDE_DEFAULTS = { extensionDuration: 30, emergencyOverrideMinutes: 5, emergencyOverridesPerWeek: 2 };

function selectedOverrideType() {
    return document.getElementById('override-type-extend').checked ? 'extend' : 'emergency';
}

function syncOverrideFields() {
    const extend = selectedOverrideType() === 'extend';
    document.getElementById('override-extend-fields').hidden = !extend;
    document.getElementById('override-emergency-fields').hidden = extend;
}

function restoreOverride() {
    chrome.storage.local.get(['overrideEnabled', 'overrideType', 'extensionDuration',
        'emergencyOverrideMinutes', 'emergencyOverridesPerWeek'], (items) => {
        let enabled = items.overrideEnabled;
        let type = items.overrideType;
        if (typeof enabled !== 'boolean') {
            // Not migrated yet (see background.js's migrateOverrideSettings): the pre-1.38
            // Extension Duration setting decides, 0 meaning off.
            enabled = typeof items.extensionDuration === 'number' && items.extensionDuration > 0;
            if (enabled) type = 'extend';
        }
        type = type === 'extend' ? 'extend' : 'emergency';
        document.getElementById('override-enabled').checked = enabled;
        document.getElementById('override-editor').hidden = !enabled;
        document.getElementById(`override-type-${type}`).checked = true;
        const secs = items.extensionDuration;
        document.getElementById('extension-duration').value = typeof secs === 'number' && secs > 0 ? secs : OVERRIDE_DEFAULTS.extensionDuration;
        document.getElementById('emergency-minutes').value = items.emergencyOverrideMinutes ?? OVERRIDE_DEFAULTS.emergencyOverrideMinutes;
        document.getElementById('emergency-per-week').value = items.emergencyOverridesPerWeek ?? OVERRIDE_DEFAULTS.emergencyOverridesPerWeek;
        syncOverrideFields();
    });
}

function onOverrideToggle() {
    const enabled = document.getElementById('override-enabled').checked;
    document.getElementById('override-editor').hidden = !enabled;
    chrome.storage.local.set({ overrideEnabled: enabled, overrideType: selectedOverrideType() }, () => {
        showStatus(enabled ? 'Emergency override on.' : 'Emergency override off.');
    });
}

function onOverrideTypeChange() {
    syncOverrideFields();
    const type = selectedOverrideType();
    chrome.storage.local.set({ overrideType: type }, () => {
        showStatus(type === 'extend' ? 'Using quick extend.' : 'Using emergency passes.');
    });
}

function saveOverride() {
    const extensionDuration = Math.min(readIntSetting('extension-duration', OVERRIDE_DEFAULTS.extensionDuration, 1), 24 * 60 * 60);
    const emergencyOverrideMinutes = Math.min(readIntSetting('emergency-minutes', OVERRIDE_DEFAULTS.emergencyOverrideMinutes, 1), 24 * 60);
    const emergencyOverridesPerWeek = Math.min(readIntSetting('emergency-per-week', OVERRIDE_DEFAULTS.emergencyOverridesPerWeek, 1), 100);
    document.getElementById('extension-duration').value = extensionDuration;
    document.getElementById('emergency-minutes').value = emergencyOverrideMinutes;
    document.getElementById('emergency-per-week').value = emergencyOverridesPerWeek;
    chrome.storage.local.set({
        overrideType: selectedOverrideType(),
        extensionDuration, emergencyOverrideMinutes, emergencyOverridesPerWeek,
    }, () => showStatus('Emergency override saved.'));
}

document.getElementById('override-enabled').addEventListener('change', onOverrideToggle);
document.querySelectorAll('input[name="override-type"]').forEach(r => r.addEventListener('change', onOverrideTypeChange));
document.getElementById('save-override').addEventListener('click', saveOverride);
