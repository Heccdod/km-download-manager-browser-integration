import {initializeOptions} from "~/contextmenus/ContextMenus";
import * as backend from "~/backend/Backend"
import * as Backend from "~/backend/Backend"
import {startConfigSyncService, syncNow} from "~/backend/ConfigSyncService";
import {onMessage} from "webext-bridge/background";
import {addDownload, getHeadersForUrl, getHeadersForUrls} from "~/background/actions";
import {keepListeningToEvents} from "~/utils/extension-api";
import {IS_MV3} from "~/utils/ManifestUtil";
import {setHoldingKey} from "~/background/BackgroundSharedState";
import {DefinedCommands} from "~/message/Commands";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import platformInfoProvider from "~/utils/platform/InitPlatformFromBackground";
import BackgroundEntryType from "~/utils/EntryPointTypes/background/BackgroundEntryType";
import {getMediaRegistry} from "~/linkgrabber/LinkGrabber";
import * as Configs from "~/configs/Config";
import {DownloadRequestItem} from "~/interfaces/DownloadRequestItem";

function receiveMessageFromContentScripts() {
    onMessage(DefinedCommands.ADD_DOWNLOAD, async (msg) => {
        const senderTabId = (msg.sender as {tabId?: number} | undefined)?.tabId
        const sendHeaders = Configs.getLatestConfig().sendHeaders
        const registry = getMediaRegistry()
        const enriched = (msg.data ?? []).map((item) => {
            if (!sendHeaders) {
                return {...item, headers: null}
            }
            if (item.headers == null && registry != null) {
                const mediaHeaders = registry.getHeadersForMediaUri(senderTabId, item.link)
                if (mediaHeaders) {
                    return {...item, headers: mediaHeaders}
                }
            }
            return item
        })
        return await addDownload(enriched)
    })
    onMessage(DefinedCommands.TEST_HTTP_PORT, async (msg) => {
        return await backend.httpPing(msg.data)
    })
    onMessage(DefinedCommands.TEST_NATIVE_MESSAGING, async () => {
        return await backend.nativeMessagingPing()
    })
    onMessage(DefinedCommands.IS_APP_REACHABLE, async () => {
        return await backend.isAppReachable()
    })
    onMessage(DefinedCommands.SHOW_LOG, (msg) => {
        console.log(...msg.data)
    })
    onMessage(DefinedCommands.GET_HEADERS, async (msg) => {
        return await getHeadersForUrls(msg.data)
    })
    onMessage(DefinedCommands.SET_HOLDING_KEY, async (msg) => {
        const senderTabId = (msg.sender as {tabId?: number} | undefined)?.tabId
        setHoldingKey(msg.data, senderTabId)
    })
    onMessage(DefinedCommands.GET_PLATFORM, async () => {
        return await platformInfoProvider.getPlatformInfo()
    })
    onMessage(DefinedCommands.SYNC_WITH_APP, async (msg) => {
        const preferPush = Boolean(msg.data?.preferPush)
        return await syncNow(preferPush)
    })
    onMessage(DefinedCommands.GET_TAB_MEDIA, async (msg) => {
        const tabId = msg.data
        return getMediaRegistry()?.getMediaForTab(tabId) ?? []
    })
    onMessage(DefinedCommands.REPORT_DOM_MEDIA, async (msg) => {
        const senderTabId = (msg.sender as {tabId?: number} | undefined)?.tabId
        if (senderTabId === undefined || senderTabId < 0) return
        const config = Configs.getLatestConfig()
        if (!config.extensionEnabled || !config.popupEnabled) return
        await getMediaRegistry()?.onDomMediaReported(senderTabId, msg.data)
    })
    onMessage(DefinedCommands.FORCE_CAPTURE_LINK, async (msg) => {
        const item: DownloadRequestItem = msg.data
        const headers = item.headers ?? (Configs.getLatestConfig().sendHeaders
            ? await getHeadersForUrl(item.link, item.downloadPage)
            : null)
        return await addDownload([{
            ...item,
            headers,
        }])
    })
}

export default defineExtensionEntry()
    .withType(BackgroundEntryType)
    .withInit(async (ctx) => {
        const disposable = ctx.getDisposable()
        try {
            if (IS_MV3) {
                disposable.add(keepListeningToEvents())
            }
            await Backend.boot()
            disposable.add(startConfigSyncService())
            disposable.add(initializeOptions())
            receiveMessageFromContentScripts()
            console.log("km dm extension loaded successfully")
        } catch (e) {
            console.log("extension loading fail", e)
            throw e
        }
    })
