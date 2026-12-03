export interface DesktopSyncState {
    language?: string | null;
    themeIsLight: boolean;
    silentToastPreferred: boolean;
    appVersion: string;
}

export interface MediaFloatingRule {
    extension: string;
    enabled: boolean;
    minSizeKb: number;
}

export interface SyncedSiteRule {
    host: string;
    username?: string | null;
    password?: string | null;
    hasPassword?: boolean;
    hasCustomHeaders?: boolean;
    userAgent?: string | null;
    threadCount?: number | null;
    maxConcurrentDownloads?: number | null;
    speedLimit?: number | null;
    autoCapture?: boolean | null;
    showFloatingBar?: boolean | null;
}

export interface ExtensionSyncProfile {
    autoCaptureLinks: boolean;
    popupEnabled: boolean;
    contextMenuEnabled: boolean;
    sendHeaders: boolean;
    registeredFileTypes: string[];
    blacklistedUrls: string[];
    captureFileSizeMinimumKb: number;
    allowPassDownloadIfAppNotRespond: boolean;
    closeNewTabIfItWasCaptured: boolean;
    silentAddDownload: boolean;
    silentStartDownload: boolean;
    bypassShortcut: string;
    // M12 新增：全量扩展统一配置与站点联动规则
    extensionEnabled?: boolean;
    ignoredFileTypes?: string[];
    forceCaptureShortcut?: string;
    forceCaptureOnLeftClick?: boolean;
    forceCaptureIgnoreWebAssets?: boolean;
    contextMenuDownloadLink?: boolean;
    contextMenuDownloadAllLinks?: boolean;
    contextMenuDownloadSelection?: boolean;
    floatingBarEnabled?: boolean;
    floatingBarStyle?: "full" | "mini" | string;
    floatingBarSelectionEnabled?: boolean;
    floatingBarMediaTypes?: MediaFloatingRule[];
    floatingBarExceptionUrls?: string[];
    dontAutoCaptureFromMediaPlayers?: boolean;
    siteRules?: SyncedSiteRule[];
}

export interface SyncConfigResponse {
    desktop: DesktopSyncState;
    extensionProfile?: ExtensionSyncProfile | null;
    revision: number;
    updatedAtEpochMs: number;
}

export interface UpdateExtensionSyncRequest {
    baseRevision: number;
    force?: boolean;
    profile: ExtensionSyncProfile;
}

export interface PutSyncConfigResult {
    conflict: boolean;
    data: SyncConfigResponse;
}

export interface SyncActionResult {
    success: boolean;
    revision?: number;
    syncedAt?: number;
    desktopAppVersion?: string;
    error?: string;
}
