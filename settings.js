const DEFAULTS = {
    removal: 'none',
    fontSize: 16,
    dark: false,
    /** folders는 캐릭터 키마다 노션에 만들어 둔 페이지의 ID를 기억한다. */
    notion: { pageId: '', pageUrl: '', auto: false, folders: {} },
};

export function getSettings() {
    return { ...DEFAULTS, ...SillyTavern.getContext().extensionSettings.logsave };
}

export function saveSettings(patch) {
    const context = SillyTavern.getContext();
    context.extensionSettings.logsave = { ...getSettings(), ...patch };
    context.saveSettingsDebounced();
}
