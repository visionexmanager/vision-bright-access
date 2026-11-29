import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  MAX_VERSES_CHARS,
  MONTAGE_FILE_LIMITS,
  renderMontage,
  type MontageSettings,
} from "@/services/montage/montageClient";

// Native form controls on purpose: radios in a fieldset, labelled file inputs and
// a real submit button are what every screen reader already knows how to use.

const field = "w-full rounded-md border border-input bg-background p-3 text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";

const START: MontageSettings = {
  output: "mp3", style: "calm", level: "normal", shape: "portrait", intro: "", denoise: false,
};

export default function MontageStudio() {
  const { t } = useLanguage();
  const { user } = useAuth();
  const m = (key: string) => t(`montage.${key}`);

  const [settings, setSettings] = useState<MontageSettings>(START);
  const [voice, setVoice] = useState<File | null>(null);
  const [music, setMusic] = useState<File | null>(null);
  const [picture, setPicture] = useState<File | null>(null);
  const [verses, setVerses] = useState("");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ url: string; output: "mp3" | "mp4" } | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);

  const set = <K extends keyof MontageSettings>(key: K, value: MontageSettings[K]) =>
    setSettings((current) => ({ ...current, [key]: value }));

  // The old file is released when a new one replaces it, and when the page closes.
  useEffect(() => {
    if (!result) return;
    resultHeading.current?.focus();
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (working) return;
    setError("");
    if (!voice || !music) return setError(m("errMissing"));
    const video = settings.output === "mp4";
    if (
      voice.size > MONTAGE_FILE_LIMITS.voice || music.size > MONTAGE_FILE_LIMITS.music ||
      (video && picture && picture.size > MONTAGE_FILE_LIMITS.picture)
    ) return setError(m("errTooBig"));

    setWorking(true);
    const outcome = await renderMontage({ voice, music, picture, verses }, settings);
    setWorking(false);
    if (outcome.ok === true) setResult({ url: URL.createObjectURL(outcome.blob), output: settings.output });
    else setError(m(outcome.error));
  };

  const radios = <K extends "style" | "output" | "level" | "shape">(
    name: K, legend: string, options: Array<[MontageSettings[K], string]>,
  ) => (
    <fieldset className="space-y-2">
      <legend className="font-semibold">{legend}</legend>
      <div className="flex flex-wrap gap-4">
        {options.map(([value, label]) => (
          <label key={value} className="flex min-h-11 items-center gap-2">
            <input
              type="radio" name={name} value={value} className="h-5 w-5"
              checked={settings[name] === value} onChange={() => set(name, value)}
            />
            <span>{label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );

  const file = (id: string, label: string, hint: string, accept: string, pick: (f: File | null) => void) => (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-semibold">{label}</label>
      <p id={`${id}-hint`} className="text-sm text-muted-foreground">{hint}</p>
      <input
        id={id} type="file" accept={accept} aria-describedby={`${id}-hint`} className={field}
        onChange={(e) => pick(e.target.files?.[0] ?? null)}
      />
    </div>
  );

  return (
    <Layout>
      <div className="mx-auto max-w-2xl space-y-6 px-4 py-8">
        <header className="space-y-2">
          <h1 className="text-3xl font-bold">{m("title")}</h1>
          <p className="text-muted-foreground">{m("intro")}</p>
          {!user && (
            <p>
              <Link to="/login" className="underline">{m("errSignIn")}</Link>
            </p>
          )}
        </header>

        <form onSubmit={submit} className="space-y-6" noValidate>
          {file("montage-voice", m("voice"), m("voiceHint"), "audio/*,video/mp4", setVoice)}
          {file("montage-music", m("music"), m("musicHint"), "audio/*", setMusic)}
          {radios("style", m("style"), [["calm", m("calm")], ["emotional", m("emotional")], ["powerful", m("powerful")]])}
          {radios("level", m("level"), [["low", m("softer")], ["normal", m("normal")], ["high", m("louder")]])}

          <div className="space-y-2">
            <label htmlFor="montage-intro" className="block font-semibold">{m("leadIn")}</label>
            <select
              id="montage-intro" className={field} value={settings.intro}
              onChange={(e) => set("intro", e.target.value as MontageSettings["intro"])}
            >
              <option value="">{m("auto")}</option>
              {["0", "3", "5", "8", "12"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </div>

          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox" className="h-5 w-5" checked={settings.denoise}
              onChange={(e) => set("denoise", e.target.checked)}
            />
            <span>{m("denoise")}</span>
          </label>

          {radios("output", m("output"), [["mp3", m("audio")], ["mp4", m("video")]])}

          {/* Hidden rather than unmounted, so a chosen picture survives a change of mind. */}
          <div className="space-y-6" hidden={settings.output !== "mp4"}>
            {file("montage-picture", m("picture"), m("pictureHint"), "image/jpeg,image/png", setPicture)}
            {radios("shape", m("shape"), [["portrait", m("portrait")], ["square", m("square")], ["landscape", m("landscape")]])}
            <div className="space-y-2">
              <label htmlFor="montage-verses" className="block font-semibold">{m("verses")}</label>
              <p id="montage-verses-hint" className="text-sm text-muted-foreground">{m("versesHint")}</p>
              <textarea
                id="montage-verses" dir="auto" rows={8} maxLength={MAX_VERSES_CHARS} className={field}
                aria-describedby="montage-verses-hint" value={verses} onChange={(e) => setVerses(e.target.value)}
              />
            </div>
          </div>

          {/* aria-disabled keeps focus on the button while the work runs. */}
          <Button type="submit" size="lg" className="w-full" aria-disabled={working}>
            {working ? m("working") : m("submit")}
          </Button>
          <p role="status" className="text-center">{working ? m("working") : result ? m("ready") : ""}</p>
          {error && <p role="alert" className="font-medium text-destructive">{error}</p>}
        </form>

        {result && (
          <section aria-labelledby="montage-result" className="space-y-4 rounded-lg border border-border p-4">
            <h2 id="montage-result" ref={resultHeading} tabIndex={-1} className="text-xl font-semibold">
              {m("ready")}
            </h2>
            {result.output === "mp3"
              ? <audio controls src={result.url} className="w-full" aria-label={m("ready")} />
              : <video controls src={result.url} className="max-h-[70vh] w-full" aria-label={m("ready")} />}
            <Button asChild>
              <a href={result.url} download={`visionex-montage.${result.output}`}>{m("download")}</a>
            </Button>
          </section>
        )}
      </div>
    </Layout>
  );
}
