import React, {useEffect, useMemo, useState} from "react";
import "~/assets/css/styles.css"
import {BaseViewModel, useViewModel} from "~/base/BaseViewModel";
import {action, makeObservable, observable} from "mobx";
import {observer} from "mobx-react-lite"
import {run} from "~/utils/ScopeFunctions";
import * as Configs from "~/configs/Config";
import browser from "webextension-polyfill";
import {AppIcon, SettingsIcon} from "~/components/ReactIcons";
import {sendMessage} from "webext-bridge/popup";
import {DefinedCommands} from "~/message/Commands";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import {createRoot} from "react-dom/client";
import BrowserActionEntryType from "~/utils/EntryPointTypes/BrowserAction/BrowserActionEntryType";
import {getHtmlLang, resolveLocale, t} from "~/i18n/I18n";
import {SyncedSiteRule} from "~/interfaces/SyncConfig";
import {DownloadableMedia} from "~/media/MediaOnTab";
import {extractSiteHost, findSiteRuleForUrl, removeSiteRule, upsertSiteRule} from "~/utils/SiteRuleMatcher";
import classNames from "classnames";

type TriStateBool = boolean | null;

class BrowserActionViewModel extends BaseViewModel {
    constructor(initialStates: Configs.Config) {
        super();
        makeObservable(this);
        this.applyConfig(initialStates);
    }

    @action
    private applyConfig(config: Configs.Config) {
        this.language = config.language;
        this.extensionEnabled = config.extensionEnabled;
        this.syncWithLocalApp = config.syncWithLocalApp;
        this.syncThemeFromApp = config.syncThemeFromApp;
        this.syncedThemeMode = config.syncedThemeMode;
        this.siteRules = config.siteRules;
    }

    protected setUp() {
        Configs.getOnChanged().subscribe((config) => {
            this.applyConfig(config);
        });
        run(async () => {
            const isAppReachable = await sendMessage(
                DefinedCommands.IS_APP_REACHABLE,
                undefined,
                "background",
            );
            this.setCanReachable(isAppReachable);
            if (isAppReachable && this.syncWithLocalApp) {
                void this.syncWithDesktop(false);
            }
        });
        run(async () => {
            const tabs = await browser.tabs.query({active: true, currentWindow: true});
            const activeTab = tabs[0];
            if (activeTab) {
                this.setActiveTab(activeTab.id ?? null, activeTab.url ?? null);
                if (activeTab.id !== undefined) {
                    try {
                        const media = await sendMessage(DefinedCommands.GET_TAB_MEDIA, activeTab.id, "background");
                        this.setTabMedia(media ?? []);
                    } catch {
                        // ignore
                    }
                }
            }
        });
    }

    @observable
    language!: Configs.LanguageOption;
    @observable
    extensionEnabled!: boolean;
    @observable
    syncWithLocalApp!: boolean;
    @observable
    syncThemeFromApp!: boolean;
    @observable
    syncedThemeMode!: "dark" | "light";
    @observable
    siteRules!: SyncedSiteRule[];

    @observable
    canReachable: boolean | null = null;
    @observable
    isSyncing = false;
    @observable
    activeTabId: number | null = null;
    @observable
    activeTabUrl: string | null = null;
    @observable
    tabMedia: DownloadableMedia[] = [];

    @action
    setCanReachable(value: boolean) {
        this.canReachable = value;
    }

    @action
    setIsSyncing(value: boolean) {
        this.isSyncing = value;
    }

    @action
    setActiveTab(tabId: number | null, url: string | null) {
        this.activeTabId = tabId;
        this.activeTabUrl = url;
    }

    @action
    setTabMedia(list: DownloadableMedia[]) {
        this.tabMedia = list;
    }

    async toggleExtensionEnabled(value: boolean) {
        await Configs.setConfigItem("extensionEnabled", value);
        if (this.syncWithLocalApp) {
            setTimeout(() => {
                void this.syncWithDesktop(true);
            }, 60);
        }
    }

    async syncWithDesktop(preferPush: boolean) {
        if (this.isSyncing) return;
        this.setIsSyncing(true);
        try {
            const res = await sendMessage(DefinedCommands.SYNC_WITH_APP, {preferPush}, "background");
            if (res?.success) {
                this.setCanReachable(true);
            }
        } catch {
            // ignore
        } finally {
            this.setIsSyncing(false);
        }
    }

    async saveSiteRule(rule: SyncedSiteRule) {
        const nextRules = upsertSiteRule(this.siteRules, rule);
        await Configs.setConfigItem("siteRules", nextRules);
        if (this.syncWithLocalApp) {
            setTimeout(() => {
                void this.syncWithDesktop(true);
            }, 60);
        }
    }

    async deleteSiteRule(host: string) {
        const nextRules = removeSiteRule(this.siteRules, host);
        await Configs.setConfigItem("siteRules", nextRules);
        if (this.syncWithLocalApp) {
            setTimeout(() => {
                void this.syncWithDesktop(true);
            }, 60);
        }
    }

    async downloadMediaItem(media: DownloadableMedia) {
        await sendMessage(
            DefinedCommands.ADD_DOWNLOAD,
            [
                {
                    link: media.uri,
                    suggestedName: media.suggestedFullName ?? null,
                    type: media.sendType ?? (media.type === "hls" ? "hls" : "http"),
                    downloadPage: this.activeTabUrl,
                    headers: media.requestHeaders ?? null,
                    description: media.displayName ?? null,
                },
            ],
            "background",
        );
    }

    async extractAllPageLinks() {
        if (this.activeTabId === null) return;
        try {
            await sendMessage(
                DefinedCommands.EXTRACT_ALL_PAGE_LINKS,
                null,
                {tabId: this.activeTabId, context: "content-script"},
            );
            window.close();
        } catch {
            // ignore
        }
    }
}

function Header(props: {
    canReachable: boolean | null;
    isSyncing: boolean;
    syncEnabled: boolean;
    language: Configs.LanguageOption;
    onSyncNow: () => void;
    onOpenSettings: () => void;
}) {
    const statusDotClass = props.canReachable === true
        ? "bg-emerald-500"
        : props.canReachable === false
            ? "bg-rose-500"
            : "bg-amber-400 animate-pulse";
    const statusText = props.canReachable === true
        ? t("connection_connected", undefined, props.language)
        : props.canReachable === false
            ? t("connection_not_connected", undefined, props.language)
            : `${t("connection_checking", undefined, props.language)}...`;

    return (
        <div className="px-4 py-3 bg-base-200 border-b border-base-content/10 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
                <AppIcon className="w-8 h-8 shrink-0"/>
                <div className="min-w-0">
                    <div className="font-semibold text-sm truncate">KM Download Manager</div>
                    <div className="flex items-center gap-1.5 text-xs opacity-80">
                        <span className={classNames("inline-block w-2 h-2 rounded-full", statusDotClass)}/>
                        <span className="truncate">{statusText}</span>
                    </div>
                </div>
            </div>
            <div className="flex items-center gap-1 shrink-0">
                {props.syncEnabled && (
                    <button
                        type="button"
                        onClick={props.onSyncNow}
                        disabled={props.isSyncing}
                        title={t("config_app_sync_now", undefined, props.language)}
                        className="btn btn-ghost btn-xs btn-square"
                    >
                        <svg
                            className={classNames("w-4 h-4", props.isSyncing && "animate-spin")}
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                        >
                            <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"/>
                        </svg>
                    </button>
                )}
                <button
                    type="button"
                    onClick={props.onOpenSettings}
                    title={t("popup_connection_settings", undefined, props.language)}
                    className="btn btn-ghost btn-xs btn-square"
                >
                    <SettingsIcon className="w-4 h-4"/>
                </button>
            </div>
        </div>
    );
}

function TriStateSelector(props: {
    label: string;
    value: TriStateBool;
    language: Configs.LanguageOption;
    onChange: (next: TriStateBool) => void;
}) {
    const options: Array<{key: TriStateBool; label: string}> = [
        {key: null, label: t("site_rule_follow_global", undefined, props.language)},
        {key: true, label: t("site_rule_enabled", undefined, props.language)},
        {key: false, label: t("site_rule_disabled", undefined, props.language)},
    ];
    return (
        <div className="flex items-center justify-between gap-2">
            <span className="text-xs opacity-90">{props.label}</span>
            <div className="join">
                {options.map((opt) => {
                    const active = props.value === opt.key;
                    return (
                        <button
                            key={String(opt.key)}
                            type="button"
                            onClick={() => props.onChange(opt.key)}
                            className={classNames(
                                "btn btn-xs join-item px-2 font-normal normal-case",
                                active ? "btn-primary" : "btn-ghost bg-base-100/60"
                            )}
                        >
                            {opt.label}
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

const SiteRuleQuickCard: React.FC<{
    vm: BrowserActionViewModel;
    language: Configs.LanguageOption;
    disabled: boolean;
}> = observer(({vm, language, disabled}) => {
    const currentHost = useMemo(() => extractSiteHost(vm.activeTabUrl), [vm.activeTabUrl]);
    const matchedRule = useMemo(
        () => findSiteRuleForUrl(vm.activeTabUrl, vm.siteRules),
        [vm.activeTabUrl, vm.siteRules],
    );

    const [autoCapture, setAutoCapture] = useState<TriStateBool>(null);
    const [showFloatingBar, setShowFloatingBar] = useState<TriStateBool>(null);
    const [threadCount, setThreadCount] = useState<string>("");
    const [maxConcurrent, setMaxConcurrent] = useState<string>("");
    const [speedLimitKb, setSpeedLimitKb] = useState<string>("");
    const [userAgent, setUserAgent] = useState<string>("");
    const [username, setUsername] = useState<string>("");
    const [password, setPassword] = useState<string>("");
    const [showPassword, setShowPassword] = useState(false);
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [savedToast, setSavedToast] = useState(false);

    useEffect(() => {
        setAutoCapture(matchedRule?.autoCapture ?? null);
        setShowFloatingBar(matchedRule?.showFloatingBar ?? null);
        setThreadCount(matchedRule?.threadCount != null ? String(matchedRule.threadCount) : "");
        setMaxConcurrent(
            matchedRule?.maxConcurrentDownloads != null ? String(matchedRule.maxConcurrentDownloads) : ""
        );
        setSpeedLimitKb(
            matchedRule?.speedLimit != null && matchedRule.speedLimit > 0
                ? String(Math.round(matchedRule.speedLimit / 1024))
                : ""
        );
        setUserAgent(matchedRule?.userAgent ?? "");
        setUsername(matchedRule?.username ?? "");
        setPassword("");
    }, [matchedRule, currentHost]);

    if (!currentHost) {
        return (
            <div className="rounded-xl bg-base-200/80 border border-base-content/10 p-3 text-xs opacity-70">
                {t("popup_site_settings_unsupported", undefined, language)}
            </div>
        );
    }

    const effectiveRuleHost = matchedRule?.host ?? currentHost;

    async function handleSave(overrides?: {autoCapture?: TriStateBool; showFloatingBar?: TriStateBool}) {
        const parsePositiveInt = (raw: string): number | null => {
            const n = Number.parseInt(raw.trim(), 10);
            return Number.isFinite(n) && n > 0 ? n : null;
        };
        const nextAutoCapture = overrides && "autoCapture" in overrides ? overrides.autoCapture! : autoCapture;
        const nextFloating = overrides && "showFloatingBar" in overrides ? overrides.showFloatingBar! : showFloatingBar;
        const speedKb = parsePositiveInt(speedLimitKb);

        await vm.saveSiteRule({
            host: effectiveRuleHost,
            autoCapture: nextAutoCapture,
            showFloatingBar: nextFloating,
            threadCount: parsePositiveInt(threadCount),
            maxConcurrentDownloads: parsePositiveInt(maxConcurrent),
            speedLimit: speedKb != null ? speedKb * 1024 : null,
            userAgent: userAgent.trim() || null,
            username: username.trim() || null,
            password: password.length > 0 ? password : null,
            hasPassword: password.length > 0 || Boolean(matchedRule?.hasPassword),
            hasCustomHeaders: Boolean(matchedRule?.hasCustomHeaders),
        });
        if (password.length > 0) {
            setPassword("");
        }
        setSavedToast(true);
        setTimeout(() => setSavedToast(false), 1800);
    }

    async function handleReset() {
        await vm.deleteSiteRule(effectiveRuleHost);
        setSavedToast(true);
        setTimeout(() => setSavedToast(false), 1800);
    }

    return (
        <div className={classNames(
            "rounded-xl bg-base-200/90 border border-base-content/10 p-3 flex flex-col gap-2.5",
            disabled && "opacity-50 pointer-events-none",
        )}>
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                    <div className="text-xs font-semibold">{t("popup_site_settings_title", undefined, language)}</div>
                    <div className="text-[11px] opacity-70 truncate font-mono" title={effectiveRuleHost}>
                        {effectiveRuleHost}
                    </div>
                </div>
                {savedToast && (
                    <span className="badge badge-success badge-xs">
                        {t("popup_site_saved", undefined, language)}
                    </span>
                )}
            </div>

            <TriStateSelector
                label={t("popup_site_auto_capture", undefined, language)}
                value={autoCapture}
                language={language}
                onChange={(next) => {
                    setAutoCapture(next);
                    void handleSave({autoCapture: next});
                }}
            />

            <TriStateSelector
                label={t("popup_site_floating_bar", undefined, language)}
                value={showFloatingBar}
                language={language}
                onChange={(next) => {
                    setShowFloatingBar(next);
                    void handleSave({showFloatingBar: next});
                }}
            />

            <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                className="flex items-center justify-between text-xs text-primary hover:underline pt-0.5"
            >
                <span>{t("popup_site_advanced_toggle", undefined, language)}</span>
                <span>{showAdvanced ? "▲" : "▼"}</span>
            </button>

            {showAdvanced && (
                <div className="flex flex-col gap-2 pt-1 border-t border-base-content/10">
                    <div className="grid grid-cols-3 gap-1.5">
                        <label className="flex flex-col gap-0.5 text-[11px]">
                            <span className="opacity-75 truncate">{t("popup_site_threads", undefined, language)}</span>
                            <input
                                type="number"
                                min={1}
                                value={threadCount}
                                onChange={(e) => setThreadCount(e.target.value)}
                                placeholder="-"
                                className="input input-xs input-bordered w-full"
                            />
                        </label>
                        <label className="flex flex-col gap-0.5 text-[11px]">
                            <span className="opacity-75 truncate">{t("popup_site_max_concurrent", undefined, language)}</span>
                            <input
                                type="number"
                                min={1}
                                value={maxConcurrent}
                                onChange={(e) => setMaxConcurrent(e.target.value)}
                                placeholder="-"
                                className="input input-xs input-bordered w-full"
                            />
                        </label>
                        <label className="flex flex-col gap-0.5 text-[11px]">
                            <span className="opacity-75 truncate">{t("popup_site_speed_limit_kbps", undefined, language)}</span>
                            <input
                                type="number"
                                min={0}
                                value={speedLimitKb}
                                onChange={(e) => setSpeedLimitKb(e.target.value)}
                                placeholder="KB/s"
                                className="input input-xs input-bordered w-full"
                            />
                        </label>
                    </div>

                    <label className="flex flex-col gap-0.5 text-[11px]">
                        <span className="opacity-75">{t("popup_site_user_agent", undefined, language)}</span>
                        <input
                            type="text"
                            value={userAgent}
                            onChange={(e) => setUserAgent(e.target.value)}
                            placeholder="Custom User-Agent"
                            className="input input-xs input-bordered w-full"
                        />
                    </label>

                    <div className="grid grid-cols-2 gap-1.5">
                        <label className="flex flex-col gap-0.5 text-[11px]">
                            <span className="opacity-75">{t("popup_site_username", undefined, language)}</span>
                            <input
                                type="text"
                                value={username}
                                onChange={(e) => setUsername(e.target.value)}
                                className="input input-xs input-bordered w-full"
                            />
                        </label>
                        <label className="flex flex-col gap-0.5 text-[11px]">
                            <span className="opacity-75">{t("popup_site_password", undefined, language)}</span>
                            <div className="relative flex items-center">
                                <input
                                    type={showPassword ? "text" : "password"}
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder={matchedRule?.hasPassword ? "•••• (已保存，留空不变)" : ""}
                                    className="input input-xs input-bordered w-full pr-7"
                                />
                                <button
                                    type="button"
                                    onClick={() => setShowPassword(!showPassword)}
                                    className="absolute right-1.5 text-[10px] opacity-65 hover:opacity-100"
                                >
                                    {showPassword ? "○" : "●"}
                                </button>
                            </div>
                        </label>
                    </div>

                    {matchedRule?.hasCustomHeaders && (
                        <div className="text-[10px] opacity-70">
                            • 已继承桌面端自定义 HTTP 请求头（仅保留在本地客户端，同步时自动保持）
                        </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-1">
                        {matchedRule && (
                            <button
                                type="button"
                                onClick={() => void handleReset()}
                                className="btn btn-xs btn-ghost normal-case"
                            >
                                {t("popup_site_reset", undefined, language)}
                            </button>
                        )}
                        <button
                            type="button"
                            onClick={() => void handleSave()}
                            className="btn btn-xs btn-primary normal-case"
                        >
                            {t("popup_site_save_sync", undefined, language)}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
});

const BrowserActionUi: React.FC<{
    vm: BrowserActionViewModel;
}> = observer((props) => {
    const vm = useViewModel(() => props.vm);
    const language = vm.language;
    const activeTheme = vm.syncWithLocalApp && vm.syncThemeFromApp ? vm.syncedThemeMode : "dark";
    const [showAllMedia, setShowAllMedia] = useState(false);

    useEffect(() => {
        document.title = t("browser_action_popup_title", undefined, language);
        document.documentElement.lang = getHtmlLang(resolveLocale(language));
        document.documentElement.setAttribute("data-theme", activeTheme);
    }, [language, activeTheme]);

    const visibleMedia = showAllMedia ? vm.tabMedia : vm.tabMedia.slice(0, 4);

    return (
        <div data-theme={activeTheme} className="w-[356px] bg-base-100 text-base-content select-none">
            <Header
                canReachable={vm.canReachable}
                isSyncing={vm.isSyncing}
                syncEnabled={vm.syncWithLocalApp}
                language={language}
                onSyncNow={() => void vm.syncWithDesktop(false)}
                onOpenSettings={() => void browser.runtime.openOptionsPage()}
            />

            <div className="p-3 flex flex-col gap-3">
                {/* 卡片 1：扩展总开关 */}
                <div
                    onClick={() => void vm.toggleExtensionEnabled(!vm.extensionEnabled)}
                    className="rounded-xl bg-base-200/90 border border-base-content/10 px-3 py-2.5 flex items-center justify-between gap-3 cursor-pointer hover:border-primary/40 transition-colors"
                >
                    <div className="min-w-0">
                        <div className="text-sm font-semibold">
                            {t("popup_master_switch_title", undefined, language)}
                        </div>
                        <div className="text-[11px] opacity-70 truncate">
                            {vm.extensionEnabled
                                ? t("popup_master_switch_on_desc", undefined, language)
                                : t("popup_master_switch_off_desc", undefined, language)}
                        </div>
                    </div>
                    <input
                        type="checkbox"
                        checked={vm.extensionEnabled}
                        onChange={() => {}}
                        className="toggle toggle-success toggle-sm shrink-0"
                    />
                </div>

                {/* 卡片 2：当前站点设置 */}
                <SiteRuleQuickCard
                    vm={vm}
                    language={language}
                    disabled={!vm.extensionEnabled}
                />

                {/* 卡片 3：嗅探到的媒体 + 下载本页全部链接 */}
                <div className="rounded-xl bg-base-200/90 border border-base-content/10 p-3 flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold">
                            {t("popup_sniffed_media_title", undefined, language)} ({vm.tabMedia.length})
                        </span>
                        {vm.tabMedia.length > 4 && (
                            <button
                                type="button"
                                onClick={() => setShowAllMedia(!showAllMedia)}
                                className="text-[11px] text-primary hover:underline"
                            >
                                {showAllMedia
                                    ? t("popup_collapse", undefined, language)
                                    : t("popup_show_all", undefined, language)}
                            </button>
                        )}
                    </div>

                    {vm.tabMedia.length === 0 ? (
                        <div className="text-[11px] opacity-60 py-1">
                            {t("popup_sniffed_media_empty", undefined, language)}
                        </div>
                    ) : (
                        <div className="flex flex-col gap-1.5 max-h-40 overflow-y-auto">
                            {visibleMedia.map((media) => {
                                const meta = [
                                    media.sourceTag?.toUpperCase() || media.extension?.toUpperCase(),
                                    media.resolution,
                                    media.size,
                                    media.duration,
                                ].filter(Boolean).join(" · ");
                                return (
                                    <button
                                        key={media.uri}
                                        type="button"
                                        onClick={() => void vm.downloadMediaItem(media)}
                                        className="w-full text-left rounded-lg bg-base-100/70 hover:bg-primary/15 border border-base-content/5 px-2.5 py-1.5 flex items-center justify-between gap-2 transition-colors"
                                    >
                                        <div className="min-w-0">
                                            <div className="text-xs font-medium truncate">
                                                {media.displayName ?? t("media_popup_unnamed_media", undefined, language)}
                                            </div>
                                            {meta && (
                                                <div className="text-[10px] opacity-65 truncate">{meta}</div>
                                            )}
                                        </div>
                                        <span className="text-primary text-xs font-semibold shrink-0">↓</span>
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    <button
                        type="button"
                        disabled={!vm.extensionEnabled || vm.activeTabId === null}
                        onClick={() => void vm.extractAllPageLinks()}
                        className="btn btn-sm btn-outline btn-primary normal-case w-full mt-1"
                    >
                        {t("context_menu_download_all_links_with_abdm", undefined, language)}
                    </button>
                </div>
            </div>
        </div>
    );
});

export default defineExtensionEntry()
    .withType(BrowserActionEntryType)
    .withInit(async (context) => {
        const vm = new BrowserActionViewModel(context.getLatestConfig());
        const container = document.getElementById("app")!;
        createRoot(container).render(
            <BrowserActionUi vm={vm}/>,
        );
    });
