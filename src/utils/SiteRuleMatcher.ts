import {SyncedSiteRule} from "~/interfaces/SyncConfig";

interface ParsedPattern {
    hostPattern: string;
    pathPrefix: string | null;
    isWildcardHost: boolean;
    wildcardCount: number;
    totalLength: number;
}

/**
 * 规范化 URL.hostname，兼容带方括号与无方括号裸 IPv6 地址（统一为 `[...]` 形态）。
 */
function normalizeTargetHost(rawHostname: string): string {
    const lower = rawHostname.trim().toLowerCase();
    if (!lower) return "";
    if (!lower.startsWith("[") && lower.indexOf(":") !== lower.lastIndexOf(":")) {
        return `[${lower}]`;
    }
    return lower;
}

/**
 * 剥离主机字符串末尾的 `:port`，兼容方括号包裹的 IPv6 字面量与裸 IPv6：
 * - `[::1]:8080` -> `[::1]`
 * - `[2001:db8::1]:443` -> `[2001:db8::1]`
 * - `[2001:0db8::0001]:443` -> `[2001:db8::1]`
 * - `::1` -> `[::1]`
 * - `example.com:8080` -> `example.com`
 */
function stripPortFromHost(rawHost: string): string {
    if (!rawHost) return "";
    if (rawHost.startsWith("[")) {
        const closingIdx = rawHost.indexOf("]");
        if (closingIdx > 0) {
            const bracketed = rawHost.slice(0, closingIdx + 1);
            if (!bracketed.includes("*")) {
                try {
                    return normalizeTargetHost(new URL(`http://${bracketed}`).hostname);
                } catch {
                    return bracketed;
                }
            }
            return bracketed;
        }
        return rawHost;
    }
    const firstColon = rawHost.indexOf(":");
    if (firstColon < 0) {
        return rawHost;
    }
    const lastColon = rawHost.lastIndexOf(":");
    if (firstColon !== lastColon) {
        // 含多个冒号视为无方括号裸 IPv6 字面量，保留完整地址并统一包裹方括号
        const bracketed = `[${rawHost}]`;
        if (!rawHost.includes("*")) {
            try {
                return normalizeTargetHost(new URL(`http://${bracketed}`).hostname);
            } catch {
                return bracketed;
            }
        }
        return bracketed;
    }
    return firstColon > 0 ? rawHost.slice(0, firstColon) : "";
}

export function normalizeSiteHostPattern(rawHost: string): string {
    let trimmed = rawHost.trim().toLowerCase();
    if (!trimmed) return "";
    // 剥离协议与尾随斜杠
    const schemeIdx = trimmed.indexOf("://");
    if (schemeIdx >= 0) {
        trimmed = trimmed.slice(schemeIdx + 3);
    }
    while (trimmed.endsWith("/")) {
        trimmed = trimmed.slice(0, -1);
    }
    return trimmed;
}

function parsePattern(pattern: string): ParsedPattern | null {
    const normalized = normalizeSiteHostPattern(pattern);
    if (!normalized) return null;
    const slashIdx = normalized.indexOf("/");
    const rawHostPart = slashIdx >= 0 ? normalized.slice(0, slashIdx) : normalized;
    const pathPrefix = slashIdx >= 0 ? normalized.slice(slashIdx) : null;
    // 去掉端口（兼容 [ipv6]:port 与 host:port）
    const hostPart = stripPortFromHost(rawHostPart);
    if (!hostPart) return null;
    return {
        hostPattern: hostPart,
        pathPrefix: pathPrefix && pathPrefix !== "" ? pathPrefix : null,
        isWildcardHost: hostPart.includes("*"),
        wildcardCount: (normalized.match(/\*/g) ?? []).length,
        totalLength: normalized.length,
    };
}

function escapeAndExpandWildcard(pattern: string, starRegex: string): string {
    return pattern
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(starRegex);
}

function hostMatches(pattern: string, targetHost: string): boolean {
    if (!pattern || !targetHost) return false;
    if (!pattern.includes("*")) {
        return pattern === targetHost;
    }
    if (pattern.startsWith("*.")) {
        const suffix = pattern.slice(2);
        if (!suffix) return false;
        if (!suffix.includes("*")) {
            return targetHost.endsWith("." + suffix) && targetHost.length > suffix.length + 1;
        }
        return new RegExp(`^([^.]+\\.)+${escapeAndExpandWildcard(suffix, "[^.]*")}$`, "i").test(targetHost);
    }
    // 通用主机通配符 `*` 仅允许匹配单级标签，且全串锚定
    return new RegExp(`^${escapeAndExpandWildcard(pattern, "[^.]*")}$`, "i").test(targetHost);
}

function pathMatches(pathPattern: string, targetPath: string): boolean {
    if (pathPattern === "/" || pathPattern === "/*") return true;
    if (!pathPattern.includes("*")) {
        const trimmed = pathPattern.replace(/\/+$/, "");
        return (
            targetPath === pathPattern ||
            targetPath === trimmed ||
            targetPath.startsWith(trimmed + "/")
        );
    }
    return new RegExp(`^${escapeAndExpandWildcard(pathPattern, ".*")}$`, "i").test(targetPath);
}

/**
 * 严格对齐桌面端 PerHostSettingsManager 的 5 级词典序优先级比较：
 * 1. hasPathPattern（降序：带路径规则优先）
 * 2. exactHost（降序：主机精确匹配优先于主机通配符）
 * 3. wildcardCount（升序：通配符数量越少越优先）
 * 4. hostLength（降序：主机模式越长越具体）
 * 5. totalLength（降序：完整规范化规则越长越具体）
 *
 * 返回值 > 0 表示候选 a 优先级高于 b；< 0 表示低于 b；0 表示平级。
 */
function compareMatchPriority(a: ParsedPattern, b: ParsedPattern): number {
    const aHasPath = a.pathPrefix != null ? 1 : 0;
    const bHasPath = b.pathPrefix != null ? 1 : 0;
    if (aHasPath !== bHasPath) return aHasPath - bHasPath;

    const aExactHost = a.isWildcardHost ? 0 : 1;
    const bExactHost = b.isWildcardHost ? 0 : 1;
    if (aExactHost !== bExactHost) return aExactHost - bExactHost;

    if (a.wildcardCount !== b.wildcardCount) return b.wildcardCount - a.wildcardCount;

    if (a.hostPattern.length !== b.hostPattern.length) {
        return a.hostPattern.length - b.hostPattern.length;
    }

    return a.totalLength - b.totalLength;
}

/**
 * 与桌面端 PerHostSettingsManager 对齐的站点匹配优先级：
 * 带路径规则 > 主机精确规则 > 通配符数量更少 > 主机更长 > 总规则更长
 */
export function findSiteRuleForUrl(
    url: string | null | undefined,
    siteRules: ReadonlyArray<SyncedSiteRule> | null | undefined,
): SyncedSiteRule | null {
    if (!url || !siteRules || siteRules.length === 0) {
        return null;
    }
    let parsedUrl: URL;
    try {
        parsedUrl = new URL(url);
    } catch {
        return null;
    }
    if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        return null;
    }
    const targetHost = normalizeTargetHost(parsedUrl.hostname);
    const targetPath = (parsedUrl.pathname || "/").toLowerCase();

    let bestRule: SyncedSiteRule | null = null;
    let bestParsed: ParsedPattern | null = null;

    for (const rule of siteRules) {
        const parsed = parsePattern(rule.host);
        if (!parsed) continue;
        if (!hostMatches(parsed.hostPattern, targetHost)) continue;
        if (parsed.pathPrefix != null && !pathMatches(parsed.pathPrefix, targetPath)) {
            continue;
        }
        if (bestParsed == null || compareMatchPriority(parsed, bestParsed) > 0) {
            bestParsed = parsed;
            bestRule = rule;
        }
    }

    return bestRule;
}

export function extractSiteHost(url: string | null | undefined): string | null {
    if (!url) return null;
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
            return null;
        }
        return normalizeTargetHost(parsed.hostname) || null;
    } catch {
        return null;
    }
}

export function isSiteRuleDefaultEmpty(rule: SyncedSiteRule): boolean {
    return (
        (rule.username == null || rule.username.trim() === "")
        && (rule.password == null || rule.password === "")
        && (rule.userAgent == null || rule.userAgent.trim() === "")
        && (rule.threadCount == null || rule.threadCount <= 0)
        && (rule.maxConcurrentDownloads == null || rule.maxConcurrentDownloads <= 0)
        && (rule.speedLimit == null || rule.speedLimit <= 0)
        && rule.autoCapture == null
        && rule.showFloatingBar == null
    );
}

export function upsertSiteRule(
    rules: ReadonlyArray<SyncedSiteRule>,
    nextRule: SyncedSiteRule,
): SyncedSiteRule[] {
    const targetHost = normalizeSiteHostPattern(nextRule.host);
    if (!targetHost) return [...rules];
    const normalizedRule: SyncedSiteRule = {
        ...nextRule,
        host: targetHost,
    };
    const filtered = rules.filter((r) => normalizeSiteHostPattern(r.host) !== targetHost);
    if (isSiteRuleDefaultEmpty(normalizedRule)) {
        return filtered;
    }
    return [...filtered, normalizedRule];
}

export function removeSiteRule(
    rules: ReadonlyArray<SyncedSiteRule>,
    host: string,
): SyncedSiteRule[] {
    const targetHost = normalizeSiteHostPattern(host);
    return rules.filter((r) => normalizeSiteHostPattern(r.host) !== targetHost);
}
