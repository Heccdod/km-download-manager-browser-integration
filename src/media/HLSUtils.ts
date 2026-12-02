import {MasterPlaylist, MediaPlaylist} from "hls-parser/types";
import HLS from "hls-parser";

export function parseHLSSilently() {
    HLS.setOptions({
        silent: true,
    })
}

function isDrmMethod(method?: string | null): boolean {
    if (!method) return false
    const upper = method.trim().toUpperCase()
    // NONE 与 AES-128 已由 KMDM 引擎支持，仅将 SAMPLE-AES 系列 DRM 视为受保护流
    return upper !== "NONE" && upper !== "AES-128"
}

export function isPlayListEncrypted(playlist: MasterPlaylist) {
    return playlist
        .sessionKeyList
        .some(key => isDrmMethod(key.method));
}

export function isMediaPlayListEncrypted(playlist: MediaPlaylist) {
    return playlist.segments.some(
        segment =>
            segment.key &&
            isDrmMethod(segment.key.method)
    );
}

export function hasAes128Encryption(playlist: MediaPlaylist) {
    return playlist.segments.some(
        segment => segment.key?.method?.trim().toUpperCase() === "AES-128"
    )
}

export const HLS_CONTENT_TYPES = [
    "application/x-mpegurl",
    "application/vnd.apple.mpegurl",
    "application/mpegurl",
    "audio/mpegurl",
    "audio/x-mpegurl",
]

export const DASH_CONTENT_TYPES = [
    "application/dash+xml",
    "video/vnd.mpeg.dash.mpd",
]

export const MAX_HLS_PLAYLIST_SIZE = 4 * 1024 * 1024 // 4MiB
export const MAX_DASH_MANIFEST_SIZE = 4 * 1024 * 1024 // 4MiB
