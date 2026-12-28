/**
 * Academy universities: the directory itself is in the database
 * (services/academy/universities.ts). Favourites, views and reviews are still
 * per browser.
 */

import type { AcademyUniversityRow } from "@/lib/types/academy-modules";
import type { AcademyUniversityReviewRow } from "@/lib/types/academy-university";
import { readJSON, writeJSON } from "../storage/localStorageUtils";

const FAVORITES_KEY = "academy:favorite-universities";
const VIEWS_KEY = "academy:university-views";
const REVIEWS_KEY = "academy:university-reviews";

export interface LocalUniversityFilters {
  query?: string;
  country?: string;
  program?: string;
  sort?: "ranking" | "name" | "new";
}

export function filterUniversities(list: AcademyUniversityRow[], filters: LocalUniversityFilters = {}): AcademyUniversityRow[] {
  let results = list;

  if (filters.query?.trim()) {
    const q = filters.query.trim().toLowerCase();
    results = results.filter((u) => u.name.toLowerCase().includes(q) || (u.name_en ?? "").toLowerCase().includes(q) || (u.city ?? "").includes(q) || (u.description ?? "").toLowerCase().includes(q));
  }
  if (filters.country) results = results.filter((u) => u.country === filters.country);
  if (filters.program) results = results.filter((u) => u.programs.includes(filters.program!));

  if (filters.sort === "ranking") {
    results = [...results].sort((a, b) => (a.ranking_global ?? Infinity) - (b.ranking_global ?? Infinity));
  } else if (filters.sort === "name") {
    results = [...results].sort((a, b) => a.name.localeCompare(b.name));
  } else if (filters.sort === "new") {
    results = [...results].sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  }
  return results;
}

export function getUniversityCountries(list: AcademyUniversityRow[]): string[] {
  return Array.from(new Set(list.map((u) => u.country))).filter(Boolean).sort((a, b) => a.localeCompare(b, "ar"));
}

export function pickUniversities(list: AcademyUniversityRow[], ids: string[]): AcademyUniversityRow[] {
  return ids.map((id) => list.find((u) => u.id === id)).filter((u): u is AcademyUniversityRow => u !== undefined);
}

// ── Personalization ───────────────────────────────────────────────────────────

export function getFavoriteUniversityIds(userId: string): string[] {
  const all = readJSON<Record<string, string[]>>(FAVORITES_KEY, {});
  return all[userId] ?? [];
}

export function toggleFavoriteUniversityLocal(userId: string, universityId: string): boolean {
  const all = readJSON<Record<string, string[]>>(FAVORITES_KEY, {});
  const current = all[userId] ?? [];
  const isFavorite = current.includes(universityId);
  all[userId] = isFavorite ? current.filter((id) => id !== universityId) : [...current, universityId];
  writeJSON(FAVORITES_KEY, all);
  return !isFavorite;
}

export function recordUniversityViewLocal(userId: string, universityId: string): void {
  const all = readJSON<Record<string, Record<string, string>>>(VIEWS_KEY, {});
  all[userId] = { ...(all[userId] ?? {}), [universityId]: new Date().toISOString() };
  writeJSON(VIEWS_KEY, all);
}

export function getRecentlyViewedUniversityIds(userId: string, limit = 10): string[] {
  const all = readJSON<Record<string, Record<string, string>>>(VIEWS_KEY, {});
  return Object.entries(all[userId] ?? {})
    .sort(([, a], [, b]) => new Date(b).getTime() - new Date(a).getTime())
    .slice(0, limit)
    .map(([id]) => id);
}

// ── Reviews ────────────────────────────────────────────────────────────────────

export function getUniversityReviewsLocal(universityId: string): AcademyUniversityReviewRow[] {
  const all = readJSON<AcademyUniversityReviewRow[]>(REVIEWS_KEY, []);
  return all.filter((r) => r.university_id === universityId);
}

export function addUniversityReviewLocal(userId: string, universityId: string, rating: 1 | 2 | 3 | 4 | 5, comment: string | null): AcademyUniversityReviewRow {
  const all = readJSON<AcademyUniversityReviewRow[]>(REVIEWS_KEY, []);
  const review: AcademyUniversityReviewRow = { id: crypto.randomUUID(), user_id: userId, university_id: universityId, rating, comment, created_at: new Date().toISOString() };
  all.push(review);
  writeJSON(REVIEWS_KEY, all);

  return review;
}
