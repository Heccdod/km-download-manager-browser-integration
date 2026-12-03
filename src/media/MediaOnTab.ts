import browser from "webextension-polyfill";
import {InterceptedMediaResult, InterceptedMediaType} from "~/linkgrabber/LinkGrabberResponse";
import {inRange} from "~/utils/NumberUtils";
import {run} from "~/utils/ScopeFunctions";
import {Resolution, Variant} from "hls-parser/types";
import * as HLSUtils from "~/media/HLSUtils";
import * as MultiMediaUtils from "~/media/MultiMediaUtils"
import _ from "lodash";
import HLS from "hls-parser"
import {getContentDisposition, getContentLength, getContentType, getEffectiveMediaSize} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromUrl, getFileNameWithoutExtension} from "~/utils/URLUtils";
import {getFileNameFromHeader} from "~/utils/ExtractFileNameFromHeader";
import {MAX_DASH_MANIFEST_SIZE, MAX_HLS_PLAYLIST_SIZE} from "~/media/HLSUtils";
import {parseDashManifest} from "~/media/DashParser";
import * as Configs from "~/configs/Config";
import {findSiteRuleForUrl} from "~/utils/SiteRuleMatcher";
import urlMatch from "match-url-wildcard";
import type {DomMediaCandidatePayload} from "~/shim";

type MediaLinkToProcess = {
    pageIndex: number,
    link: string,
    dedupKey?: string,
    requestHeaders?: Record<string, string>,
    resolution?: Resolution,
    framerate?: number,
    bandwidth?: number,
    name?: string,
    fileExtension?: string,
    type?: InterceptedMediaType,
    isEncrypted?: boolean,
    isAes128?: boolean,
    duration?: number,
    size?: number,
    myVariant?: Variant,
    isProcessed: boolean,
    sourceTag?: "hls" | "dash" | "http" | "dom",
}

export interface OnMedialListUpdated {
    onListUpdated(list: DownloadableMedia[]): void;
}

const SLICE_QUERY_PARAMS = new Set([
    "range", "bytestart", "byteend", "sq", "rn", "rbuf", "start", "end",
])

function canonicalMediaKey(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl)
        parsed.hash = ""
        for (const key of [...parsed.searchParams.keys()]) {
            if (SLICE_QUERY_PARAMS.has(key.toLowerCase())) {
                parsed.searchParams.delete(key)
            }
        }
        return parsed.toString()
    } catch {
        return rawUrl.split("#")[0]
    }
}

const MAX_MEDIA_PER_TAB = 100

function isSameOriginUrl(urlA: string, urlB: string): boolean {
    try {
        return new URL(urlA).origin === new URL(urlB).origin
    } catch {
        return false
    }
}

function sanitizeCrossOriginHeaders(sourceUrl: string, targetUrl: string, headers: Headers): Headers {
    if (isSameOriginUrl(sourceUrl, targetUrl)) {
        return headers
    }
    const filtered = new Headers()
    headers.forEach((value, key) => {
        const lower = key.toLowerCase()
        if (lower === "cookie" || lower === "authorization" || lower === "proxy-authorization") {
            return
        }
        filtered.set(key, value)
    })
    return filtered
}

function applyHeadersToProcessingItem(mediaToProcess: MediaLinkToProcess, requestHeaders: Headers) {
    const headersRecord: Record<string, string> = {}
    requestHeaders.forEach((value, key) => {
        headersRecord[key] = value
    })
    mediaToProcess.requestHeaders = headersRecord
    return headersRecord
}

export class MediaOnTab {
    private currentMediaToProcess: Record<string, MediaLinkToProcess> = {}
    private isClosed = false
    private pageIndex = 0
    private lastAllMediaList: DownloadableMedia[] = []

    public constructor(
        public tabId: number,
        private onMediaListUpdated: OnMedialListUpdated
    ) {
    }

    close(): void {
        this.reset()
        this.isClosed = true;
    }

    private isCanceled(
        mediaLinkToProcess: MediaLinkToProcess,
    ) {
        if (this.isClosed) {
            return true
        }
        return this.pageIndex !== mediaLinkToProcess.pageIndex;
    }

    reset() {
        this.pageIndex++
        this.currentMediaToProcess = {}
        this.lastAllMediaList = []
    }

    getAllMedia(): DownloadableMedia[] {
        return this.lastAllMediaList
    }

    getHeadersForUri(uri: string): Record<string, string> | undefined {
        const exact = this.currentMediaToProcess[uri]?.requestHeaders
        if (exact) return exact
        return this.findByDedupKey(canonicalMediaKey(uri))?.requestHeaders
    }

    getOrCreateProcessingMedia(uri: string) {
        const current = this.currentMediaToProcess[uri]
        if (typeof current === "object") {
            return current;
        }
        const keys = Object.keys(this.currentMediaToProcess)
        if (keys.length >= MAX_MEDIA_PER_TAB) {
            delete this.currentMediaToProcess[keys[0]]
        }

        const newObject: MediaLinkToProcess = {
            link: uri,
            dedupKey: canonicalMediaKey(uri),
            pageIndex: this.pageIndex,
            isProcessed: false,
        };
        this.currentMediaToProcess[uri] = newObject;
        return newObject
    }

    private findByDedupKey(key: string): MediaLinkToProcess | undefined {
        for (const item of Object.values(this.currentMediaToProcess)) {
            if (item.dedupKey === key && item.isProcessed) {
                return item
            }
        }
        return undefined
    }

    async process(
        mediaResult: InterceptedMediaResult
    ) {
        if (this.isAlreadyProcessed(mediaResult.url)) {
            return
        }

        switch (mediaResult.mediaType) {
            case "hls":
                await this.processHLS(
                    mediaResult.url,
                    mediaResult.requestHeaders
                )
                break
            case "dash":
                await this.processDash(
                    mediaResult.url,
                    mediaResult.requestHeaders,
                )
                break
            case "http":
                await this.processHttp(
                    mediaResult.url,
                    mediaResult.requestHeaders,
                    mediaResult.responseHeaders,
                )
                break;
        }
    }

    async processDomMedia(candidates: DomMediaCandidatePayload[]) {
        if (!candidates || candidates.length === 0) return
        let addedAny = false
        for (const item of candidates) {
            if (!item.url || (!item.url.startsWith("http://") && !item.url.startsWith("https://"))) {
                continue
            }
            const lowerPath = item.url.split("?")[0].toLowerCase()
            if (MultiMediaUtils.isLikelyMediaSegmentUrl(item.url)) {
                continue
            }
            if (lowerPath.endsWith(".m3u8")) {
                await this.processHLS(item.url, new Headers())
                continue
            }
            if (lowerPath.endsWith(".mpd")) {
                await this.processDash(item.url, new Headers())
                continue
            }
            const dedupKey = canonicalMediaKey(item.url)
            if (this.findByDedupKey(dedupKey) || this.isAlreadyProcessed(item.url)) {
                continue
            }
            const mediaToProcess = this.getOrCreateProcessingMedia(item.url)
            mediaToProcess.isProcessed = true
            mediaToProcess.type = "http"
            mediaToProcess.sourceTag = "dom"
            let fileName = getFileFromUrl(item.url)
            let ext = fileName ? getFileExtension(fileName).toLowerCase() : null
            if ((!ext || ext === fileName?.toLowerCase()) && item.mimeHint) {
                ext = MultiMediaUtils.getExtensionFromContentType(item.mimeHint)
            }
            if (!ext || !MultiMediaUtils.isKnownMediaExtension(ext)) {
                ext = item.mimeHint?.startsWith("audio/") ? "mp3" : "mp4"
            }
            mediaToProcess.fileExtension = ext
            mediaToProcess.name = item.titleHint?.trim() || (fileName ? getFileNameWithoutExtension(fileName) : undefined)
            addedAny = true
        }
        if (addedAny) {
            await this.reloadList()
        }
    }

    private async processHttp(
        url: string, requestHeaders: Headers, responseHeaders: Headers,
    ) {
        const dedupKey = canonicalMediaKey(url)
        const existingByDedup = this.findByDedupKey(dedupKey)
        const detectedSize = getEffectiveMediaSize(responseHeaders) ?? undefined

        // 相同规范化 URL 的分片 Range 请求只更新体积和请求头，不重复刷出新项
        if (existingByDedup) {
            applyHeadersToProcessingItem(existingByDedup, requestHeaders)
            if (detectedSize != null && (existingByDedup.size == null || detectedSize > existingByDedup.size)) {
                existingByDedup.size = detectedSize
                await this.onMediaProcessed(existingByDedup)
            }
            return
        }

        const mediaToProcess = this.getOrCreateProcessingMedia(url);
        if (mediaToProcess.isProcessed) {
            return
        }
        mediaToProcess.isProcessed = true;
        mediaToProcess.type = "http"
        mediaToProcess.sourceTag = "http"
        applyHeadersToProcessingItem(mediaToProcess, requestHeaders)

        let filenameWithExtension: string | null = null;
        let extension: string | null = null;
        const contentDisposition = getContentDisposition(responseHeaders);
        if (contentDisposition) {
            filenameWithExtension = getFileNameFromHeader(contentDisposition)
        }
        if (!filenameWithExtension) {
            filenameWithExtension = getFileFromUrl(url)
        }
        if (filenameWithExtension) {
            const rawExt = getFileExtension(filenameWithExtension).toLowerCase()
            if (rawExt && rawExt !== filenameWithExtension.toLowerCase() && rawExt.length <= 8) {
                extension = rawExt
            }
        }
        const contentType = getContentType(responseHeaders)
        if (!extension || !MultiMediaUtils.isKnownMediaExtension(extension)) {
            if (contentType) {
                const mimeExt = MultiMediaUtils.getExtensionFromContentType(contentType)
                if (mimeExt) {
                    extension = mimeExt
                }
            }
        }
        if (!extension) {
            return
        }
        if (MultiMediaUtils.isLikelyMediaSegmentUrl(url, extension)) {
            return
        }
        mediaToProcess.fileExtension = extension
        if (filenameWithExtension) {
            mediaToProcess.name = getFileNameWithoutExtension(filenameWithExtension)
        }
        mediaToProcess.size = detectedSize
        await this.onMediaProcessed(mediaToProcess)
    }

    private async processDash(url: string, requestHeaders: Headers) {
        const mediaToProcess = this.getOrCreateProcessingMedia(url)
        if (mediaToProcess.isProcessed) {
            return
        }
        mediaToProcess.isProcessed = true
        const request = new Request(url, {
            headers: requestHeaders,
        })
        const content = await fetchTextWithLimit(
            request,
            HLSUtils.DASH_CONTENT_TYPES,
            MAX_DASH_MANIFEST_SIZE,
            "<MPD",
        )
        if (content == null) {
            return
        }
        const candidates = parseDashManifest(content, url)
        if (candidates.length === 0) {
            return
        }
        let added = false
        for (const track of candidates) {
            const trackEntry = this.getOrCreateProcessingMedia(track.url)
            if (trackEntry.isProcessed) continue
            trackEntry.isProcessed = true
            trackEntry.type = "dash"
            trackEntry.sourceTag = "dash"
            trackEntry.fileExtension = track.fileExtension
            trackEntry.bandwidth = track.bandwidth
            trackEntry.framerate = track.frameRate
            trackEntry.duration = track.durationSeconds
            if (track.width && track.height) {
                trackEntry.resolution = {width: track.width, height: track.height}
            }
            if (track.isAudioOnly) {
                trackEntry.name = `${getFileNameWithoutExtension(getFileFromUrl(track.url) || "audio")} [Audio]`
            }
            applyHeadersToProcessingItem(trackEntry, sanitizeCrossOriginHeaders(url, track.url, requestHeaders))
            added = true
        }
        if (added) {
            await this.reloadList()
        }
    }

    private async processHLS(url: string, requestHeaders: Headers) {
        const mediaToProcess = this.getOrCreateProcessingMedia(url);
        if (mediaToProcess.isProcessed) {
            return
        }
        mediaToProcess.isProcessed = true // even if it fails!
        const request = new Request(url, {
            headers: requestHeaders
        });
        const content = await fetchHSLText(request)
        if (content == null) {
            return
        }
        const playlist = this.parseHLS(content)
        if (playlist == null) {
            return
        }
        if (playlist.isMasterPlaylist) {
            const playListEncrypted = HLSUtils.isPlayListEncrypted(playlist);
            for (const variant of playlist.variants) {
                const resolved = resolveVariantUrl(request, variant.uri)
                const processingMedia = this.getOrCreateProcessingMedia(resolved.url);

                if (playListEncrypted) {
                    processingMedia.isEncrypted = true
                    continue
                }
                processingMedia.myVariant = variant
            }
            if (playListEncrypted) {
                return
            }
            for (const variant of playlist.variants) {
                const newRequest = resolveVariantUrl(request, variant.uri)
                const safeHeaders = sanitizeCrossOriginHeaders(request.url, newRequest.url, newRequest.headers)
                void this.processHLS(newRequest.url, safeHeaders)
            }
        } else {
            if (playlist.segments.length == 0) {
                return
            }
            // M12 增强：仅拦截不受支持的 SAMPLE-AES DRM，放行 AES-128；解除 .ts 限制以支持 fMP4 / AAC
            if (HLSUtils.isMediaPlayListEncrypted(playlist)) {
                mediaToProcess.isEncrypted = true
                return
            }
            const firstSeg = playlist.segments[0] as unknown as {map?: {uri?: string}; uri: string}
            const hasInitMap = Boolean(firstSeg?.map?.uri)
            const inferredExt = MultiMediaUtils.inferMediaExtensionFromHlsSegments(
                playlist.segments.slice(0, 3).map((s) => s.uri),
                hasInitMap,
            )

            mediaToProcess.fileExtension = inferredExt
            mediaToProcess.type = "hls"
            mediaToProcess.sourceTag = "hls"
            mediaToProcess.link = request.url
            mediaToProcess.duration = _.sumBy(
                playlist.segments, value => value.duration
            )
            mediaToProcess.bandwidth = mediaToProcess.myVariant?.bandwidth
            mediaToProcess.resolution = mediaToProcess.myVariant?.resolution
            mediaToProcess.framerate = mediaToProcess.myVariant?.frameRate
            mediaToProcess.isAes128 = HLSUtils.hasAes128Encryption(playlist)
            mediaToProcess.isEncrypted = false
            applyHeadersToProcessingItem(mediaToProcess, requestHeaders)
            await this.onMediaProcessed(mediaToProcess)
        }
    }


    parseHLS(
        hlsContent: string,
    ) {
        return run(() => {
            try {
                return HLS.parse(hlsContent)
            } catch (e) {
                return null
            }
        })
    }

    private isAlreadyProcessed(link: string) {
        return this.currentMediaToProcess[link]?.isProcessed ?? false
    }

    async getTab() {
        try {
            return (await browser.tabs.get(this.tabId))
        } catch (e) {
            return null
        }
    }

    private async onMediaProcessed(
        media: MediaLinkToProcess
    ) {
        if (this.isCanceled(media)) {
            return
        }
        await this.reloadList()
    }

    private shouldIncludeInFloatingBar(
        media: DownloadableMedia,
        tabUrl: string,
    ): boolean {
        const config = Configs.getLatestConfig()
        if (!config.extensionEnabled || !config.floatingBarEnabled) {
            return false
        }
        if (config.floatingBarExceptionUrls.length > 0 && urlMatch(tabUrl, config.floatingBarExceptionUrls)) {
            return false
        }
        const siteRule = findSiteRuleForUrl(tabUrl, config.siteRules)
        if (siteRule?.showFloatingBar === false) {
            return false
        }
        if (config.floatingBarMediaTypes.length === 0) {
            return true
        }
        // 对于 HLS / DASH 优先对照 M3U8 / MPD 规则，否则对照文件扩展名规则
        const candidateKeys = new Set<string>()
        if (media.sourceTag === "hls" || media.type === "hls") {
            candidateKeys.add("M3U8")
        }
        if (media.sourceTag === "dash" || media.type === "dash") {
            candidateKeys.add("MPD")
        }
        if (media.extension) {
            candidateKeys.add(media.extension.toUpperCase())
        }
        const matchedRule = config.floatingBarMediaTypes.find((rule) =>
            candidateKeys.has(rule.extension.toUpperCase())
        )
        if (!matchedRule) {
            // 未在表格中专门禁用的其他音视频（如 OGG/MOV）默认放行
            return true
        }
        if (!matchedRule.enabled) {
            return false
        }
        if (matchedRule.minSizeKb > 0 && media.rawSize != null && media.rawSize > 0) {
            if (media.rawSize < matchedRule.minSizeKb * 1024) {
                return false
            }
        }
        return true
    }

    private async reloadList() {
        const tab = await this.getTab()
        if (!tab) {
            return
        }
        const tabTitle = tab.title || tab.url || "Media"
        const tabUrl = tab.url
        if (!tabUrl) {
            return
        }

        const downloadableMediaList = _
            .entries(this.currentMediaToProcess)
            .map(([_, value]) => {
                return createDownloadableMedia(
                    value,
                    {
                        pageTitle: tabTitle,
                        pageUrlHash: shortSafeHash(tabUrl, 6),
                    });
            })
            .filter((i): i is DownloadableMedia => i != null)

        this.lastAllMediaList = downloadableMediaList
        const floatingBarList = downloadableMediaList.filter((item) =>
            this.shouldIncludeInFloatingBar(item, tabUrl)
        )
        this.onMediaListUpdated.onListUpdated(floatingBarList)
    }


}

export type DownloadableMedia = {
    type: InterceptedMediaType,
    sendType: "hls" | "http",
    sourceTag?: "hls" | "dash" | "http" | "dom",
    uri: string,
    requestHeaders?: Record<string, string>,
    displayName?: string
    suggestedFullName?: string,
    duration?: string,
    bandwidth?: string,
    resolution?: string,
    extension?: string,
    size?: string,
    rawSize?: number,
    isAes128?: boolean,
}

function createBandwidthString(bandwidth: number) {
    const kbps = Math.round(bandwidth / 1000);
    return `${kbps}kbps`
}

function createSizeString(size: number): string {
    if (size < 1024) return `${size} B`;
    const units = ["KB", "MB", "GB", "TB"];
    let unitIndex = -1;
    do {
        size /= 1024;
        unitIndex++;
    } while (size >= 1024 && unitIndex < units.length - 1);
    return `${size.toFixed(2)} ${units[unitIndex]}`;
}

function createDownloadableMedia(
    mediaLinkToProcess: MediaLinkToProcess,
    pageInfo: {
        pageTitle: string
        pageUrlHash: string
    },
): DownloadableMedia | null {
    if (!mediaLinkToProcess.type) {
        return null
    }
    if (mediaLinkToProcess.isEncrypted) {
        return null
    }
    if (!mediaLinkToProcess.fileExtension) {
        return null
    }

    const mediaProps = []
    let name: string
    if (mediaLinkToProcess.name) {
        name = mediaLinkToProcess.name
        mediaProps.push(name)
    } else {
        name = pageInfo.pageTitle
        mediaProps.push(pageInfo.pageTitle)
        mediaProps.push(pageInfo.pageUrlHash)
    }

    let resolutionString: string | undefined
    if (mediaLinkToProcess.resolution) {
        resolutionString = createResolutionString(mediaLinkToProcess.resolution);
        mediaProps.push(resolutionString)
    }
    if (mediaLinkToProcess.framerate) {
        mediaProps.push(`${mediaLinkToProcess.framerate}fps`)
    }

    let durationString: string | undefined = undefined
    if (typeof mediaLinkToProcess.duration == "number" && mediaLinkToProcess.duration > 0) {
        durationString = createDurationString(mediaLinkToProcess.duration)
    }
    let bandwidthString: string | undefined = undefined
    if (typeof mediaLinkToProcess.bandwidth == "number" && mediaLinkToProcess.bandwidth > 0) {
        bandwidthString = createBandwidthString(mediaLinkToProcess.bandwidth)
    }
    let sizeString: string | undefined = undefined
    if (typeof mediaLinkToProcess.size == "number" && mediaLinkToProcess.size > 0) {
        sizeString = createSizeString(mediaLinkToProcess.size)
    }
    const sendType: "hls" | "http" = mediaLinkToProcess.type === "hls" ? "hls" : "http"
    return {
        uri: mediaLinkToProcess.link,
        requestHeaders: mediaLinkToProcess.requestHeaders,
        displayName: name,
        suggestedFullName: mediaProps.join("-") + "." + mediaLinkToProcess.fileExtension,
        type: mediaLinkToProcess.type,
        sendType,
        sourceTag: mediaLinkToProcess.sourceTag,
        duration: durationString,
        extension: mediaLinkToProcess.fileExtension,
        size: sizeString,
        rawSize: mediaLinkToProcess.size,
        resolution: resolutionString,
        bandwidth: bandwidthString,
        isAes128: mediaLinkToProcess.isAes128,
    }
}

function createResolutionString(resolution: Resolution) {
    // 修复旧版误用 resolution.width 导致显示 1920p 的 Bug，应取 vertical height
    return `${resolution.height}p`
}


function createDurationString(duration: number) {
    const seconds = Math.floor(duration % 60)
    const minutes = Math.floor((duration / 60) % 60)
    const hours = Math.floor(duration / 3600)
    const m = minutes.toString().padStart(2, "0");
    const s = seconds.toString().padStart(2, "0");
    if (hours == 0) {
        return `${m}:${s}`
    } else {
        const h = hours.toString().padStart(2, "0");
        return `${h}:${m}:${s}`
    }
}

async function fetchTextWithLimit(
    request: Request,
    acceptedContentTypes: string[],
    maxSize: number,
    magicMarker?: string,
) {
    const response = await run(async () => {
        try {
            return await fetch(request);
        } catch (e) {
            return null
        }
    })
    if (!response || !inRange(response.status, 200, 299)) {
        return null
    }
    const contentType = response.headers.get("Content-Type")?.toLowerCase() ?? ""
    const contentTypeMatch = acceptedContentTypes.some(
        item => contentType.startsWith(item) || contentType.includes(item)
    )
    const length = getContentLength(response.headers)
    const smallEnough = length !== null && length <= maxSize
    if (contentTypeMatch || smallEnough || !contentType || contentType.startsWith("text/plain")) {
        const text = await response.text()
        if (text.length > maxSize) {
            return null
        }
        if (magicMarker && !contentTypeMatch && !text.includes(magicMarker)) {
            return null
        }
        return text
    }
    return null
}

async function fetchHSLText(request: Request) {
    return fetchTextWithLimit(
        request,
        HLSUtils.HLS_CONTENT_TYPES,
        MAX_HLS_PLAYLIST_SIZE,
        "#EXTM3U",
    )
}


function resolveVariantUrl(
    request: Request,
    variantUrl: string,
) {
    try {
        const parsed = new URL(variantUrl, request.url);
        const o: Request = new Request(parsed.toString())
        request.headers.forEach((value, key, _) => {
            o.headers.set(key, value);
        })
        return o
    } catch (e) {
        return new Request(variantUrl)
    }
}

function shortSafeHash(url: string, length = 6): string {
    let hash = 0;
    for (let i = 0; i < url.length; i++) {
        hash = (hash * 31 + url.charCodeAt(i)) >>> 0;
    }
    let str = '';
    for (let i = 0; i < length; i++) {
        str = String.fromCharCode(97 + (hash % 26)) + str;
        hash = Math.floor(hash / 26);
    }
    return str;
}
