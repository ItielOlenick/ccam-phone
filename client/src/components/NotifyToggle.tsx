/**
 * @file NotifyToggle.tsx
 * @description One-tap switch for phone notifications on this device (lean Board header). On:
 * asks the browser for permission, subscribes this device to Web Push and sends a test
 * notification. Off: unsubscribes this device. The server then pushes when an agent finishes
 * its turn ("your move"), asks a question, or waits on an approval (`server/lib/needs-you-push.js`,
 * enabled with CCAM_PUSH_NEEDS_YOU=1). Other devices keep their own setting.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

import { useEffect, useState } from "react";
import { Bell, BellOff, Loader2 } from "lucide-react";
import { authHeaders, isPushSubscribed, subscribeToPush, unsubscribeFromPush } from "../lib/push";
import { setNotificationsEnabled } from "../hooks/useNotifications";

type State = "loading" | "on" | "off" | "blocked" | "unsupported";

/** Bell button: notifications on or off for this device. */
export function NotifyToggle() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (
      !("Notification" in window) ||
      !("serviceWorker" in navigator) ||
      !("PushManager" in window)
    ) {
      setState("unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("blocked");
      return;
    }
    isPushSubscribed()
      .then((on) => setState(on && Notification.permission === "granted" ? "on" : "off"))
      .catch(() => setState("off"));
  }, []);

  const toggle = async () => {
    if (busy) return;
    if (state === "unsupported") {
      window.alert("This browser can't receive notifications.");
      return;
    }
    if (state === "blocked") {
      window.alert(
        "Notifications are blocked for this site. Allow them in Chrome: tap the icon left of the address (or the app's info page) → Notifications → Allow. Then tap the bell again."
      );
      return;
    }
    setBusy(true);
    try {
      if (state === "on") {
        // Save "off" first: on each load the app re-subscribes when the saved switch is on.
        setNotificationsEnabled(false);
        await unsubscribeFromPush();
        setState("off");
        return;
      }
      const permission = await Notification.requestPermission();
      if (permission !== "granted") {
        setState(permission === "denied" ? "blocked" : "off");
        return;
      }
      await subscribeToPush();
      setNotificationsEnabled(true);
      setState("on");
      await fetch("/api/push/send", {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders() },
        body: JSON.stringify({
          title: "Notifications on",
          body: "You'll get a ping when an agent finishes its turn or asks you something.",
        }),
      }).catch(() => {});
    } catch (err) {
      window.alert(`Couldn't change notifications: ${err instanceof Error ? err.message : err}`);
    } finally {
      setBusy(false);
    }
  };

  const on = state === "on";
  return (
    <button
      type="button"
      onClick={() => void toggle()}
      aria-label={on ? "Turn notifications off" : "Turn notifications on"}
      aria-pressed={on}
      title={on ? "Notifications on" : "Notifications off"}
      className={`flex h-9 w-9 items-center justify-center rounded-lg border ${
        on ? "border-accent bg-accent/15 text-gray-100" : "border-border bg-surface-1 text-gray-400"
      }`}
    >
      {busy || state === "loading" ? (
        <Loader2 className="h-4 w-4 animate-spin" />
      ) : on ? (
        <Bell className="h-4 w-4" />
      ) : (
        <BellOff className="h-4 w-4" />
      )}
    </button>
  );
}
