import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { useLanguage } from "@/contexts/LanguageContext";
import { Download, MessageCircle } from "lucide-react";
import { supportWhatsAppLink } from "@/lib/supportContact";
import { READER_URL, readerText } from "../../supabase/functions/_shared/readerSales.ts";
import { voiceText } from "../../supabase/functions/_shared/voiceSales.ts";

// "Visionex Reader" sent to the assistant gets the three plans.
const BUY_URL = supportWhatsAppLink("Visionex Reader");

export default function VisionexReader() {
  const { dir, lang, t } = useLanguage();
  return (
    <Layout>
      <section className="container mx-auto max-w-2xl space-y-6 px-4 py-12" dir={dir}>
        <h1 className="text-3xl font-bold">{readerText(lang, "title")}</h1>
        <p className="text-lg">{readerText(lang, "info")}</p>
        <p className="text-muted-foreground">{t("programs.install")}</p>
        <div className="flex flex-wrap gap-3">
          <Button asChild size="lg">
            <a href={READER_URL}>
              <Download aria-hidden="true" className="me-2 h-5 w-5" />
              {voiceText(lang, "download")}
            </a>
          </Button>
          <Button asChild size="lg" variant="outline">
            <a href={BUY_URL} target="_blank" rel="noopener noreferrer">
              <MessageCircle aria-hidden="true" className="me-2 h-5 w-5" />
              {t("programs.subscribe")} (WhatsApp)
            </a>
          </Button>
        </div>
      </section>
    </Layout>
  );
}
