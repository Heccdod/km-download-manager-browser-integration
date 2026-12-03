import {SyncedSiteRule} from "~/interfaces/SyncConfig";

interface ParsedPattern {
    hostPattern: string;
    pathPrefix: string | null;
    isWildcardHost: boolean;
    wildcardCount: number;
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
    let hostPart = slashIdx >= 0 ? normalized.slice(0, slashIdx) : normalized;
    const pathPrefix = slashIdx >= 0 ? normalized.slice(slashIdx) : null;
    // 去掉端口（仅当存在 host:port 时）
    const colonIdx = hostPart.indexOf(":");
    if (colonIdx > 0) {
        hostPart = hostPart.slice(0, colonIdx);
    }
    if (!hostPart) return null;
    return {
        hostPattern: hostPart,
        pathPrefix: pathPrefix && pathPrefix !== "" ? pathPrefix : null,
        isWildcardHost: hostPart.includes("*"),
        wildcardCount: (normalized.match(/\*/g) ?? []).length,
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
    const targetHost = parsedUrl.hostname.toLowerCase();
    const targetPath = (parsedUrl.pathname || "/").toLowerCase();

    let bestRule: SyncedSiteRule | null = null;
    let bestScore = -1;

    for (const rule of siteRules) {
        const parsed = parsePattern(rule.host);
        if (!parsed) continue;
        if (!hostMatches(parsed.hostPattern, targetHost)) continue;
        if (parsed.pathPrefix != null && !pathMatches(parsed.pathPrefix, targetPath)) {
            continue;
        }
        let score = parsed.isWildcardHost ? 100_000 : 200_000;
        if (parsed.pathPrefix != null) {
            score += 1_000_000 + parsed.pathPrefix.length * 20;
        }
        score += (100 - Math.min(parsed.wildcardCount, 99)) * 1_000;
        score += parsed.hostPattern.length * 10;
        if (score > bestScore) {
            bestScore = score;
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
        return parsed.hostname.toLowerCase() || null;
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
