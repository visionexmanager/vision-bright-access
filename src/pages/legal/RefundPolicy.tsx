import { Layout } from "@/components/Layout";
import { ReceiptText } from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";

const sections = ["window", "how", "scope", "coins", "payment"];

export default function RefundPolicy() {
  const { t } = useLanguage();
  return (
    <Layout>
      <section className="mx-auto max-w-3xl px-4 py-12">
        <div className="mb-10 flex items-center gap-4">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10">
            <ReceiptText className="h-7 w-7 text-primary" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-3xl font-bold">{t("legal.refunds.title")}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t("legal.refunds.updated")}</p>
          </div>
        </div>

        <p className="mb-4 leading-relaxed text-muted-foreground">{t("legal.refunds.intro")}</p>
        <p className="mb-8 leading-relaxed text-muted-foreground">{t("legal.terms.operator")}</p>

        <div className="space-y-5">
          {sections.map((section) => (
            <div key={section} className="rounded-2xl border bg-card p-6 shadow-sm">
              <h2 className="mb-3 text-lg font-semibold text-foreground">{t(`legal.refunds.${section}.title`)}</h2>
              <p className="leading-relaxed text-muted-foreground">{t(`legal.refunds.${section}.body`)}</p>
            </div>
          ))}
        </div>

        <div className="mt-10 rounded-2xl border bg-primary/5 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            {t("legal.inquiries")}{" "}
            <a href="mailto:hello@visionex.app" className="font-semibold text-primary underline underline-offset-4">
              hello@visionex.app
            </a>
          </p>
        </div>
      </section>
    </Layout>
  );
}
