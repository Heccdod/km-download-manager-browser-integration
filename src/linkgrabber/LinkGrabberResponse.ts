export type InterceptedMediaType = "hls" | "http" | "dash";
export type InterceptedMediaResult = {
    type: "media",
    mediaType: InterceptedMediaType,
    url: string,
    requestHeaders: Headers,
    responseHeaders: Headers,
}
