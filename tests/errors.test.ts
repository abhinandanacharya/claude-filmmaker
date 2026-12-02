import { describe, expect, it } from "vitest";
import { RateLimitError, parseRetryAfter, toRateLimitError } from "../pipeline/errors.js";

describe("parseRetryAfter", () => {
  it("reads delta-seconds", () => {
    expect(parseRetryAfter("30")).toBe(30_000);
    expect(parseRetryAfter(2.5)).toBe(2500);
  });
  it("reads an HTTP date relative to now", () => {
    const now = Date.parse("2026-11-27T10:00:00Z");
    expect(parseRetryAfter("Fri, 27 Nov 2026 10:01:00 GMT", now)).toBe(60_000);
  });
  it("never returns a negative wait", () => {
    const now = Date.parse("2026-11-27T10:00:00Z");
    expect(parseRetryAfter("Fri, 27 Nov 2026 09:00:00 GMT", now)).toBe(0);
  });
  it("returns undefined for missing or junk values", () => {
    expect(parseRetryAfter(undefined)).toBeUndefined();
    expect(parseRetryAfter("soon")).toBeUndefined();
  });
});

describe("toRateLimitError", () => {
  it("passes RateLimitError through", () => {
    const e = new RateLimitError("x", { retryAfterMs: 5 });
    expect(toRateLimitError(e)).toBe(e);
  });
  it("recognises HTTP 429 and 529 with a retry-after header", () => {
    const e429 = toRateLimitError({ status: 429, message: "slow down", headers: { "Retry-After": "7" } });
    expect(e429?.retryAfterMs).toBe(7000);
    expect(toRateLimitError({ status: 529, message: "overloaded" })).toBeInstanceOf(RateLimitError);
  });
  it("reads retry-after from a Headers-like object", () => {
    const headers = new Headers({ "retry-after": "3" });
    expect(toRateLimitError({ status: 429, message: "x", headers })?.retryAfterMs).toBe(3000);
  });
  it("recognises usage-limit messages", () => {
    expect(toRateLimitError(new Error("Claude usage limit reached"))).toBeInstanceOf(RateLimitError);
  });
  it("ignores unrelated errors", () => {
    expect(toRateLimitError(new Error("disk full"))).toBeNull();
    expect(toRateLimitError({ status: 500, message: "boom" })).toBeNull();
    expect(toRateLimitError("nope")).toBeNull();
  });
});
