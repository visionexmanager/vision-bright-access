import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/en";
import {
  MAX_READING_CHARS,
  checkReading,
  readingErrorKey,
  readingRequest,
} from "@/services/audiobook/audiobookClient";
import { SERVICE_CATALOG } from "@/features/servicecenter/catalog";

const renderReading = vi.fn();
vi.mock("@/services/audiobook/audiobookClient", async (load) => ({
  ...(await load<typeof import("@/services/audiobook/audiobookClient")>()),
  renderReading: (...args: unknown[]) => renderReading(...args),
}));
vi.mock("@/components/Layout", () => ({ Layout: ({ children }: { children: React.ReactNode }) => <main>{children}</main> }));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "u" } }) }));
vi.mock("@/contexts/LanguageContext", () => ({
  useLanguage: () => ({ lang: "en", t: (key: string) => (en as Record<string, string>)[key] ?? key }),
}));

const words = en as Record<string, string>;
const base = { file: null, text: "", voice: "kareem", music: "none", language: "ar" } as const;

describe("what the page sends", () => {
  it("sends typed text as the body, and a file without its name", async () => {
    const typed = readingRequest({ ...base, text: "  مرحبا  ", music: "calm" });
    expect(typed.query).toBe("kind=audiobook&voice=kareem&music=calm&language=ar&source=text");
    // Ten bytes: the five letters, without the spaces around them.
    expect(typed.body.size).toBe(10);
    const file = new File(["x"], "my private story.PDF", { type: "application/pdf" });
    const sent = readingRequest({ ...base, file });
    expect(sent.query).toContain("ext=pdf");
    expect(sent.query).not.toMatch(/private|story/);
    expect(sent.body).toBe(file);
  });

  it("refuses nothing, too much and too big before uploading", () => {
    expect(checkReading({ file: null, text: "   " })).toBe("audiobook.errMissing");
    expect(checkReading({ file: null, text: "a".repeat(MAX_READING_CHARS + 1) })).toBe("audiobook.errTooLong");
    expect(checkReading({ file: { size: 17 * 1024 * 1024 } as File, text: "" })).toBe("audiobook.errTooBig");
    expect(checkReading({ file: null, text: "ok" })).toBeNull();
  });

  it("turns every refusal into a sentence that exists", () => {
    const cases: Array<[number, string?]> = [
      [422, "wrong_file"], [422, "unreadable"], [422, "scanned"], [422, "protected"], [422, "empty"], [422, "too_long"],
      [413, "text_too_long"], [413, "too_large"], [422, "wrong_language"], [401], [403], [429], [503, "busy"],
      [504, "timeout"], [422, "render_failed"],
    ];
    for (const [status, code] of cases) expect(words[readingErrorKey(status, code)], `${status} ${code}`).toBeTruthy();
  });

  it("has the service's limit, and is in the catalogue", () => {
    const service = readFileSync("services/media-processor/src/audiobook.mjs", "utf8");
    expect(service).toContain("MAX_AUDIOBOOK_CHARS = 18_000");
    expect(MAX_READING_CHARS).toBe(18_000);
    expect(SERVICE_CATALOG.find((s) => s.slug === "audiobook-studio")?.to).toBe("/services/audiobook-studio");
    expect(readFileSync("src/App.tsx", "utf8")).toContain('path="/services/audiobook-studio"');
  });
});

describe("the page", () => {
  afterEach(() => {
    cleanup();
    renderReading.mockReset();
    vi.restoreAllMocks();
  });

  const open = async () => {
    const { default: AudiobookStudio } = await import("@/pages/services/AudiobookStudio");
    render(<MemoryRouter><AudiobookStudio /></MemoryRouter>);
  };

  it("names every control and says what is missing", async () => {
    await open();
    expect(screen.getByRole("heading", { level: 1, name: words["audiobook.title"] })).toBeTruthy();
    expect(screen.getByLabelText(words["audiobook.file"])).toBeTruthy();
    expect(screen.getByLabelText(words["audiobook.text"])).toBeTruthy();
    expect(screen.getByRole("group", { name: words["audiobook.voice"] })).toBeTruthy();
    expect(screen.getByRole("radio", { name: words["audiobook.musicNone"] })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: words["audiobook.submit"] }));
    expect(screen.getByRole("alert").textContent).toBe(words["audiobook.errMissing"]);
    expect(renderReading).not.toHaveBeenCalled();
  });

  it("makes the file with the choices, then moves focus to it", async () => {
    URL.createObjectURL = vi.fn(() => "blob:made");
    URL.revokeObjectURL = vi.fn();
    renderReading.mockResolvedValue({ ok: true, blob: new Blob(["mp3"]) });
    await open();
    fireEvent.change(screen.getByLabelText(words["audiobook.text"]), { target: { value: "A story." } });
    fireEvent.click(screen.getByRole("radio", { name: words["audiobook.voiceNarrator"] }));
    fireEvent.click(screen.getByRole("radio", { name: words["audiobook.musicCalm"] }));
    fireEvent.click(screen.getByRole("button", { name: words["audiobook.submit"] }));
    const heading = await screen.findByRole("heading", { level: 2, name: words["audiobook.ready"] });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(renderReading.mock.calls[0][0]).toMatchObject({ text: "A story.", voice: "clartts", music: "calm", language: "en" });
    expect(screen.getByRole("link", { name: words["audiobook.download"] }).getAttribute("download")).toBe("visionex-audiobook.mp3");
  });

  it("announces why there is no file", async () => {
    renderReading.mockResolvedValue({ ok: false, error: "audiobook.errScanned" });
    await open();
    fireEvent.change(screen.getByLabelText(words["audiobook.text"]), { target: { value: "x" } });
    fireEvent.click(screen.getByRole("button", { name: words["audiobook.submit"] }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(words["audiobook.errScanned"]));
  });
});

describe("the website's door", () => {
  const door = readFileSync("supabase/functions/file-convert/index.ts", "utf8");

  it("is behind the plan, the section and the daily count", () => {
    const run = door.indexOf("await renderReading(req, url, cors)");
    for (const gate of ["subscriptionGate(serviceClient", 'maySeeSection(serviceClient, user.id, "professional")', '"check_ai_rate_limit"']) {
      expect(door.indexOf(gate), gate).toBeGreaterThan(0);
      expect(door.lastIndexOf(gate, run), gate).toBeGreaterThan(0);
    }
  });

  it("hands the free week's montage lane nothing of this", () => {
    expect(door).toContain('asked.searchParams.get("kind") === "montage" && processorConfig()');
  });
});
