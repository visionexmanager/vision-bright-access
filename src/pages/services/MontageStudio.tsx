import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import {
  MAX_CAPTION_CHARS,
  MAX_VERSES_CHARS,
  MONTAGE_KINDS,
  checkMontageFiles,
  renderMontage,
  type MontageKind,
  type MontageMoment,
  type MontageSettings,
} from "@/services/montage/montageClient";
import { describeClip } from "@/services/montage/montageDescribe";

// Native form controls on purpose: radios in a fieldset, labelled file inputs and
// a real submit button are what every screen reader already knows how to use.
// The order of the files is the order of the montage, so each list can be
// reordered with named buttons, and every change is said aloud.

const field = "w-full rounded-md border border-input bg-background p-3 text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring";

const START: MontageSettings = {
  output: "mp3", style: "calm", level: "normal", shape: "portrait", intro: "", sound: "",
  transition: "fade", motion: "gentle", weather: "none", denoise: false, voicefx: "auto", fx: "none", look: "none",
  length: "0", captions: "speech", ready: false,
};

type ListName = "voices" | "music" | "clips";

interface Entry {
  id: number;
  file: File;
}

interface Result {
  url: string;
  output: "mp3" | "mp4";
  moments: Array<MontageMoment & { name: string }>;
  repeated: boolean;
  /** This was the free week's one try of its kind. */
  trial?: boolean;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

export default function MontageStudio() {
  const { t, lang } = useLanguage();
  const { user } = useAuth();
  const m = (key: string) => t(`montage.${key}`);
  const say = (key: string, values: Record<string, string | number>) =>
    Object.entries(values).reduce((text, [name, value]) => text.replace(`{${name}}`, String(value)), m(key));

  const [settings, setSettings] = useState<MontageSettings>(START);
  const [kind, setKind] = useState<MontageKind>("free");
  const [lists, setLists] = useState<Record<ListName, Entry[]>>({ voices: [], music: [], clips: [] });
  const [verses, setVerses] = useState("");
  const [title, setTitle] = useState("");
  const [credit, setCredit] = useState("");
  const [working, setWorking] = useState(false);
  // The studio is rendering somebody else's: this one is waiting for its turn.
  const [waiting, setWaiting] = useState(false);
  // A long one is made in the background: said so that nobody thinks it stuck.
  const [long, setLong] = useState(false);
  // Leaving the page ends the wait, and with it the upload that would follow.
  const leaving = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    leaving.current = controller;
    return () => controller.abort();
  }, []);
  const [error, setError] = useState("");
  // Said beside the way to subscribe, whenever the free try is used up.
  const [trialUsed, setTrialUsed] = useState(false);
  // By the file's own id, so that a description moves with its file.
  const [described, setDescribed] = useState<Record<number, string>>({});
  const [describing, setDescribing] = useState(false);
  const [change, setChange] = useState("");
  const [result, setResult] = useState<Result | null>(null);
  const resultHeading = useRef<HTMLHeadingElement>(null);
  const nextId = useRef(1);
  const refocus = useRef("");

  const set = <K extends keyof MontageSettings>(key: K, value: MontageSettings[K]) =>
    setSettings((current) => ({ ...current, [key]: value }));

  // A kind sets where the effects start; each can still be changed below.
  const chooseKind = (next: MontageKind) => {
    setKind(next);
    setSettings((current) => ({
      ...current,
      voicefx: START.voicefx, fx: START.fx, look: START.look, transition: START.transition, length: START.length,
      ...MONTAGE_KINDS[next].starts,
      captions: next === "explainer" ? "scenes" : "speech",
    }));
  };
  const kindWords = (part: "Hint" | "Titles" | "Lines") =>
    kind === "free" ? "" : m(`${MONTAGE_KINDS[kind].name}${part}`);

  // Only what the chosen files can use is asked about.
  const hasVoice = lists.voices.length > 0;
  const ownMusic = lists.music.length > 0;
  const hasClips = lists.clips.length > 0;
  // Ready music is only offered when none was chosen, and needs something to lie under.
  const hasMusic = ownMusic || (settings.ready && (hasVoice || hasClips));
  const hasVideo = lists.clips.some((entry) => entry.file.type.startsWith("video/"));
  const hasPhoto = lists.clips.some((entry) => entry.file.type.startsWith("image/"));
  // Pictures with nothing to hear can only be a video.
  const silentPictures = hasClips && !hasVoice && !ownMusic && !hasVideo;
  // Without a picture or a video the result is audio, and a video is never mentioned.
  const output = !hasClips ? "mp3" : silentPictures ? "mp4" : settings.output;
  const scenes = output === "mp4" && lists.clips.length > 1;
  // A choice that stopped applying is neither shown nor sent.
  const effects = {
    voicefx: !hasVoice || (!hasMusic && settings.voicefx === "none") ? "auto" : settings.voicefx,
    fx: !scenes && settings.fx === "whoosh" ? "none" : settings.fx,
    look: hasClips ? settings.look : "none",
    weather: hasClips ? settings.weather : "none",
  } satisfies Partial<MontageSettings>;
  // A recording decides the length itself.
  const asksLength = MONTAGE_KINDS[kind].asksLength && !hasVoice && (hasMusic || hasClips);

  // The old file is released when a new one replaces it, and when the page closes.
  useEffect(() => {
    if (!result) return;
    resultHeading.current?.focus();
    return () => URL.revokeObjectURL(result.url);
  }, [result]);

  // Moving a row moves its buttons, which can drop the focus that was on one.
  useEffect(() => {
    if (!refocus.current) return;
    document.getElementById(refocus.current)?.focus();
    refocus.current = "";
  }, [lists]);

  const add = (name: ListName, files: FileList | null) => {
    const added = Array.from(files ?? []).map((file) => ({ id: nextId.current++, file }));
    if (added.length) setLists((current) => ({ ...current, [name]: [...current[name], ...added] }));
  };

  const move = (name: ListName, from: number, to: number, button: string) => {
    if (to < 0 || to >= lists[name].length) return;
    const next = [...lists[name]];
    const [entry] = next.splice(from, 1);
    next.splice(to, 0, entry);
    refocus.current = button;
    setLists({ ...lists, [name]: next });
    setChange(say("moved", { name: entry.file.name, n: to + 1 }));
  };

  const remove = (name: ListName, entry: Entry) => {
    refocus.current = `montage-${name}`;
    setLists({ ...lists, [name]: lists[name].filter((other) => other.id !== entry.id) });
    setChange(say("removed", { name: entry.file.name }));
  };

  // One at a time, and only files not described yet: each one counts.
  const describeAll = async () => {
    if (describing) return;
    setDescribing(true);
    setError("");
    setChange(m("describing"));
    let refused = "";
    for (const entry of lists.clips) {
      if (described[entry.id]) continue;
      const outcome = await describeClip(entry.file, lang);
      if (outcome.ok !== true) {
        refused = m(outcome.error);
        break;
      }
      setDescribed((current) => ({ ...current, [entry.id]: outcome.text ?? m("noDescription") }));
    }
    setDescribing(false);
    setError(refused);
    setChange(refused ? "" : m("describedDone"));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (working) return;
    setError("");
    const files = {
      voices: lists.voices.map((e) => e.file),
      music: lists.music.map((e) => e.file),
      clips: lists.clips.map((e) => e.file),
      verses, title, credit,
    };
    const refused = checkMontageFiles(files, output);
    if (refused) return setError(m(refused));

    setWorking(true);
    const outcome = await renderMontage(files, {
      ...settings, ...effects, output, length: asksLength ? settings.length : "0",
    }, {
      onWaiting: () => setWaiting(true),
      onLong: () => { setWaiting(false); setLong(true); },
      signal: leaving.current.signal,
    });
    setWorking(false);
    setWaiting(false);
    setLong(false);
    setTrialUsed(outcome.ok !== true && outcome.error === "errTrialUsed");
    if (outcome.ok !== true) return setError(m(outcome.error));
    setResult({
      trial: outcome.trial,
      url: URL.createObjectURL(outcome.blob),
      output,
      repeated: outcome.repeated,
      moments: outcome.timeline.map((moment) => ({
        ...moment,
        name: (outcome.sent[moment.index - 1] as File | undefined)?.name ?? String(moment.index),
      })),
    });
  };

  const radios = <K extends "style" | "output" | "level" | "shape" | "sound">(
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

  const files = (name: ListName, label: string, hint: string, accept: string) => (
    <div className="space-y-2">
      <label htmlFor={`montage-${name}`} className="block font-semibold">{label}</label>
      <p id={`montage-${name}-hint`} className="text-sm text-muted-foreground">{hint}</p>
      <input
        id={`montage-${name}`} type="file" multiple accept={accept}
        aria-describedby={`montage-${name}-hint`} className={field}
        // Emptied after each choice, so that choosing adds and the same file can be added again.
        onChange={(e) => { add(name, e.target.files); e.target.value = ""; }}
      />
      {lists[name].length > 0 && (
        <ol aria-label={label} className="list-inside list-decimal space-y-2">
          {lists[name].map((entry, i) => (
            <li key={entry.id} className="rounded-md border border-border p-2">
              <span dir="auto" className="break-all">{entry.file.name}</span>
              {described[entry.id] && (
                <span dir="auto" className="block text-sm text-muted-foreground">{described[entry.id]}</span>
              )}
              <span className="ms-2 inline-flex gap-1 align-middle">
                <Button
                  type="button" variant="outline" size="icon" id={`montage-${entry.id}-up`}
                  aria-label={say("moveUp", { name: entry.file.name })} aria-disabled={i === 0}
                  onClick={() => move(name, i, i - 1, `montage-${entry.id}-up`)}
                >
                  <ArrowUp aria-hidden="true" />
                </Button>
                <Button
                  type="button" variant="outline" size="icon" id={`montage-${entry.id}-down`}
                  aria-label={say("moveDown", { name: entry.file.name })} aria-disabled={i === lists[name].length - 1}
                  onClick={() => move(name, i, i + 1, `montage-${entry.id}-down`)}
                >
                  <ArrowDown aria-hidden="true" />
                </Button>
                <Button
                  type="button" variant="outline" size="icon"
                  aria-label={say("remove", { name: entry.file.name })} onClick={() => remove(name, entry)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );

  const line = (id: string, label: string, value: string, change_: (v: string) => void, hint?: string) => (
    <div className="space-y-2">
      <label htmlFor={id} className="block font-semibold">{label}</label>
      <input
        id={id} type="text" dir="auto" maxLength={MAX_CAPTION_CHARS} className={field} aria-describedby={hint}
        value={value} onChange={(e) => change_(e.target.value)}
      />
    </div>
  );

  const choose = <K extends "voicefx" | "fx" | "look" | "transition" | "motion" | "weather">(
    name: K, label: string, options: Array<[MontageSettings[K], string]>,
  ) => (
    <div className="space-y-2">
      <label htmlFor={`montage-${name}`} className="block font-semibold">{label}</label>
      <select
        id={`montage-${name}`} className={field} value={{ ...settings, ...effects }[name]}
        onChange={(e) => set(name, e.target.value as MontageSettings[K])}
      >
        {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
      </select>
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
          <div className="space-y-2">
            <label htmlFor="montage-kind" className="block font-semibold">{m("askKind")}</label>
            <select
              id="montage-kind" className={field} value={kind}
              onChange={(e) => chooseKind(e.target.value as MontageKind)}
            >
              {(Object.keys(MONTAGE_KINDS) as MontageKind[]).map((id) => (
                <option key={id} value={id}>{m(MONTAGE_KINDS[id].name)}</option>
              ))}
            </select>
          </div>

          {files("voices", m("voice"), `${m("voiceHint")} ${kindWords("Hint")}`.trim(), "audio/*,video/mp4")}
          {files("music", m("music"), m("musicHint"), "audio/*")}
          {!ownMusic && (
            <div className="space-y-1">
              <label className="flex min-h-11 items-center gap-2">
                <input
                  type="checkbox" className="h-5 w-5" checked={settings.ready}
                  aria-describedby="montage-ready-hint" onChange={(e) => set("ready", e.target.checked)}
                />
                <span>{m("readyMusic")}</span>
              </label>
              <p id="montage-ready-hint" className="text-sm text-muted-foreground">{m("readyMusicHint")}</p>
            </div>
          )}
          {files("clips", m("clips"), m("clipsHint"), "image/jpeg,image/png,video/mp4,video/quicktime,video/webm")}
          {hasClips && (
            <div className="space-y-2">
              <p id="montage-describe-hint" className="text-sm text-muted-foreground">{m("describeHint")}</p>
              {/* aria-disabled keeps focus on the button while the work runs. */}
              <Button
                type="button" variant="outline" aria-disabled={describing}
                aria-describedby="montage-describe-hint" onClick={describeAll}
              >
                {describing ? m("describing") : m("describeAll")}
              </Button>
            </div>
          )}
          <p role="status" className="sr-only">{change}</p>

          {hasMusic && radios("style", m("style"), [["calm", m("calm")], ["emotional", m("emotional")], ["powerful", m("powerful")]])}
          {hasMusic && (hasVoice || hasVideo) &&
            radios("level", m("level"), [["low", m("softer")], ["normal", m("normal")], ["high", m("louder")]])}
          {hasVideo &&
            radios("sound", m("soundTitle"), [["", m("auto")], ["off", m("soundOff")], ["low", m("soundLow")], ["full", m("soundFull")]])}

          {hasMusic && hasVoice && (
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
          )}

          {hasVoice && (
            <label className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox" className="h-5 w-5" checked={settings.denoise}
                onChange={(e) => set("denoise", e.target.checked)}
              />
              <span>{m("denoise")}</span>
            </label>
          )}

          {(hasVoice || hasMusic || hasClips) && (
            <fieldset className="space-y-4">
              <legend className="font-semibold">{m("effects")}</legend>
              {hasVoice && choose("voicefx", m("fxVoiceMenu"), [
                ["auto", hasMusic ? m("fxAuto") : m("fxNone")],
                ...(hasMusic ? [["none", m("fxNone")] as ["none", string]] : []),
                ["room", m("voiceRoom")], ["hall", m("voiceHall")], ["warm", m("voiceWarm")],
                ["clear", m("voiceClear")], ["radio", m("voiceRadio")],
              ])}
              {choose("fx", m("fxSoundMenu"), [
                ["none", m("fxNone")], ["chime", m("soundChime")],
                ...(scenes ? [["whoosh", m("soundWhoosh")] as ["whoosh", string]] : []),
                ["rain", m("soundRain")], ["waves", m("soundWaves")],
              ])}
              {hasClips && output === "mp4" && choose("look", m("fxLookMenu"), [
                ["none", m("fxNone")], ["warm", m("lookWarm")], ["bw", m("lookBw")], ["vintage", m("lookVintage")],
                ["cinema", m("lookCinema")], ["vivid", m("lookVivid")],
              ])}
            </fieldset>
          )}

          {asksLength && (
            <div className="space-y-2">
              <label htmlFor="montage-length" className="block font-semibold">{m("askLength")}</label>
              <select
                id="montage-length" className={field} value={settings.length}
                onChange={(e) => set("length", e.target.value as MontageSettings["length"])}
              >
                {([["0", "lenAuto"], ["15", "len15"], ["30", "len30"], ["60", "len60"]] as const).map(
                  ([value, key]) => <option key={value} value={value}>{m(key)}</option>,
                )}
              </select>
            </div>
          )}

          {hasClips && !silentPictures && radios("output", m("output"), [["mp3", m("audio")], ["mp4", m("video")]])}

          {/* Hidden rather than unmounted, so what was typed survives a change of mind. */}
          <div className="space-y-6" hidden={output !== "mp4"}>
            {radios("shape", m("shape"), [["portrait", m("portrait")], ["square", m("square")], ["landscape", m("landscape")]])}
            {scenes && choose("transition", m("transition"), [
              ["fade", m("fade")], ["white", m("transWhite")], ["black", m("transBlack")],
              ["slide", m("transSlide")], ["circle", m("transCircle")], ["cut", m("cut")],
            ])}
            {hasPhoto && choose("motion", m("fxMotionMenu"), [
              ["gentle", m("motionGentle")], ["lively", m("motionLively")], ["still", m("motionStill")],
            ])}
            {hasClips && choose("weather", m("fxWeatherMenu"), [
              ["none", m("fxNone")], ["rain", m("weatherRain")], ["snow", m("weatherSnow")],
            ])}
            {kind !== "free" && <p id="montage-titles-hint" className="text-sm text-muted-foreground">{kindWords("Titles")}</p>}
            {line("montage-title-text", m("heading"), title, setTitle, kind === "free" ? undefined : "montage-titles-hint")}
            {line("montage-credit", m("credit"), credit, setCredit, kind === "free" ? undefined : "montage-titles-hint")}
            <div className="space-y-2">
              <label htmlFor="montage-verses" className="block font-semibold">{m("verses")}</label>
              <p id="montage-verses-hint" className="text-sm text-muted-foreground">
                {kind === "free" ? m("versesHint") : kindWords("Lines")}
                {hasVoice && kind !== "explainer" ? ` ${m("versesTiming")}` : ""}
              </p>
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
          <p role="status" className="text-center">{working ? m(long ? "longRender" : waiting ? "waitingTurn" : "working") : result ? m("ready") : ""}</p>
          {error && <p role="alert" className="font-medium text-destructive">{error}</p>}
          {error && trialUsed && (
            <p><Link to="/pricing" className="underline">{m("subscribe")}</Link></p>
          )}
        </form>

        {result && (
          <section aria-labelledby="montage-result" className="space-y-4 rounded-lg border border-border p-4">
            <h2 id="montage-result" ref={resultHeading} tabIndex={-1} className="text-xl font-semibold">
              {m("ready")}
            </h2>
            {result.output === "mp3"
              ? <audio controls src={result.url} className="w-full" aria-label={m("ready")} />
              : <video controls src={result.url} className="max-h-[70vh] w-full" aria-label={m("ready")} />}
            {result.trial && (
              <p role="status">
                {m("trialDone")} <Link to="/pricing" className="underline">{m("subscribe")}</Link>
              </p>
            )}
            <Button asChild>
              <a href={result.url} download={`visionex-montage.${result.output}`}>{m("download")}</a>
            </Button>
            {result.moments.length > 0 && (
              <div className="space-y-2">
                <h3 className="font-semibold">{m("report")}</h3>
                {result.repeated && <p>{m("repeated")}</p>}
                <ol className="list-inside list-decimal space-y-1">
                  {result.moments.map((moment, i) => (
                    <li key={i} dir="auto">
                      {say("reportRow", {
                        kind: m(moment.kind === "video" ? "video" : "photo"),
                        name: moment.name, from: clock(moment.start), seconds: moment.seconds,
                      })}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </section>
        )}
      </div>
    </Layout>
  );
}
