import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  MAX_READING_CHARS,
  READING_EXTENSIONS,
  checkReading,
  renderReading,
  type Reading,
} from "@/services/audiobook/audiobookClient";

// Native form controls on purpose, as in the montage studio: a labelled file
// input, a text box, radios in fieldsets and one submit button.

const field = "w-full rounded-md border border-input bg-background p-3 text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";

const VOICES = [["kareem", "voiceKareem"], ["clartts", "voiceNarrator"]] as const;
const MUSIC = [["none", "musicNone"], ["calm", "musicCalm"], ["emotional", "musicEmotional"]] as const;

export default function AudiobookStudio() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const a = (key: string) => t(`audiobook.${key}`);

  const [file, setFile] = useState<File | null>(null);
  const [text, setText] = useState("");
  const [voice, setVoice] = useState<Reading["voice"]>("kareem");
  const [music, setMusic] = useState<Reading["music"]>("none");
  const [working, setWorking] = useState(false);
  // The studio is making somebody else's: this one is waiting for its turn.
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState("");
  const [url, setUrl] = useState("");
  const resultHeading = useRef<HTMLHeadingElement>(null);
  // Leaving the page ends the wait.
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);

  // The old file is released when a new one replaces it, and when the page closes.
  useEffect(() => {
    if (!url) return;
    resultHeading.current?.focus();
    return () => URL.revokeObjectURL(url);
  }, [url]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (working) return;
    setError("");
    const refused = checkReading({ file, text });
    if (refused) return setError(t(refused));

    setWorking(true);
    setUrl("");
    const outcome = await renderReading({ file, text, voice, music, language: lang }, {
      onWaiting: () => setWaiting(true),
      onLong: () => setWaiting(false),
      signal: leaving.current.signal,
    });
    if (leaving.current.signal.aborted) return;
    setWorking(false);
    setWaiting(false);
    if (outcome.ok === false) return setError(t(outcome.error));
    setUrl(URL.createObjectURL(outcome.blob));
  };

  const choices = <V extends string>(
    name: string,
    legend: string,
    options: ReadonlyArray<readonly [V, string]>,
    value: V,
    choose: (next: V) => void,
  ) => (
    <fieldset className="space-y-2">
      <legend className="font-semibold">{legend}</legend>
      {options.map(([option, label]) => (
        <label key={option} className="flex items-center gap-3">
          <input type="radio" name={name} checked={value === option} onChange={() => choose(option)} />
          <span>{a(label)}</span>
        </label>
      ))}
    </fieldset>
  );

  return (
    <Layout>
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <h1 className="text-3xl font-bold">{a("title")}</h1>
        <p>{a("intro")}</p>
        {!user && (
          <p><Link to="/login" className="underline">{a("errSignIn")}</Link></p>
        )}

        <form onSubmit={submit} className="space-y-6" noValidate>
          <div className="space-y-2">
            <label htmlFor="audiobook-file" className="block font-semibold">{a("file")}</label>
            <input
              id="audiobook-file" type="file" className={field}
              accept={READING_EXTENSIONS.map((ext) => `.${ext}`).join(",")}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>

          <div className="space-y-2">
            <label htmlFor="audiobook-text" className="block font-semibold">{a("text")}</label>
            <textarea
              id="audiobook-text" dir="auto" rows={8} maxLength={MAX_READING_CHARS} className={field}
              value={text} onChange={(e) => setText(e.target.value)}
            />
          </div>

          {choices<Reading["voice"]>("audiobook-voice", a("voice"), VOICES, voice, setVoice)}
          {choices<Reading["music"]>("audiobook-music", a("music"), MUSIC, music, setMusic)}

          {/* aria-disabled keeps focus on the button while the work runs. */}
          <Button type="submit" size="lg" className="w-full" aria-disabled={working}>
            {a("submit")}
          </Button>
          <p role="status" className="text-center">
            {working ? a(waiting ? "waitingTurn" : "working") : url ? a("ready") : ""}
          </p>
          {error && <p role="alert" className="font-medium text-destructive">{error}</p>}
          {error === t("montage.errNotAllowed") && (
            <p><Link to="/pricing" className="underline">{t("montage.subscribe")}</Link></p>
          )}
        </form>

        {url && (
          <section aria-labelledby="audiobook-result" className="space-y-4 rounded-lg border border-border p-4">
            <h2 id="audiobook-result" ref={resultHeading} tabIndex={-1} className="text-xl font-semibold">
              {a("ready")}
            </h2>
            <audio controls src={url} className="w-full" aria-label={a("ready")} />
            <Button asChild>
              <a href={url} download="visionex-audiobook.mp3">{a("download")}</a>
            </Button>
          </section>
        )}
      </div>
    </Layout>
  );
}
