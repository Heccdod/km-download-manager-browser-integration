import React, {ReactNode, useEffect} from "react";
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
import {getHtmlLang, getLanguageOptionLabel, LANGUAGE_OPTIONS, resolveLocale, t} from "~/i18n/I18n";

class BrowserActionViewModel extends BaseViewModel {
    private readonly keys: string[]

    constructor(initialStates: Configs.Config) {
        super();
        makeObservable(this)
        this.keys = Object.keys(initialStates)
        this.keys
            .forEach((k) => {
                // @ts-ignore
                this[k] = initialStates[k]
            })
    }

    protected setUp() {
        Configs.getOnChanged().subscribe((config) => {
            this.language = config.language
            this.autoCaptureLinks = config.autoCaptureLinks
            this.popupEnabled = config.popupEnabled
            this.silentAddDownload = config.silentAddDownload
            this.syncWithLocalApp = config.syncWithLocalApp
            this.syncThemeFromApp = config.syncThemeFromApp
            this.syncedThemeMode = config.syncedThemeMode
        })
        run(async () => {
            const isAppReachable = await sendMessage(
                DefinedCommands.IS_APP_REACHABLE,
                undefined,
                "background",
            )
            this.setCanReachable(isAppReachable)
            if (isAppReachable && this.syncWithLocalApp) {
                void sendMessage(DefinedCommands.SYNC_WITH_APP, null, "background")
            }
        })
    }

    @observable
    language!: Configs.LanguageOption
    @observable
    syncWithLocalApp!: boolean
    @observable
    syncThemeFromApp!: boolean
    @observable
    syncedThemeMode!: "dark" | "light"
    @observable
    popupEnabled!: boolean
    @observable
    autoCaptureLinks!: boolean
    @observable
    silentAddDownload!: boolean

    @observable
    canReachable: boolean | null = null

    @action
    setCanReachable(value: boolean) {
        this.canReachable = value
    }

    setLanguage(value: Configs.LanguageOption) {
        Configs.setConfigItem("language", value)
    }

    setAutoCaptureLinks(value: boolean) {
        Configs.setConfigItem("autoCaptureLinks", value)
    }

    setPopupEnabled(value: boolean) {
        Configs.setConfigItem("popupEnabled", value)
    }

    setSilentAddDownload(value: boolean) {
        Configs.setConfigItem("silentAddDownload", value)
    }

}


function MoreSettings(
    props: {
        language: Configs.LanguageOption
    }
) {
    return <OptionItem
        onClick={() => browser.runtime.openOptionsPage()}
        left={
            t("browser_action_more_settings", undefined, props.language)
        }
        right={
            <SettingsIcon className="w-6 h-6"/>
        }
    />

}

function LanguageQuickSection(
    props: {
        language: Configs.LanguageOption,
        setLanguage: (v: Configs.LanguageOption) => void,
    }
) {
    return <div className="flex flex-row items-center select-none px-4 py-4">
        <div className="mr-3">{t("config_language", undefined, props.language)}</div>
        <div className="flex-grow min-w-[1rem]"></div>
        <select
            value={props.language}
            onClick={(e) => e.stopPropagation()}
            onChange={(e) => props.setLanguage(e.target.value as Configs.LanguageOption)}
            className="select select-xs select-bordered"
        >
            {LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                    {getLanguageOptionLabel(option, props.language)}
                </option>
            ))}
        </select>
    </div>
}

function Header(
    props: {
        canReachable: boolean | null,
        language: Configs.LanguageOption,
    }
) {
    const reachable = props.canReachable
    let status = run(() => {
        const commonStyles = "text-sm "
        if (reachable === true) {
            return <div className={commonStyles + "text-green-500"}>
                {t("connection_connected", undefined, props.language)}
            </div>
        } else if (reachable === false) {
            return <div className={commonStyles + "text-red-500"}>
                {t("connection_not_connected", undefined, props.language)}
            </div>
        } else {
            return <div className={commonStyles + ""}>
                {t("connection_checking", undefined, props.language)}...
            </div>
        }
    })


    return <div className="p-4 bg-base-200 flex flex-row items-center">
        <AppIcon className="w-8 h-8"/>
        <div className="min-w-[1rem] flex-1"/>
        <div>
            <span>{t("browser_action_popup_title", undefined, props.language)}</span>
            {status}
        </div>
    </div>
}

const BrowserActionUi: React.FC<{
    vm: BrowserActionViewModel
}> = observer((props) => {
    const vm = useViewModel(() => props.vm)
    const language = vm.language
    const activeTheme = vm.syncWithLocalApp && vm.syncThemeFromApp ? vm.syncedThemeMode : "dark"
    useEffect(() => {
        document.title = t("browser_action_popup_title", undefined, language)
        document.documentElement.lang = getHtmlLang(resolveLocale(language))
        document.documentElement.setAttribute("data-theme", activeTheme)
    }, [language, activeTheme])
    return <div data-theme={activeTheme} className="m-auto w-max">
        <Header canReachable={vm.canReachable} language={language}/>
        <div className="bg-base-200 shadow">
            <AutoCaptureSection enabled={vm.autoCaptureLinks} language={language} toggle={(v) => vm.setAutoCaptureLinks(v)}/>
            <EnableSection enabled={vm.popupEnabled} language={language} toggle={(v) => vm.setPopupEnabled(v)}/>
            <SilentAddDownload enabled={vm.silentAddDownload} language={language} toggle={(v) => vm.setSilentAddDownload(v)}/>
            <LanguageQuickSection language={language} setLanguage={(v) => vm.setLanguage(v)}/>
            <MoreSettings language={language}/>
        </div>
    </div>
})

function Divider() {
    return <div className="w-full bg-base-content/20 h-px"/>
}

function OptionItem(
    props: {
        left: ReactNode,
        right: ReactNode,
        onClick: () => void,
    }
) {
    return <div onClick={props.onClick}
                className="flex flex-col space-y-4 hover:bg-primary/10 transition-colors select-none px-4 py-4">
        <div className="flex flex-row items-center">
            {props.left}
            <div className="flex-grow min-w-[1rem]"></div>
            {props.right}
        </div>
    </div>
}

function EnableSection(
    props: {
        enabled: boolean,
        language: Configs.LanguageOption,
        toggle: (v: boolean) => void
    }
) {
    return <OptionItem
        left={
            <div>{t("config_show_popups", undefined, props.language)}</div>
        }
        onClick={
            () => props.toggle(!props.enabled)
        }
        right={
            <input
                checked={props.enabled}
                onChange={() => {}}
                type="checkbox"
                className="checkbox"/>
        }
    />
}

function SilentAddDownload(
    props: {
        enabled: boolean,
        language: Configs.LanguageOption,
        toggle: (v: boolean) => void
    }
) {
    return <OptionItem
        left={
            <div>{t("config_silent_add_download", undefined, props.language)}</div>
        }
        onClick={
            () => props.toggle(!props.enabled)
        }
        right={
            <input
                checked={props.enabled}
                onChange={() => {}}
                type="checkbox"
                className="checkbox"/>
        }
    />
}

function AutoCaptureSection(
    props: {
        enabled: boolean,
        language: Configs.LanguageOption,
        toggle: (v: boolean) => void
    }
) {
    return <OptionItem
        onClick={
            () => props.toggle(!props.enabled)
        }
        left={
            <div>{t("config_auto_capture_links", undefined, props.language)}</div>
        }
        right={
            <input checked={props.enabled} onChange={() => {}} type="checkbox"
                   className="checkbox"/>
        }
    />
}


export default defineExtensionEntry()
    .withType(BrowserActionEntryType)
    .withInit(async (context) => {
        const vm = new BrowserActionViewModel(context.getLatestConfig())
        const container = document.getElementById("app")!
        createRoot(container).render(
            <BrowserActionUi vm={vm}/>,
        )
    })
