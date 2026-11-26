/**
 * @file PresencePing.test.tsx
 * @description Tests for the session id read from the route, used by the presence ping.
 * @author Son Nguyen <hoangson091104@gmail.com>
 */
import { describe, it, expect } from "vitest";
import { sessionFromPath } from "../PresencePing";

describe("sessionFromPath", () => {
  it("reads the id from a session page", () => {
    expect(sessionFromPath("/sessions/82fbc80f-aaaa")).toBe("82fbc80f-aaaa");
    expect(sessionFromPath("/sessions/82fbc80f-aaaa/events")).toBe("82fbc80f-aaaa");
  });
  it("is undefined elsewhere", () => {
    expect(sessionFromPath("/")).toBeUndefined();
    expect(sessionFromPath("/sessions")).toBeUndefined();
  });
});
