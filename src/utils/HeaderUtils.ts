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
    const total = Number.parseInt(totalPart, 10)
    return Number.isFinite(total) && total > 0 ? total : null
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
