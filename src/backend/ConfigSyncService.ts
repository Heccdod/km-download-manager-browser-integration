import * as Backend from "~/backend/Backend";
import * as Configs from "~/configs/Config";
import {Config, LanguageOption} from "~/configs/Config";
import {ExtensionSyncProfile, SyncActionResult, SyncConfigResponse} from "~/interfaces/SyncConfig";
import {Disposable} from "~/utils/disposable";

const SYNC_POLL_INTERVAL_MS = 60_000
const INITIAL_SYNC_DELAY_MS = 1_500
const PUSH_DEBOUNCE_MS = 800
const RECONNECT_SYNC_DEBOUNCE_MS = 500

let isApplyingRemote = false
let syncInFlight: Promise<SyncActionResult> | null = null
let lastSyncedProfileSignature: string | null = null

export function extractExtensionSyncProfile(config: Config): ExtensionSyncProfile {
    return {
        autoCaptureLinks: config.autoCaptureLinks,
        popupEnabled: config.popupEnabled,
        contextMenuEnabled: config.contextMenuEnabled,
        sendHeaders: config.sendHeaders,
        registeredFileTypes: [...config.registeredFileTypes],
        blacklistedUrls: [...config.blacklistedUrls],
        captureFileSizeMinimumKb: config.captureFileSizeMinimumKb,
        allowPassDownloadIfAppNotRespond: config.allowPassDownloadIfAppNotRespond,
        closeNewTabIfItWasCaptured: config.closeNewTabIfItWasCaptured,
        silentAddDownload: config.silentAddDownload,
        silentStartDownload: config.silentStartDownload,
        bypassShortcut: config.bypassShortcut,
    }
}

export function profileSignature(profile: ExtensionSyncProfile): string {
    return JSON.stringify(profile)
}

export function mapDesktopLanguageToExtension(desktopLang?: string | null): LanguageOption | null {
    if (desktopLang == null || desktopLang.trim() === "") {
        return "auto"
    }
    const normalized = desktopLang.trim().replace("-", "_").toLowerCase()
    if (normalized === "zh_cn" || normalized === "zh_hans" || normalized === "zh") {
        return "zh_CN"
    }
    if (normalized === "zh_tw" || normalized === "zh_hk" || normalized === "zh_hant") {
        return "zh_TW"
    }
    if (normalized === "en" || normalized.startsWith("en_")) {
        return "en"
    }
    return null
}

function buildRemotePatch(
    localConfig: Config,
    remote: SyncConfigResponse,
    applyRemoteProfile: boolean,
): Partial<Config> {
    const patch: Partial<Config> = {}
    if (localConfig.syncThemeFromApp) {
        const nextTheme: "dark" | "light" = remote.desktop.themeIsLight ? "light" : "dark"
        if (localConfig.syncedThemeMode !== nextTheme) {
            patch.syncedThemeMode = nextTheme
        }
    }
    if (localConfig.syncLanguageFromApp) {
        const mappedLang = mapDesktopLanguageToExtension(remote.desktop.language)
        if (mappedLang !== null && localConfig.language !== mappedLang) {
            patch.language = mappedLang
        }
    }
    if (applyRemoteProfile && remote.extensionProfile != null) {
        const p = remote.extensionProfile
        patch.autoCaptureLinks = p.autoCaptureLinks
        patch.popupEnabled = p.popupEnabled
        patch.contextMenuEnabled = p.contextMenuEnabled
        patch.sendHeaders = p.sendHeaders
        patch.registeredFileTypes = p.registeredFileTypes
        patch.blacklistedUrls = p.blacklistedUrls
        patch.captureFileSizeMinimumKb = p.captureFileSizeMinimumKb
        patch.allowPassDownloadIfAppNotRespond = p.allowPassDownloadIfAppNotRespond
        patch.closeNewTabIfItWasCaptured = p.closeNewTabIfItWasCaptured
        patch.silentAddDownload = p.silentAddDownload
        patch.silentStartDownload = p.silentStartDownload
        patch.bypassShortcut = p.bypassShortcut
    }
    if (remote.revision > 0 && localConfig.syncRevision !== remote.revision) {
        patch.syncRevision = remote.revision
    }
    patch.lastSyncedAt = Date.now()
    return patch
}

async function applyPatchQuietly(patch: Partial<Config>, syncedProfile?: ExtensionSyncProfile | null) {
    if (Object.keys(patch).length === 0) return
    isApplyingRemote = true
    try {
        if (syncedProfile != null) {
            lastSyncedProfileSignature = profileSignature(syncedProfile)
        }
        await Configs.setConfigItems(patch)
    } finally {
        isApplyingRemote = false
    }
}

export async function syncNow(preferPushIfLocalChanged: boolean = false): Promise<SyncActionResult> {
    if (syncInFlight != null) {
        return await syncInFlight
    }
    const runner = runSync(preferPushIfLocalChanged).finally(() => {
        syncInFlight = null
    })
    syncInFlight = runner
    return await runner
}

async function runSync(preferPushIfLocalChanged: boolean): Promise<SyncActionResult> {
    const localConfig = Configs.getLatestConfig()
    if (!localConfig.syncWithLocalApp) {
        return {success: false, error: "sync_disabled"}
    }
    try {
        const remote = await Backend.getSyncConfig()
        const localProfile = extractExtensionSyncProfile(localConfig)
        const localSig = profileSignature(localProfile)

        // 1. 桌面端尚无扩展档案，或本地有未推送的新变更且优先推送时 -> 上传至桌面端
        const shouldSeedDesktop = remote.revision === 0 || remote.extensionProfile == null
        const hasPendingLocalChange = lastSyncedProfileSignature !== null && localSig !== lastSyncedProfileSignature

        if (shouldSeedDesktop || (preferPushIfLocalChanged && hasPendingLocalChange)) {
            const baseRevision = shouldSeedDesktop ? 0 : localConfig.syncRevision
            const putResult = await Backend.putSyncConfig(baseRevision, localProfile, shouldSeedDesktop)
            const authoritative = putResult.data
            const applyRemoteOnConflict = putResult.conflict
            const effectiveProfile = authoritative.extensionProfile ?? localProfile
            const patch = buildRemotePatch(localConfig, authoritative, applyRemoteOnConflict)
            await applyPatchQuietly(patch, effectiveProfile)
            return {
                success: true,
                revision: authoritative.revision,
                syncedAt: patch.lastSyncedAt ?? Date.now(),
                desktopAppVersion: authoritative.desktop.appVersion,
            }
        }

        // 2. 以桌面最新状态为准对齐语言、主题与扩展档案
        const shouldApplyRemoteProfile =
            remote.extensionProfile != null &&
            (remote.revision > localConfig.syncRevision || !preferPushIfLocalChanged)
        const patch = buildRemotePatch(localConfig, remote, shouldApplyRemoteProfile)
        const effectiveProfile = shouldApplyRemoteProfile && remote.extensionProfile != null
            ? remote.extensionProfile
            : localProfile
        await applyPatchQuietly(patch, effectiveProfile)
        return {
            success: true,
            revision: remote.revision,
            syncedAt: patch.lastSyncedAt ?? Date.now(),
            desktopAppVersion: remote.desktop.appVersion,
        }
    } catch (e: any) {
        return {
            success: false,
            error: e?.message ? String(e.message) : "sync_failed",
        }
    }
}

export function startConfigSyncService() {
    const disposable = new Disposable()
    const initialConfig = Configs.getLatestConfig()
    lastSyncedProfileSignature = profileSignature(extractExtensionSyncProfile(initialConfig))

    let prevEnabled = initialConfig.syncWithLocalApp
    let prevPort = initialConfig.port
    let prevApiKey = initialConfig.apiKey
    let prevSyncLang = initialConfig.syncLanguageFromApp
    let prevSyncTheme = initialConfig.syncThemeFromApp

    let pushTimer: ReturnType<typeof setTimeout> | null = null
    let pullTimer: ReturnType<typeof setTimeout> | null = null

    const initialTimer = setTimeout(() => {
        if (Configs.getLatestConfig().syncWithLocalApp) {
            void syncNow(false)
        }
    }, INITIAL_SYNC_DELAY_MS)

    const intervalId = setInterval(() => {
        if (Configs.getLatestConfig().syncWithLocalApp) {
            void syncNow(false)
        }
    }, SYNC_POLL_INTERVAL_MS)

    const sub = Configs.getOnChanged().subscribe((config) => {
        if (isApplyingRemote) {
            return
        }
        const reconnectOrToggleChanged =
            config.syncWithLocalApp !== prevEnabled ||
            config.port !== prevPort ||
            config.apiKey !== prevApiKey ||
            config.syncLanguageFromApp !== prevSyncLang ||
            config.syncThemeFromApp !== prevSyncTheme

        prevEnabled = config.syncWithLocalApp
        prevPort = config.port
        prevApiKey = config.apiKey
        prevSyncLang = config.syncLanguageFromApp
        prevSyncTheme = config.syncThemeFromApp

        if (!config.syncWithLocalApp) {
            return
        }

        if (reconnectOrToggleChanged) {
            if (pullTimer != null) clearTimeout(pullTimer)
            pullTimer = setTimeout(() => {
                void syncNow(false)
            }, RECONNECT_SYNC_DEBOUNCE_MS)
        }

        const nextSig = profileSignature(extractExtensionSyncProfile(config))
        if (nextSig !== lastSyncedProfileSignature) {
            if (pushTimer != null) clearTimeout(pushTimer)
            pushTimer = setTimeout(() => {
                void syncNow(true)
            }, PUSH_DEBOUNCE_MS)
        }
    })

    disposable.add(() => {
        clearTimeout(initialTimer)
        clearInterval(intervalId)
        if (pushTimer != null) clearTimeout(pushTimer)
        if (pullTimer != null) clearTimeout(pullTimer)
        sub.unsubscribe()
    })

    return disposable
}
