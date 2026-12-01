/**
 * @file chatChrome.ts
 * @description Chat page "chrome" (phone top bar, session header, tabs) that slides away while the user
 * scrolls the conversation down and comes back as soon as they scroll up, like a chat app.
 *
 * State lives on <html data-chat-chrome="hidden">, so CSS in index.css does the animation and
 * the Layout top bar (outside the session page) follows without props. `data-chat-chrome-anim`
 * is set only around a toggle, so the page height does not animate when the keyboard opens.
 *
 * Only the user's own scrolling counts (touch, wheel, scrollbar drag and the momentum after
 * them): new messages scrolling the list to the bottom must not hide the header.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */

/** Window event that opens the phone menu drawer (the chat page has no top bar). */
export const OPEN_NAV_EVENT = "ccam:open-nav";

const ANIM_MS = 320;
/** Pixels of scrolling in one direction before the chrome hides or shows. */
const HIDE_AFTER = 24;
// Scrolling up shows it at once (user, 12/01: "pulling up should expose it right away").
const SHOW_AFTER = 2;
/** Near the top of the conversation the chrome is always shown. */
const TOP_ZONE = 40;

let hidden = false;
let animTimer: ReturnType<typeof setTimeout> | null = null;
let userUntil = 0;
let lastTop: number | null = null;
let travel = 0;

/** Show or hide the chat chrome (no-op when already in that state). */
export function setChatChromeHidden(next: boolean): void {
  if (typeof document === "undefined" || next === hidden) return;
  hidden = next;
  const root = document.documentElement;
  root.dataset.chatChromeAnim = "1";
  if (next) root.dataset.chatChrome = "hidden";
  else delete root.dataset.chatChrome;
  if (animTimer) clearTimeout(animTimer);
  animTimer = setTimeout(() => {
    delete root.dataset.chatChromeAnim;
    animTimer = null;
  }, ANIM_MS + 60);
}

/** Show the chrome and forget the last scroll position (page left, tab or session changed). */
export function resetChatChrome(): void {
  lastTop = null;
  travel = 0;
  userUntil = 0;
  setChatChromeHidden(false);
}

/**
 * The user touched, wheeled or dragged the list: scroll events in the next `ms` are theirs.
 * `end` (finger or button lifted) replaces a longer window opened on touch/pointer down.
 */
export function markUserScroll(ms = 400, end = false): void {
  const until = Date.now() + ms;
  userUntil = end ? until : Math.max(userUntil, until);
}

/**
 * The reply box got focus: hide the chrome to make room for the keyboard. It stays hidden after
 * the box loses focus; only scrolling up brings it back.
 */
export function hideChatChromeForTyping(): void {
  if (typeof document === "undefined") return;
  if (document.documentElement.dataset.chatPage === undefined) return;
  setChatChromeHidden(true);
}

let pullStartY: number | null = null;

/** Touch start on the list (for pulling down at the top, where no scroll event fires). */
export function chatTouchStart(y: number): void {
  pullStartY = y;
}

/** Finger moved: pulling down while the list is at its top counts as scrolling up. */
export function chatTouchMove(y: number, el: HTMLElement): void {
  if (pullStartY === null || el.scrollTop > 0) return;
  if (y - pullStartY > 6) setChatChromeHidden(false);
}

/** Wheel up while the list is at its top (or can't scroll at all) shows the chrome. */
export function chatWheel(deltaY: number, el: HTMLElement): void {
  if (deltaY < 0 && el.scrollTop <= 0) setChatChromeHidden(false);
}

/** Call from the conversation list's scroll handler. */
export function trackChatScroll(el: HTMLElement): void {
  const top = el.scrollTop;
  const prev = lastTop;
  lastTop = top;
  // Only the user's own scrolling changes the chrome: the list also scrolls when the keyboard
  // opens or messages arrive, and that must not bring a hidden header back.
  if (prev === null || Date.now() > userUntil) {
    travel = 0;
    return;
  }
  if (top < TOP_ZONE && top < prev) {
    travel = 0;
    setChatChromeHidden(false);
    return;
  }
  // Momentum keeps firing scroll events after the finger lifts; keep counting them as the user's.
  markUserScroll(250);
  // Ignore the rubber band past the bottom edge (iOS) so it doesn't read as scrolling up.
  if (top + el.clientHeight > el.scrollHeight - 2 && top < prev) return;
  const delta = top - prev;
  if (delta === 0) return;
  if (delta < 0 && hidden) {
    travel = 0;
    setChatChromeHidden(false);
    return;
  }
  if (Math.sign(delta) !== Math.sign(travel)) travel = 0;
  travel += delta;
  if (travel > HIDE_AFTER) setChatChromeHidden(true);
  else if (travel < -SHOW_AFTER) setChatChromeHidden(false);
}
