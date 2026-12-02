import {PositionInPage} from "~/utils/MouseUtil";
import {t} from "~/i18n/I18n";
import * as Configs from "~/configs/Config";

const AB_DM_POPUP_CLASSNAME = "ab_dm_popup_class";
let showingPopup = false;

let onClickListener = () => {};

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

export function setOnPopupClicked(listener: () => void) {
    onClickListener = listener;
}

export function showAddDownloadPopupUi(position: PositionInPage) {
    if (showingPopup) {
        closeAddDownloadPopupUi();
    }
    createUi(
        position,
        () => {
            try {
                onClickListener();
            } finally {
                closeAddDownloadPopupUi();
            }
        },
        closeAddDownloadPopupUi
    );
    showingPopup = true;
}

export function closeAddDownloadPopupUi() {
    document.removeEventListener("mousedown", closeAddDownloadPopupUi);
    document.body.querySelectorAll(`.${AB_DM_POPUP_CLASSNAME}`).forEach((el) => {
        el.remove();
    });
    showingPopup = false;
}

function createUi(position: PositionInPage, onAction: () => void, onCancel: () => void) {
    const el = document.createElement("div");
    const shadowRoot = el.attachShadow({mode: "open"});
    const downloadSelectedText = t("selection_popup_download_selected");
    const theme = resolveThemeMode();

    const styleEl = document.createElement("style");
    styleEl.textContent = `
    .abdm {
        --bg: rgba(18, 22, 32, 0.84);
        --border: rgba(255, 255, 255, 0.16);
        --text: #F1F5F9;
        --muted: #94A3B8;
        --hover: rgba(255, 255, 255, 0.1);
        --accent: #10B981;
        font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
        font-size: 12px;
        font-weight: 600;
        color: var(--text);
        background: var(--bg);
        backdrop-filter: blur(16px) saturate(160%);
        -webkit-backdrop-filter: blur(16px) saturate(160%);
        display: flex;
        align-items: stretch;
        flex-direction: row;
        cursor: pointer;
        border-radius: 999px;
        border: 1px solid var(--border);
        overflow: hidden;
        user-select: none;
        box-shadow: 0 10px 26px rgba(0, 0, 0, 0.28), 0 2px 6px rgba(0, 0, 0, 0.16);
    }
    .abdm[data-theme="light"] {
        --bg: rgba(255, 255, 255, 0.88);
        --border: rgba(15, 23, 42, 0.14);
        --text: #0F172A;
        --muted: #64748B;
        --hover: rgba(15, 23, 42, 0.06);
        --accent: #059669;
        box-shadow: 0 8px 22px rgba(15, 23, 42, 0.14), 0 2px 5px rgba(15, 23, 42, 0.08);
    }
    .abdm * {
        transition: background-color ease 180ms;
    }
    .abdm .download-btn {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        gap: 6px;
        padding: 5px 10px 5px 8px;
    }
    .abdm .download-btn:hover {
        background: var(--hover);
    }
    .abdm .close-btn {
        border-left: 1px solid var(--border);
        padding: 5px 8px;
        display: flex;
        align-items: center;
        color: var(--muted);
    }
    .abdm .close-btn:hover {
        background: var(--hover);
        color: var(--text);
    }
    `;
    shadowRoot.appendChild(styleEl);

    const rootBox = document.createElement("div");
    rootBox.setAttribute("dir", "ltr");
    rootBox.className = "abdm";
    rootBox.setAttribute("data-theme", theme);

    const dlBtn = document.createElement("div");
    dlBtn.className = "download-btn";
    dlBtn.innerHTML = `
        <svg width="16" height="16" viewBox="0 0 32 32" fill="none">
            <rect width="32" height="32" rx="8" fill="#10B981"/>
            <path d="M10 8V24M10 16L21 8M14 16L22 24" stroke="#FFFFFF" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>
        </svg>
    `;
    const spanEl = document.createElement("span");
    spanEl.textContent = downloadSelectedText;
    dlBtn.appendChild(spanEl);

    const closeBtn = document.createElement("div");
    closeBtn.className = "close-btn";
    closeBtn.innerHTML = `
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none">
            <path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>
        </svg>
    `;

    rootBox.appendChild(dlBtn);
    rootBox.appendChild(closeBtn);
    shadowRoot.appendChild(rootBox);

    el.classList.add(AB_DM_POPUP_CLASSNAME);
    el.style.position = "absolute";
    document.body.append(el);

    const elWidth = el.getBoundingClientRect().width;
    const offsetX =
        position.x + elWidth >= window.innerWidth ? window.innerWidth - (elWidth + getScrollbarWidth()) : position.x;
    const offsetY = position.y;

    dlBtn.addEventListener("mousedown", (event) => {
        event.stopPropagation();
        onAction();
    });

    closeBtn.addEventListener("mousedown", (event) => {
        event.stopPropagation();
        onCancel();
    });

    el.style.zIndex = "2147483645";
    el.style.top = offsetY + "px";
    el.style.left = offsetX + "px";

    return el;
}

function getScrollbarWidth() {
    return window.innerWidth - document.body.clientWidth;
}
