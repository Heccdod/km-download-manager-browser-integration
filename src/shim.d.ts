// shim.d.ts

import {ProtocolWithReturn} from "webext-bridge";
import {DownloadRequestHeaders, DownloadRequestItem} from "~/interfaces/DownloadRequestItem";
import {DownloadableMedia} from "~/media/MediaOnTab";
import {SyncActionResult} from "~/interfaces/SyncConfig";
import type {Runtime} from "webextension-polyfill";

export type DomMediaCandidatePayload = {
    url: string;
    pageUrl?: string;
    mimeHint?: string | null;
    titleHint?: string | null;
};

export type SyncWithAppPayload = {
    preferPush?: boolean;
};

declare module "webext-bridge" {
    export interface ProtocolMap {
        add_download: ProtocolWithReturn<DownloadRequestItem[], boolean>;
        downloadable_media_detected: DownloadableMedia[];
        get_tab_media: ProtocolWithReturn<number, DownloadableMedia[]>;
        report_dom_media: DomMediaCandidatePayload[];
        show_alert: string;
        show_log: string[];
        check_selected_text_for_links: null;
        extract_all_page_links: null;
        test_http_port: ProtocolWithReturn<number, boolean>;
        test_native_messaging: ProtocolWithReturn<undefined, boolean>;
        is_app_reachable: ProtocolWithReturn<undefined, boolean>;
        get_headers: ProtocolWithReturn<string[], (DownloadRequestHeaders | null)[]>;
        set_holding_key: string;
        force_capture_link: ProtocolWithReturn<DownloadRequestItem, boolean>;
        get_platform: ProtocolWithReturn<undefined, Runtime.PlatformInfo>;
        sync_with_app: ProtocolWithReturn<SyncWithAppPayload | null, SyncActionResult>;
    }
}
