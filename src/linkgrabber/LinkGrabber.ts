import {BrowserTarget, getExtensionBrowserTarget} from "~/utils/ExtensionInfo";
import {DownloadLinkInterceptor} from "~/linkgrabber/DownloadLinkInterceptor";
import {Manifest2DownloadLinkInterceptor} from "~/linkgrabber/Manifest2DownloadLinkInterceptor";
import {run} from "~/utils/ScopeFunctions";
import {Manifest3DownloadLinkInterceptor} from "~/linkgrabber/Manifest3DownloadLinkInterceptor";
import {MediaRegistry} from "~/media/MediaRegistry";

let sharedMediaRegistry: MediaRegistry | null = null

export function getMediaRegistry(): MediaRegistry | null {
    return sharedMediaRegistry
}

export function redirectDownloadLinksToMe(
    ensureReady: () => Promise<void> = async () => {},
) {
    const downloadMediaRegistry = new MediaRegistry()
    sharedMediaRegistry = downloadMediaRegistry
    downloadMediaRegistry.boot()
    const downloadLinkInterceptor: DownloadLinkInterceptor = run(() => {
        switch (getExtensionBrowserTarget()) {
            case BrowserTarget.chrome:
                return new Manifest3DownloadLinkInterceptor()
            case BrowserTarget.firefox:
                return new Manifest2DownloadLinkInterceptor()
        }
    })
    downloadLinkInterceptor.redirectDownloadsToExtension(ensureReady)
    downloadLinkInterceptor.setOnMediaDetectedListener(downloadMediaRegistry)
}
