import React, {ReactNode, useEffect, useState} from "react";
import "~/assets/css/styles.css"
import {EventAwareViewModel, useViewModel} from "~/base/BaseViewModel";
import {makeObservable, observable} from "mobx";
import {observer} from "mobx-react-lite"
import {run} from "~/utils/ScopeFunctions";
import * as Configs from "~/configs/Config";
import {Config} from "~/configs/Config";
import {constraintIn} from "~/utils/NumberUtils";
import {AppIcon, SettingsIcon} from "~/components/ReactIcons";
import {sendMessage} from "webext-bridge/options"
import classNames from "classnames";
import {DefinedCommands} from "~/message/Commands";
import {Nullable} from "~/utils/Types";
import {defineExtensionEntry} from "~/utils/DefineExtensionEntry";
import {createRoot} from "react-dom/client";
import OptionUiEntryType from "~/utils/EntryPointTypes/OptionUi/OptionUiEntryType";
import {getHtmlLang, getLanguageOptionLabel, LANGUAGE_OPTIONS, resolveLocale, t} from "~/i18n/I18n";
import {SyncActionResult} from "~/interfaces/SyncConfig";

class ToolsViewModelEvent {
}

class PortTestResult extends ToolsViewModelEvent {
    constructor(
        public port: number,
        public isSuccess: boolean,
        public message: Nullable<string> = null
    ) {
        super();
    }
}

class ToolsViewModel extends EventAwareViewModel<ToolsViewModelEvent> {
    constructor(initialStates: Configs.Config) {
        super();
        makeObservable(this);
        this.applyConfig(initialStates);
    }

    private applyConfig(config: Config) {
        this.language = config.language;
        this.syncWithLocalApp = config.syncWithLocalApp;
        this.syncLanguageFromApp = config.syncLanguageFromApp;
        this.syncThemeFromApp = config.syncThemeFromApp;
        this.syncedThemeMode = config.syncedThemeMode;
        this.syncRevision = config.syncRevision;
        this.lastSyncedAt = config.lastSyncedAt;
        this.port = config.port;
        this.apiKey = config.apiKey;
        this.allowPassDownloadIfAppNotRespond = config.allowPassDownloadIfAppNotRespond;
    }

    protected setUp() {
        Configs.getOnChanged().subscribe((config) => {
            this.applyConfig(config);
        });
        this.testNativeMessaging();
        if (this.syncWithLocalApp) {
            void this.syncWithAppNow(true);
        }
    }

    @observable
    language!: Configs.LanguageOption;
    @observable
    syncWithLocalApp!: boolean;
    @observable
    syncLanguageFromApp!: boolean;
    @observable
    syncThemeFromApp!: boolean;
    @observable
    syncedThemeMode!: "dark" | "light";
    @observable
    syncRevision!: number;
    @observable
    lastSyncedAt!: number;
    @observable
    port!: number;
    @observable
    apiKey!: string;
    @observable
    allowPassDownloadIfAppNotRespond!: boolean;

    @observable
    isSyncing: boolean = false;
    @observable
    syncErrorMessage: string | null = null;
    @observable
    desktopAppVersion: string | null = null;
    @observable
    nativeMessagingAvailable: boolean | null = null;

    setLanguage(value: Configs.LanguageOption) {
        void Configs.setConfigItem("language", value);
    }

    setSyncWithLocalApp(value: boolean) {
        void Configs.setConfigItem("syncWithLocalApp", value);
    }

    setSyncLanguageFromApp(value: boolean) {
        void Configs.setConfigItem("syncLanguageFromApp", value);
    }

    setSyncThemeFromApp(value: boolean) {
        void Configs.setConfigItem("syncThemeFromApp", value);
    }

    setPort(value: number) {
        void Configs.setConfigItem("port", value);
    }

    setApiKey(value: string) {
        void Configs.setConfigItem("apiKey", value);
    }

    setAllowPassDownloadIfAppNotRespond(value: boolean) {
        void Configs.setConfigItem("allowPassDownloadIfAppNotRespond", value);
    }

    async syncWithAppNow(silent: boolean = false) {
        if (this.isSyncing) return;
        this.isSyncing = true;
        if (!silent) {
            this.syncErrorMessage = null;
        }
        try {
            const result = await sendMessage(
                DefinedCommands.SYNC_WITH_APP,
                null,
                "background"
            ) as unknown as SyncActionResult;
            if (result && result.success) {
                this.syncErrorMessage = null;
                if (result.desktopAppVersion) {
                    this.desktopAppVersion = result.desktopAppVersion;
                }
            } else if (!silent) {
                this.syncErrorMessage = t("config_app_sync_error", undefined, this.language);
            }
        } catch {
            if (!silent) {
                this.syncErrorMessage = t("config_app_sync_error", undefined, this.language);
            }
        } finally {
            this.isSyncing = false;
        }
    }

    testNativeMessaging() {
        run(async () => {
            const result = await sendMessage(DefinedCommands.TEST_NATIVE_MESSAGING, undefined, "background");
            if (typeof result === "boolean") {
                this.nativeMessagingAvailable = result;
            }
        });
    }

    testHttpPort() {
        run(async () => {
            const port = this.port;
            const result = await sendMessage(DefinedCommands.TEST_HTTP_PORT, port, "background");
            if (typeof result === "boolean") {
                this.onEvent(new PortTestResult(port, result));
            }
        });
    }
}

const App: React.FC<{vm: ToolsViewModel}> = observer((props) => {
    const vm = useViewModel(() => props.vm);
    const language = vm.language;
    const activeTheme = vm.syncWithLocalApp && vm.syncThemeFromApp ? vm.syncedThemeMode : "dark";

    useEffect(() => {
        document.title = t("option_ui_title", undefined, language);
        document.documentElement.lang = getHtmlLang(resolveLocale(language));
        document.documentElement.setAttribute("data-theme", activeTheme);
    }, [language, activeTheme]);

    useEffect(() => {
        const listener = (event: ToolsViewModelEvent) => {
            if (event instanceof PortTestResult) {
                const msg = event.isSuccess
                    ? t("config_port_connection_success", [`${event.port}`], vm.language)
                    : t("config_port_connection_fail", [`${event.port}`], vm.language)
                        + (event.message ? `\n${event.message}` : "");
                alert(msg);
            }
        };
        vm.addEventListener(listener);
        return () => vm.removeEventListener(listener);
    }, [vm]);

    return (
        <div data-theme={activeTheme} className="w-[460px] max-w-full m-auto pb-8 px-3">
            <Header language={language}/>
            <SettingsSection vm={vm}/>
        </div>
    );
});

function Header(props: {language: Configs.LanguageOption}) {
    return (
        <div className="p-5 flex flex-col justify-center items-center space-y-3">
            <AppIcon className="w-16 h-16"/>
            <span className="text-base font-semibold">{t("option_ui_title", undefined, props.language)}</span>
        </div>
    );
}

const SettingsSection: React.FC<{vm: ToolsViewModel}> = observer(({vm}) => {
    const language = vm.language;
    return (
        <div className="bg-base-200 rounded-2xl shadow border border-base-content/10 overflow-hidden">
            <div className="px-5 py-4 border-b border-base-content/10 flex items-center space-x-3">
                <SettingsIcon className="w-6 h-6 text-primary"/>
                <span className="font-semibold">{t("options_connection_title", undefined, language)}</span>
            </div>

            <div className="p-5 space-y-4">
                <div className="alert bg-primary/10 border border-primary/25 text-xs leading-relaxed">
                    <span>{t("options_moved_to_desktop_notice", undefined, language)}</span>
                </div>

                <LanguageSection
                    language={language}
                    setLanguage={(v) => vm.setLanguage(v)}
                />
                <Divider/>
                <AppSyncSection
                    language={language}
                    syncWithLocalApp={vm.syncWithLocalApp}
                    setSyncWithLocalApp={(v) => vm.setSyncWithLocalApp(v)}
                    syncLanguageFromApp={vm.syncLanguageFromApp}
                    setSyncLanguageFromApp={(v) => vm.setSyncLanguageFromApp(v)}
                    syncThemeFromApp={vm.syncThemeFromApp}
                    setSyncThemeFromApp={(v) => vm.setSyncThemeFromApp(v)}
                    lastSyncedAt={vm.lastSyncedAt}
                    desktopAppVersion={vm.desktopAppVersion}
                    isSyncing={vm.isSyncing}
                    syncErrorMessage={vm.syncErrorMessage}
                    onSyncNow={() => void vm.syncWithAppNow(false)}
                />
                <Divider/>
                <HttpApiSection
                    port={vm.port}
                    setPort={(p) => vm.setPort(p)}
                    apiKey={vm.apiKey}
                    setApiKey={(k) => vm.setApiKey(k)}
                    onRequestTestPort={() => vm.testHttpPort()}
                />
                <Divider/>
                <NativeMessagingSection isNativeMessagingAvailable={vm.nativeMessagingAvailable}/>
                <Divider/>
                <OptionItem
                    title={<div>{t("config_allow_pass_if_not_respond", undefined, language)}</div>}
                    toggle={
                        <input
                            type="checkbox"
                            checked={vm.allowPassDownloadIfAppNotRespond}
                            onChange={(e) => vm.setAllowPassDownloadIfAppNotRespond(e.target.checked)}
                            className="checkbox"
                        />
                    }
                    description={<div>{t("config_allow_pass_if_not_respond_description", undefined, language)}</div>}
                />
            </div>
        </div>
    );
});

function Divider() {
    return <div className="w-full bg-base-content/15 h-px"/>;
}

function OptionItem(props: {
    title: ReactNode;
    toggle: ReactNode;
    description: ReactNode;
    className?: string;
}) {
    return (
        <div className={props.className ?? ""}>
            <div className="flex flex-col space-y-2">
                <div className="flex flex-row items-center justify-between gap-3">
                    <div className="font-medium text-sm">{props.title}</div>
                    <div className="flex items-center gap-2">{props.toggle}</div>
                </div>
                <div className="text-xs opacity-75 leading-relaxed">{props.description}</div>
            </div>
        </div>
    );
}

function LanguageSection(props: {
    language: Configs.LanguageOption;
    setLanguage: (v: Configs.LanguageOption) => void;
}) {
    return (
        <OptionItem
            title={<div>{t("config_language", undefined, props.language)}</div>}
            toggle={
                <select
                    value={props.language}
                    onChange={(event) => props.setLanguage(event.target.value as Configs.LanguageOption)}
                    className="select select-sm select-bordered"
                >
                    {LANGUAGE_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                            {getLanguageOptionLabel(option, props.language)}
                        </option>
                    ))}
                </select>
            }
            description={<div>{t("config_language_description", undefined, props.language)}</div>}
        />
    );
}

function AppSyncSection(props: {
    language: Configs.LanguageOption;
    syncWithLocalApp: boolean;
    setSyncWithLocalApp: (v: boolean) => void;
    syncLanguageFromApp: boolean;
    setSyncLanguageFromApp: (v: boolean) => void;
    syncThemeFromApp: boolean;
    setSyncThemeFromApp: (v: boolean) => void;
    lastSyncedAt: number;
    desktopAppVersion: string | null;
    isSyncing: boolean;
    syncErrorMessage: string | null;
    onSyncNow: () => void;
}) {
    const formattedTime = props.lastSyncedAt > 0
        ? new Date(props.lastSyncedAt).toLocaleTimeString()
        : null;
    const statusText = props.syncErrorMessage
        ? props.syncErrorMessage
        : formattedTime
            ? t(
                "config_app_sync_last_synced",
                [formattedTime, props.desktopAppVersion || "1.x"],
                props.language,
            )
            : t("config_app_sync_never", undefined, props.language);

    return (
        <div className="flex flex-col space-y-3">
            <OptionItem
                title={<div>{t("config_app_sync", undefined, props.language)}</div>}
                toggle={
                    <input
                        checked={props.syncWithLocalApp}
                        onChange={(event) => props.setSyncWithLocalApp(event.target.checked)}
                        type="checkbox"
                        className="checkbox"
                    />
                }
                description={<div>{t("config_app_sync_description", undefined, props.language)}</div>}
            />
            {props.syncWithLocalApp && (
                <div className="flex flex-col space-y-2.5 pl-3 border-l-2 border-base-content/20">
                    <div className="flex flex-row items-center justify-between">
                        <span className="text-sm">{t("config_app_sync_language", undefined, props.language)}</span>
                        <input
                            checked={props.syncLanguageFromApp}
                            onChange={(event) => props.setSyncLanguageFromApp(event.target.checked)}
                            type="checkbox"
                            className="checkbox checkbox-sm"
                        />
                    </div>
                    <div className="flex flex-row items-center justify-between">
                        <span className="text-sm">{t("config_app_sync_theme", undefined, props.language)}</span>
                        <input
                            checked={props.syncThemeFromApp}
                            onChange={(event) => props.setSyncThemeFromApp(event.target.checked)}
                            type="checkbox"
                            className="checkbox checkbox-sm"
                        />
                    </div>
                    <div className="flex flex-row items-center justify-between gap-2 pt-1">
                        <span className={classNames(
                            "text-xs",
                            props.syncErrorMessage ? "text-error" : "opacity-75"
                        )}>
                            {statusText}
                        </span>
                        <button
                            type="button"
                            onClick={props.onSyncNow}
                            disabled={props.isSyncing}
                            className="btn btn-xs btn-primary normal-case shrink-0"
                        >
                            {props.isSyncing
                                ? t("config_app_sync_syncing", undefined, props.language)
                                : t("config_app_sync_now", undefined, props.language)}
                        </button>
                    </div>
                </div>
            )}
        </div>
    );
}

function HttpApiSection(props: {
    port: number;
    setPort: (number: number) => void;
    apiKey: string;
    setApiKey: (key: string) => void;
    onRequestTestPort: () => void;
}) {
    const [value, setValue] = useState(props.port);
    useEffect(() => {
        setValue(props.port);
    }, [props.port]);

    function emitData() {
        const newPort = constraintIn(value, Configs.MIN_ALLOWED_PORT, Configs.MAX_ALLOWED_PORT);
        setValue(newPort);
        props.setPort(newPort);
    }

    return (
        <div className="space-y-4">
            <OptionItem
                title={<div>{t("config_port")}</div>}
                toggle={
                    <>
                        <input
                            value={value}
                            onBlur={() => emitData()}
                            onChange={(event) => {
                                const n = Number.parseInt(event.target.value, 10);
                                if (!Number.isNaN(n)) {
                                    setValue(n);
                                }
                            }}
                            type="number"
                            className="w-28 input input-sm input-bordered"
                        />
                        <button
                            type="button"
                            onClick={() => props.onRequestTestPort()}
                            className="btn btn-sm btn-primary normal-case"
                        >
                            {t("test")}
                        </button>
                    </>
                }
                description={<div>{t("config_port_description")}</div>}
            />
            <OptionItem
                title={<div>{t("config_api_key")}</div>}
                toggle={
                    <input
                        value={props.apiKey}
                        onChange={(event) => props.setApiKey(event.target.value)}
                        type="text"
                        className="w-48 input input-sm input-bordered"
                    />
                }
                description={<div>{t("config_api_key_description")}</div>}
            />
        </div>
    );
}

function NativeMessagingSection(props: {
    isNativeMessagingAvailable: boolean | null;
}) {
    let reachableContent = null;
    if (props.isNativeMessagingAvailable === true) {
        reachableContent = (
            <div className="text-xs text-success font-bold">
                {t("config_native_messaging_host_reachable")}
            </div>
        );
    } else if (props.isNativeMessagingAvailable === false) {
        reachableContent = (
            <div className="text-xs text-warning font-bold">
                {t("config_native_messaging_host_not_reachable")}
            </div>
        );
    }

    return (
        <OptionItem
            title={<div>{t("config_native_messaging_host")}</div>}
            toggle={reachableContent}
            description={<div>{t("config_native_messaging_host_description")}</div>}
        />
    );
}

export default defineExtensionEntry()
    .withType(OptionUiEntryType)
    .withInit(async (ctx) => {
        const vm = new ToolsViewModel(ctx.getLatestConfig());
        const container = document.getElementById("app")!;
        createRoot(container).render(<App vm={vm}/>);
    });
