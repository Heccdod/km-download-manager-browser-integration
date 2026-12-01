import { PositionInPage } from "~/utils/MouseUtil";
import { t } from "~/i18n/I18n";

const AB_DM_POPUP_CLASSNAME = "ab_dm_popup_class";
let showingPopup = false;

let onClickListener = () => {};

export function setOnPopupClicked(listener: () => void) {
    onClickListener = listener;
}
export function showAddDownloadPopupUi(position: PositionInPage) {
    if (showingPopup) {
        closeAddDownloadPopupUi();
    }
    const el = createUi(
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

    // Create shadow root
    const shadowRoot = el.attachShadow({ mode: "open" });
    const downloadSelectedText = t("selection_popup_download_selected");
    
    // Create style element using textContent to avoid CSP violation
    const styleEl = document.createElement("style");
    styleEl.textContent = `
    .abdm {
        font-size: 12px;
        color: #aaaaaa;
        background: linear-gradient(to bottom right, #2E3038, #171820);
        display: flex;
        align-items: stretch;
        flex-direction: row;
        cursor: pointer;
        border-radius: 999px;
        border: rgba(255,255,255,25%) solid 1px;
        overflow: hidden;
        user-select: none;
        box-shadow: rgba(0, 0, 0, 0.07) 0px 1px 2px, rgba(0, 0, 0, 0.07) 0px 2px 4px, rgba(0, 0, 0, 0.07) 0px 4px 8px, rgba(0, 0, 0, 0.07) 0px 8px 16px, rgba(0, 0, 0, 0.07) 0px 16px 32px, rgba(0, 0, 0, 0.07) 0px 32px 64px;
    }
    .abdm * {
        transition: background-color ease 300ms;
    }
    .abdm .download-btn .appIcon {
        width: 12px;
        height: 12px;
    }
    .abdm .download-btn > * {
        padding-left: 4px;
        padding-right: 4px;
    }
    .abdm .download-btn {
        display: flex;
        flex-shrink: 0;
        align-items: center;
        padding-left: 4px;
        padding-right: 8px;
        padding-top: 4px;
        padding-bottom: 4px;
    }
    .abdm .download-btn:hover {
        background: rgba(255, 255, 255, 25%);
    }
    .abdm .close-btn {
        background: rgba(255, 255, 255, 5%);
        padding-top: 4px;
        padding-bottom: 4px;
        padding-left: 4px;
        padding-right: 8px;
        display: flex;
        align-items: center;
        height: auto;
    }
    .abdm .close-btn:hover {
        background: rgba(255, 255, 255, 25%);
    }
    `;
    shadowRoot.appendChild(styleEl);

    // Create HTML content without inline style
    const popupString = `
<div dir="ltr" class="abdm">
    <div class="download-btn">
        <div class="appIcon">
            <svg width="100%" height="100%" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg">
                <defs>
                    <clipPath id="kmdm_sel_clip"><rect x="16" y="16" width="480" height="480" rx="112" ry="112"/></clipPath>
                    <linearGradient id="kmdm_sel_bg" x1="12%" y1="8%" x2="88%" y2="94%">
                        <stop offset="0%" stop-color="#141C32"/><stop offset="48%" stop-color="#0A0F1E"/><stop offset="100%" stop-color="#050710"/>
                    </linearGradient>
                    <linearGradient id="kmdm_sel_rim" x1="0%" y1="0%" x2="100%" y2="100%">
                        <stop offset="0%" stop-color="#5CFCE5" stop-opacity="0.42"/><stop offset="35%" stop-color="#3B82F6" stop-opacity="0.18"/><stop offset="75%" stop-color="#8B5CF6" stop-opacity="0.22"/><stop offset="100%" stop-color="#E879F9" stop-opacity="0.34"/>
                    </linearGradient>
                    <linearGradient id="kmdm_sel_stem" x1="158" y1="100" x2="158" y2="390" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="#64FFDA"/><stop offset="46%" stop-color="#00C8FF"/><stop offset="100%" stop-color="#2557FF"/>
                    </linearGradient>
                    <linearGradient id="kmdm_sel_top" x1="376" y1="104" x2="196" y2="266" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="#72FFE3"/><stop offset="48%" stop-color="#00D2FF"/><stop offset="100%" stop-color="#1E6BFF"/>
                    </linearGradient>
                    <linearGradient id="kmdm_sel_bot" x1="214" y1="234" x2="380" y2="388" gradientUnits="userSpaceOnUse">
                        <stop offset="0%" stop-color="#3B82F6"/><stop offset="52%" stop-color="#7C3AED"/><stop offset="100%" stop-color="#E040FB"/>
                    </linearGradient>
                </defs>
                <rect x="16" y="16" width="480" height="480" rx="112" ry="112" fill="url(#kmdm_sel_bg)"/>
                <g clip-path="url(#kmdm_sel_clip)">
                    <path d="M 128 128 C 128 119, 132 112, 139 107 L 154 98 C 160 94, 168 94, 174 96 L 182 99 C 186 101, 188 106, 188 112 L 188 376 C 188 384, 182 390, 174 390 L 142 390 C 134 390, 128 384, 128 376 Z" fill="url(#kmdm_sel_stem)"/>
                    <path d="M 158 144 L 158 332" stroke="#A5FFF0" stroke-width="8" stroke-linecap="round" opacity="0.88"/>
                    <path d="M 145 318 L 158 336 L 171 318" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
                    <path d="M 228 242 L 268 214 L 380 368 C 386 376, 381 390, 370 390 L 316 390 C 309 390, 303 386, 299 380 L 218 266 C 213 259, 219 248, 228 242 Z" fill="url(#kmdm_sel_bot)"/>
                    <path d="M 314 98 L 368 98 C 379 98, 384 111, 376 119 L 238 262 C 228 272, 210 272, 202 260 C 197 253, 198 242, 205 234 L 301 106 C 304 101, 309 98, 314 98 Z" fill="url(#kmdm_sel_top)"/>
                    <path d="M 212 234 L 222 248 L 212 262 L 202 248 Z" fill="#FFFFFF" opacity="0.92"/>
                    <rect x="128" y="418" width="256" height="10" rx="5" fill="url(#kmdm_sel_top)"/>
                </g>
                <rect x="17.25" y="17.25" width="477.5" height="477.5" rx="110.75" ry="110.75" fill="none" stroke="url(#kmdm_sel_rim)" stroke-width="3"/>
            </svg>
        </div>
        <span>${downloadSelectedText}</span>
    </div>
    <div class="close-btn">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path fill-rule="evenodd" clip-rule="evenodd" d="M5.29289 5.29289C5.68342 4.90237 6.31658 4.90237 6.70711 5.29289L12 10.5858L17.2929 5.29289C17.6834 4.90237 18.3166 4.90237 18.7071 5.29289C19.0976 5.68342 19.0976 6.31658 18.7071 6.70711L13.4142 12L18.7071 17.2929C19.0976 17.6834 19.0976 18.3166 18.7071 18.7071C18.3166 19.0976 17.6834 19.0976 17.2929 18.7071L12 13.4142L6.70711 18.7071C6.31658 19.0976 5.68342 19.0976 5.29289 18.7071C4.90237 18.3166 4.90237 17.6834 5.29289 17.2929L10.5858 12L5.29289 6.70711C4.90237 6.31658 4.90237 5.68342 5.29289 5.29289Z" fill="currentColor"/>
        </svg>
    </div>
</div>
    `;

    // Append the popup content to the shadow root
    const container = document.createElement("div");
    container.innerHTML = popupString;
    shadowRoot.appendChild(container.firstElementChild!);

    el.classList.add(AB_DM_POPUP_CLASSNAME);

    el.style.position = "absolute";
    document.body.append(el);

    const elWidth = el.getBoundingClientRect().width;
    const offsetX =
        position.x + elWidth >= window.innerWidth ? window.innerWidth - (elWidth + getScrollbarWidth()) : position.x;
    const offsetY = position.y;

    shadowRoot.querySelector(".download-btn")?.addEventListener("mousedown", (event) => {
        event.stopPropagation();
        onAction();
    });

    shadowRoot.querySelector(".close-btn")?.addEventListener("mousedown", (event) => {
        event.stopPropagation();
        onCancel();
    });

    el.style.zIndex = "9999";
    el.style.top = offsetY + "px";
    el.style.left = offsetX + "px";

    return el;
}

function getScrollbarWidth() {
    return window.innerWidth - document.body.clientWidth;
}
