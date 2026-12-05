/**
 * @file chatPrefs.ts
 * @description Per-device chat display preferences for the phone (lean) layout, kept in
 * localStorage. Today: whether agent rows show their token counts (off by default; the time
 * always shows). A change is broadcast so every open chat list updates at once.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
import { useEffect, useState } from "react";

const SHOW_TOKENS_KEY = "ccam_show_tokens";
const CHANGE_EVENT = "ccam:chat-prefs";

/** Whether token counts are shown on chat rows. Off unless turned on on this device. */
export function readShowTokens(): boolean {
  try {
    return localStorage.getItem(SHOW_TOKENS_KEY) === "1";
  } catch {
    return false;
  }
}

/** Turns token counts on or off on this device and tells open chats. */
export function setShowTokens(on: boolean): void {
  try {
    if (on) localStorage.setItem(SHOW_TOKENS_KEY, "1");
    else localStorage.removeItem(SHOW_TOKENS_KEY);
  } catch {
    // Storage blocked: the switch still applies to this page until reload.
  }
  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: on }));
}

/** The current token-count setting, kept in step with the switch and other tabs. */
export function useShowTokens(): boolean {
  const [on, setOn] = useState(readShowTokens);
  useEffect(() => {
    const onChange = (e: Event) => setOn((e as CustomEvent<boolean>).detail);
    const onStorage = (e: StorageEvent) => {
      if (e.key === SHOW_TOKENS_KEY) setOn(readShowTokens());
    };
    window.addEventListener(CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
    };
  }, []);
  return on;
}
