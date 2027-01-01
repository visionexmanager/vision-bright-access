import { describe, expect, it } from "vitest";
import { detectLanguage, languageOfMessage } from "../../supabase/functions/_shared/whatsappLanguageDetect";
import { detectLanguageCode, replyLanguage } from "../../supabase/functions/_shared/whatsapp";

// A buyer who writes Arabic and reads English sent three links and was told, in
// Portuguese, that their request was being worked on: `.com` is a Portuguese word.
const LINKS = [
  "Unified checkout user guide: https://developer.cybersource.com/docs/guide.html",
  "Unified checkout online demo: https://vasdemos.visa.com/unifiedCheckout",
  "Unified checkout AI Assistance tool: https://developer.cybersource.com/ai-assistant-landing-page.html",
].join("\n");

describe("links carry no language", () => {
  it("keeps the stored preference for a message of links", () => {
    expect(languageOfMessage(LINKS)).not.toBe("pt");
    expect(replyLanguage(detectLanguageCode(LINKS), "en", LINKS)).toBe("en");
  });

  it.each([
    "https://example.com/um/para",
    "www.example.com",
    "example.com",
    "someone@example.com",
  ])("reads no language from %s", (address) => {
    expect(detectLanguage(address)).toBeNull();
    expect(detectLanguageCode(address)).toBe("en");
  });

  it("still reads the words around a link", () => {
    expect(languageOfMessage("أريد شرح هذا الرابط من فضلك https://example.com/a")).toBe("ar");
  });
});
