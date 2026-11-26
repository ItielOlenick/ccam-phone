/**
 * @file PresencePing.tsx
 * @description Tells the server, at most once a minute, that the person is using the dashboard:
 * a tap, touch, wheel or key on a visible page. It sends the session open on screen, if any, so time
 * tracking can tell which project they were on. Renders nothing; errors are ignored.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { api } from "../lib/api";

const EVERY_MS = 60_000;
// Only events a person causes; "scroll" also fires when live output auto-scrolls.
const EVENTS = ["pointerdown", "keydown", "wheel", "touchstart"] as const;

/** Session id from a `/sessions/:id` path, else undefined. */
export function sessionFromPath(pathname: string): string | undefined {
  const m = /^\/sessions\/([^/]+)/.exec(pathname);
  return m?.[1] ? decodeURIComponent(m[1]) : undefined;
}

/** Mount once inside BrowserRouter. */
export function PresencePing() {
  const { pathname } = useLocation();
  const session = useRef<string | undefined>(undefined);
  const last = useRef({ at: 0, session: undefined as string | undefined });
  session.current = sessionFromPath(pathname);

  useEffect(() => {
    const onActivity = () => {
      if (document.visibilityState !== "visible") return;
      const now = Date.now();
      // Ping again sooner when the person moved to another session.
      if (now - last.current.at < EVERY_MS && last.current.session === session.current) return;
      last.current = { at: now, session: session.current };
      api.terminal.presence(session.current).catch(() => {});
    };
    for (const e of EVENTS)
      window.addEventListener(e, onActivity, { passive: true, capture: true });
    return () => {
      for (const e of EVENTS) window.removeEventListener(e, onActivity, { capture: true });
    };
  }, []);

  return null;
}
