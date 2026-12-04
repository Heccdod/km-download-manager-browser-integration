import * as Configs from "~/configs/Config";
import {getLatestConfig} from "~/configs/Config";
import {inRange} from "~/utils/NumberUtils";
import {DownloadRequestHeaders, DownloadRequestItem} from "~/interfaces/DownloadRequestItem";
import {addDownload, getHeadersForUrl} from "~/background/actions";
import {run} from "~/utils/ScopeFunctions";
import {Downloads, Tabs, WebRequest} from "webextension-polyfill";
import browser from "webextension-polyfill";
import {isChrome} from "~/utils/ExtensionInfo";
import urlMatch from "match-url-wildcard"
import {InterceptedMediaResult} from "~/linkgrabber/LinkGrabberResponse";
import * as DateUtils from "~/utils/DateUtils";

import {OnMediaInterceptedFromRequestListener} from "~/media/OnMediaInterceptedFromRequestListener";
import {MEDIA_BLACKLIST_URLS} from "~/media/MediaBlackList";
import {DASH_CONTENT_TYPES, HLS_CONTENT_TYPES} from "~/media/HLSUtils";
import {isKnownMediaExtension, isLikelyMediaSegmentUrl} from "~/media/MultiMediaUtils";
import {
    extractDownloadResponseMetadata,
    getContentDisposition,
    getContentType,
    getEffectiveMediaSize,
} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromHeaders, getFileFromUrl} from "~/utils/URLUtils";
import {findSiteRuleForUrl} from "~/utils/SiteRuleMatcher";
import _ from "lodash";
import * as BackgroundSharedState from "~/background/BackgroundSharedState";

type TabInfo = {
    title?: string,
    url?: string,
    cookieStoreId?: string,
}

export type InterceptedBrowserRequestWithResponse = {
    initialRequest: WebRequest.OnSendHeadersDetailsType
    finalRequest: WebRequest.OnSendHeadersDetailsType,
    finalResponse?: WebRequest.OnHeadersReceivedDetailsType,
    handledOnWebRequest?: boolean,
    urls: Set<string>,
    updatedAt: number,
}

type DownloadItemWithFinalUrl = Downloads.DownloadItem & {
    finalUrl?: string,
}

const DEDUP_WINDOW_MS = 3_000
const PENDING_REQUEST_TTL_MS = 60_000
const MAX_PENDING_REQUESTS = 500
const HIJACKED_DOWNLOAD_TTL_MS = 30_000
const CANCEL_ERASE_RETRY_DELAYS_MS = [120, 400, 1_000] as const
const DOWNLOAD_UI_RESTORE_DELAY_MS = 1_000

const WEB_ASSET_CONTENT_TYPES = [
    "text/",
    "application/javascript",
    "application/x-javascript",
    "text/javascript",
    "application/json",
    "application/xml",
    "image/",
    "font/",
]

const WEB_ASSET_EXTENSIONS = new Set([
    "html", "htm", "xhtml", "css", "js", "mjs", "map",
    "png", "jpg", "jpeg", "gif", "webp", "svg", "ico", "bmp", "avif",
    "woff", "woff2", "ttf", "otf", "eot",
])

export abstract class DownloadLinkInterceptor {
    protected readonly pendingRequests: Record<string, InterceptedBrowserRequestWithResponse> = {}
    private onMediaDetectedListener: OnMediaInterceptedFromRequestListener | null = null
    private tabCache: Record<number, TabInfo> = {}
    private readonly recentSentUrls: Map<string, number> = new Map()
    private readonly hijackedDownloadIds: Map<number, number> = new Map()
    private downloadUiSuppressCount = 0
    private isDownloadUiSuppressed = false
    private downloadUiRestoreTimer: ReturnType<typeof setTimeout> | null = null

    protected normalizeUrlForMatch(url: string): string {
        try {
            const parsed = new URL(url)
            parsed.hash = ""
            return parsed.toString()
        } catch {
            return url.split("#")[0]
        }
    }

    private cleanupExpiredSentUrls(now: number) {
        for (const [key, timestamp] of this.recentSentUrls.entries()) {
            if (now - timestamp > DEDUP_WINDOW_MS) {
                this.recentSentUrls.delete(key)
            }
        }
    }

    protected isRecentlySent(url: string): boolean {
        const now = Date.now()
        this.cleanupExpiredSentUrls(now)
        const key = this.normalizeUrlForMatch(url)
        const timestamp = this.recentSentUrls.get(key)
        return timestamp !== undefined && now - timestamp <= DEDUP_WINDOW_MS
    }

    protected markUrlSent(url: string) {
        const now = Date.now()
        this.cleanupExpiredSentUrls(now)
        this.recentSentUrls.set(this.normalizeUrlForMatch(url), now)
    }

    protected unmarkUrlSent(url: string) {
        this.recentSentUrls.delete(this.normalizeUrlForMatch(url))
    }

    protected setPendingRequest(id: string, requestHeaders: WebRequest.OnSendHeadersDetailsType) {
        const normalizedUrl = this.normalizeUrlForMatch(requestHeaders.url)
        const now = Date.now()
        this.cleanupPendingRequests(now)
        const request = this.pendingRequests[id]
        if (request) {
            request.finalRequest = requestHeaders
            request.urls.add(requestHeaders.url)
            request.urls.add(normalizedUrl)
            request.updatedAt = now
        } else {
            this.pendingRequests[id] = {
                initialRequest: requestHeaders,
                finalRequest: requestHeaders,
                urls: new Set([requestHeaders.url, normalizedUrl]),
                updatedAt: now,
            }
        }
    }

    private cleanupPendingRequests(now: number) {
        const entries = Object.entries(this.pendingRequests)
        for (const [key, item] of entries) {
            if (now - item.updatedAt > PENDING_REQUEST_TTL_MS) {
                delete this.pendingRequests[key]
            }
        }
        const remainingKeys = Object.keys(this.pendingRequests)
        if (remainingKeys.length > MAX_PENDING_REQUESTS) {
            const overflow = remainingKeys.length - MAX_PENDING_REQUESTS
            remainingKeys
                .sort((a, b) => this.pendingRequests[a].updatedAt - this.pendingRequests[b].updatedAt)
                .slice(0, overflow)
                .forEach((k) => delete this.pendingRequests[k])
        }
    }

    removePendingRequest(id: string) {
        setTimeout(() => {
            delete this.pendingRequests[id]
        }, 20_000)
    }

    protected readonly newTabs: Record<number, string> = {}

    protected addItemToNewTabs(tabId: number, link: string) {
        this.newTabs[tabId] = link
    }

    protected removeItemInNewTabs(tabId: number) {
        delete this.newTabs[tabId]
    }

    protected isInConfigBlacklist(url: string) {
        const blackList = Configs.getLatestConfig().blacklistedUrls
        if (blackList.length == 0) {
            return false
        }
        return urlMatch(url, blackList)
    }

    protected hasAttachmentDisposition(responseHeaders: Headers): boolean {
        const disposition = getContentDisposition(responseHeaders)
        return disposition ? /\battachment\b/i.test(disposition) : false
    }

    protected isOctetStreamMime(mime?: string | null): boolean {
        if (!mime) return false
        const lower = mime.toLowerCase()
        return lower.includes("application/octet-stream")
            || lower.includes("application/x-download")
            || lower.includes("application/force-download")
    }

    protected isOctetStreamDownload(responseHeaders: Headers): boolean {
        return this.isOctetStreamMime(getContentType(responseHeaders))
    }

    protected isWebPageComponents(responseHeaders: Headers) {
        if (this.hasAttachmentDisposition(responseHeaders)) {
            return false
        }
        const contentType = getContentType(responseHeaders)
        if (contentType?.toLowerCase().startsWith("text/")) {
            return true
        }
        return false
    }

    protected isWebAssetForForceCapture(url: string, responseHeaders?: Headers): boolean {
        const config = Configs.getLatestConfig()
        if (!config.forceCaptureIgnoreWebAssets) {
            return false
        }
        if (responseHeaders) {
            if (this.hasAttachmentDisposition(responseHeaders)) {
                return false
            }
            const ct = getContentType(responseHeaders)?.toLowerCase() ?? ""
            if (WEB_ASSET_CONTENT_TYPES.some((prefix) => ct.startsWith(prefix))) {
                return true
            }
        }
        const fileName = (responseHeaders ? getFileFromHeaders(responseHeaders) : null) || getFileFromUrl(url)
        if (fileName) {
            const ext = getFileExtension(fileName).toLowerCase()
            if (WEB_ASSET_EXTENSIONS.has(ext)) {
                return true
            }
        }
        return false
    }

    protected isInIgnoredFileFormats(fileExtension: string): boolean {
        const ignored = Configs.getLatestConfig().ignoredFileTypes
        if (!ignored || ignored.length === 0) return false
        const lower = fileExtension.toLowerCase()
        return ignored.some((item) => item.trim().toLowerCase() === lower)
    }

    protected isInRegisteredFileFormats(fileExtension: string) {
        const extension = fileExtension.toLowerCase()
        if (this.isInIgnoredFileFormats(extension)) {
            return false
        }
        return Configs.getLatestConfig().registeredFileTypes.some(
            (item) => item.trim().toLowerCase() === extension
        )
    }

    protected isSiteAutoCaptureAllowed(targetUrl: string, pageUrl: string | null): boolean {
        const siteRules = Configs.getLatestConfig().siteRules
        const rule = findSiteRuleForUrl(pageUrl, siteRules) ?? findSiteRuleForUrl(targetUrl, siteRules)
        return rule?.autoCapture !== false
    }

    protected isSiteFloatingBarAllowed(pageUrl: string | null, targetUrl: string): boolean {
        const config = Configs.getLatestConfig()
        if (!config.extensionEnabled || !config.floatingBarEnabled) {
            return false
        }
        if (config.floatingBarExceptionUrls.length > 0) {
            if (pageUrl && urlMatch(pageUrl, config.floatingBarExceptionUrls)) return false
            if (urlMatch(targetUrl, config.floatingBarExceptionUrls)) return false
        }
        const rule = findSiteRuleForUrl(pageUrl, config.siteRules) ?? findSiteRuleForUrl(targetUrl, config.siteRules)
        return rule?.showFloatingBar !== false
    }

    private doWeAcceptThisFileSize(contentLength: number | null | undefined): boolean {
        if (contentLength === null || contentLength === undefined || contentLength < 0) {
            return true
        }
        const minKb = Configs.getLatestConfig().captureFileSizeMinimumKb || 0
        if (minKb > 0) {
            if (contentLength < minKb * 1024) {
                return false
            }
        }
        return true
    }

    protected shouldHandleRequestForDirectDownload(details: WebRequest.OnHeadersReceivedDetailsType): boolean {
        const config = Configs.getLatestConfig()
        if (!config.extensionEnabled) {
            return false
        }
        if (details.method !== "GET") {
            return false
        }
        if (!inRange(details.statusCode, 200, 299)) {
            return false
        }

        const isForceCapture = this.isForceCaptureShortcutPressed(details.tabId)
        if (!isForceCapture && !(details.type === "main_frame" || details.type === "sub_frame")) {
            return false
        }
        if (!isForceCapture && !config.autoCaptureLinks) {
            return false
        }
        if (this.isBypassShortcutPressed(details.tabId)) {
            return false
        }

        const downloadPage = this.getDownloadPage(details)
        if (!isForceCapture && !this.isSiteAutoCaptureAllowed(details.url, downloadPage)) {
            return false
        }
        if (this.isInConfigBlacklist(details.originUrl || details.url)) {
            return false
        }
        if (downloadPage && this.isInConfigBlacklist(downloadPage)) {
            return false
        }

        const responseHeaders = getHeaders(details.responseHeaders)
        if (isForceCapture) {
            if (this.isWebAssetForForceCapture(details.url, responseHeaders)) {
                return false
            }
            return true
        }

        if (this.isWebPageComponents(responseHeaders)) {
            return false
        }
        const contentLength = getEffectiveMediaSize(responseHeaders)
        if (!this.doWeAcceptThisFileSize(contentLength)) {
            return false
        }

        return this.isDirectDownloadContent(details, responseHeaders)
    }

    private isBypassShortcutPressed(tabId?: number) {
        return BackgroundSharedState.isBypassShortcutPressed(tabId)
    }

    private isForceCaptureShortcutPressed(tabId?: number) {
        return BackgroundSharedState.isForceCaptureShortcutPressed(tabId)
    }

    private isDirectDownloadContent(
        details: WebRequest.OnHeadersReceivedDetailsType,
        responseHeaders: Headers,
    ): boolean {
        const config = Configs.getLatestConfig()
        const fileName = getFileFromHeaders(responseHeaders) ?? getFileFromUrl(details.url)
        const ext = fileName ? getFileExtension(fileName).toLowerCase() : null

        if (ext && this.isInIgnoredFileFormats(ext)) {
            return false
        }

        // 若开启“不从在线播放器自动捕获”，内联音视频流留给浮动条嗅探而不直接抢占
        const hasAttachment = this.hasAttachmentDisposition(responseHeaders)
        const contentType = getContentType(responseHeaders)?.toLowerCase() ?? ""
        if (config.dontAutoCaptureFromMediaPlayers && !hasAttachment) {
            if (contentType.startsWith("video/") || contentType.startsWith("audio/")) {
                return false
            }
            if (details.type === "sub_frame" && ext && isKnownMediaExtension(ext)) {
                return false
            }
        }

        if (hasAttachment || this.isOctetStreamDownload(responseHeaders)) {
            return true
        }
        if (!ext) {
            return false
        }
        return this.isInRegisteredFileFormats(ext)
    }


    protected async requestAddDownload(item: DownloadRequestItem) {
        const result = await addDownload([item])
        if (getLatestConfig().allowPassDownloadIfAppNotRespond) {
            return result
        }
        return true
    }

    protected createDirectDownloadItemFromWebRequest(
        request: WebRequest.OnSendHeadersDetailsType,
        responseHeaders?: Headers,
        responseStatusCode?: number,
    ): DownloadRequestItem {
        let headers: Record<string, string> | null = null
        if (getLatestConfig().sendHeaders && request?.requestHeaders) {
            headers = {}
            request.requestHeaders.forEach((header) => {
                if (header.value) {
                    headers![header.name] = header.value
                }
            })
        }
        const documentUrl = this.getDownloadPage(request)
        const suggestedName = (responseHeaders ? getFileFromHeaders(responseHeaders) : null)
            || getFileFromUrl(request.url)
            || null
        const responseMetadata = extractDownloadResponseMetadata(responseHeaders, responseStatusCode)
        return {
            link: request.url,
            headers: headers,
            downloadPage: documentUrl,
            description: null,
            type: "http",
            suggestedName: suggestedName,
            ...responseMetadata,
        }
    }

    private getDownloadPage(request: WebRequest.OnSendHeadersDetailsType): string | null {
        const documentUrl = request.documentUrl
        if (documentUrl) {
            return documentUrl
        }
        try {
            const tab = this.tabCache[request.tabId]
            return tab?.url ?? null
        } catch {
            return null
        }
    }

    protected isItNewTab(tabId: number) {
        const link = this.newTabs[tabId]
        return link !== undefined
    }


    protected async closeIfItWasNewTab(request: WebRequest.OnSendHeadersDetailsType) {
        if (!getLatestConfig().closeNewTabIfItWasCaptured) {
            return
        }
        const tabId = request.tabId
        if (this.isItNewTab(tabId)) {
            try {
                await browser.tabs.remove(tabId)
            } catch {
                // ignore closed tab
            }
        }
    }

    redirectDownloadsToExtension(ensureReady: () => Promise<void> = async () => {}) {
        // MV3 Service Worker 休眠/异常重启自愈兜底：防止上次休眠前处于下载浮层抑制态导致气泡永久卡死在 disabled
        this.applyDownloadUiEnabled(true)

        const filter: WebRequest.RequestFilter = {
            urls: ["*://*/*"],
        }
        browser.tabs.onCreated.addListener((tab) => {
            if (tab.id && tab.url) {
                this.addItemToNewTabs(tab.id, tab.url)
            }
            this.updateTabCache(tab)
        })
        browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
            if (changeInfo.url) {
                this.removeItemInNewTabs(tabId)
            }
            this.updateTabCache(tab)
        })
        browser.tabs.onRemoved.addListener((tabId, _) => {
            this.removeItemInNewTabs(tabId)
            delete this.tabCache[tabId]
        })
        browser.tabs.query({})
            .then((tabs) => {
                tabs.forEach((tab) => this.updateTabCache(tab))
            })
            .catch(() => {})

        browser.webRequest.onSendHeaders.addListener(
            (details) => {
                this.setPendingRequest(details.requestId, details)
            },
            filter,
            run(() => {
                const extra: WebRequest.OnSendHeadersOptions[] = ["requestHeaders"]
                if (isChrome()) {
                    extra.push("extraHeaders")
                }
                return extra
            })
        )
        browser.webRequest.onErrorOccurred.addListener(
            (details) => {
                this.removePendingRequest(details.requestId)
            },
            filter,
        )
        // 统一拓宽媒体嗅探范围：覆盖 video/audio、XHR/Fetch 流媒体清单 (m3u8/mpd)、Range 媒体及 object/other
        browser.webRequest.onResponseStarted.addListener(
            async (details) => {
                await ensureReady()
                const request = this.pendingRequests[details.requestId]
                if (!request) {
                    return
                }
                this.checkForSniffedMedia(details, request.finalRequest)
            },
            {
                types: ["media", "xmlhttprequest", "other", "object"],
                urls: ["*://*/*"],
            },
            [
                "responseHeaders"
            ],
        )
        browser.webRequest.onCompleted.addListener(
            (details) => {
                this.removePendingRequest(details.requestId)
            },
            filter
        )
        browser.webRequest.onHeadersReceived.addListener(
            async (details) => {
                try {
                    const request = this.pendingRequests[details.requestId]
                    if (request === undefined) {
                        return this.passResponse()
                    }
                    request.finalResponse = details
                    request.urls.add(details.url)
                    request.urls.add(this.normalizeUrlForMatch(details.url))
                    request.updatedAt = Date.now()

                    if (!this.canBlockResponse()) {
                        return this.passResponse()
                    }

                    await ensureReady()
                    const result = this.shouldHandleRequestForDirectDownload(details);
                    if (!result) {
                        return this.passResponse()
                    }
                    if (this.isRecentlySent(request.finalRequest.url)) {
                        request.handledOnWebRequest = true
                        return this.cancelResponse()
                    }
                    request.handledOnWebRequest = true
                    this.markUrlSent(request.finalRequest.url)
                    const responseHeaders = getHeaders(details.responseHeaders)
                    const downloadRequestItem = this.createDirectDownloadItemFromWebRequest(
                        request.finalRequest,
                        responseHeaders,
                        details.statusCode,
                    )
                    const requestAccepted = await this.requestAddDownload(downloadRequestItem);
                    if (requestAccepted) {
                        await this.onDownloadSendToAppSuccess(request.finalRequest)
                        return this.cancelResponse()
                    } else {
                        this.unmarkUrlSent(request.finalRequest.url)
                        await this.onDownloadSendToAppFailed(request)
                    }
                    return this.passResponse()
                } catch {
                    return this.passResponse()
                }
            },
            filter,
            run(() => {
                const extra: WebRequest.OnHeadersReceivedOptions[] = ["responseHeaders"]
                if (this.canBlockResponse()) {
                    extra.push("blocking")
                }
                return extra
            })
        )
        // 监听浏览器下载状态变更：Chrome/Edge 在 cancel 后异步落盘 state="interrupted" 时立刻补擦除，防止残留「已取消」条目
        browser.downloads?.onChanged?.addListener((delta) => {
            this.cleanupExpiredHijackedDownloads()
            if (!this.hijackedDownloadIds.has(delta.id)) {
                return
            }
            const currentState = delta.state?.current
            const existsCleared = delta.exists?.current === false
            if (currentState === "interrupted" || currentState === "complete" || existsCleared) {
                this.eraseHijackedDownloadSilently(delta.id)
            }
        })
        browser.downloads?.onCreated?.addListener(async (rawDetails) => {
            const details = rawDetails as DownloadItemWithFinalUrl
            const initialUrl = details.finalUrl || details.url
            if (!initialUrl.startsWith("http")) {
                return
            }
            if (details.byExtensionId) {
                return
            }
            const diffTime = DateUtils.diffTime(details.startTime, Date.now())
            if (diffTime !== null && diffTime > 10_000) {
                return
            }
            if (details.endTime) {
                return
            }

            const pausePromise = this.pauseDownload(details.id)
            await Promise.all([pausePromise, ensureReady()])

            let handedOffToApp = false
            let uiSuppressed = false
            try {
                const config = getLatestConfig()
                if (!config.extensionEnabled) {
                    return
                }
                const interceptedRequest = this.getInterceptedRequestByUrl(details.url, details.finalUrl)
                const requestTabId = interceptedRequest?.finalRequest.tabId

                const isForceCapture = this.isForceCaptureShortcutPressed(requestTabId)
                if (!isForceCapture && !config.autoCaptureLinks) {
                    return
                }

                // 进入接管判断流程：短暂抑制 Chrome/Edge 下载浮层，防止闪出「已取消」气泡
                this.suppressDownloadUiTemporarily()
                uiSuppressed = true

                if (interceptedRequest?.handledOnWebRequest) {
                    handedOffToApp = true
                    await this.cancelDownload(details.id)
                    return
                }

                if (!interceptedRequest && this.shouldSkipUninterceptedDownloads()) {
                    return
                }

                let downloadUrl = initialUrl
                let downloadPage: string | null = null
                let cookieStoreId: string | undefined = undefined

                if (interceptedRequest) {
                    if (interceptedRequest.finalRequest.method !== "GET") {
                        return
                    }
                    downloadUrl = interceptedRequest.finalRequest.url
                    downloadPage = this.getDownloadPage(interceptedRequest.finalRequest)
                    cookieStoreId = this.tabCache[interceptedRequest.finalRequest.tabId]?.cookieStoreId
                }
                if (!downloadPage) {
                    downloadPage = details.referrer || null
                }

                if (this.isRecentlySent(downloadUrl)) {
                    handedOffToApp = true
                    await this.cancelDownload(details.id)
                    return
                }

                if (this.isBypassShortcutPressed(requestTabId)) {
                    return
                }
                if (!isForceCapture && !this.isSiteAutoCaptureAllowed(downloadUrl, downloadPage)) {
                    return
                }
                if (this.isInConfigBlacklist(downloadUrl)) {
                    return
                }
                if (downloadPage && this.isInConfigBlacklist(downloadPage)) {
                    return
                }

                let responseHeaders: Headers | undefined = undefined
                let responseStatusCode: number | undefined = undefined
                if (interceptedRequest?.finalResponse) {
                    const response = interceptedRequest.finalResponse
                    if (this.isInConfigBlacklist(response.originUrl || response.url)) {
                        return
                    }
                    responseHeaders = getHeaders(response.responseHeaders)
                    responseStatusCode = response.statusCode
                }

                if (isForceCapture) {
                    if (this.isWebAssetForForceCapture(downloadUrl, responseHeaders)) {
                        return
                    }
                } else {
                    const contentLength = responseHeaders
                        ? (getEffectiveMediaSize(responseHeaders) ?? details.fileSize)
                        : details.fileSize
                    if (!this.doWeAcceptThisFileSize(contentLength)) {
                        return
                    }

                    if (interceptedRequest?.finalResponse && responseHeaders) {
                        const response = interceptedRequest.finalResponse
                        if (this.isWebPageComponents(responseHeaders)) {
                            return
                        }
                        if (!this.isDirectDownloadContent(response, responseHeaders)) {
                            return
                        }
                    } else {
                        const mime = details.mime?.toLowerCase() ?? ""
                        if (mime.startsWith("text/") && !mime.includes("csv")) {
                            return
                        }
                        const fallbackName = this.extractBasename(details.filename) || getFileFromUrl(downloadUrl)
                        const fallbackExt = fallbackName ? getFileExtension(fallbackName).toLowerCase() : null
                        if (fallbackExt && this.isInIgnoredFileFormats(fallbackExt)) {
                            return
                        }
                        const hasRegisteredExt = fallbackExt ? this.isInRegisteredFileFormats(fallbackExt) : false
                        if (!this.isOctetStreamMime(details.mime) && !hasRegisteredExt) {
                            return
                        }
                    }
                }

                let requestHeaders: DownloadRequestHeaders | null = null
                if (getLatestConfig().sendHeaders) {
                    const collected: DownloadRequestHeaders = {}
                    if (interceptedRequest) {
                        interceptedRequest.finalRequest.requestHeaders?.forEach((header) => {
                            if (header.value) {
                                collected[header.name] = header.value
                            }
                        })
                    }
                    if (_.isEmpty(collected)) {
                        requestHeaders = await getHeadersForUrl(downloadUrl, downloadPage, cookieStoreId)
                    } else {
                        requestHeaders = collected
                    }
                }

                const suggestedName = (responseHeaders ? getFileFromHeaders(responseHeaders) : null)
                    || this.extractBasename(details.filename)
                    || getFileFromUrl(downloadUrl)
                    || null

                const responseMetadata = extractDownloadResponseMetadata(responseHeaders, responseStatusCode)

                this.markUrlSent(downloadUrl)
                const item: DownloadRequestItem = {
                    link: downloadUrl,
                    description: null,
                    downloadPage: downloadPage,
                    headers: requestHeaders,
                    suggestedName: suggestedName,
                    type: "http",
                    ...responseMetadata,
                }
                const accepted = await this.requestAddDownload(item)
                if (accepted) {
                    handedOffToApp = true
                    await this.cancelDownload(details.id)
                    if (interceptedRequest) {
                        await this.onDownloadSendToAppSuccess(interceptedRequest.finalRequest)
                    }
                } else {
                    this.unmarkUrlSent(downloadUrl)
                }
            } finally {
                if (!handedOffToApp) {
                    if (uiSuppressed) {
                        this.restoreDownloadUiSoon(0)
                    }
                    await this.resumeDownload(details.id)
                } else if (uiSuppressed) {
                    this.restoreDownloadUiSoon(DOWNLOAD_UI_RESTORE_DELAY_MS)
                }
            }
        })
    }

    private cleanupExpiredHijackedDownloads(now: number = Date.now()) {
        for (const [id, timestamp] of this.hijackedDownloadIds.entries()) {
            if (now - timestamp > HIJACKED_DOWNLOAD_TTL_MS) {
                this.hijackedDownloadIds.delete(id)
            }
        }
    }

    private eraseHijackedDownloadSilently(id: number) {
        try {
            const maybePromise = browser.downloads?.erase?.({ id })
            if (maybePromise && typeof maybePromise.catch === "function") {
                maybePromise.catch(() => {})
            }
        } catch {
            // 忽略浏览器已移除条目或不支持的异常
        }
    }

    private scheduleEraseRetries(id: number) {
        for (const delayMs of CANCEL_ERASE_RETRY_DELAYS_MS) {
            setTimeout(() => {
                void this.checkAndEraseResidualDownload(id)
            }, delayMs)
        }
    }

    private async checkAndEraseResidualDownload(id: number) {
        try {
            if (typeof browser.downloads?.search === "function") {
                const items = await browser.downloads.search({ id })
                if (!Array.isArray(items) || items.length === 0) {
                    return
                }
                const item = items[0]
                if (item?.state === "in_progress") {
                    try {
                        await browser.downloads.cancel(id)
                    } catch {
                        // 忽略取消异常
                    }
                }
                if (item?.exists) {
                    try {
                        await browser.downloads.removeFile(id)
                    } catch {
                        // 忽略删文件异常
                    }
                }
            }
            await browser.downloads.erase({ id })
        } catch {
            // 忽略延迟回查擦除过程中的异常
        }
    }

    private applyDownloadUiEnabled(enabled: boolean) {
        try {
            const chromeGlobal = (globalThis as any).chrome
            const chromeDownloads = chromeGlobal?.downloads
            if (typeof chromeDownloads?.setUiOptions === "function") {
                const result = chromeDownloads.setUiOptions({ enabled }, () => {
                    // 消费 Chrome callback 模式下的 runtime.lastError（例如其他扩展同时禁用了下载 UI），避免控制台报错
                    void chromeGlobal?.runtime?.lastError
                })
                if (result && typeof result.catch === "function") {
                    result.catch(() => {})
                }
                return
            }
            if (typeof chromeDownloads?.setShelfEnabled === "function") {
                chromeDownloads.setShelfEnabled(enabled)
            }
        } catch {
            // Firefox 或未授予 downloads.ui 权限时静默跳过
        }
    }

    /**
     * 短暂抑制 Chrome/Edge 下载浮层（带引用计数），避免被接管的下载闪出「已取消」气泡。
     */
    suppressDownloadUiTemporarily() {
        this.downloadUiSuppressCount += 1
        if (this.downloadUiRestoreTimer !== null) {
            clearTimeout(this.downloadUiRestoreTimer)
            this.downloadUiRestoreTimer = null
        }
        if (!this.isDownloadUiSuppressed) {
            this.isDownloadUiSuppressed = true
            this.applyDownloadUiEnabled(false)
        }
    }

    /**
     * 释放一次下载浮层抑制计数，并在无活跃抑制时立即（delayMs<=0）或防抖延迟后恢复下载浮层。
     */
    restoreDownloadUiSoon(delayMs: number = DOWNLOAD_UI_RESTORE_DELAY_MS) {
        this.downloadUiSuppressCount = Math.max(0, this.downloadUiSuppressCount - 1)
        if (this.downloadUiRestoreTimer !== null) {
            clearTimeout(this.downloadUiRestoreTimer)
            this.downloadUiRestoreTimer = null
        }
        if (delayMs <= 0) {
            if (this.downloadUiSuppressCount === 0 && this.isDownloadUiSuppressed) {
                this.isDownloadUiSuppressed = false
                this.applyDownloadUiEnabled(true)
            }
            return
        }
        this.downloadUiRestoreTimer = setTimeout(() => {
            this.downloadUiRestoreTimer = null
            if (this.downloadUiSuppressCount === 0 && this.isDownloadUiSuppressed) {
                this.isDownloadUiSuppressed = false
                this.applyDownloadUiEnabled(true)
            }
        }, delayMs)
    }

    private extractBasename(pathOrName?: string | null): string | null {
        if (!pathOrName) return null
        const trimmed = pathOrName.trim()
        if (!trimmed) return null
        const part = trimmed.split(/[\\/]/).pop()?.trim()
        return part ? part : null
    }

    private shouldSkipUninterceptedDownloads() {
        return false
    }

    async pauseDownload(id: number) {
        try {
            await browser.downloads.pause(id)
        } catch {
            // ignore
        }
    }

    async resumeDownload(id: number) {
        try {
            await browser.downloads.resume(id)
        } catch {
            // ignore
        }
    }

    async cancelDownload(id: number) {
        // 先记录被接管 ID，确保 cancel 触发的异步 onChanged(interrupted) 能立刻命中补擦除
        this.cleanupExpiredHijackedDownloads()
        this.hijackedDownloadIds.set(id, Date.now())

        try {
            await browser.downloads.cancel(id)
        } catch {
            // 已中断/已完成或无该记录时可能抛错，继续执行后续清理
        }

        // 必须先 removeFile 再 erase，否则 erase 后 removeFile 会报无效 ID
        try {
            await browser.downloads.removeFile(id)
        } catch {
            // 文件尚未落盘或已删除时会抛错，忽略
        }

        try {
            await browser.downloads.erase({ id })
        } catch {
            // 单次擦除失败时依赖 onChanged 与延迟回查兜底
        }

        this.scheduleEraseRetries(id)
    }


    getInterceptedRequestByUrl(url: string, finalUrl?: string) {
        const candidates = new Set<string>([
            url,
            this.normalizeUrlForMatch(url),
        ])
        if (finalUrl) {
            candidates.add(finalUrl)
            candidates.add(this.normalizeUrlForMatch(finalUrl))
        }
        let bestId = -1
        let bestRequest: InterceptedBrowserRequestWithResponse | undefined = undefined
        for (const [id, pr] of Object.entries(this.pendingRequests)) {
            const matched = pr.urls.has(url)
                || pr.urls.has(this.normalizeUrlForMatch(url))
                || (finalUrl !== undefined && (pr.urls.has(finalUrl) || pr.urls.has(this.normalizeUrlForMatch(finalUrl))))
                || candidates.has(pr.finalRequest.url)
                || candidates.has(pr.initialRequest.url)
            if (!matched) {
                continue
            }
            const numericId = Number(id)
            if (
                bestRequest === undefined
                || pr.updatedAt > bestRequest.updatedAt
                || (pr.updatedAt === bestRequest.updatedAt && numericId > bestId)
            ) {
                bestRequest = pr
                bestId = Number.isNaN(numericId) ? bestId : numericId
            }
        }
        return bestRequest
    }

    onMediaDetected(tabId: number, mediaResult: InterceptedMediaResult) {
        this.onMediaDetectedListener?.onMediaDetected(
            tabId, mediaResult,
        )
    }

    protected async onDownloadSendToAppSuccess(request: WebRequest.OnSendHeadersDetailsType) {
        await this.closeIfItWasNewTab(request)
    }

    private async onDownloadSendToAppFailed(request: InterceptedBrowserRequestWithResponse) {
        if (!Configs.getLatestConfig().allowPassDownloadIfAppNotRespond) {
            return
        }
        request.handledOnWebRequest = false
    }

    abstract passResponse(): any

    abstract cancelResponse(): any

    abstract canBlockResponse(): boolean

    setOnMediaDetectedListener(
        onMediaDetectedListener: OnMediaInterceptedFromRequestListener | null
    ) {
        this.onMediaDetectedListener = onMediaDetectedListener
    }

    private checkForSniffedMedia(
        details: WebRequest.OnResponseStartedDetailsType,
        request: WebRequest.OnSendHeadersDetailsType,
    ) {
        if (!this.shouldProcessMedia(details)) {
            return
        }
        const requestHeaders = getHeaders(request.requestHeaders)
        const responseHeaders = getHeaders(details.responseHeaders)

        const hls = this.matchHLSRequest(details.url, requestHeaders, responseHeaders)
        if (hls) {
            this.onMediaDetected(details.tabId, hls)
            return
        }
        const dash = this.matchDashRequest(details.url, requestHeaders, responseHeaders)
        if (dash) {
            this.onMediaDetected(details.tabId, dash)
            return
        }
        const directMedia = this.matchDirectMedia(details.url, requestHeaders, responseHeaders)
        if (directMedia) {
            this.onMediaDetected(details.tabId, directMedia)
        }
    }

    private matchHLSRequest(
        url: string,
        requestHeaders: Headers,
        responseHeaders: Headers,
    ): InterceptedMediaResult | false {
        const contentType = getContentType(responseHeaders)?.toLowerCase() ?? ""
        const urlNoQuery = url.split("?")[0].toLowerCase()
        const isHlsContentType = HLS_CONTENT_TYPES.some((t) => contentType.startsWith(t) || contentType.includes(t))
        const isHlsUrl = urlNoQuery.endsWith(".m3u8") || /\.m3u8(?:$|[/?#])/i.test(url)
        if (!isHlsContentType && !isHlsUrl) {
            return false
        }
        return {
            type: "media",
            mediaType: "hls",
            url,
            requestHeaders,
            responseHeaders,
        }
    }

    private matchDashRequest(
        url: string,
        requestHeaders: Headers,
        responseHeaders: Headers,
    ): InterceptedMediaResult | false {
        const contentType = getContentType(responseHeaders)?.toLowerCase() ?? ""
        const urlNoQuery = url.split("?")[0].toLowerCase()
        const isDashContentType = DASH_CONTENT_TYPES.some((t) => contentType.startsWith(t) || contentType.includes(t))
        const isDashUrl = urlNoQuery.endsWith(".mpd") || /\.mpd(?:$|[/?#])/i.test(url)
        if (!isDashContentType && !isDashUrl) {
            return false
        }
        return {
            type: "media",
            mediaType: "dash",
            url,
            requestHeaders,
            responseHeaders,
        }
    }

    private matchDirectMedia(
        url: string,
        requestHeaders: Headers,
        responseHeaders: Headers,
    ): InterceptedMediaResult | false {
        if (isLikelyMediaSegmentUrl(url)) {
            return false
        }
        const type = getContentType(responseHeaders)?.toLowerCase() ?? ""
        if (type.startsWith("video/") || type.startsWith("audio/")) {
            // 忽略 HLS 切片 MPEG-TS（video/mp2t）防止刷屏
            if (type.startsWith("video/mp2t")) {
                return false
            }
            return {
                type: "media",
                mediaType: "http",
                url,
                requestHeaders,
                responseHeaders,
            }
        }
        // 对于以 application/octet-stream 或未知 mime 传输但路径明确是 mp4/mkv/mp3 等媒体的请求也纳入嗅探
        if (!type.startsWith("text/") && !type.includes("json") && !type.includes("javascript")) {
            const fileName = getFileFromHeaders(responseHeaders) ?? getFileFromUrl(url)
            const ext = fileName ? getFileExtension(fileName).toLowerCase() : null
            if (ext && isKnownMediaExtension(ext) && !isLikelyMediaSegmentUrl(url, ext)) {
                return {
                    type: "media",
                    mediaType: "http",
                    url,
                    requestHeaders,
                    responseHeaders,
                }
            }
        }
        return false
    }

    private shouldProcessMedia(details: WebRequest.OnResponseStartedDetailsType | WebRequest.OnCompletedDetailsType) {
        const config = Configs.getLatestConfig()
        if (!config.extensionEnabled || !config.popupEnabled) {
            return false
        }
        if (!inRange(details.statusCode, 200, 299)) {
            return false
        }
        const resourceUrl = details.originUrl || details.url;
        if (this.isInConfigBlacklist(resourceUrl)) {
            return false
        }
        if (this.isInMediaBlackList(resourceUrl)) {
            return false
        }
        const downloadPage = this.getDownloadPage(details)
        if (downloadPage) {
            if (this.isInConfigBlacklist(downloadPage)) {
                return false
            }
            if (this.isInMediaBlackList(downloadPage)) {
                return false
            }
        }
        if (!this.isSiteFloatingBarAllowed(downloadPage, details.url)) {
            // 仅禁用浮动条展示，但如果用户打开 Popup 查看嗅探媒体则可继续记录
            // 如果站点明确禁止，则交由 MediaOnTab.shouldIncludeInFloatingBar 控制浮动条展示
        }
        const effectiveSize = getEffectiveMediaSize(getHeaders(details.responseHeaders))
        if (!this.doWeAcceptThisFileSize(effectiveSize)) {
            return false
        }
        return true
    }

    private isInMediaBlackList(url: string) {
        const blackList = MEDIA_BLACKLIST_URLS
        if (blackList.length == 0) {
            return false
        }
        return urlMatch(url, blackList)
    }

    private updateTabCache(tab: Tabs.Tab) {
        if (!tab.id) return
        let tabInfo = this.tabCache[tab.id]
        if (!tabInfo) {
            tabInfo = {}
            this.tabCache[tab.id] = tabInfo
        }
        tabInfo.url = tab.url
        tabInfo.title = tab.title
        if (tab.cookieStoreId) {
            tabInfo.cookieStoreId = tab.cookieStoreId
        }
    }
}

function getHeaders(responseHeaders?: browser.WebRequest.HttpHeaders): Headers {
    const headers = new Headers()
    responseHeaders?.forEach((header) => {
        if (header.value) {
            headers.set(header.name, header.value)
        }
    })
    return headers
}
