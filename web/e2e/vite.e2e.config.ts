import type { UserConfig } from "vite";
import appConfig from "../vite.config";

// The app config proxies /api and /ws to the live dashboard on 3001. The screen tests mock every
// call in the browser, so the proxy is removed here (replaced, not merged: mergeConfig would keep
// the keys) and an unhandled request can never reach a real server. "mpa" makes an unknown path
// 404 instead of falling back to index.html.
const server: NonNullable<UserConfig["server"]> = { ...appConfig.server, proxy: {} };
const config: UserConfig = { ...appConfig, appType: "mpa", server };

if (Object.keys(config.server?.proxy ?? {}).length > 0) {
  throw new Error("The e2e Vite config must not proxy to the live server.");
}

export default config;
