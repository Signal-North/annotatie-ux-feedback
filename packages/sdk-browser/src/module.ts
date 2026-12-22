// The widget as a module, for a page that starts it itself: a static site whose sign-in is a bearer token.
//
//   const { start } = await import("https://<annotatie>/sdk/v1/annotatie-widget.mjs");
//   const widget = start({ siteId, getToken });   // resolves null, and nothing is drawn, when getToken gives no token
//   widget.then((w) => w?.stop());                // on sign out, even mid-start; start again for the next person
//
// Same options as `start` in index.ts, but the API is the origin this file was loaded from unless `base` is given.
import { type Annotatie, start as startWidget, type StartOptions } from "./index.js";

export type { Annotatie, HostToken, StartOptions } from "./index.js";

export function start(options: StartOptions): Promise<Annotatie | null> {
  return startWidget({ ...options, base: options?.base ?? new URL(import.meta.url).origin });
}
