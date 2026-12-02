import {DownloadRequestItem} from "~/interfaces/DownloadRequestItem";

function isHttpUrl(url: string): boolean {
    try {
        const parsed = new URL(url, document.location.href)
        return parsed.protocol === "http:" || parsed.protocol === "https:"
    } catch {
        return false
    }
}

function normalizeDedupUrl(url: string): string {
    try {
        const parsed = new URL(url, document.location.href)
        parsed.hash = ""
        return parsed.toString()
    } catch {
        return url.split("#")[0]
    }
}

export function getLinksFromSelection(selection: Selection): Array<DownloadRequestItem> {
    const seen = new Set<string>()
    const items: Array<DownloadRequestItem> = []
    const downloadPage = document.location.href
    for (let i = 0; i < selection.rangeCount; i++) {
        const node = selection.getRangeAt(i).commonAncestorContainer
        if (!isElementNode(node)) {
            continue
        }
        for (const linkNode of node.querySelectorAll("a")) {
            if (!selection.containsNode(linkNode, true)) {
                continue
            }
            if (!linkNode.href || !isHttpUrl(linkNode.href)) {
                continue
            }
            const key = normalizeDedupUrl(linkNode.href)
            if (seen.has(key)) continue
            seen.add(key)
            items.push({
                link: linkNode.href,
                headers: null,
                description: linkNode.innerText?.trim() || null,
                downloadPage: downloadPage,
                suggestedName: linkNode.getAttribute("download")?.trim() || null,
                type: "http"
            })
        }
    }
    return items
}

/**
 * 提取当前页面中的全部可下载 http/https 链接与媒体资源并去重
 */
export function getAllLinksFromPage(): Array<DownloadRequestItem> {
    const seen = new Set<string>()
    const items: Array<DownloadRequestItem> = []
    const downloadPage = document.location.href

    const addCandidate = (
        rawUrl: string | null | undefined,
        description: string | null,
        suggestedName: string | null,
    ) => {
        if (!rawUrl) return
        if (!isHttpUrl(rawUrl)) return
        let resolvedUrl: string
        try {
            resolvedUrl = new URL(rawUrl, downloadPage).toString()
        } catch {
            return
        }
        const key = normalizeDedupUrl(resolvedUrl)
        if (seen.has(key)) return
        seen.add(key)
        items.push({
            link: resolvedUrl,
            headers: null,
            description: description?.trim() || null,
            downloadPage,
            suggestedName: suggestedName?.trim() || null,
            type: "http",
        })
    }

    for (const a of document.querySelectorAll<HTMLAnchorElement>("a[href]")) {
        const hrefAttr = a.getAttribute("href")?.trim() ?? ""
        if (!hrefAttr || hrefAttr.startsWith("#")) continue
        addCandidate(a.href, a.innerText || a.title || null, a.getAttribute("download"))
    }

    for (const mediaEl of document.querySelectorAll<HTMLMediaElement>("video, audio")) {
        addCandidate(mediaEl.currentSrc || mediaEl.src, document.title || null, null)
        for (const srcEl of mediaEl.querySelectorAll<HTMLSourceElement>("source[src]")) {
            addCandidate(srcEl.src, document.title || null, null)
        }
    }

    for (const img of document.querySelectorAll<HTMLImageElement>("img[src]")) {
        // 仅收集较大可见图片，避免把页面 1x1 追踪像素或小 UI 图标塞入全部链接列表
        if ((img.naturalWidth >= 120 || img.width >= 120) && (img.naturalHeight >= 120 || img.height >= 120)) {
            addCandidate(img.src, img.alt || img.title || null, null)
        }
    }

    return items
}

function isElementNode(node: Node): node is Element {
    return node.nodeType === Node.ELEMENT_NODE
}
