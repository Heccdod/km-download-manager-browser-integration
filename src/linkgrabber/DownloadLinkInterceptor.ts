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
import {InterceptedMediaResult,} from "~/linkgrabber/LinkGrabberResponse";
import * as DateUtils from "~/utils/DateUtils";

import {OnMediaInterceptedFromRequestListener} from "~/media/OnMediaInterceptedFromRequestListener";
import {MEDIA_BLACKLIST_URLS} from "~/media/MediaBlackList";
import {getContentDisposition, getContentLength, getContentType} from "~/utils/HeaderUtils";
import {getFileExtension, getFileFromHeaders, getFileFromUrl} from "~/utils/URLUtils";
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

export abstract class DownloadLinkInterceptor {
    protected readonly pendingRequests: Record<string, InterceptedBrowserRequestWithResponse> = {}
    private onMediaDetectedListener: OnMediaInterceptedFromRequestListener | null = null
    private tabCache: Record<number, TabInfo> = {}
    private readonly recentSentUrls: Map<string, number> = new Map()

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
        const request = this.pendingRequests[id]
        if (request) {
            // track redirects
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

    //utils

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

    protected isHLSRequest(
        url: string,
        requestHeaders: Headers,
        responseHeaders: Headers,
    ): InterceptedMediaResult | false {
        // we only receive requests that have m3u8 so it should be fine
        return {
            type: "media",
            mediaType: "hls",
            url: url,
            requestHeaders: requestHeaders,
            responseHeaders: responseHeaders,
        }
    }

    protected isDirectMedia(
        url: string,
        requestHeaders: Headers,
        responseHeaders: Headers,
    ): InterceptedMediaResult | false {
        const type = getContentType(responseHeaders)
        if (!type) {
            return false
        }
        for (const hlsType of ["video", "audio"]) {
            if (type.startsWith(hlsType)) {
                return {
                    type: "media",
                    mediaType: "http",
                    url: url,
                    requestHeaders: requestHeaders,
                    responseHeaders: responseHeaders,
                }
            }
        }
        return false
    }

    protected isInRegisteredFileFormats(fileExtension: string) {
        const extension = fileExtension.toLowerCase()
        if (!Configs.getLatestConfig().registeredFileTypes.includes(extension)) {
            return false
        }
        return true
    }

    private doWeAcceptThisFileSize(contentLength: number | null | undefined): boolean {
        if (contentLength === null || contentLength === undefined || contentLength < 0) {
            // no Content-Length header, accept it
            return true
        }
        const minKb = Configs.getLatestConfig().captureFileSizeMinimumKb || 0
        if (minKb > 0) {
            // skip files smaller than the minimum size
            if (contentLength < minKb * 1024) {
                return false
            }
        }
        return true
    }

    protected shouldHandleRequestForDirectDownload(details: WebRequest.OnHeadersReceivedDetailsType): boolean {
        if (!(
            details.type === "main_frame"
            || details.type === "sub_frame"
        )) {
            return false
        }
        if (details.method !== "GET") {
            return false
        }
        if (!Configs.getLatestConfig().autoCaptureLinks) {
            return false
        }
        if (!inRange(details.statusCode, 200, 299)) {
            return false
        }
        const responseHeaders = getHeaders(details.responseHeaders)
        if (this.isWebPageComponents(responseHeaders)) {
            return false
        }
        if (this.isInConfigBlacklist(details.originUrl || details.url)) {
            return false
        }
        const downloadPage = this.getDownloadPage(details)
        if (downloadPage && this.isInConfigBlacklist(downloadPage)) {
            return false
        }
        // check file size minimum requirement
        const contentLength = getContentLength(responseHeaders)
        if (!this.doWeAcceptThisFileSize(contentLength)) {
            return false
        }

        if (this.isBypassShortcutPressed()) {
            return false
        }

        return this.isDirectDownloadContent(details, responseHeaders)
    }

    private isBypassShortcutPressed() {
        return BackgroundSharedState.isBypassShortcutPressed()
    }

    private isDirectDownloadContent(
        details: WebRequest.OnHeadersReceivedDetailsType,
        responseHeaders: Headers,
    ): boolean {
        if (this.hasAttachmentDisposition(responseHeaders) || this.isOctetStreamDownload(responseHeaders)) {
            return true
        }
        let fileName = getFileFromHeaders(responseHeaders)
        if (fileName === null) {
            fileName = getFileFromUrl(details.url)
        }
        if (fileName == null) {
            return false
        }
        const ext = getFileExtension(fileName)
        if (!this.isInRegisteredFileFormats(ext)) {
            return false
        }
        return true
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
    ): DownloadRequestItem {
        let headers: Record<string, string> | null = null
        if (request?.requestHeaders) {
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
        return {
            link: request.url,
            headers: headers,
            downloadPage: documentUrl,
            description: null,
            type: "http",
            suggestedName: suggestedName,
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

    // end of helper functions

    redirectDownloadsToExtension(ensureReady: () => Promise<void> = async () => {}) {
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
                    // chrome does not give us all headers unless we ask it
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
        browser.webRequest.onResponseStarted.addListener(
            async (details) => {
                await ensureReady()
                const request = this.pendingRequests[details.requestId]
                if (!request) {
                    return
                }
                this.checkForDirectMedia(details, request.finalRequest)
            },
            {
                types: ["media"],
                urls: ["*://*/*"],
            },
            [
                "responseHeaders"
            ],
        )
        browser.webRequest.onResponseStarted.addListener(
            async (details) => {
                await ensureReady()
                const request = this.pendingRequests[details.requestId]
                if (!request) {
                    return
                }
                this.checkForHLS(details, request.finalRequest)
            }, {
                types: ["xmlhttprequest"],
                urls: [
                    "http://*/*.m3u8",
                    "https://*/*.m3u8",
                    "http://*/*.m3u8?*",
                    "https://*/*.m3u8?*",
                ],
            },
            [
                "responseHeaders"
            ]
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

                    // Chrome MV3 下无法阻塞响应，统一收敛到 downloads.onCreated 单出口处理以杜绝双弹窗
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
                    // let the browser.download know that we handled the request here!
                    request.handledOnWebRequest = true
                    this.markUrlSent(request.finalRequest.url)
                    // direct download
                    const responseHeaders = getHeaders(details.responseHeaders)
                    const downloadRequestItem = this.createDirectDownloadItemFromWebRequest(
                        request.finalRequest,
                        responseHeaders,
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
        browser.downloads?.onCreated?.addListener(async (rawDetails) => {
            const details = rawDetails as DownloadItemWithFinalUrl
            const initialUrl = details.finalUrl || details.url
            // filter blob:, data: etc.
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

            // 第一时间暂停浏览器下载以保住一次性链接，同时等待配置与后端初始化完成
            const pausePromise = this.pauseDownload(details.id)
            await Promise.all([pausePromise, ensureReady()])

            let handedOffToApp = false
            try {
                if (!getLatestConfig().autoCaptureLinks) {
                    return
                }
                const interceptedRequest = this.getInterceptedRequestByUrl(details.url, details.finalUrl)

                // Firefox MV2 已在 webRequest 阶段接管，此处直接取消浏览器下载任务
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

                // 3 秒窗口去重：若同一链接刚发送过，直接取消浏览器重复下载任务
                if (this.isRecentlySent(downloadUrl)) {
                    handedOffToApp = true
                    await this.cancelDownload(details.id)
                    return
                }

                if (this.isInConfigBlacklist(downloadUrl)) {
                    return
                }
                if (downloadPage && this.isInConfigBlacklist(downloadPage)) {
                    return
                }
                const contentLength = details.fileSize
                if (!this.doWeAcceptThisFileSize(contentLength)) {
                    return
                }
                if (this.isBypassShortcutPressed()) {
                    return
                }

                let responseHeaders: Headers | undefined = undefined
                if (interceptedRequest?.finalResponse) {
                    const response = interceptedRequest.finalResponse
                    if (this.isInConfigBlacklist(response.originUrl || response.url)) {
                        return
                    }
                    responseHeaders = getHeaders(response.responseHeaders)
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
                    const hasRegisteredExt = fallbackName
                        ? this.isInRegisteredFileFormats(getFileExtension(fallbackName))
                        : false
                    if (!this.isOctetStreamMime(details.mime) && !hasRegisteredExt) {
                        return
                    }
                }

                let requestHeaders: DownloadRequestHeaders = {}
                if (interceptedRequest) {
                    interceptedRequest.finalRequest.requestHeaders?.forEach((header) => {
                        if (header.value) {
                            requestHeaders[header.name] = header.value
                        }
                    })
                }
                if (_.isEmpty(requestHeaders)) {
                    requestHeaders = await getHeadersForUrl(downloadUrl, downloadPage, cookieStoreId) || {}
                }

                const suggestedName = (responseHeaders ? getFileFromHeaders(responseHeaders) : null)
                    || this.extractBasename(details.filename)
                    || getFileFromUrl(downloadUrl)
                    || null

                this.markUrlSent(downloadUrl)
                const item: DownloadRequestItem = {
                    link: downloadUrl,
                    description: null,
                    downloadPage: downloadPage,
                    headers: requestHeaders,
                    suggestedName: suggestedName,
                    type: "http",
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
                    await this.resumeDownload(details.id)
                }
            }
        })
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
        try {
            await browser.downloads.cancel(id)
            await browser.downloads.erase({id: id})
            await browser.downloads.removeFile(id)
        } catch {
            // ignore
        }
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

    private checkForHLS(details: WebRequest.OnResponseStartedDetailsType, request: WebRequest.OnSendHeadersDetailsType) {
        if (!this.shouldProcessMedia(details)) {
            return
        }
        const isHLS = this.isHLSRequest(
            details.url,
            getHeaders(request.requestHeaders),
            getHeaders(details.responseHeaders),
        );
        if (isHLS) {
            this.onMediaDetected(
                details.tabId,
                isHLS,
            )
        }
    }

    private shouldProcessMedia(details: WebRequest.OnResponseStartedDetailsType | WebRequest.OnCompletedDetailsType) {
        if (!Configs.getLatestConfig().popupEnabled) {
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
        // check file size minimum requirement
        const contentLength = getContentLength(getHeaders(details.responseHeaders))
        if (!this.doWeAcceptThisFileSize(contentLength)) {
            return false
        }
        return true
    }

    private checkForDirectMedia(details: WebRequest.OnResponseStartedDetailsType, request: WebRequest.OnSendHeadersDetailsType) {
        if (!this.shouldProcessMedia(details)) {
            return
        }
        const isMedia = this.isDirectMedia(
            details.url,
            getHeaders(request.requestHeaders),
            getHeaders(details.responseHeaders),
        );
        if (isMedia) {
            this.onMediaDetected(
                details.tabId,
                isMedia,
            )
        }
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
