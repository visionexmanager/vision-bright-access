import { ReactNode, useEffect, lazy, Suspense, createContext, useContext, useState } from "react";

/* ── Embedded mode — suppresses Navbar/Footer when rendering inside a Sheet ── */
const EmbeddedCtx = createContext(false);
export const EmbeddedLayout = ({ children }: { children: ReactNode }) => (
  <EmbeddedCtx.Provider value={true}>{children}</EmbeddedCtx.Provider>
);
import { Link, useLocation } from "react-router-dom";
import { Navbar } from "./Navbar";
import { NewsletterSubscribe } from "./NewsletterSubscribe";
import { CookieBanner } from "./CookieBanner";
import { InstallAppButton } from "./InstallAppButton";
import { TrialBanner } from "./TrialBanner";
import { useLanguage } from "@/contexts/LanguageContext";
import { useMessageNotifications } from "@/hooks/useMessageNotifications";
import logo from "@/assets/logo.png";
import { AcademyNav } from "@/components/academy/AcademyNav";
import { AdSenseSlot, openConsentPreferences } from "@/features/ads";

import { FOOTER_GROUPS } from "@/components/footerGroups";
import { routeTitle } from "@/lib/routeTitle";

// Lazy-load the AI chat widget — it's a floating button that users open on demand.
// This keeps the Layout chunk lean and defers the react-markdown + voice-chat weight.
const AIChat = lazy(() => import("./AIChat").then((m) => ({ default: m.AIChat })));

// The title index.html ships, and the last one derived from a page heading.
const DEFAULT_TITLE = typeof document !== "undefined" ? document.title : "";
let lastDerivedTitle: string | null = null;


export function Layout({ children }: { children: ReactNode }) {
  const { t } = useLanguage();
  const { pathname } = useLocation();
  const isEmbedded = useContext(EmbeddedCtx);
  const [routeAnnouncement, setRouteAnnouncement] = useState("");
  useMessageNotifications();

  useEffect(() => {
    if (isEmbedded) return;
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
    document.getElementById("main-content")?.focus();
  }, [pathname, isEmbedded]);

  useEffect(() => {
    if (isEmbedded) return;
    // A page's own title is set in an effect of its own, and lazy pages render
    // after this one runs, so read the title once the route has settled.
    const timer = window.setTimeout(() => {
      if (pathname === "/") {
        if (lastDerivedTitle && document.title === lastDerivedTitle) document.title = DEFAULT_TITLE;
        lastDerivedTitle = null;
      } else {
        const next = routeTitle(document.title, DEFAULT_TITLE, lastDerivedTitle, document.querySelector("main h1")?.textContent);
        if (next) {
          document.title = next;
          lastDerivedTitle = next;
        }
      }
      setRouteAnnouncement(`${t("nav.mainContent") || "Main content"}: ${document.title}`);
    }, 350);
    return () => window.clearTimeout(timer);
  }, [pathname, isEmbedded, t]);

  /* In embedded mode (inside LegalCenter Sheet) — render content only */
  if (isEmbedded) return <>{children}</>;

  return (
    <div className="min-h-screen flex flex-col">
      <a href="#main-content" className="skip-link" aria-label={t("nav.skipToContent")}>
        {t("nav.skipToContent")}
      </a>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {routeAnnouncement}
      </div>
      <Navbar />
      <TrialBanner />
      {pathname.startsWith("/academy") && <AcademyNav />}
      <main id="main-content" tabIndex={-1} aria-label={t("nav.mainContent") || "Main content"} className="flex-1 animate-page-in">
        {children}
      </main>

      <AdSenseSlot />

      <footer className="bg-card" role="contentinfo">
        {/* Top gradient bar — strong brand anchor */}
        <div className="h-0.5 bg-gradient-to-r from-transparent via-primary to-transparent" aria-hidden="true" />

        <div className="section-container py-12">
          {!pathname.startsWith("/newsletter/preferences") && <NewsletterSubscribe />}

          {/* Sitemap columns */}
          <div className="mt-10 grid gap-10 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            {/* Brand */}
            <div className="sm:col-span-2 lg:col-span-3 xl:col-span-1">
              <Link to="/" className="inline-block mb-3" aria-label="VisionEx home">
                <img
                  src={logo}
                  alt="VisionEx logo"
                  className="h-11 w-auto object-contain"
                  width={240}
                  height={160}
                />
              </Link>
              <p className="text-sm text-muted-foreground leading-relaxed max-w-[22ch]">
                {t("footer.brandDesc")}
              </p>
            </div>

            {FOOTER_GROUPS.map((group) => (
              <nav key={group.id} aria-labelledby={`footer-${group.id}-heading`}>
                <h2 id={`footer-${group.id}-heading`} className="mb-4 text-xs font-bold uppercase tracking-widest text-muted-foreground">{t(group.headingKey)}</h2>
                <ul className="space-y-2.5">
                  {group.links.map((l) => (
                    <li key={l.to}>
                      <Link to={l.to} className="text-sm text-muted-foreground hover:text-foreground hover:translate-x-0.5 transition-all inline-block py-0.5">
                        {t(l.labelKey)}
                      </Link>
                    </li>
                  ))}
                </ul>
              </nav>
            ))}
          </div>

          <div className="mt-10 flex justify-center sm:justify-start">
            <InstallAppButton />
          </div>

          {/* Bottom bar */}
          <div className="mt-10 border-t border-border/40 pt-6 flex flex-col items-center gap-3 sm:flex-row sm:justify-between">
            <div className="flex flex-wrap items-center justify-center gap-4">
              <Link to="/legal" className="inline-flex min-h-6 items-center text-xs font-semibold text-primary hover:text-primary/80 transition-colors">
                {t("footer.link.legalCenter")} →
              </Link>
              <Link to="/terms-of-use" className="inline-flex min-h-6 items-center text-xs font-semibold text-primary hover:text-primary/80 transition-colors">
                {t("footer.link.termsOfUse")}
              </Link>
              <Link to="/refund-policy" className="inline-flex min-h-6 items-center text-xs font-semibold text-primary hover:text-primary/80 transition-colors">
                {t("footer.link.refundPolicy")}
              </Link>
              <button
                type="button"
                onClick={openConsentPreferences}
                className="inline-flex min-h-6 items-center text-xs font-semibold text-primary hover:text-primary/80 transition-colors"
              >
                {t("cookie.label")}
              </button>
            </div>
            <small className="text-xs text-muted-foreground">
              {t("footer.text").replace("{year}", new Date().getFullYear().toString())}
            </small>
          </div>
        </div>
      </footer>

      <Suspense fallback={null}>
        <AIChat />
      </Suspense>
      <CookieBanner />
    </div>
  );
}
