// The "ready music" choice on the studio page, as a screen reader meets it.
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/Layout", () => ({ Layout: ({ children }: { children: ReactNode }) => <main>{children}</main> }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u1" } }) }));
vi.mock("@/contexts/LanguageContext", () => ({ useLanguage: () => ({ t: (key: string) => key, lang: "en" }) }));

import MontageStudio from "@/pages/services/MontageStudio";

afterEach(cleanup);

describe("ready music on the studio page", () => {
  const open = () => render(<MemoryRouter><MontageStudio /></MemoryRouter>);

  it("is a named, described checkbox, off until it is chosen", () => {
    open();
    const box = screen.getByRole("checkbox", { name: "montage.readyMusic" }) as HTMLInputElement;
    expect(box.checked).toBe(false);
    const hint = document.getElementById(box.getAttribute("aria-describedby") ?? "");
    expect(hint?.textContent).toBe("montage.readyMusicHint");
    fireEvent.click(box);
    expect(box.checked).toBe(true);
  });

  it("goes away once music of one's own is picked", () => {
    open();
    const input = document.getElementById("montage-music") as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["m"], "m.mp3", { type: "audio/mpeg" })] } });
    expect(screen.queryByRole("checkbox", { name: "montage.readyMusic" })).toBeNull();
  });
});
