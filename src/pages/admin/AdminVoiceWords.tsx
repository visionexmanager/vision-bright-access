import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle, XCircle } from "lucide-react";
import { toast } from "sonner";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { useLanguage } from "@/contexts/LanguageContext";
import { supabase } from "@/integrations/supabase/client";

type Report = { id: string; dialect: string; word: string; how: string; audio: string | null };

/** The same word in the same dialect is one decision, however many sent it. */
function group(rows: Report[]) {
  const groups = new Map<string, Report[]>();
  for (const row of rows) {
    const key = `${row.dialect}\n${row.word}`;
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return [...groups.values()].sort((a, b) => b.length - a.length);
}

/** Words Visionex Voice buyers say are pronounced wrong. */
export default function AdminVoiceWords() {
  const { t } = useLanguage();
  const queryClient = useQueryClient();
  const queryKey = ["voice-words", "pending"];

  const { data: rows = [], isLoading, error } = useQuery({
    queryKey,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("voice_words")
        .select("id, dialect, word, how, audio")
        .eq("status", "pending")
        .order("created_at")
        .limit(200);
      if (error) throw error;
      return data;
    },
  });

  const review = useMutation({
    mutationFn: async ({ id, approve }: { id: string; approve: boolean }) => {
      const { data, error } = await supabase.rpc("voice_review_word", { _id: id, _approve: approve });
      if (error) throw error;
      if (!(data as { ok?: boolean })?.ok) throw new Error(t("admin.voiceWords.error"));
    },
    onSuccess: () => {
      toast.success(t("admin.voiceWords.saved"));
      return queryClient.invalidateQueries({ queryKey });
    },
    onError: () => toast.error(t("admin.voiceWords.error")),
  });

  const groups = group(rows);

  return (
    <Layout>
      <section className="mx-auto max-w-3xl space-y-4 px-4 py-10" aria-labelledby="voice-words-heading">
        <div className="flex items-center gap-3">
          <Button asChild variant="ghost" size="icon">
            <Link to="/admin" aria-label={t("admin.voiceWords.back")}><ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" /></Link>
          </Button>
          <h1 id="voice-words-heading" className="text-2xl font-bold">{t("admin.dashboard.card.voiceWords.title")}</h1>
        </div>

        {isLoading && <p role="status">{t("admin.voiceWords.loading")}</p>}
        {error && <p role="alert" className="text-destructive">{t("admin.voiceWords.error")}</p>}
        {!isLoading && !error && groups.length === 0 && <p role="status">{t("admin.voiceWords.empty")}</p>}

        <ul className="space-y-3">
          {groups.map((reports) => {
            const [first] = reports;
            return (
              <li key={first.id}>
                <Card>
                  <CardContent className="space-y-3 p-4">
                    <h2 className="text-xl font-semibold" dir="auto">{first.word}</h2>
                    <p className="text-sm text-muted-foreground">
                      <span dir="ltr">{first.dialect}</span> · {t("admin.voiceWords.senders").replace("{count}", String(reports.length))}
                    </p>
                    {reports.map((report) => (
                      <div key={report.id} className="space-y-2">
                        {report.how && <p dir="auto">{report.how}</p>}
                        {report.audio && (
                          <audio controls className="w-full" aria-label={`${t("admin.voiceWords.recording")}: ${first.word}`} src={`data:audio/wav;base64,${report.audio}`} />
                        )}
                      </div>
                    ))}
                    <div className="flex gap-2">
                      <Button disabled={review.isPending} onClick={() => review.mutate({ id: first.id, approve: true })} aria-label={`${t("admin.voiceWords.approve")}: ${first.word}`}>
                        <CheckCircle className="me-2 h-4 w-4" aria-hidden="true" />{t("admin.voiceWords.approve")}
                      </Button>
                      <Button variant="outline" disabled={review.isPending} onClick={() => review.mutate({ id: first.id, approve: false })} aria-label={`${t("admin.voiceWords.reject")}: ${first.word}`}>
                        <XCircle className="me-2 h-4 w-4" aria-hidden="true" />{t("admin.voiceWords.reject")}
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      </section>
    </Layout>
  );
}
