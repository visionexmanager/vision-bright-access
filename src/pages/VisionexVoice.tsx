import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { Download, MessageCircle } from "lucide-react";
import { supportWhatsAppLink } from "@/lib/supportContact";
import { voiceText } from "../../supabase/functions/_shared/voiceSales.ts";

/** The installer is public; it does nothing without a code bought from the chat. */
export const VOICE_DOWNLOAD_URL =
  "https://github.com/visionexmanager/vision-bright-access/releases/download/voice-v1.1.0/VisionexVoice-1.1.0.zip";

// "Visionex Voice" sent to the assistant gets the offer and the buy button.
const BUY_URL = supportWhatsAppLink("Visionex Voice");

export default function VisionexVoice() {
  const { dir, lang } = useLanguage();
  return (
    <Layout>
      <section className="container mx-auto max-w-2xl space-y-6 px-4 py-12" dir={dir}>
        <h1 className="text-3xl font-bold">{voiceText(lang, "title")}</h1>
        <p className="text-lg">{voiceText(lang, "info")}</p>
        <p className="text-muted-foreground">{voiceText(lang, "how")}</p>
        <div className="flex flex-wrap gap-3">
          <Button asChild size="lg">
            <a href={VOICE_DOWNLOAD_URL}>
              <Download aria-hidden="true" className="me-2 h-5 w-5" />
              {voiceText(lang, "download")}
            </a>
          </Button>
          <Button asChild size="lg" variant="outline">
            <a href={BUY_URL} target="_blank" rel="noopener noreferrer">
              <MessageCircle aria-hidden="true" className="me-2 h-5 w-5" />
              {voiceText(lang, "buy")} (WhatsApp)
            </a>
          </Button>
        </div>
      </section>
    </Layout>
  );
}
