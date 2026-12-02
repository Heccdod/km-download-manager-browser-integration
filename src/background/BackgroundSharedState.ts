import {getLatestConfig} from "~/configs/Config";
import {shortcutMatches} from "~/utils/Shortcut";

interface TabShortcutState {
    shortcut: string;
    updatedAt: number;
}

const SHORTCUT_TTL_MS = 2_500
const tabShortcutMap = new Map<number, TabShortcutState>()
let lastActiveState: TabShortcutState | null = null

export function setHoldingKey(shortcut: string, tabId?: number) {
    const now = Date.now()
    const state: TabShortcutState = {
        shortcut,
        updatedAt: now,
    }
    if (!shortcut) {
        if (tabId !== undefined && tabId >= 0) {
            tabShortcutMap.delete(tabId)
        }
        lastActiveState = null
        return
    }
    if (tabId !== undefined && tabId >= 0) {
        tabShortcutMap.set(tabId, state)
    }
    lastActiveState = state
}

function getEffectiveHoldingShortcut(tabId?: number): string {
    const now = Date.now()
    if (tabId !== undefined && tabId >= 0) {
        const state = tabShortcutMap.get(tabId)
        if (state) {
            if (now - state.updatedAt <= SHORTCUT_TTL_MS) {
                return state.shortcut
            }
            tabShortcutMap.delete(tabId)
        }
    }
    if (lastActiveState && now - lastActiveState.updatedAt <= SHORTCUT_TTL_MS) {
        return lastActiveState.shortcut
    }
    return ""
}

export function isBypassShortcutPressed(tabId?: number): boolean {
    const configured = getLatestConfig().bypassShortcut
    if (!configured) return false
    return shortcutMatches(getEffectiveHoldingShortcut(tabId), configured)
}

export function isForceCaptureShortcutPressed(tabId?: number): boolean {
    const configured = getLatestConfig().forceCaptureShortcut
    if (!configured) return false
    return shortcutMatches(getEffectiveHoldingShortcut(tabId), configured)
}
