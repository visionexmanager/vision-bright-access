import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { AcademyUniversityRow } from "@/lib/types/academy-modules";

export const universitiesKey = ["academy", "universities"] as const;

export async function fetchUniversities(): Promise<AcademyUniversityRow[]> {
  const { data, error } = await supabase.from("academy_universities").select("*").order("name").limit(1000);
  if (error) throw error;
  return data ?? [];
}

export function useUniversities() {
  return useQuery({ queryKey: universitiesKey, queryFn: fetchUniversities, staleTime: 10 * 60 * 1000 });
}

export async function createUniversity(data: Partial<AcademyUniversityRow> & { name: string }): Promise<void> {
  const { error } = await supabase.from("academy_universities").insert(data);
  if (error) throw error;
}

export async function deleteUniversity(id: string): Promise<void> {
  const { error } = await supabase.from("academy_universities").delete().eq("id", id);
  if (error) throw error;
}
