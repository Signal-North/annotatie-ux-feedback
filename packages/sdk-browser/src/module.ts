// The widget as a module, for a page that starts it itself: a static site whose sign-in is a bearer token.
//
//   const { start } = await import("https://<annotatie>/sdk/v1/annotatie-widget.mjs");
//   const widget = await start({ siteId, getToken });   // null, and nothing drawn, when getToken gives no token
//   widget?.stop();                                     // on sign out; start again for the next person
//
// Same options as `start` in index.ts, but the API is the origin this file was loaded from unless `base` is given.
import { type Annotatie, start as startWidget, type StartOptions } from "./index.js";

export type { Annotatie, HostToken, StartOptions } from "./index.js";

export function start(options: StartOptions): Promise<Annotatie | null> {
  return startWidget({ ...options, base: options?.base ?? new URL(import.meta.url).origin });
}
