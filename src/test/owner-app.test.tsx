import { readFileSync, existsSync } from "node:fs";
import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useOwnerAppManifest } from "@/hooks/useOwnerAppManifest";

afterEach(() => { document.head.innerHTML = ""; });

describe("the owner's control app", () => {
  it("is offered on admin pages and put back on leaving", () => {
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">';
    const link = document.querySelector("link")!;
    const { unmount } = renderHook(() => useOwnerAppManifest(true));
    expect(link.getAttribute("href")).toBe("/owner.webmanifest");
    unmount();
    expect(link.getAttribute("href")).toBe("/manifest.webmanifest");
  });

  it("leaves the public app alone for everybody else", () => {
    document.head.innerHTML = '<link rel="manifest" href="/manifest.webmanifest">';
    renderHook(() => useOwnerAppManifest(false));
    expect(document.querySelector("link")!.getAttribute("href")).toBe("/manifest.webmanifest");
  });

  it("opens inside its own scope and names only files and pages that exist", () => {
    const manifest = JSON.parse(readFileSync("public/owner.webmanifest", "utf8"));
    const app = readFileSync("src/App.tsx", "utf8");
    for (const { url } of [...manifest.shortcuts, { url: manifest.start_url }]) {
      expect(url.startsWith(manifest.scope)).toBe(true);
      expect(app).toContain(`path="${url.split("?")[0]}"`);
    }
    for (const icon of manifest.icons) expect(existsSync(`public${icon.src}`)).toBe(true);
  });
});
