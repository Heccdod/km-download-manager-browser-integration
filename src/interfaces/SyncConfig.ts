export interface DesktopSyncState {
    language?: string | null;
    themeIsLight: boolean;
    silentToastPreferred: boolean;
    appVersion: string;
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
