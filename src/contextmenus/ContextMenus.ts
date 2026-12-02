import browser from "webextension-polyfill";
import * as Configs from "~/configs/Config"
import {DownloadRequestItem, DownloadRequestHeaders} from "~/interfaces/DownloadRequestItem";
import {sendMessage} from "webext-bridge/background"
import {addDownload, getHeadersForUrl} from "~/background/actions";
import {DefinedCommands} from "~/message/Commands";
import {distinctUntilChanged, map} from "rxjs";
import {DisposablePossibleType} from "~/utils/disposable";
import {t} from "~/i18n/I18n";

const optionIds = Object.freeze({
    downloadWithAbDm: "download-with-ab-dm",
    downloadSelectedWithAbDm: "download-selected-with-ab-dm",
    downloadAllLinksWithAbDm: "download-all-links-with-ab-dm",
})

interface ContextMenuOptionsSnapshot {
    enabled: boolean;
    downloadLink: boolean;
    downloadSelection: boolean;
    downloadAllLinks: boolean;
    language: Configs.LanguageOption;
}

async function recreateOptions(snapshot: ContextMenuOptionsSnapshot) {
    await browser.contextMenus.removeAll()
    if (!snapshot.enabled) {
        return
    }
    if (snapshot.downloadLink) {
        browser.contextMenus.create({
            id: optionIds.downloadWithAbDm,
            title: t("context_menu_download_with_abdm"),
            contexts: ["link", "audio", "video", "image"]
        })
    }
    if (snapshot.downloadSelection) {
        browser.contextMenus.create({
            id: optionIds.downloadSelectedWithAbDm,
            title: t("context_menu_download_selected_links_with_abdm"),
            contexts: ["selection"]
        })
    }
    if (snapshot.downloadAllLinks) {
        browser.contextMenus.create({
            id: optionIds.downloadAllLinksWithAbDm,
            title: t("context_menu_download_all_links_with_abdm"),
            contexts: ["page"]
        })
    }
}

function createOnCLickHandlers() {
    browser.contextMenus.onClicked.addListener(async (args, clickedTab) => {
        const targetTabId = clickedTab?.id
            ?? (await browser.tabs.query({active: true, currentWindow: true}))[0]?.id

        switch (args.menuItemId) {
            case optionIds.downloadWithAbDm: {
                const link = args.linkUrl || args.srcUrl
                if (!link) {
                    return
                }
                const downloadPage = args.pageUrl ?? null
                const description = args.linkText ?? null
                let headers: DownloadRequestHeaders | null = null
                if (Configs.getLatestConfig().sendHeaders) {
                    headers = await getHeadersForUrl(link)
                }
                const downloadRequest: DownloadRequestItem = {
                    link: link,
                    description: description,
                    downloadPage: downloadPage,
                    headers: headers,
                    suggestedName: null,
                    type: "http",
                }
                await addDownload([downloadRequest])
                break
            }
            case optionIds.downloadSelectedWithAbDm: {
                if (targetTabId === undefined) break
                await sendMessage(
                    DefinedCommands.CHECK_SELECTED_TEXT_FOR_LINKS,
                    null,
                    {
                        tabId: targetTabId,
                        context: "content-script",
                    }
                )
                break
            }
            case optionIds.downloadAllLinksWithAbDm: {
                if (targetTabId === undefined) break
                await sendMessage(
                    DefinedCommands.EXTRACT_ALL_PAGE_LINKS,
                    null,
                    {
                        tabId: targetTabId,
                        context: "content-script",
                    }
                )
                break
            }
        }
    })
}

let menuUpdateChain: Promise<void> = Promise.resolve()

function updateOptionsOnConfigChanges() {
    return Configs.getOnChanged()
        .pipe(map((value): ContextMenuOptionsSnapshot => ({
            enabled: value.extensionEnabled && value.contextMenuEnabled,
            downloadLink: value.contextMenuDownloadLink,
            downloadSelection: value.contextMenuDownloadSelection,
            downloadAllLinks: value.contextMenuDownloadAllLinks,
            language: value.language,
        })))
        .pipe(distinctUntilChanged(
            (prev, curr) =>
                prev.enabled === curr.enabled
                && prev.downloadLink === curr.downloadLink
                && prev.downloadSelection === curr.downloadSelection
                && prev.downloadAllLinks === curr.downloadAllLinks
                && prev.language === curr.language
        ))
        .subscribe((snapshot) => {
            menuUpdateChain = menuUpdateChain
                .then(() => recreateOptions(snapshot))
                .catch((e) => console.error("failed to update context menus", e))
        })
}

export function initializeOptions(): DisposablePossibleType {
    const subscription = updateOptionsOnConfigChanges()
    createOnCLickHandlers()
    return () => {
        subscription.unsubscribe()
    }
}
