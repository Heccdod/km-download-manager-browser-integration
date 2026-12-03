import browser from "webextension-polyfill";
import {InterceptedMediaResult} from "~/linkgrabber/LinkGrabberResponse";
import {OnMediaInterceptedFromRequestListener} from "~/media/OnMediaInterceptedFromRequestListener";
import {DownloadableMedia, MediaOnTab} from "~/media/MediaOnTab";
import {sendMessage} from "webext-bridge/background";
import * as HLSUtils from "~/media/HLSUtils"
import {DefinedCommands} from "~/message/Commands";
import type {DomMediaCandidatePayload} from "~/shim";

export class MediaRegistry implements OnMediaInterceptedFromRequestListener {
    private readonly tabsMap: Record<number, MediaOnTab | undefined> = {}

    constructor() {
        HLSUtils.parseHLSSilently()
    }

    private getOrCreateMediaInPage(
        tabId: number
    ): MediaOnTab {
        let result = this.tabsMap[tabId]

        if (!result) {
            result = new MediaOnTab(tabId, {
                onListUpdated(list: DownloadableMedia[]) {
                    void onDownloadableMediaProcessed(tabId, list)
                }
            })
            this.tabsMap[tabId] = result
        }
        return result
    }

    boot() {
        browser.tabs.onRemoved.addListener(
            (tabId, _) => {
                const page = this.tabsMap[tabId]
                if (!page) {
                    return
                }
                page.close()
                delete this.tabsMap[tabId]
            }
        )
        browser.tabs.onUpdated.addListener(
            (tabId, changeInfo, _) => {
                const mediaOnTab = this.tabsMap[tabId]
                if (!mediaOnTab) {
                    return
                }
                if (changeInfo.status === "loading" || changeInfo.url) {
                    mediaOnTab.reset()
                }
            }
        )
    }

    async onMediaDetected(tabId: number, mediaResult: InterceptedMediaResult) {
        if (tabId < 0) {
            return
        }
        await this.getOrCreateMediaInPage(tabId).process(mediaResult)
    }

    async onDomMediaReported(tabId: number, candidates: DomMediaCandidatePayload[]) {
        if (tabId < 0 || !candidates || candidates.length === 0) {
            return
        }
        await this.getOrCreateMediaInPage(tabId).processDomMedia(candidates)
    }

    getMediaForTab(tabId: number): DownloadableMedia[] {
        if (tabId < 0) return []
        return (this.tabsMap[tabId]?.getAllMedia() ?? []).map(({requestHeaders: _omitted, ...safe}) => safe)
    }

    getHeadersForMediaUri(tabId: number | undefined, uri: string): Record<string, string> | undefined {
        if (tabId !== undefined && tabId >= 0) {
            const direct = this.tabsMap[tabId]?.getHeadersForUri(uri)
            if (direct) return direct
        }
        for (const page of Object.values(this.tabsMap)) {
            const found = page?.getHeadersForUri(uri)
            if (found) return found
        }
        return undefined
    }
}

async function onDownloadableMediaProcessed(
    tabId: number,
    downloadableMedia: DownloadableMedia[],
) {
    try {
        // 向网页 Content Script 下发前剥离 requestHeaders（含 Cookie / Authorization 等敏感请求头）
        const sanitizedMedia = downloadableMedia.map(({requestHeaders: _omitted, ...safe}) => safe)
        await sendMessage(
            DefinedCommands.DOWNLOADABLE_MEDIA_DETECTED,
            sanitizedMedia,
            {
                tabId: tabId,
                context: "content-script"
            }
        )
    } catch {
        // Content script 尚未就绪或页面已关闭时安全忽略
    }
}
