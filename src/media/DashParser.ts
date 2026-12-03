import {getExtensionFromContentType} from "~/media/MultiMediaUtils";
import {getFileExtension, getFileFromUrl} from "~/utils/URLUtils";

export interface DashStreamCandidate {
    id: string;
    url: string;
    mimeType: string;
    fileExtension: string;
    bandwidth?: number;
    width?: number;
    height?: number;
    frameRate?: number;
    durationSeconds?: number;
    isAudioOnly: boolean;
}

function decodeXmlEntities(text: string): string {
    return text
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, "\"")
        .replace(/&apos;/g, "'")
}

function parseAttributes(attrString: string): Record<string, string> {
    const result: Record<string, string> = {}
    const attrRegex = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g
    let match: RegExpExecArray | null
    while ((match = attrRegex.exec(attrString)) !== null) {
        result[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? "")
    }
    return result
}

function parseIsoDurationToSeconds(iso?: string): number | undefined {
    if (!iso) return undefined
    const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/i.exec(iso.trim())
    if (!m) return undefined
    const days = Number(m[1] || 0)
    const hours = Number(m[2] || 0)
    const minutes = Number(m[3] || 0)
    const seconds = Number(m[4] || 0)
    const total = days * 86400 + hours * 3600 + minutes * 60 + seconds
    return Number.isFinite(total) && total > 0 ? total : undefined
}

function parseFrameRate(raw?: string): number | undefined {
    if (!raw) return undefined
    if (raw.includes("/")) {
        const [num, den] = raw.split("/").map(Number)
        if (num > 0 && den > 0) {
            return Math.round((num / den) * 100) / 100
        }
    }
    const parsed = Number(raw)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined
}

function resolveRelativeUrl(baseUrl: string, maybeRelative: string): string | null {
    const trimmed = decodeXmlEntities(maybeRelative.trim())
    if (!trimmed) return null
    try {
        return new URL(trimmed, baseUrl).toString()
    } catch {
        return null
    }
}

function extractFirstBaseUrl(fragment: string): string | null {
    const m = /<BaseURL(?:\s[^>]*)?>([\s\S]*?)<\/BaseURL>/i.exec(fragment)
    return m ? decodeXmlEntities(m[1].trim()) : null
}

/**
 * 轻量正则 DASH MPD 解析器（兼容 MV3 Service Worker 无 DOMParser 环境）：
 * 提取各 AdaptationSet / Representation 中具备完整直链 <BaseURL> 的可下载轨道；
 * 若未找到单文件 BaseURL，则返回外层 MPD 清单本身（供桌面端或展示标注）。
 */
export function parseDashManifest(mpdXml: string, manifestUrl: string): DashStreamCandidate[] {
    if (!mpdXml || !/<MPD[\s>]/i.test(mpdXml)) {
        return []
    }
    const mpdOpenMatch = /<MPD([^>]*)>/i.exec(mpdXml)
    const mpdAttrs = parseAttributes(mpdOpenMatch?.[1] ?? "")
    const durationSeconds = parseIsoDurationToSeconds(mpdAttrs["mediaPresentationDuration"])

    // 移除 AdaptationSet 之前寻找 MPD 顶层 BaseURL
    const beforeAdaptation = mpdXml.split(/<AdaptationSet[\s>]/i)[0] ?? ""
    const mpdBaseRaw = extractFirstBaseUrl(beforeAdaptation)
    const mpdBaseUrl = (mpdBaseRaw ? resolveRelativeUrl(manifestUrl, mpdBaseRaw) : null) || manifestUrl

    const results: DashStreamCandidate[] = []
    let trackSeq = 0

    const periodRegex = /<Period([^>]*)>([\s\S]*?)<\/Period>/gi
    const periodMatches: Array<{baseUrl: string; body: string}> = []
    let pMatch: RegExpExecArray | null
    while ((pMatch = periodRegex.exec(mpdXml)) !== null) {
        const periodBody = pMatch[2] ?? ""
        const beforeAd = periodBody.split(/<AdaptationSet[\s>]/i)[0] ?? ""
        const pBaseRaw = extractFirstBaseUrl(beforeAd)
        const pBaseUrl = (pBaseRaw ? resolveRelativeUrl(mpdBaseUrl, pBaseRaw) : null) || mpdBaseUrl
        periodMatches.push({baseUrl: pBaseUrl, body: periodBody})
    }
    const scopes = periodMatches.length > 0 ? periodMatches : [{baseUrl: mpdBaseUrl, body: mpdXml}]

    for (const scope of scopes) {
        const adaptationRegex = /<AdaptationSet([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi
        let adMatch: RegExpExecArray | null

        while ((adMatch = adaptationRegex.exec(scope.body)) !== null) {
            const adAttrs = parseAttributes(adMatch[1] ?? "")
            const adBody = adMatch[2] ?? ""
            const adBeforeRep = adBody.split(/<Representation[\s>]/i)[0] ?? ""
            // 跳过受 DRM ContentProtection 保护的媒体集
            if (/<ContentProtection[\s/>]/i.test(adBeforeRep)) {
                continue
            }
            const adMime = adAttrs["mimeType"] ?? ""
            const adContentType = (adAttrs["contentType"] ?? "").toLowerCase()
            const adBaseRaw = extractFirstBaseUrl(adBeforeRep)
            const adBaseUrl = (adBaseRaw ? resolveRelativeUrl(scope.baseUrl, adBaseRaw) : null) || scope.baseUrl

            // 先匹配自闭合 Representation，再匹配带内部体的 Representation
            const repRegex = /<Representation([^>]*)(?:\/>|>([\s\S]*?)<\/Representation>)/gi
            let repMatch: RegExpExecArray | null

            while ((repMatch = repRegex.exec(adBody)) !== null) {
                const repAttrs = parseAttributes(repMatch[1] ?? "")
                const repBody = repMatch[2] ?? ""
                if (/<ContentProtection[\s/>]/i.test(repBody)) {
                    continue
                }
                const hasSegmentTemplate = /<SegmentTemplate[\s>]/i.test(adBody) || /<SegmentTemplate[\s>]/i.test(repBody)
                const repBaseRaw = extractFirstBaseUrl(repBody)
                const resolvedUrl = repBaseRaw
                    ? resolveRelativeUrl(adBaseUrl, repBaseRaw)
                    : (!hasSegmentTemplate && adBaseRaw ? adBaseUrl : null)

                if (!resolvedUrl) {
                    continue
                }

                const mimeType = (repAttrs["mimeType"] || adMime || "").toLowerCase()
                const isAudioOnly = adContentType === "audio" || mimeType.startsWith("audio/")
                let ext = getExtensionFromContentType(mimeType)
                if (!ext) {
                    const fileFromUrl = getFileFromUrl(resolvedUrl)
                    ext = fileFromUrl ? getFileExtension(fileFromUrl).toLowerCase() : null
                }
                if (!ext || ext === "mpd") {
                    ext = isAudioOnly ? "m4a" : "mp4"
                }

                const width = Number(repAttrs["width"] || adAttrs["width"] || 0) || undefined
                const height = Number(repAttrs["height"] || adAttrs["height"] || 0) || undefined
                const bandwidth = Number(repAttrs["bandwidth"] || 0) || undefined
                const frameRate = parseFrameRate(repAttrs["frameRate"] || adAttrs["frameRate"])

                results.push({
                    id: repAttrs["id"] || `dash-${++trackSeq}`,
                    url: resolvedUrl,
                    mimeType: mimeType || (isAudioOnly ? "audio/mp4" : "video/mp4"),
                    fileExtension: ext,
                    bandwidth,
                    width,
                    height,
                    frameRate,
                    durationSeconds,
                    isAudioOnly,
                })
            }
        }
    }

    return results
}
