// Mapping of common media content types to file extensions
const CONTENT_TYPE_TO_EXTENSION: Record<string, string> = {
    // Video
    "video/mp4": "mp4",
    "video/webm": "webm",
    "video/ogg": "ogv",
    "video/quicktime": "mov",
    "video/x-msvideo": "avi",
    "video/x-flv": "flv",
    "video/flv": "flv",
    "video/mpeg": "mpeg",
    "video/x-matroska": "mkv",
    "video/matroska": "mkv",
    "video/3gpp": "3gp",
    "video/3gpp2": "3g2",
    "video/x-ms-wmv": "wmv",
    "video/x-ms-asf": "asf",
    "video/x-m4v": "m4v",

    // Audio
    "audio/mpeg": "mp3",
    "audio/mp3": "mp3",
    "audio/ogg": "ogg",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/webm": "webm",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/aac": "aac",
    "audio/x-aac": "aac",
    "audio/flac": "flac",
    "audio/x-flac": "flac",
    "audio/x-ms-wma": "wma",
};

const SEGMENT_EXTENSIONS = new Set(["ts", "m4s", "cmfv", "cmfa", "f4f", "f4s"])
const KNOWN_MEDIA_EXTENSIONS = new Set([
    "mp4", "m4v", "webm", "mkv", "flv", "avi", "mov", "wmv", "mpg", "mpeg", "3gp", "ogv",
    "mp3", "m4a", "aac", "flac", "wav", "ogg", "wma", "opus",
])

/**
 * Get file extension from content type.
 * Returns extension without dot, or null if unknown.
 */
export function getExtensionFromContentType(contentType: string): string | null {
    if (!contentType) return null;
    const type = contentType.toLowerCase().split(";")[0].trim();
    return CONTENT_TYPE_TO_EXTENSION[type] || null;
}

export function isLikelyMediaSegmentUrl(url: string, extension?: string | null): boolean {
    if (extension && SEGMENT_EXTENSIONS.has(extension.toLowerCase())) {
        return true
    }
    try {
        const pathname = new URL(url, "http://dummy.base").pathname.toLowerCase()
        const dotIdx = pathname.lastIndexOf(".")
        if (dotIdx >= 0) {
            const ext = pathname.slice(dotIdx + 1)
            if (SEGMENT_EXTENSIONS.has(ext)) return true
        }
    } catch {
        // ignore
    }
    return false
}

export function isKnownMediaExtension(extension?: string | null): boolean {
    if (!extension) return false
    return KNOWN_MEDIA_EXTENSIONS.has(extension.toLowerCase())
}

export function inferMediaExtensionFromHlsSegments(segmentUrls: string[], hasInitMap: boolean): string {
    if (hasInitMap) {
        return "mp4"
    }
    for (const seg of segmentUrls) {
        try {
            const path = new URL(seg, "http://dummy.base").pathname.toLowerCase()
            if (path.endsWith(".m4s") || path.endsWith(".mp4") || path.endsWith(".cmfv")) {
                return "mp4"
            }
            if (path.endsWith(".aac")) {
                return "aac"
            }
            if (path.endsWith(".ts")) {
                return "ts"
            }
        } catch {
            // ignore
        }
    }
    return "ts"
}
