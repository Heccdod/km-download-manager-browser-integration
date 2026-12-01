import {DownloadableMedia} from "~/media/MediaOnTab"
import * as Configs from "~/configs/Config"
import {distinctUntilChanged, map} from "rxjs"
import {t} from "~/i18n/I18n"

let popupEl: HTMLDivElement | null = null
let dismissed = false
let listVisible = false // start collapsed
let onItemClick: ((item: DownloadableMedia) => void) | undefined
let languageSubscribed = false

function refreshPopupTitle() {
    if (!popupEl) return
    const titleEl = popupEl.querySelector<HTMLSpanElement>(".abdm-media-title")
    if (titleEl) {
        titleEl.textContent = t("download_media_title")
    }
}

function ensureLanguageSubscription() {
    if (languageSubscribed) return
    languageSubscribed = true
    try {
        Configs.getOnChanged()
            .pipe(map(c => c.language), distinctUntilChanged())
            .subscribe(() => {
                refreshPopupTitle()
            })
    } catch {
        languageSubscribed = false
    }
}

/**
 * Create the main popup element
 */
function createPopup() {
    if (popupEl) return popupEl
    ensureLanguageSubscription()
    const downloadMediaTitle = t("download_media_title")
    const wrapper = document.createElement("div")
    wrapper.className = "abdm-extension"
    wrapper.style.position = "fixed"
    wrapper.style.top = "8px"
    wrapper.style.left = "8px"
    wrapper.style.zIndex = "999999"
    wrapper.style.display = "flex"
    wrapper.style.flexDirection = "column"
    wrapper.style.alignItems = "start"
    wrapper.style.gap = "2px"
    wrapper.style.direction = "ltr"

    // Create style element using textContent to avoid CSP violation
    const styleEl = document.createElement("style")
    styleEl.textContent = `
      .abdm-extension * {
        font-family: "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
        box-sizing: border-box;
      }
      .abdm-media-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        border-radius: 16px;
        padding: 6px 12px;
        background: linear-gradient(to bottom right, #2E3038, #171820);
        border: rgba(255,255,255,0.25) solid 1px;
        box-shadow: rgba(0,0,0,0.07) 0px 1px 2px, rgba(0,0,0,0.07) 0px 2px 4px, rgba(0,0,0,0.07) 0px 4px 8px;
        cursor: pointer;
        color: #aaaaaa;
        font-size: 12px;
      }
      .abdm-media-header .appIcon,
      .abdm-media-header .title-wrapper,
      .abdm-media-header .abdm-media-close-btn {
        display: flex;
        align-items: center;
      }
      .abdm-media-header .appIcon {
        width: 12px;
        height: 12px;
        flex-shrink: 0;
      }
      .abdm-media-header .title-wrapper {
        gap: 4px;
        user-select: none; /* header text not selectable */
      }
      .abdm-media-header .abdm-media-close-btn {
        cursor: pointer;
        width: 12px;
        height: 12px;
        flex-shrink: 0;
        color: #aaa;
      }
      .abdm-media-header .abdm-media-close-btn:hover {
        color: #fff;
      }
      .abdm-media-list {
        background: linear-gradient(to bottom right, #2E3038, #171820);
        border: rgba(255,255,255,0.25) solid 1px;
        border-radius: 16px;
        overflow: auto;
        color: #ccc;
        font-size: 12px;
        box-shadow: rgba(0,0,0,0.15) 0px 4px 10px;
        margin-top: 4px;
        display: none; /* start hidden */
        max-height: 50vh; /* scroll if too long */
      }
      .abdm-media-item {
        padding: 8px 12px;
        border-bottom: rgba(255,255,255,0.1) solid 1px;
        cursor: pointer;
        display: flex;
        flex-direction: column;
        align-items: start;
        min-width: 160px;
      }
      .abdm-media-item:last-child {
        border-bottom: none;
      }
      .abdm-media-item:hover {
        background: rgba(255,255,255,0.08);
      }
      .abdm-item-title {
        font-weight: 500;
        color: #fff;
      }
      .abdm-item-details {
        font-size: 10px;
        opacity: 0.7;
      }
    `
    wrapper.appendChild(styleEl)

    // Create HTML content without inline style
    const contentHTML = `
    <div class="abdm-media-header">
      <div class="appIcon">
        <svg width="100%" height="100%" viewBox="0 0 512 512" fill="none" xmlns="http://www.w3.org/2000/svg">
          <defs>
            <clipPath id="kmdm_med_clip"><rect x="16" y="16" width="480" height="480" rx="112" ry="112"/></clipPath>
            <linearGradient id="kmdm_med_bg" x1="12%" y1="8%" x2="88%" y2="94%">
              <stop offset="0%" stop-color="#141C32"/><stop offset="48%" stop-color="#0A0F1E"/><stop offset="100%" stop-color="#050710"/>
            </linearGradient>
            <linearGradient id="kmdm_med_rim" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stop-color="#5CFCE5" stop-opacity="0.42"/><stop offset="35%" stop-color="#3B82F6" stop-opacity="0.18"/><stop offset="75%" stop-color="#8B5CF6" stop-opacity="0.22"/><stop offset="100%" stop-color="#E879F9" stop-opacity="0.34"/>
            </linearGradient>
            <linearGradient id="kmdm_med_stem" x1="158" y1="100" x2="158" y2="390" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#64FFDA"/><stop offset="46%" stop-color="#00C8FF"/><stop offset="100%" stop-color="#2557FF"/>
            </linearGradient>
            <linearGradient id="kmdm_med_top" x1="376" y1="104" x2="196" y2="266" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#72FFE3"/><stop offset="48%" stop-color="#00D2FF"/><stop offset="100%" stop-color="#1E6BFF"/>
            </linearGradient>
            <linearGradient id="kmdm_med_bot" x1="214" y1="234" x2="380" y2="388" gradientUnits="userSpaceOnUse">
              <stop offset="0%" stop-color="#3B82F6"/><stop offset="52%" stop-color="#7C3AED"/><stop offset="100%" stop-color="#E040FB"/>
            </linearGradient>
          </defs>
          <rect x="16" y="16" width="480" height="480" rx="112" ry="112" fill="url(#kmdm_med_bg)"/>
          <g clip-path="url(#kmdm_med_clip)">
            <path d="M 128 128 C 128 119, 132 112, 139 107 L 154 98 C 160 94, 168 94, 174 96 L 182 99 C 186 101, 188 106, 188 112 L 188 376 C 188 384, 182 390, 174 390 L 142 390 C 134 390, 128 384, 128 376 Z" fill="url(#kmdm_med_stem)"/>
            <path d="M 158 144 L 158 332" stroke="#A5FFF0" stroke-width="8" stroke-linecap="round" opacity="0.88"/>
            <path d="M 145 318 L 158 336 L 171 318" fill="none" stroke="#FFFFFF" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>
            <path d="M 228 242 L 268 214 L 380 368 C 386 376, 381 390, 370 390 L 316 390 C 309 390, 303 386, 299 380 L 218 266 C 213 259, 219 248, 228 242 Z" fill="url(#kmdm_med_bot)"/>
            <path d="M 314 98 L 368 98 C 379 98, 384 111, 376 119 L 238 262 C 228 272, 210 272, 202 260 C 197 253, 198 242, 205 234 L 301 106 C 304 101, 309 98, 314 98 Z" fill="url(#kmdm_med_top)"/>
            <path d="M 212 234 L 222 248 L 212 262 L 202 248 Z" fill="#FFFFFF" opacity="0.92"/>
            <rect x="128" y="418" width="256" height="10" rx="5" fill="url(#kmdm_med_top)"/>
          </g>
          <rect x="17.25" y="17.25" width="477.5" height="477.5" rx="110.75" ry="110.75" fill="none" stroke="url(#kmdm_med_rim)" stroke-width="3"/>
        </svg>
      </div>
      <div class="title-wrapper">
        <span class="abdm-media-title">${downloadMediaTitle}</span>
        (<span class="count-text">0</span>)
      </div>
      <div class="abdm-media-close-btn">
        <svg width="100%" height="100%" viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path fill-rule="evenodd" clip-rule="evenodd" d="M5.29289 5.29289C5.68342 4.90237 6.31658 4.90237 6.70711 5.29289L12 10.5858L17.2929 5.29289C17.6834 4.90237 18.3166 4.90237 18.7071 5.29289C19.0976 5.68342 19.0976 6.31658 18.7071 6.70711L13.4142 12L18.7071 17.2929C19.0976 17.6834 19.0976 18.3166 18.7071 18.7071C18.3166 19.0976 17.6834 19.0976 17.2929 18.7071L12 13.4142L6.70711 18.7071C6.31658 19.0976 5.68342 19.0976 5.29289 18.7071C4.90237 18.3166 4.90237 17.6834 5.29289 17.2929L10.5858 12L5.29289 6.70711C4.90237 6.31658 4.90237 5.68342 5.29289 5.29289Z" fill="currentColor"/>
        </svg>
      </div>
    </div>
    <div class="abdm-media-list"></div>
    `
    
    const contentContainer = document.createElement("div")
    contentContainer.innerHTML = contentHTML
    while (contentContainer.firstChild) {
        wrapper.appendChild(contentContainer.firstChild)
    }

    const header = wrapper.querySelector<HTMLDivElement>(".abdm-media-header")!
    const listContainer = wrapper.querySelector<HTMLDivElement>(".abdm-media-list")!

    header.addEventListener("click", (e) => {
        if ((e.target as HTMLElement).classList.contains("abdm-media-close-btn")) return
        listVisible = !listVisible
        listContainer.style.display = listVisible ? "block" : "none"
    })

    wrapper.querySelector<HTMLSpanElement>(".abdm-media-close-btn")!.onclick = () => {
        dismissed = true
        wrapper.remove()
        popupEl = null
    }

    document.body.appendChild(wrapper)
    popupEl = wrapper
    return wrapper
}

function getBiggestMediaPlayer() {
    return Array.from(document.querySelectorAll<HTMLMediaElement>("video, audio"))
        .filter(el => el instanceof HTMLVideoElement || el instanceof HTMLAudioElement)
        .sort((a, b) => {
            const areaA = a.clientWidth * a.clientHeight
            const areaB = b.clientWidth * b.clientHeight
            return areaB - areaA
        })[0] || null
}

/**
 * Set the click listener for media items
 */
export function setItemClickListener(callback: (item: DownloadableMedia) => void) {
    onItemClick = callback
}

/**
 * Update the popup with a list of media items
 */
export function updatePopup(items: DownloadableMedia[]) {
    if (dismissed) return

    if (!items || items.length === 0) {
        popupEl?.remove()
        popupEl = null
        return
    }

    const popup = createPopup()
    refreshPopupTitle()

    const countEl = popup.querySelector<HTMLSpanElement>(".count-text")!
    countEl.textContent = String(items.length)

    const listContainer = popup.querySelector<HTMLDivElement>(".abdm-media-list")!
    listContainer.innerHTML = ""

    for (const item of items) {
        const el = document.createElement("div")
        el.className = "abdm-media-item"

        const title = item.displayName ?? t("media_popup_unnamed_media")
        const details = [
            item.duration,
            item.size,
            item.resolution,
            item.bandwidth,
            item.extension,
        ].filter(Boolean).join(" · ")

        el.innerHTML = `
          <div class="abdm-item-title">${title}</div>
          <div class="abdm-item-details">${details}</div>
        `

        el.onclick = () => {
            onItemClick?.(item)
        }

        listContainer.appendChild(el)
    }

    // Position near video/audio or fallback top-left
    const media = getBiggestMediaPlayer()
    if (media) {
        const rect = media.getBoundingClientRect()
        popup.style.position = "absolute" // near media
        popup.style.top = `${Math.max(rect.top - popup.offsetHeight - 2 + window.scrollY, 2)}px`
        popup.style.left = `${rect.left + window.scrollX}px`
    } else {
        popup.style.position = "fixed"
        popup.style.top = "8px"
        popup.style.left = "8px"
    }
}

/**
 * Toggle the visibility of the list manually
 */
export function toggleList(
    visible?: boolean,
) {
    if (!popupEl) return
    const listContainer = popupEl.querySelector<HTMLDivElement>(".abdm-media-list");
    if (!listContainer) return
    switch (visible) {
        case undefined:
            listVisible = !listVisible
            break
        default:
            listVisible = visible
    }
    listContainer.style.display = listVisible ? "block" : "none"
}
