import * as Backend from "~/backend/Backend";
import * as Configs from "~/configs/Config";
import {
    Config,
    DEFAULT_MEDIA_FLOATING_RULES,
    LanguageOption,
} from "~/configs/Config";
import {ExtensionSyncProfile, SyncActionResult, SyncConfigResponse, SyncedSiteRule} from "~/interfaces/SyncConfig";
import {normalizeSiteHostPattern} from "~/utils/SiteRuleMatcher";
import {Disposable} from "~/utils/disposable";

const SYNC_POLL_INTERVAL_MS = 20_000
const INITIAL_SYNC_DELAY_MS = 1_200
const PUSH_DEBOUNCE_MS = 400
const RECONNECT_SYNC_DEBOUNCE_MS = 400

let applyingRemoteDepth = 0
let syncInFlight: Promise<SyncActionResult> | null = null
let pendingPushRequested = false
let lastSyncedProfileSignature: string | null = null

export function isApplyingRemoteConfig(): boolean {
    return applyingRemoteDepth > 0
}

function runQuietly<T>(action: () => Promise<T> | T): Promise<T> {
    applyingRemoteDepth++
    let pending: Promise<T>
    try {
        pending = Promise.resolve(action())
    } catch (e) {
        applyingRemoteDepth = Math.max(0, applyingRemoteDepth - 1)
        return Promise.reject(e)
    }
    return pending.finally(() => {
        applyingRemoteDepth = Math.max(0, applyingRemoteDepth - 1)
    })
}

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
        // M12 新增扩展统一配置与站点规则
        extensionEnabled: config.extensionEnabled,
        ignoredFileTypes: [...config.ignoredFileTypes],
        forceCaptureShortcut: config.forceCaptureShortcut,
        forceCaptureOnLeftClick: config.forceCaptureOnLeftClick,
        forceCaptureIgnoreWebAssets: config.forceCaptureIgnoreWebAssets,
        contextMenuDownloadLink: config.contextMenuDownloadLink,
        contextMenuDownloadAllLinks: config.contextMenuDownloadAllLinks,
        contextMenuDownloadSelection: config.contextMenuDownloadSelection,
        floatingBarEnabled: config.floatingBarEnabled,
        floatingBarStyle: config.floatingBarStyle,
        floatingBarSelectionEnabled: config.floatingBarSelectionEnabled,
        floatingBarMediaTypes: config.floatingBarMediaTypes.map((r) => ({...r})),
        floatingBarExceptionUrls: [...config.floatingBarExceptionUrls],
        dontAutoCaptureFromMediaPlayers: config.dontAutoCaptureFromMediaPlayers,
        siteRules: config.siteRules.map((s) => ({...s})),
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

        // M12 新增字段（远端缺省时保留本地值或安全默认值）
        if (p.extensionEnabled !== undefined) {
            patch.extensionEnabled = p.extensionEnabled
        }
        if (p.ignoredFileTypes !== undefined) {
            patch.ignoredFileTypes = p.ignoredFileTypes
        }
        if (p.forceCaptureShortcut !== undefined) {
            patch.forceCaptureShortcut = p.forceCaptureShortcut
        }
        if (p.forceCaptureOnLeftClick !== undefined) {
            patch.forceCaptureOnLeftClick = p.forceCaptureOnLeftClick
        }
        if (p.forceCaptureIgnoreWebAssets !== undefined) {
            patch.forceCaptureIgnoreWebAssets = p.forceCaptureIgnoreWebAssets
        }
        if (p.contextMenuDownloadLink !== undefined) {
            patch.contextMenuDownloadLink = p.contextMenuDownloadLink
        }
        if (p.contextMenuDownloadAllLinks !== undefined) {
            patch.contextMenuDownloadAllLinks = p.contextMenuDownloadAllLinks
        }
        if (p.contextMenuDownloadSelection !== undefined) {
            patch.contextMenuDownloadSelection = p.contextMenuDownloadSelection
        }
        if (p.floatingBarEnabled !== undefined) {
            patch.floatingBarEnabled = p.floatingBarEnabled
        }
        if (p.floatingBarStyle === "full" || p.floatingBarStyle === "mini") {
            patch.floatingBarStyle = p.floatingBarStyle
        }
        if (p.floatingBarSelectionEnabled !== undefined) {
            patch.floatingBarSelectionEnabled = p.floatingBarSelectionEnabled
        }
        if (p.floatingBarMediaTypes !== undefined) {
            patch.floatingBarMediaTypes = p.floatingBarMediaTypes.length > 0
                ? p.floatingBarMediaTypes
                : [...DEFAULT_MEDIA_FLOATING_RULES]
        }
        if (p.floatingBarExceptionUrls !== undefined) {
            patch.floatingBarExceptionUrls = p.floatingBarExceptionUrls
        }
        if (p.dontAutoCaptureFromMediaPlayers !== undefined) {
            patch.dontAutoCaptureFromMediaPlayers = p.dontAutoCaptureFromMediaPlayers
        }
        if (p.siteRules !== undefined) {
            patch.siteRules = p.siteRules
        }
    }
    if (remote.revision > 0 && localConfig.syncRevision !== remote.revision) {
        patch.syncRevision = remote.revision
    }
    patch.lastSyncedAt = Date.now()
    patch.hasPendingLocalSync = false
    return patch
}

function mergeInitialSiteRules(
    desktopRules: ReadonlyArray<SyncedSiteRule> | undefined,
    localRules: ReadonlyArray<SyncedSiteRule>,
): SyncedSiteRule[] {
    const merged: SyncedSiteRule[] = (desktopRules ?? []).map((r) => ({...r}))
    const seenKeys = new Set(merged.map((r) => normalizeSiteHostPattern(r.host)))
    for (const localRule of localRules) {
        const key = normalizeSiteHostPattern(localRule.host)
        if (key && !seenKeys.has(key)) {
            seenKeys.add(key)
            merged.push({...localRule})
        }
    }
    return merged
}

async function applyPatchQuietly(
    patch: Partial<Config>,
    options: {
        useNormalizedLocalProfileForSignature?: boolean
        fallbackSyncedProfile?: ExtensionSyncProfile | null
    } = {},
) {
    if (Object.keys(patch).length === 0) return
    await runQuietly(async () => {
        await Configs.setConfigItems(patch)
        if (options.useNormalizedLocalProfileForSignature) {
            // 远端档案落盘并经 Zod 规范化后，直接基于最新本地配置计算签名，彻底消除规范化差异导致的签名漂移
            lastSyncedProfileSignature = profileSignature(
                extractExtensionSyncProfile(Configs.getLatestConfig()),
            )
        } else if (options.fallbackSyncedProfile != null) {
            lastSyncedProfileSignature = profileSignature(options.fallbackSyncedProfile)
        }
    })
}

export async function syncNow(preferPushIfLocalChanged: boolean = false): Promise<SyncActionResult> {
    if (syncInFlight != null) {
        if (preferPushIfLocalChanged) {
            pendingPushRequested = true
        }
        const inFlightResult = await syncInFlight
        if (pendingPushRequested) {
            pendingPushRequested = false
            return await syncNow(true)
        }
        return inFlightResult
    }
    const runner = runSync(preferPushIfLocalChanged).finally(() => {
        syncInFlight = null
    })
    syncInFlight = runner
    return await runner
}

async function pushLocalProfile(
    localConfig: Config,
    localProfile: ExtensionSyncProfile,
    shouldSeedDesktop: boolean,
): Promise<SyncActionResult> {
    const baseRevision = shouldSeedDesktop ? 0 : localConfig.syncRevision
    const putResult = await Backend.putSyncConfig(baseRevision, localProfile, shouldSeedDesktop)
    const authoritative = putResult.data
    const applyRemoteOnConflict = putResult.conflict
    const patch = buildRemotePatch(localConfig, authoritative, applyRemoteOnConflict)
    await applyPatchQuietly(patch, {
        useNormalizedLocalProfileForSignature: applyRemoteOnConflict,
        fallbackSyncedProfile: localProfile,
    })
    return {
        success: true,
        revision: authoritative.revision,
        syncedAt: patch.lastSyncedAt ?? Date.now(),
        desktopAppVersion: authoritative.desktop.appVersion,
    }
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

        const shouldSeedDesktop = remote.revision === 0 || remote.extensionProfile == null
        const hasMemoryChange = lastSyncedProfileSignature !== null && localSig !== lastSyncedProfileSignature
        const hasPendingLocalChange = localConfig.hasPendingLocalSync || hasMemoryChange

        // 1. 桌面端尚无扩展档案 -> 直接上传本地配置作为初始种子
        if (shouldSeedDesktop) {
            return await pushLocalProfile(localConfig, localProfile, true)
        }

        // 2. 初次连接且本地未建立同步基线 (syncRevision === 0) 且桌面端已有档案：
        // 即使首次拉取前本地已修改规则并置 hasPendingLocalSync = true，也优先走并集合并路径，
        // 避免以 baseRevision = 0 直接 PUT 触发 409 冲突导致本地站点规则被远端全量覆盖丢失。
        if (localConfig.syncRevision === 0 && remote.revision > 0 && remote.extensionProfile != null) {
            const mergedRules = mergeInitialSiteRules(remote.extensionProfile.siteRules, localConfig.siteRules)
            const mergedRemoteProfile: ExtensionSyncProfile = {
                ...remote.extensionProfile,
                siteRules: mergedRules,
            }
            const needsPushMergedRules = mergedRules.length > (remote.extensionProfile.siteRules?.length ?? 0)
            if (needsPushMergedRules) {
                const putMerged = await Backend.putSyncConfig(remote.revision, mergedRemoteProfile, false)
                const auth = putMerged.data
                const patch = buildRemotePatch(localConfig, auth, true)
                await applyPatchQuietly(patch, {
                    useNormalizedLocalProfileForSignature: true,
                })
                return {
                    success: true,
                    revision: auth.revision,
                    syncedAt: patch.lastSyncedAt ?? Date.now(),
                    desktopAppVersion: auth.desktop.appVersion,
                }
            }
            const patch = buildRemotePatch(localConfig, remote, true)
            await applyPatchQuietly(patch, {
                useNormalizedLocalProfileForSignature: true,
            })
            return {
                success: true,
                revision: remote.revision,
                syncedAt: patch.lastSyncedAt ?? Date.now(),
                desktopAppVersion: remote.desktop.appVersion,
            }
        }

        // 3. 已建立同步基线且本地有未推送的新变更且优先推送时 -> 上传至桌面端
        if (preferPushIfLocalChanged && hasPendingLocalChange) {
            return await pushLocalProfile(localConfig, localProfile, false)
        }

        // 4. 当远端 revision 有更新，或无待推送变更时对齐语言、主题与扩展档案
        const shouldApplyRemoteProfile =
            remote.extensionProfile != null &&
            remote.revision > localConfig.syncRevision
        const patch = buildRemotePatch(localConfig, remote, shouldApplyRemoteProfile)
        await applyPatchQuietly(patch, {
            useNormalizedLocalProfileForSignature: shouldApplyRemoteProfile,
            fallbackSyncedProfile: localProfile,
        })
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
        if (isApplyingRemoteConfig()) {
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
            if (!config.hasPendingLocalSync) {
                // 等待异步存储写入 settle 后再复位深度计数，避免 storage.onChanged 回弹或并发覆写标志位
                void runQuietly(() => Configs.setConfigItem("hasPendingLocalSync", true)).catch(() => {
                    // 静默忽略临时存储写入异常，避免产生未捕获的 Promise 拒绝
                })
            }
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
