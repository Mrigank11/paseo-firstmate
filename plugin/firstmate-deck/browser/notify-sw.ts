// The service worker: the browser wakes it for each push message, with no tab open (served at /_push/sw.js).
"use strict";

type Push = { title?: string; body?: string; tag?: string; url?: string; m?: string };
// the worker scope's own events and objects; the DOM lib the browser sources use does not describe them
type WorkerEvent = { waitUntil(p: Promise<unknown>): void };
type WorkerScope = {
  skipWaiting(): void;
  registration: { showNotification(title: string, o: object): Promise<void> };
  addEventListener(type: string, fn: (event: any) => void): void;
};
const sw = self as unknown as WorkerScope;
declare const clients: { openWindow(url: string): Promise<unknown> };

function report(m: string | undefined, e: string, d?: string): Promise<unknown> {
  return m ? fetch("report", { method: "POST", body: JSON.stringify({ m, e, d: d || "" }) }).catch(() => {}) : Promise.resolve();
}
sw.addEventListener("install", () => {
  sw.skipWaiting();
});
sw.addEventListener("push", (event: WorkerEvent & { data: { json(): Push } }) => {
  let d: Push = {};
  try {
    d = event.data.json() || {};
  } catch {}
  // every message must show something, or the browser withdraws the subscription
  const shown = sw.registration.showNotification(d.title || "Deck", { body: d.body || "A task needs you.", tag: d.tag, data: { url: d.url, m: d.m } });
  const got = report(d.m, "received");
  event.waitUntil(
    shown.then(
      () => got.then(() => report(d.m, "shown")),
      (x: Error) => got.then(() => report(d.m, "error", x.message)),
    ),
  );
});
sw.addEventListener("notificationclick", (event: WorkerEvent & { notification: { data?: Push; close(): void } }) => {
  const d: Push = event.notification.data || {};
  event.notification.close();
  // opening a window is allowed only straight from the click
  const opened = d.url ? clients.openWindow(d.url) : Promise.resolve();
  event.waitUntil(Promise.all([opened, report(d.m, "click")]));
});
