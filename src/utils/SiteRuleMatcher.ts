import {SyncedSiteRule} from "~/interfaces/SyncConfig";

interface ParsedPattern {
    hostPattern: string;
    pathPrefix: string | null;
    isWildcardHost: boolean;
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
    // 去掉端口（仅当不含通配符且像 host:port 时）
    const colonIdx = hostPart.indexOf(":");
    if (colonIdx > 0) {
        hostPart = hostPart.slice(0, colonIdx);
    }
    if (!hostPart) return null;
    return {
        hostPattern: hostPart,
        pathPrefix: pathPrefix && pathPrefix !== "" ? pathPrefix : null,
        isWildcardHost: hostPart.includes("*"),
    };
}

function hostMatches(pattern: string, targetHost: string): boolean {
    if (pattern === targetHost) {
        return true;
    }
    if (pattern.startsWith("*.")) {
        const suffix = pattern.slice(2);
        return targetHost === suffix || targetHost.endsWith("." + suffix);
    }
    if (!pattern.includes("*")) {
        return false;
    }
    // 通用通配符转正则
    const escaped = pattern
        .split("*")
        .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join(".*");
    return new RegExp(`^${escaped}$`, "i").test(targetHost);
}

/**
 * 与桌面端 PerHostSettingsManager 对齐的站点匹配优先级：
 * 精确域名 > 通配符，携带路径前缀 > 无路径前缀，路径越长优先级越高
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
        if (parsed.pathPrefix != null && !targetPath.startsWith(parsed.pathPrefix)) {
            continue;
        }
        let score = parsed.isWildcardHost ? 10_000 : 20_000;
        score += parsed.hostPattern.length * 10;
        if (parsed.pathPrefix != null) {
            score += 5_000 + parsed.pathPrefix.length * 20;
        }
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
