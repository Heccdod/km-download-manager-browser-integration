import isNetworkError from "is-network-error";
import {HttpApiError, NetworkError} from "~/backend/BackendError";
import {AddDownloadRequest} from "~/interfaces/AddDownloadRequest";
import {IAppApi} from "~/backend/IAppApi";
import {getLatestConfig} from "~/configs/Config";
import {isNullOrBlank} from "~/utils/StringUtils";
import Constants from "~/utils/Constants";
import {
    ExtensionSyncProfile,
    PutSyncConfigResult,
    SyncConfigResponse,
    UpdateExtensionSyncRequest,
} from "~/interfaces/SyncConfig";

export function createHttpApiClient(
    port: number,
    basePath: string = "",
) {
    return new HttpApi(
        // 桌面端 Ktor 仅监听 127.0.0.1，直连 IPv4 避免 Windows/Chrome 探测 ::1 ECONNREFUSED 的 Happy Eyeballs 延迟
        `http://127.0.0.1:${port}/${basePath}`
    )
}

export class HttpApi implements IAppApi {
    constructor(private apiUrl: string) {
    }

    private async request(
        path: string,
        payload: any = null,
        timeoutMs: number = 3500,
        method: "GET" | "POST" | "PUT" = "POST",
        allowedStatusCodes: number[] = [],
    ) {
        const apiKey = getLatestConfig().apiKey
        const headers: Record<string, string> = {
            "X-KMDM-Client": "browser-extension",
        }
        if (!isNullOrBlank(apiKey)) {
            headers[Constants.authHeaderName] = apiKey
        }
        if (method !== "GET" && payload !== null && payload !== undefined) {
            headers["Content-Type"] = "application/json"
        }
        const controller = new AbortController()
        const id = setTimeout(() => controller.abort(), timeoutMs)
        let response: Response
        try {
            response = await fetch(this.apiUrl + path, {
                method,
                headers,
                body: method === "GET" ? undefined : JSON.stringify(payload),
                signal: controller.signal,
            })
        } catch (e) {
            if (isNetworkError(e) || controller.signal.aborted) {
                throw new NetworkError()
            } else {
                throw e
            }
        } finally {
            clearTimeout(id)
        }
        if (!response.ok && !allowedStatusCodes.includes(response.status)) {
            throw new HttpApiError(response)
        }
        return response
    }

    async addDownload(request: AddDownloadRequest) {
        await this.request("add", request, 3500, "POST")
        return true
    }

    async ping(): Promise<boolean> {
        await this.request("ping", null, 800, "POST")
        return true
    }

    async getSyncConfig(): Promise<SyncConfigResponse> {
        const response = await this.request("sync/config", null, 2500, "GET")
        return await response.json() as SyncConfigResponse
    }

    async putSyncConfig(
        baseRevision: number,
        profile: ExtensionSyncProfile,
        force: boolean = false,
    ): Promise<PutSyncConfigResult> {
        const req: UpdateExtensionSyncRequest = {
            baseRevision,
            force,
            profile,
        }
        const response = await this.request("sync/config", req, 3500, "PUT", [409])
        const data = await response.json() as SyncConfigResponse
        return {
            conflict: response.status === 409,
            data,
        }
    }
}
