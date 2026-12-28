import { Link } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { useLanguage } from "@/contexts/LanguageContext";
import { readerText } from "../../supabase/functions/_shared/readerSales.ts";
import { voiceText } from "../../supabase/functions/_shared/voiceSales.ts";

export default function Programs() {
  const { dir, lang, t } = useLanguage();
  const programs = [
    { to: "/programs/reader", title: readerText(lang, "title"), info: readerText(lang, "info") },
    { to: "/voice", title: voiceText(lang, "title"), info: voiceText(lang, "info") },
    { to: "/professional-tools", title: t("ptool.pageTitle"), info: t("ptool.noteDesc") },
  ];
  return (
    <Layout>
      <section className="container mx-auto max-w-2xl space-y-8 px-4 py-12" dir={dir}>
        <h1 className="text-3xl font-bold">{t("nav.programs")}</h1>
        <p className="text-lg">{t("programs.intro")}</p>
        {programs.map((program) => (
          <article key={program.to} className="space-y-3 rounded-lg border p-5">
            <h2 className="text-2xl font-semibold">
              <Link to={program.to} className="underline underline-offset-4">{program.title}</Link>
            </h2>
            <p className="text-muted-foreground">{program.info}</p>
          </article>
        ))}
      </section>
    </Layout>
  );
}
