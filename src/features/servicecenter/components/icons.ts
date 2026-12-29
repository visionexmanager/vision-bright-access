import {
  Briefcase,
  Clapperboard,
  Factory,
  GraduationCap,
  HeartPulse,
  Palette,
  Rocket,
  Sparkles,
  TrendingUp,
  Wrench,
  type LucideIcon,
} from "lucide-react";

/**
 * Icons named by hubs and intents. Listed one by one on purpose: indexing
 * `import * as Icons` pulls the whole lucide library into the page, which
 * meant hundreds of chunk requests before /services could render.
 */
export const SERVICE_ICONS: Record<string, LucideIcon> = {
  Briefcase,
  Clapperboard,
  Factory,
  GraduationCap,
  HeartPulse,
  Palette,
  Rocket,
  Sparkles,
  TrendingUp,
  Wrench,
};
