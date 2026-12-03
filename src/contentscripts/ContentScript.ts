import {getAllLinksFromPage, getLinksFromSelection} from "~/utils/LinkExtractor";
import * as selectionPopup from "~/popup/selection/SelectionPopup";
import * as MediaPopup from "~/popup/media/MediaSelectionPopup";
import {debounce} from "~/utils/Debaunce";
import * as mousePosition from "~/utils/MouseUtil"
import * as HoldingKeyTracker from "~/utils/HoldingKeyTracker"
import * as Configs from "~/configs/Config"
import {run} from "~/utils/ScopeFunctions";
import {onMessage, sendMessage} from "webext-bridge/content-script"
import {createAlertStringForMyExtension} from "~/utils/AlertMessageCreator";
import {addDownloads} from "~/contentscripts/AddDownloads";
import {DefinedCommands} from "~/message/Commands";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import ContentScriptEntryType from "~/utils/EntryPointTypes/ContentScript/ContentScriptEntryType";
import {t} from "~/i18n/I18n";
import {shortcutMatches} from "~/utils/Shortcut";
import type {DomMediaCandidatePayload} from "~/shim";

const showPopupDelayed = debounce(500)
const reportDomMediaDelayed = debounce(1200)
const MAX_REPORTED_DOM_URLS = 2000
const reportedDomMediaUrls = new Set<string>()

async function checkAndReportLinks() {
    const selection = window.getSelection();
    if (selection == null) {
        alert(createAlertStringForMyExtension(t("popup_alert_nothing_selected")))
        return
    }
    const downloadItems = getLinksFromSelection(selection)
    if (downloadItems.length == 0) {
        alert(createAlertStringForMyExtension(t("popup_alert_no_link_detected")))
        return
    }
    await addDownloads(downloadItems)
}

async function checkAndReportAllPageLinks() {
    const downloadItems = getAllLinksFromPage()
    if (downloadItems.length === 0) {
        alert(createAlertStringForMyExtension(t("popup_alert_no_link_detected")))
        return
    }
    await addDownloads(downloadItems)
}

let lastSelectionConsumed = true

function shouldCreateSelectionPopup() {
    const config = Configs.getLatestConfig()
    return (
        lastSelectionConsumed
        && config.extensionEnabled
        && config.popupEnabled
        && config.floatingBarSelectionEnabled
    )
}

function scanAndReportDomMedia() {
    const config = Configs.getLatestConfig()
    if (!config.extensionEnabled || !config.popupEnabled) {
        return
    }
    const candidates: DomMediaCandidatePayload[] = []
    const mediaElements = document.querySelectorAll<HTMLMediaElement>("video, audio")
    for (const el of mediaElements) {
        const urls = new Set<string>()
        if (el.currentSrc) urls.add(el.currentSrc)
        if (el.src) urls.add(el.src)
        for (const sourceEl of el.querySelectorAll<HTMLSourceElement>("source[src]")) {
            if (sourceEl.src) urls.add(sourceEl.src)
        }
        const mimeHint = el.tagName === "AUDIO" ? "audio/mp4" : "video/mp4"
        for (const rawUrl of urls) {
            if (!rawUrl.startsWith("http://") && !rawUrl.startsWith("https://")) {
                continue
            }
            if (reportedDomMediaUrls.has(rawUrl)) {
                continue
            }
            if (reportedDomMediaUrls.size >= MAX_REPORTED_DOM_URLS) {
                reportedDomMediaUrls.clear()
            }
            reportedDomMediaUrls.add(rawUrl)
            candidates.push({
                url: rawUrl,
                pageUrl: location.href,
                mimeHint,
                titleHint: document.title || undefined,
            })
        }
    }
    if (candidates.length > 0) {
        void sendMessage(DefinedCommands.REPORT_DOM_MEDIA, candidates, "background").catch(() => {})
    }
}

function syncHoldingKeyBestEffort(shortcut: string) {
    void sendMessage(DefinedCommands.SET_HOLDING_KEY, shortcut, "background").catch(() => {})
}

export default defineExtensionEntry()
    .withType(ContentScriptEntryType)
    .withInit(async () => {
        try {
            mousePosition.boot()
            HoldingKeyTracker.boot()
            MediaPopup.initPopupSubscriptions()

            selectionPopup.setOnPopupClicked(async () => {
                void checkAndReportLinks()
            })
            MediaPopup.setItemClickListener((media) => {
                const addDownloadType = media.sendType ?? (media.type === "hls" ? "hls" : "http")
                void addDownloads([
                    {
                        link: media.uri,
                        suggestedName: media.suggestedFullName ?? "",
                        type: addDownloadType,
                        downloadPage: location.href,
                        headers: media.requestHeaders ?? null,
                        description: null
                    }
                ])
                MediaPopup.toggleList(false)
            })
            MediaPopup.setDownloadAllListener((items) => {
                void addDownloads(items.map((media) => ({
                    link: media.uri,
                    suggestedName: media.suggestedFullName ?? "",
                    type: media.sendType ?? (media.type === "hls" ? "hls" : "http"),
                    downloadPage: location.href,
                    headers: media.requestHeaders ?? null,
                    description: null,
                })))
                MediaPopup.toggleList(false)
            })

            document.addEventListener("selectionchange", () => {
                lastSelectionConsumed = true
                const selection = window.getSelection();
                if (!selection || selection.type !== "Range") {
                    selectionPopup.closeAddDownloadPopupUi();
                }
            })

            // 在点击发起请求之前即同步按键状态，并在左键强制快捷键匹配时直接接管 <a href>
            document.addEventListener("mousedown", (mouseEvent) => {
                showPopupDelayed.cancel()
                const shortcut = HoldingKeyTracker.getHoldingShortcut(mouseEvent)
                if (shortcut) {
                    syncHoldingKeyBestEffort(shortcut)
                }
            }, true)

            document.addEventListener("click", (mouseEvent) => {
                if (mouseEvent.button !== 0) return
                const config = Configs.getLatestConfig()
                if (!config.extensionEnabled || !config.forceCaptureOnLeftClick || !config.forceCaptureShortcut) {
                    return
                }
                const shortcut = HoldingKeyTracker.getHoldingShortcut(mouseEvent)
                if (!shortcut || !shortcutMatches(shortcut, config.forceCaptureShortcut)) {
                    return
                }
                const anchor = (mouseEvent.target as HTMLElement | null)?.closest?.("a[href]") as HTMLAnchorElement | null
                if (!anchor || !anchor.href) return
                if (!anchor.href.startsWith("http://") && !anchor.href.startsWith("https://")) return

                mouseEvent.preventDefault()
                mouseEvent.stopPropagation()
                void sendMessage(DefinedCommands.FORCE_CAPTURE_LINK, {
                    link: anchor.href,
                    downloadPage: location.href,
                    headers: null,
                    description: anchor.innerText?.trim() || null,
                    suggestedName: anchor.getAttribute("download")?.trim() || null,
                    type: "http",
                }, "background").catch(() => {})
            }, true)

            document.addEventListener("mouseup", (mouseEvent) => {
                showPopupDelayed(() => {
                    const mousePositionInPage = mousePosition.getMousePositionInPage();
                    if (!shouldCreateSelectionPopup() || mousePositionInPage === null) {
                        return;
                    }
                    const selection = window.getSelection();
                    if (selection == null) {
                        return;
                    }
                    if (selection.type !== "Range") {
                        return;
                    }
                    const linksFromSelection = getLinksFromSelection(selection);
                    if (linksFromSelection.length == 0) {
                        return
                    }
                    lastSelectionConsumed = false
                    selectionPopup.showAddDownloadPopupUi(mousePositionInPage)
                })
                run(async () => {
                    try {
                        await sendMessage(
                            DefinedCommands.SET_HOLDING_KEY,
                            HoldingKeyTracker.getHoldingShortcut(mouseEvent),
                            "background"
                        )
                    } catch {
                        // ignored
                    } finally {
                        HoldingKeyTracker.clear()
                    }
                })
            })

            onMessage(DefinedCommands.SHOW_LOG, (msg) => {
                console.log(...msg.data)
            })
            onMessage(DefinedCommands.SHOW_ALERT, (msg) => {
                alert(createAlertStringForMyExtension(msg.data))
            })
            onMessage(DefinedCommands.CHECK_SELECTED_TEXT_FOR_LINKS, () => {
                void checkAndReportLinks()
            })
            onMessage(DefinedCommands.EXTRACT_ALL_PAGE_LINKS, () => {
                void checkAndReportAllPageLinks()
            })
            onMessage(DefinedCommands.DOWNLOADABLE_MEDIA_DETECTED, (msg) => {
                MediaPopup.updatePopup(msg.data)
            })

            // DOM 兜底媒体扫描 + 按需过滤并防抖监听动态挂载的 <video>/<audio>/<source>
            reportDomMediaDelayed(() => scanAndReportDomMedia())
            const isMediaRelatedElement = (node: Node): boolean => {
                if (node.nodeType !== Node.ELEMENT_NODE) return false
                const el = node as Element
                const tag = el.tagName
                if (tag === "VIDEO" || tag === "AUDIO" || tag === "SOURCE") return true
                return el.querySelector?.("video, audio, source[src]") != null
            }
            const observer = new MutationObserver((mutations) => {
                let relevant = false
                for (const m of mutations) {
                    if (m.type === "attributes") {
                        const targetTag = (m.target as Element | null)?.tagName
                        if (targetTag === "VIDEO" || targetTag === "AUDIO" || targetTag === "SOURCE") {
                            relevant = true
                            break
                        }
                    } else if (m.type === "childList" && m.addedNodes.length > 0) {
                        for (let i = 0; i < m.addedNodes.length; i++) {
                            if (isMediaRelatedElement(m.addedNodes[i])) {
                                relevant = true
                                break
                            }
                        }
                        if (relevant) break
                    }
                }
                if (relevant) {
                    reportDomMediaDelayed(() => scanAndReportDomMedia())
                }
            })
            if (document.documentElement) {
                observer.observe(document.documentElement, {
                    childList: true,
                    subtree: true,
                    attributes: true,
                    attributeFilter: ["src"],
                })
            }
        } catch (e) {
            console.log("failed to load ab-dm-extension", e)
            throw e
        }
    })
