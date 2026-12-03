import browser from "webextension-polyfill";
import {run} from "~/utils/ScopeFunctions";
import Constants from "~/utils/Constants";
import {z} from "~/utils/Zod";
import {lazy} from "~/utils/Lazy";
import {isMac} from "~/utils/platform/Platform";
import {BehaviorSubject, Observable} from "rxjs";
import type {MediaFloatingRule, SyncedSiteRule} from "~/interfaces/SyncConfig";

let _currentConfig: Config | null = null
let _currentConfigSerialized: string | null = null
let _booted = false

let _onChanged: BehaviorSubject<Config> | null = null

function setCurrentConfig(config: Config) {
    const parsedConfig: Config = ConfigType.parse(config);
    const serialized = JSON.stringify(parsedConfig)
    if (_currentConfig != null && serialized === _currentConfigSerialized) {
        return
    }
    _currentConfig = parsedConfig
    _currentConfigSerialized = serialized
    if (_onChanged == null) {
        _onChanged = new BehaviorSubject(parsedConfig)
    } else {
        _onChanged.next(parsedConfig)
    }
}

export async function setConfigItem<K extends keyof Config>(key: K, value: Config[K]) {
    await browser.storage.local.set({[key]: value})
    setCurrentConfig(await getConfigsFromStorageOrDefault())
}

export async function setConfigItems(partial: Partial<Config>) {
    if (Object.keys(partial).length === 0) return
    await browser.storage.local.set(partial)
    setCurrentConfig(await getConfigsFromStorageOrDefault())
}


export async function boot() {
    if (!_booted) {
        _booted = true
        setCurrentConfig(await getConfigsFromStorageOrDefault())
        browser.storage.local.onChanged.addListener(() => {
            run(async () => {
                setCurrentConfig(await getConfigsFromStorageOrDefault())
            })
        })
        return true
    }
    return false
}

export function getLatestConfig() {
    if (_currentConfig == null) {
        throw new Error("Please first call boot config")
    }
    return _currentConfig
}

export function getOnChanged(): Observable<Config> {
    if (_onChanged == null) {
        throw new Error("Please first call boot config")
    }
    return _onChanged
}

export const MIN_ALLOWED_PORT = 1024
export const MAX_ALLOWED_PORT = 65535

export const SUPPORTED_LANGUAGES = ["auto", "zh_CN", "zh_TW", "en"] as const
export type LanguageOption = typeof SUPPORTED_LANGUAGES[number]

export const DEFAULT_REGISTERED_FILE_TYPES: string[] = [
    "zip", "rar", "7z", "tar", "gz", "bz2", "xz", "iso",
    "exe", "msi", "apk", "dmg", "deb", "rpm", "jar", "bin",
    "mp4", "mkv", "webm", "avi", "mov", "mpeg", "3gp",
    "mp3", "flac", "wav", "aac",
    "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "srt",
]

export const DEFAULT_MEDIA_FLOATING_RULES: MediaFloatingRule[] = [
    {extension: "FLV", enabled: true, minSizeKb: 0},
    {extension: "MP3", enabled: true, minSizeKb: 50},
    {extension: "MP4", enabled: true, minSizeKb: 0},
    {extension: "M4A", enabled: true, minSizeKb: 0},
    {extension: "MPG", enabled: true, minSizeKb: 0},
    {extension: "MPEG", enabled: true, minSizeKb: 0},
    {extension: "AVI", enabled: true, minSizeKb: 0},
    {extension: "WMV", enabled: true, minSizeKb: 0},
    {extension: "WMA", enabled: true, minSizeKb: 0},
    {extension: "WEBM", enabled: true, minSizeKb: 0},
    {extension: "MKV", enabled: true, minSizeKb: 0},
    {extension: "M3U8", enabled: true, minSizeKb: 0},
    {extension: "MPD", enabled: true, minSizeKb: 0},
    {extension: "OGG", enabled: true, minSizeKb: 0},
]

const MediaFloatingRuleSchema = z.object({
    extension: z.string(),
    enabled: z.boolean().catch(true),
    minSizeKb: z.int().catch(0),
})

const SyncedSiteRuleSchema = z.object({
    host: z.string(),
    username: z.string().nullable().optional().catch(null),
    password: z.string().nullable().optional().catch(null),
    hasPassword: z.boolean().optional().catch(false),
    hasCustomHeaders: z.boolean().optional().catch(false),
    userAgent: z.string().nullable().optional().catch(null),
    threadCount: z.int().nullable().optional().catch(null),
    maxConcurrentDownloads: z.int().nullable().optional().catch(null),
    speedLimit: z.number().nullable().optional().catch(null),
    autoCapture: z.boolean().nullable().optional().catch(null),
    showFloatingBar: z.boolean().nullable().optional().catch(null),
})

/**
 * ensure all keys have a catch block
 * otherwise the parse may fail!
 */
const ConfigType = z.object({
    language: z.enum(SUPPORTED_LANGUAGES).catch("auto"),
    extensionEnabled: z.boolean().catch(true),
    autoCaptureLinks: z.boolean().catch(true),
    popupEnabled: z.boolean().catch(true),
    contextMenuEnabled: z.boolean().catch(true),
    contextMenuDownloadLink: z.boolean().catch(true),
    contextMenuDownloadAllLinks: z.boolean().catch(true),
    contextMenuDownloadSelection: z.boolean().catch(true),
    port: z.int()
        .min(MIN_ALLOWED_PORT)
        .max(MAX_ALLOWED_PORT)
        .catch(Constants.defaultPort),
    sendHeaders: z.boolean().catch(true),
    registeredFileTypes: z.array(z.string()).catch(() => [...DEFAULT_REGISTERED_FILE_TYPES]),
    ignoredFileTypes: z.array(z.string()).catch([]),
    allowPassDownloadIfAppNotRespond: z.boolean().catch(true),
    closeNewTabIfItWasCaptured: z.boolean().catch(true),
    silentAddDownload: z.boolean().catch(false),
    silentStartDownload: z.boolean().catch(false),
    blacklistedUrls: z.array(z.string()).catch([]),
    // minimum file size to capture in kilobytes. 0 = no minimum (capture all sizes)
    captureFileSizeMinimumKb: z.int().catch(0),
    bypassShortcut: z.string().catch(() => {
        if (isMac()) {
            return "Backspace"
        }
        return "Delete"
    }),
    forceCaptureShortcut: z.string().catch(""),
    forceCaptureOnLeftClick: z.boolean().catch(false),
    forceCaptureIgnoreWebAssets: z.boolean().catch(true),
    floatingBarEnabled: z.boolean().catch(true),
    floatingBarStyle: z.enum(["full", "mini"]).catch("full"),
    floatingBarSelectionEnabled: z.boolean().catch(true),
    floatingBarMediaTypes: z.array(MediaFloatingRuleSchema).catch(() => [...DEFAULT_MEDIA_FLOATING_RULES]),
    floatingBarExceptionUrls: z.array(z.string()).catch([]),
    dontAutoCaptureFromMediaPlayers: z.boolean().catch(true),
    siteRules: z.array(SyncedSiteRuleSchema).catch([] as SyncedSiteRule[]),
    apiKey: z.string().catch(""),
    syncWithLocalApp: z.boolean().catch(true),
    syncLanguageFromApp: z.boolean().catch(true),
    syncThemeFromApp: z.boolean().catch(true),
    syncedThemeMode: z.enum(["dark", "light"]).catch("dark"),
    syncRevision: z.int().catch(0),
    lastSyncedAt: z.int().catch(0),
    hasPendingLocalSync: z.boolean().catch(false),
})

export type Config = z.infer<typeof ConfigType>
export const configKeys: ReadonlyArray<keyof Config> = ConfigType.keyof().options

const _defaultConfig = lazy(() => {
    return ConfigType.parse({})
})

export function getDefaultConfig() {
    return _defaultConfig.get()
}

async function getConfigsFromStorageOrDefault(): Promise<Config> {
    try {
        const records = await browser.storage.local.get([...configKeys]);
        return ConfigType.parse(records);
    } catch (e) {
        console.error("fail to parse config from the browser storage", e)
        return getDefaultConfig();
    }
}
