
export interface DownloadRequestItem {
    link: string
    downloadPage: string | null
    headers: DownloadRequestHeaders | null
    description: string | null,
    suggestedName: string | null,
    type: "hls" | "http",
    /** 浏览器已捕获的响应内容总大小（仅正整数有效值），用于桌面端免重复探针 */
    contentLength?: number | null,
    /** 浏览器已捕获的 Accept-Ranges 能力：bytes -> true，none -> false，未返回/未知 -> null */
    acceptRanges?: boolean | null,
    /** 浏览器已捕获的 ETag 响应头 */
    etag?: string | null,
    /** 浏览器已捕获的 Last-Modified 响应头 */
    lastModified?: string | null,
    /** 浏览器已捕获的 Content-Type 响应头 */
    contentType?: string | null,
}
export type DownloadRequestHeaders = Record<string, string>
