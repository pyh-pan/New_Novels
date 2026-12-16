import { describe, expect, it, afterEach } from "vitest";
import { resolveClientUrl } from "../src/client";

describe("resolveClientUrl nested-route & CoWork <base href> regression", () => {
  const originalDocument = globalThis.document;
  const originalWindow = globalThis.window;

  afterEach(() => {
    Object.defineProperty(globalThis, "document", { value: originalDocument, configurable: true });
    Object.defineProperty(globalThis, "window", { value: originalWindow, configurable: true });
  });

  it("resolves to root-relative /api/... on nested routes when no <base> tag is present", () => {
    Object.defineProperty(globalThis, "window", {
      value: { location: { origin: "http://127.0.0.1:3101", href: "http://127.0.0.1:3101/cases/hunters-lodge" } },
      configurable: true
    });
    Object.defineProperty(globalThis, "document", {
      value: {
        baseURI: "http://127.0.0.1:3101/cases/hunters-lodge",
        querySelector: () => null
      },
      configurable: true
    });

    expect(resolveClientUrl("api/v1/saves")).toBe("/api/v1/saves");
    expect(resolveClientUrl("/api/v1/session/me")).toBe("/api/v1/session/me");
  });

  it("prefixes with CoWork Guard <base href='/s/new-novels/'> even from nested routes", () => {
    Object.defineProperty(globalThis, "window", {
      value: {
        location: {
          origin: "https://cowork.xiaohongshu.com",
          href: "https://cowork.xiaohongshu.com/s/new-novels/cases/hunters-lodge/accuse"
        }
      },
      configurable: true
    });
    Object.defineProperty(globalThis, "document", {
      value: {
        baseURI: "https://cowork.xiaohongshu.com/s/new-novels/",
        querySelector: (selector: string) =>
          selector === "base" ? { getAttribute: () => "/s/new-novels/" } : null
      },
      configurable: true
    });

    expect(resolveClientUrl("api/v1/saves")).toBe(
      "https://cowork.xiaohongshu.com/s/new-novels/api/v1/saves"
    );
  });
});
