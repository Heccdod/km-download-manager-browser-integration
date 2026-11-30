import BackgroundEntryBuilder from "~/background/background";
import {redirectDownloadLinksToMe} from "~/linkgrabber/LinkGrabber";

const readyPromise = BackgroundEntryBuilder.create().start();
redirectDownloadLinksToMe(() => readyPromise);

