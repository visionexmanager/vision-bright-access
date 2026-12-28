import { useId, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Loader2, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { previewExternalContent } from "@/services/library/externalContent";
import type { PreviewItem } from "../../supabase/functions/_shared/externalContent/preview.ts";

type Status = "idle" | "loading" | "done" | "error" | "limit";

/** The home page's search over the open sources: a few results here, the rest in the Library. */
export function HomeSearch() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const inputId = useId();
  const headingId = useId();
  const [query, setQuery] = useState("");
  const [searched, setSearched] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [items, setItems] = useState<PreviewItem[]>([]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const words = query.trim();
    if (words.length < 2 || status === "loading") return;
    setStatus("loading");
    setItems([]);
    try {
      const result = await previewExternalContent(words, lang);
      setItems(result.items);
      setSearched(words);
      setStatus(result.limit ? "limit" : "done");
    } catch {
      setStatus("error");
    }
  };

  const message = status === "loading" ? t("home.search.searching")
    : status === "error" ? t("home.search.error")
    : status === "limit" ? t("home.search.limit")
    : status === "done" ? (items.length ? t("home.search.count").replace("{count}", String(items.length)) : t("home.search.none"))
    : "";

  return (
    <section className="px-4 pb-16" aria-labelledby={headingId}>
      <div className="mx-auto max-w-3xl">
        <h2 id={headingId} className="type-heading mb-3 text-center">{t("home.search.title")}</h2>
        <p className="mb-5 text-center text-muted-foreground">{t("home.search.intro")}</p>
        <form role="search" onSubmit={submit} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium">{t("home.search.label")}</label>
            <Input id={inputId} type="search" value={query} onChange={(e) => setQuery(e.target.value)} maxLength={200} minLength={2} required dir="auto" />
          </div>
          <Button type="submit" className="gap-1.5" aria-disabled={status === "loading"}>
            {status === "loading" ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Search className="h-4 w-4" aria-hidden="true" />}
            {t("home.search.button")}
          </Button>
        </form>
        <p role="status" aria-live="polite" className="mt-3 min-h-5 text-sm">{message}</p>
        {items.length > 0 && (
          <>
            <ul className="mt-2 space-y-3">
              {items.map((item) => (
                <li key={item.id} className="rounded-lg border border-border bg-card p-4">
                  <h3 className="font-semibold" dir="auto">
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">{item.title}</a>
                  </h3>
                  {item.description && <p className="mt-1 text-sm text-muted-foreground" dir="auto">{item.description}</p>}
                  <p className="mt-1 text-xs text-muted-foreground">{[item.source, item.license].filter(Boolean).join(" · ")}</p>
                </li>
              ))}
            </ul>
            <p className="mt-4 text-center text-sm">
              <Link to={user ? `/library/open-sources?q=${encodeURIComponent(searched)}` : "/pricing"} className="font-medium text-primary underline underline-offset-2">
                {t(user ? "home.search.all" : "home.search.plans")}
              </Link>
            </p>
          </>
        )}
      </div>
    </section>
  );
}
