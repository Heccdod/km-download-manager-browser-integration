import _ from "lodash";

export function getContentLength(headers: Headers): number | null {
    const x = headers.get("content-length")
    if (x == null) {
        return null
    }
    const parsed = _.toInteger(x)
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

/**
 * 解析 HTTP 206 Partial Content 响应中的 Content-Range 总大小
 * 例如: "bytes 0-1048575/52428800" -> 52428800
 */
export function getContentRangeTotalSize(headers: Headers): number | null {
    const raw = headers.get("content-range")
    if (!raw) return null
    const slashIdx = raw.lastIndexOf("/")
    if (slashIdx < 0) return null
    const totalPart = raw.slice(slashIdx + 1).trim()
    if (totalPart === "*" || !/^\d+$/.test(totalPart)) {
        return null
    }
    const total = Number(totalPart)
    return Number.isSafeInteger(total) && total > 0 ? total : null
}

/**
 * 严格解析正整数 Content-Length（拒绝 0、负数、小数、非法字符及超出安全整数范围的值）
 */
export function parsePositiveContentLength(raw?: string | null): number | null {
    if (raw == null) {
        return null
    }
    const parts = raw
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
    if (parts.length === 0) {
        return null
    }
    // RFC 9110: 同名头合并时若出现多个不同值视为冲突非法，全部一致时取唯一值
    const first = parts[0]
    if (parts.some((part) => part !== first)) {
        return null
    }
    if (!/^\d+$/.test(first)) {
        return null
    }
    const parsed = Number(first)
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

/**
 * 解析 Accept-Ranges 响应头：
 * - 明确包含 bytes（且不含矛盾的 none）-> true
 * - 明确为 none -> false
 * - 未返回、未知值或互相矛盾 -> null
 */
export function getAcceptRanges(headers: Headers): boolean | null {
    const raw = headers.get("accept-ranges")
    if (raw == null) {
        return null
    }
    const tokens = raw
        .split(",")
        .map((token) => token.trim().toLowerCase())
        .filter((token) => token.length > 0)
    if (tokens.length === 0) {
        return null
    }
    const hasBytes = tokens.includes("bytes")
    const hasNone = tokens.includes("none")
    if (hasBytes && hasNone) {
        return null
    }
    if (hasBytes) {
        return true
    }
    if (hasNone && tokens.every((token) => token === "none")) {
        return false
    }
    return null
}

export function getETag(headers: Headers): string | null {
    const raw = headers.get("etag")?.trim()
    return raw ? raw : null
}

export function getLastModified(headers: Headers): string | null {
    const raw = headers.get("last-modified")?.trim()
    return raw ? raw : null
}

export interface DownloadResponseMetadata {
    contentLength: number | null
    acceptRanges: boolean | null
    etag: string | null
    lastModified: string | null
    contentType: string | null
}

/**
 * 从浏览器已捕获的响应头中提取轻量下载元信息，供桌面端 0ms 预填探针缓存、跳过二次外网请求。
 * 任何缺失、非 2xx、压缩编码或非法值均安全回退为 null。
 */
export function extractDownloadResponseMetadata(
    headers?: Headers,
    statusCode?: number,
): DownloadResponseMetadata {
    if (!headers || (statusCode !== undefined && (statusCode < 200 || statusCode > 299))) {
        return {
            contentLength: null,
            acceptRanges: null,
            etag: null,
            lastModified: null,
            contentType: null,
        }
    }

    const contentEncoding = headers.get("content-encoding")?.trim().toLowerCase() ?? ""
    const hasNonIdentityEncoding = contentEncoding.length > 0 && contentEncoding !== "identity"

    let contentLength: number | null = null
    if (!hasNonIdentityEncoding) {
        const hasContentRange = headers.has("content-range")
        if (statusCode === 206 || hasContentRange) {
            // 206 Partial Content 只能信任 Content-Range 中的完整总大小，绝不误把分片 Content-Length 当总大小
            contentLength = getContentRangeTotalSize(headers)
        } else {
            contentLength = parsePositiveContentLength(headers.get("content-length"))
        }
    }

    const rawContentType = getContentType(headers)?.trim()
    return {
        contentLength,
        acceptRanges: getAcceptRanges(headers),
        etag: getETag(headers),
        lastModified: getLastModified(headers),
        contentType: rawContentType ? rawContentType : null,
    }
}

/**
 * 优先采用 Content-Range 总体积（真实完整媒体大小），次选 Content-Length
 */
export function getEffectiveMediaSize(headers: Headers): number | null {
    const rangeTotal = getContentRangeTotalSize(headers)
    if (rangeTotal != null) {
        return rangeTotal
    }
    return getContentLength(headers)
}

export function getContentType(headers: Headers): string | null {
    return headers.get("content-type")
}

export function getContentDisposition(headers: Headers): string | null {
    return headers.get("content-disposition")
}
