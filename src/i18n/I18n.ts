import browser from "webextension-polyfill";
import * as Configs from "~/configs/Config";
import enMessages from "~/i18n/locales/en.json";
import zhCnMessages from "~/i18n/locales/zh_CN.json";
import zhTwMessages from "~/i18n/locales/zh_TW.json";

export type ResolvedLocale = "en" | "zh_CN" | "zh_TW";
export type MessageKey = keyof typeof enMessages;

export interface LocaleMessageEntry {
    message: string;
    placeholders?: Record<string, {
        content: string;
        example?: string;
    }>;
}

type MessageDictionary = Record<string, LocaleMessageEntry>;

const LOCALE_MESSAGES: Record<ResolvedLocale, MessageDictionary> = {
    en: enMessages as MessageDictionary,
    zh_CN: zhCnMessages as MessageDictionary,
    zh_TW: zhTwMessages as MessageDictionary,
};

export interface LanguageOptionDescriptor {
    value: Configs.LanguageOption;
    labelKey?: MessageKey;
    nativeLabel?: string;
}

export const LANGUAGE_OPTIONS: ReadonlyArray<LanguageOptionDescriptor> = [
    {value: "auto", labelKey: "config_language_auto"},
    {value: "zh_CN", nativeLabel: "简体中文"},
    {value: "zh_TW", nativeLabel: "繁體中文"},
    {value: "en", nativeLabel: "English"},
];

function getBrowserUiLanguage(): string {
    try {
        const uiLanguage = browser.i18n?.getUILanguage?.();
        if (uiLanguage) {
            return uiLanguage;
        }
    } catch {
        // 非扩展环境或 API 不可用时回退到 navigator.language
    }
    if (typeof navigator !== "undefined" && navigator.language) {
        return navigator.language;
    }
    return "en";
}

export function resolveLocale(
    language: Configs.LanguageOption,
    uiLanguageOverride?: string,
): ResolvedLocale {
    if (language === "zh_CN" || language === "zh_TW" || language === "en") {
        return language;
    }
    const raw = (uiLanguageOverride ?? getBrowserUiLanguage()).trim().toLowerCase().replace(/-/g, "_");
    if (
        raw === "zh_tw"
        || raw === "zh_hk"
        || raw === "zh_mo"
        || raw.includes("hant")
    ) {
        return "zh_TW";
    }
    if (raw === "zh" || raw.startsWith("zh_")) {
        return "zh_CN";
    }
    return "en";
}

export function getHtmlLang(locale: ResolvedLocale): string {
    switch (locale) {
        case "zh_CN":
            return "zh-CN";
        case "zh_TW":
            return "zh-TW";
        case "en":
        default:
            return "en";
    }
}

export function formatMessage(
    entry: LocaleMessageEntry,
    substitutions?: string | string[],
): string {
    const subs = substitutions === undefined
        ? []
        : (Array.isArray(substitutions) ? substitutions : [substitutions]);

    let result = entry.message;

    // 先替换具名占位符（WebExtension 规范对 $name$ 大小写不敏感）
    if (entry.placeholders) {
        const placeholderMap = new Map<string, string>();
        for (const [name, spec] of Object.entries(entry.placeholders)) {
            const resolvedContent = spec.content.replace(/\$([1-9]\d*)/g, (_m, idxStr) => {
                const idx = Number.parseInt(idxStr, 10) - 1;
                return subs[idx] ?? "";
            });
            placeholderMap.set(name.toLowerCase(), resolvedContent);
        }
        result = result.replace(/\$([A-Za-z0-9_@]+)\$/g, (match, name) => {
            const replacement = placeholderMap.get(name.toLowerCase());
            return replacement !== undefined ? replacement : match;
        });
    }

    // 再替换位置占位符 $1..$9 与转义 $$
    result = result.replace(/\$([1-9]|\$)/g, (_match, token) => {
        if (token === "$") {
            return "$";
        }
        const idx = Number.parseInt(token, 10) - 1;
        return subs[idx] ?? "";
    });

    return result;
}

export function getCurrentLocale(languageOverride?: Configs.LanguageOption): ResolvedLocale {
    if (languageOverride !== undefined) {
        return resolveLocale(languageOverride);
    }
    try {
        return resolveLocale(Configs.getLatestConfig().language);
    } catch {
        return resolveLocale("auto");
    }
}

export function getLanguageOptionLabel(
    option: LanguageOptionDescriptor,
    languageOverride?: Configs.LanguageOption,
): string {
    if (option.labelKey) {
        return t(option.labelKey, undefined, languageOverride);
    }
    return option.nativeLabel ?? option.value;
}

export function t(
    key: MessageKey,
    substitutions?: string | string[],
    languageOverride?: Configs.LanguageOption,
): string {
    const locale = getCurrentLocale(languageOverride);
    const dictionary = LOCALE_MESSAGES[locale];
    const entry = dictionary[key] ?? LOCALE_MESSAGES.en[key];
    if (!entry) {
        return String(key);
    }
    return formatMessage(entry, substitutions);
}
