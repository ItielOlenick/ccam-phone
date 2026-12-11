/**
 * @file clearNotifications.ts
 * @description Opening the app clears its "needs you" notifications: once the user is looking at
 * the dashboard, the Board shows what waits on them, so the phone's notification list is emptied
 * when the app starts and each time it comes back to the front.
 */

/** Closes every notification this app's service worker is showing. */
export async function clearNotifications(): Promise<void> {
  try {
    if (!("serviceWorker" in navigator)) return;
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg || typeof reg.getNotifications !== "function") return;
    const list = await reg.getNotifications();
    for (const n of list) n.close();
  } catch {
    /* not supported here: nothing to clear */
  }
}

/** Clears now and whenever the page becomes visible again. */
export function clearNotificationsOnOpen(): void {
  if (document.visibilityState === "visible") void clearNotifications();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void clearNotifications();
  });
}
