import {DownloadableMedia} from "~/media/MediaOnTab";
import * as Configs from "~/configs/Config";
import {distinctUntilChanged, map} from "rxjs";
import {t} from "~/i18n/I18n";
import {findSiteRuleForUrl} from "~/utils/SiteRuleMatcher";
import urlMatch from "match-url-wildcard";

const HOST_TAG_CLASS = "kmdm-media-floating-host";

let hostEl: HTMLDivElement | null = null;
let shadowRoot: ShadowRoot | null = null;
let dismissed = false;
let listVisible = false;
let lastItems: DownloadableMedia[] = [];
let onItemClick: ((item: DownloadableMedia) => void) | undefined;
let onDownloadAll: ((items: DownloadableMedia[]) => void) | undefined;
let configSubscribed = false;

let dragPinnedPos: {left: number; top: number} | null = null;
let isDragging = false;
let trackRafId: number | null = null;
let playerObserver: ResizeObserver | null = null;
let trackedPlayer: HTMLMediaElement | null = null;

function resolveThemeMode(): "dark" | "light" {
    try {
        const config = Configs.getLatestConfig();
        if (config.syncWithLocalApp && config.syncThemeFromApp) {
            return config.syncedThemeMode;
        }
    } catch {
        // ignore before config boot
    }
    return window.matchMedia?.("(prefers-color-scheme: light)")?.matches ? "light" : "dark";
}

function getFloatingStyleMode(): "full" | "mini" {
    try {
        return Configs.getLatestConfig().floatingBarStyle === "mini" ? "mini" : "full";
    } catch {
        return "full";
    }
}

function isFloatingBarPermittedByConfig(): boolean {
    try {
        const config = Configs.getLatestConfig();
        if (!config.extensionEnabled || !config.popupEnabled || !config.floatingBarEnabled) {
            return false;
        }
        const href = location.href;
        if (config.floatingBarExceptionUrls.length > 0 && urlMatch(href, config.floatingBarExceptionUrls)) {
            return false;
        }
        const siteRule = findSiteRuleForUrl(href, config.siteRules);
        if (siteRule?.showFloatingBar === false) {
            return false;
        }
        return true;
    } catch {
        return true;
    }
}

function applyThemeAndStyleClasses() {
    if (!shadowRoot) return;
    const shell = shadowRoot.querySelector<HTMLDivElement>(".kmdm-shell");
    if (!shell) return;
    const theme = resolveThemeMode();
    const styleMode = getFloatingStyleMode();
    shell.setAttribute("data-theme", theme);
    shell.setAttribute("data-mode", styleMode);
    if (document.fullscreenElement) {
        shell.style.display = "none";
    } else {
        shell.style.display = "flex";
    }
    const titleEl = shadowRoot.querySelector<HTMLSpanElement>(".kmdm-title");
    if (titleEl) {
        titleEl.textContent = t("media_floating_bar_download");
    }
    const dlAllBtn = shadowRoot.querySelector<HTMLButtonElement>(".kmdm-download-all-btn");
    if (dlAllBtn) {
        dlAllBtn.textContent = t("media_floating_bar_download_all");
    }
}

export function initPopupSubscriptions() {
    if (configSubscribed) return;
    configSubscribed = true;
    try {
        Configs.getOnChanged()
            .pipe(
                map((c) => ({
                    lang: c.language,
                    theme: c.syncedThemeMode,
                    syncTheme: c.syncThemeFromApp,
                    style: c.floatingBarStyle,
                    enabled: c.extensionEnabled && c.popupEnabled && c.floatingBarEnabled,
                })),
                distinctUntilChanged(
                    (a, b) =>
                        a.lang === b.lang
                        && a.theme === b.theme
                        && a.syncTheme === b.syncTheme
                        && a.style === b.style
                        && a.enabled === b.enabled
                ),
            )
            .subscribe(() => {
                if (!isFloatingBarPermittedByConfig()) {
                    removePopupDom();
                    return;
                }
                if (hostEl) {
                    applyThemeAndStyleClasses();
                    schedulePositionUpdate();
                } else if (!dismissed && lastItems.length > 0) {
                    updatePopup(lastItems);
                }
            });
    } catch {
        configSubscribed = false;
    }

    document.addEventListener("fullscreenchange", () => {
        if (hostEl) {
            applyThemeAndStyleClasses();
        }
    });
    window.addEventListener("scroll", () => schedulePositionUpdate(), {passive: true});
    window.addEventListener("resize", () => schedulePositionUpdate(), {passive: true});
}

function schedulePositionUpdate() {
    if (!hostEl || dragPinnedPos || isDragging) return;
    if (trackRafId !== null) return;
    trackRafId = window.requestAnimationFrame(() => {
        trackRafId = null;
        repositionNearMediaPlayer();
    });
}

function removePopupDom() {
    if (playerObserver) {
        playerObserver.disconnect();
        playerObserver = null;
    }
    trackedPlayer = null;
    if (hostEl) {
        hostEl.remove();
        hostEl = null;
        shadowRoot = null;
    }
}

function createPopup(): ShadowRoot {
    if (shadowRoot && hostEl && document.body?.contains(hostEl)) {
        return shadowRoot;
    }
    initPopupSubscriptions();

    const host = document.createElement("div");
    host.className = HOST_TAG_CLASS;
    host.style.position = "fixed";
    host.style.top = "14px";
    host.style.right = "14px";
    host.style.zIndex = "2147483645";
    host.style.pointerEvents = "auto";
    host.style.direction = "ltr";

    const root = host.attachShadow({mode: "open"});

    const styleEl = document.createElement("style");
    styleEl.textContent = `
      :host {
        all: initial;
        font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
      }
      .kmdm-shell {
        --kmdm-bg: rgba(18, 22, 32, 0.78);
        --kmdm-bg-list: rgba(15, 19, 28, 0.88);
        --kmdm-border: rgba(255, 255, 255, 0.14);
        --kmdm-text: #F1F5F9;
        --kmdm-muted: #94A3B8;
        --kmdm-hover: rgba(255, 255, 255, 0.08);
        --kmdm-accent: #10B981;
        --kmdm-accent-soft: rgba(16, 185, 129, 0.16);
        --kmdm-shadow: 0 12px 32px rgba(0, 0, 0, 0.34), 0 2px 8px rgba(0, 0, 0, 0.2);

        display: flex;
        flex-direction: column;
        align-items: flex-end;
        gap: 6px;
        color: var(--kmdm-text);
        font-size: 12px;
        user-select: none;
      }
      .kmdm-shell[data-theme="light"] {
        --kmdm-bg: rgba(255, 255, 255, 0.84);
        --kmdm-bg-list: rgba(252, 253, 255, 0.94);
        --kmdm-border: rgba(15, 23, 42, 0.12);
        --kmdm-text: #0F172A;
        --kmdm-muted: #64748B;
        --kmdm-hover: rgba(15, 23, 42, 0.06);
        --kmdm-accent: #059669;
        --kmdm-accent-soft: rgba(5, 150, 105, 0.12);
        --kmdm-shadow: 0 10px 28px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.08);
      }

      .kmdm-pill {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 999px;
        background: var(--kmdm-bg);
        backdrop-filter: blur(16px) saturate(160%);
        -webkit-backdrop-filter: blur(16px) saturate(160%);
        border: 1px solid var(--kmdm-border);
        box-shadow: var(--kmdm-shadow);
        cursor: pointer;
        transition: transform 0.18s ease, box-shadow 0.18s ease, border-color 0.18s ease;
      }
      .kmdm-pill:hover {
        border-color: var(--kmdm-accent);
        transform: translateY(-1px);
      }

      .kmdm-shell[data-mode="mini"] .kmdm-pill {
        padding: 5px;
        gap: 4px;
      }
      .kmdm-shell[data-mode="mini"] .kmdm-title,
      .kmdm-shell[data-mode="mini"] .kmdm-drag {
        display: none;
      }

      .kmdm-drag {
        display: flex;
        align-items: center;
        color: var(--kmdm-muted);
        cursor: grab;
        padding: 2px;
      }
      .kmdm-drag:active {
        cursor: grabbing;
      }
      .kmdm-logo {
        width: 18px;
        height: 18px;
        border-radius: 5px;
        overflow: hidden;
        flex-shrink: 0;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .kmdm-title {
        font-weight: 600;
        letter-spacing: 0.01em;
        white-space: nowrap;
      }
      .kmdm-count {
        min-width: 18px;
        height: 18px;
        padding: 0 5px;
        border-radius: 999px;
        background: var(--kmdm-accent-soft);
        color: var(--kmdm-accent);
        font-size: 11px;
        font-weight: 700;
        display: inline-flex;
        align-items: center;
        justify-content: center;
      }
      .kmdm-close {
        width: 18px;
        height: 18px;
        border-radius: 999px;
        border: none;
        background: transparent;
        color: var(--kmdm-muted);
        display: flex;
        align-items: center;
        justify-content: center;
        cursor: pointer;
        padding: 0;
        transition: background-color 0.15s ease, color 0.15s ease;
      }
      .kmdm-close:hover {
        background: var(--kmdm-hover);
        color: var(--kmdm-text);
      }

      .kmdm-panel {
        width: 310px;
        max-width: calc(100vw - 24px);
        background: var(--kmdm-bg-list);
        backdrop-filter: blur(20px) saturate(160%);
        -webkit-backdrop-filter: blur(20px) saturate(160%);
        border: 1px solid var(--kmdm-border);
        border-radius: 14px;
        box-shadow: var(--kmdm-shadow);
        overflow: hidden;
        display: none;
      }
      .kmdm-panel.open {
        display: flex;
        flex-direction: column;
      }
      .kmdm-panel-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 8px 12px;
        border-bottom: 1px solid var(--kmdm-border);
        font-size: 11px;
        color: var(--kmdm-muted);
      }
      .kmdm-download-all-btn {
        border: 1px solid var(--kmdm-accent);
        background: var(--kmdm-accent-soft);
        color: var(--kmdm-accent);
        border-radius: 999px;
        padding: 3px 10px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: opacity 0.15s ease;
      }
      .kmdm-download-all-btn:hover {
        opacity: 0.85;
      }
      .kmdm-list {
        max-height: 280px;
        overflow-y: auto;
      }
      .kmdm-item {
        padding: 9px 12px;
        border-bottom: 1px solid var(--kmdm-border);
        cursor: pointer;
        display: flex;
        align-items: center;
        gap: 10px;
        transition: background-color 0.15s ease;
      }
      .kmdm-item:last-child {
        border-bottom: none;
      }
      .kmdm-item:hover {
        background: var(--kmdm-hover);
      }
      .kmdm-item-main {
        flex: 1;
        min-width: 0;
      }
      .kmdm-item-title {
        font-weight: 500;
        color: var(--kmdm-text);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        margin-bottom: 3px;
      }
      .kmdm-item-meta {
        font-size: 11px;
        color: var(--kmdm-muted);
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 6px;
      }
      .kmdm-badge {
        font-size: 10px;
        font-weight: 700;
        text-transform: uppercase;
        padding: 1px 6px;
        border-radius: 5px;
        background: var(--kmdm-accent-soft);
        color: var(--kmdm-accent);
      }
      .kmdm-dl-icon {
        width: 24px;
        height: 24px;
        border-radius: 8px;
        background: var(--kmdm-accent-soft);
        color: var(--kmdm-accent);
        display: flex;
        align-items: center;
        justify-content: center;
        flex-shrink: 0;
      }
    `;
    root.appendChild(styleEl);

    const shell = document.createElement("div");
    shell.className = "kmdm-shell";
    shell.innerHTML = `
      <div class="kmdm-pill">
        <div class="kmdm-drag" title="Drag">
          <svg width="10" height="14" viewBox="0 0 10 14" fill="currentColor">
            <circle cx="2.5" cy="2.5" r="1.3"/><circle cx="7.5" cy="2.5" r="1.3"/>
            <circle cx="2.5" cy="7" r="1.3"/><circle cx="7.5" cy="7" r="1.3"/>
            <circle cx="2.5" cy="11.5" r="1.3"/><circle cx="7.5" cy="11.5" r="1.3"/>
          </svg>
        </div>
        <div class="kmdm-logo">
          <svg width="18" height="18" viewBox="0 0 32 32" fill="none">
            <rect width="32" height="32" rx="8" fill="#10B981"/>
            <path d="M10 8V24M10 16L21 8M14 16L22 24" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <span class="kmdm-title"></span>
        <span class="kmdm-count">0</span>
        <button type="button" class="kmdm-close" aria-label="Close">
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
            <path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
          </svg>
        </button>
      </div>
      <div class="kmdm-panel">
        <div class="kmdm-panel-bar">
          <span class="kmdm-panel-summary"></span>
          <button type="button" class="kmdm-download-all-btn"></button>
        </div>
        <div class="kmdm-list"></div>
      </div>
    `;

    root.appendChild(shell);

    const pill = shell.querySelector<HTMLDivElement>(".kmdm-pill")!;
    const closeBtn = shell.querySelector<HTMLButtonElement>(".kmdm-close")!;
    const dragHandle = shell.querySelector<HTMLDivElement>(".kmdm-drag")!;
    const panel = shell.querySelector<HTMLDivElement>(".kmdm-panel")!;
    const dlAllBtn = shell.querySelector<HTMLButtonElement>(".kmdm-download-all-btn")!;

    pill.addEventListener("click", (e) => {
        const target = e.target as HTMLElement;
        if (target.closest(".kmdm-close") || target.closest(".kmdm-drag")) return;
        listVisible = !listVisible;
        panel.classList.toggle("open", listVisible);
    });

    closeBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        dismissed = true;
        removePopupDom();
    });

    dlAllBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (lastItems.length > 0) {
            onDownloadAll?.(lastItems);
        }
    });

    // 支持拖拽浮动条到页面任意位置
    dragHandle.addEventListener("mousedown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!hostEl) return;
        isDragging = true;
        const rect = hostEl.getBoundingClientRect();
        const startX = e.clientX;
        const startY = e.clientY;
        const origLeft = rect.left;
        const origTop = rect.top;

        hostEl.style.right = "auto";
        hostEl.style.left = `${origLeft}px`;
        hostEl.style.top = `${origTop}px`;

        const onMove = (moveEvent: MouseEvent) => {
            const nextLeft = Math.min(
                Math.max(4, origLeft + (moveEvent.clientX - startX)),
                Math.max(4, window.innerWidth - (hostEl?.offsetWidth ?? 160) - 4),
            );
            const nextTop = Math.min(
                Math.max(4, origTop + (moveEvent.clientY - startY)),
                Math.max(4, window.innerHeight - 44),
            );
            dragPinnedPos = {left: nextLeft, top: nextTop};
            if (hostEl) {
                hostEl.style.left = `${nextLeft}px`;
                hostEl.style.top = `${nextTop}px`;
            }
        };
        const onUp = () => {
            isDragging = false;
            window.removeEventListener("mousemove", onMove, true);
            window.removeEventListener("mouseup", onUp, true);
        };
        window.addEventListener("mousemove", onMove, true);
        window.addEventListener("mouseup", onUp, true);
    });

    (document.body || document.documentElement).appendChild(host);
    hostEl = host;
    shadowRoot = root;
    applyThemeAndStyleClasses();
    return root;
}

function getBiggestMediaPlayer(): HTMLMediaElement | null {
    return Array.from(document.querySelectorAll<HTMLMediaElement>("video, audio"))
        .filter((el) => {
            const rect = el.getBoundingClientRect();
            return rect.width >= 80 && rect.height >= 40;
        })
        .sort((a, b) => (b.clientWidth * b.clientHeight) - (a.clientWidth * a.clientHeight))[0] ?? null;
}

function repositionNearMediaPlayer() {
    if (!hostEl || dragPinnedPos) return;
    const media = getBiggestMediaPlayer();
    if (media !== trackedPlayer) {
        playerObserver?.disconnect();
        trackedPlayer = media;
        if (media && typeof ResizeObserver !== "undefined") {
            playerObserver = new ResizeObserver(() => schedulePositionUpdate());
            playerObserver.observe(media);
        }
    }
    if (media) {
        const rect = media.getBoundingClientRect();
        // 吸附到播放器右上角内侧（确保在视口范围内）
        hostEl.style.position = "fixed";
        const pillWidth = Math.max(hostEl.offsetWidth, 44);
        const targetLeft = Math.min(
            Math.max(8, rect.right - pillWidth - 10),
            Math.max(8, window.innerWidth - pillWidth - 8),
        );
        const targetTop = Math.min(
            Math.max(8, rect.top + 10),
            Math.max(8, window.innerHeight - 48),
        );
        hostEl.style.right = "auto";
        hostEl.style.left = `${targetLeft}px`;
        hostEl.style.top = `${targetTop}px`;
    } else {
        hostEl.style.position = "fixed";
        hostEl.style.left = "auto";
        hostEl.style.top = "14px";
        hostEl.style.right = "14px";
    }
}

export function setItemClickListener(callback: (item: DownloadableMedia) => void) {
    onItemClick = callback;
}

export function setDownloadAllListener(callback: (items: DownloadableMedia[]) => void) {
    onDownloadAll = callback;
}

export function updatePopup(items: DownloadableMedia[]) {
    lastItems = items ?? [];
    if (dismissed || !isFloatingBarPermittedByConfig()) {
        removePopupDom();
        return;
    }

    if (!items || items.length === 0) {
        removePopupDom();
        return;
    }

    const root = createPopup();
    applyThemeAndStyleClasses();

    const countEl = root.querySelector<HTMLSpanElement>(".kmdm-count")!;
    countEl.textContent = String(items.length);

    const summaryEl = root.querySelector<HTMLSpanElement>(".kmdm-panel-summary")!;
    summaryEl.textContent = `${t("download_media_title")} (${items.length})`;

    const dlAllBtn = root.querySelector<HTMLButtonElement>(".kmdm-download-all-btn")!;
    dlAllBtn.style.display = items.length > 1 ? "inline-flex" : "none";

    const listEl = root.querySelector<HTMLDivElement>(".kmdm-list")!;
    listEl.textContent = "";

    for (const item of items) {
        const row = document.createElement("div");
        row.className = "kmdm-item";

        const main = document.createElement("div");
        main.className = "kmdm-item-main";

        const titleEl = document.createElement("div");
        titleEl.className = "kmdm-item-title";
        titleEl.textContent = item.displayName ?? t("media_popup_unnamed_media");
        titleEl.title = item.suggestedFullName ?? item.uri;

        const metaEl = document.createElement("div");
        metaEl.className = "kmdm-item-meta";

        const tagLabel = item.sourceTag === "hls"
            ? (item.isAes128 ? "HLS·AES" : "HLS")
            : (item.sourceTag === "dash" ? "DASH" : (item.extension?.toUpperCase() || "MEDIA"));
        const badge = document.createElement("span");
        badge.className = "kmdm-badge";
        badge.textContent = tagLabel;
        metaEl.appendChild(badge);

        const detailsText = [
            item.resolution,
            item.size,
            item.duration,
            item.bandwidth,
            item.extension?.toUpperCase(),
        ].filter(Boolean).join(" · ");
        if (detailsText) {
            const detailSpan = document.createElement("span");
            detailSpan.textContent = detailsText;
            metaEl.appendChild(detailSpan);
        }

        main.appendChild(titleEl);
        main.appendChild(metaEl);

        const dlIcon = document.createElement("div");
        dlIcon.className = "kmdm-dl-icon";
        dlIcon.innerHTML = `
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
            <path d="M12 4V15M12 15L7 10M12 15L17 10M5 19H19" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        `;

        row.appendChild(main);
        row.appendChild(dlIcon);
        row.addEventListener("click", () => {
            onItemClick?.(item);
        });
        listEl.appendChild(row);
    }

    const panel = root.querySelector<HTMLDivElement>(".kmdm-panel")!;
    panel.classList.toggle("open", listVisible);
    repositionNearMediaPlayer();
}

export function toggleList(visible?: boolean) {
    if (!shadowRoot) return;
    const panel = shadowRoot.querySelector<HTMLDivElement>(".kmdm-panel");
    if (!panel) return;
    listVisible = visible === undefined ? !listVisible : visible;
    panel.classList.toggle("open", listVisible);
}
