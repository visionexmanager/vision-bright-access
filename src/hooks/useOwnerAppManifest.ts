import { useEffect } from "react";

/**
 * On admin pages, "Install app" offers the owner's control app (its own name,
 * opening on the control centre) instead of the public Visionex app.
 */
export function useOwnerAppManifest(active: boolean): void {
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!active || !link) return;
    const previous = link.getAttribute("href");
    link.setAttribute("href", "/owner.webmanifest");
    return () => {
      if (previous) link.setAttribute("href", previous);
    };
  }, [active]);
}
