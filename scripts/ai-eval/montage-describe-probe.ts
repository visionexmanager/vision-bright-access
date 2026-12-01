// How well can the live models describe a montage's pictures in Arabic?
//
// Run before the describe step is built into the montage studio, because the
// answer decides its shape: one call per picture, or one call for a numbered
// sheet of all of them (a twelfth of the cost, if the model keeps the numbers
// straight). A blind sender puts their pictures in order by these sentences, so
// a description filed under the wrong number is worse than no description.
//
// It uses the production function and the production prompt, and only public
// test photographs that the workflow downloads. Unlike the route contracts it
// prints what the models answered: that is the thing being judged, and nothing
// in it comes from a person using Visionex. No key is ever printed.
//
// Run: deno run --allow-env --allow-net --allow-read --allow-write --allow-sys
//      scripts/ai-eval/montage-describe-probe.ts <directory of photographs>

import type { ProviderTarget } from "../../supabase/functions/_shared/aiProvider.ts";
import { montageDescribePrompt, montageSheetPrompt } from "../../supabase/functions/_shared/whatsappMontage.ts";
import { DESCRIBE_QUESTION } from "../../supabase/functions/_shared/whatsappMontageDescribe.ts";
import { understandImage } from "../../supabase/functions/_shared/whatsappUnderstand.ts";

const TARGETS: ProviderTarget[] = [
  { provider: "gemini", model: "gemini-flash-lite-latest" },
  { provider: "openai", model: "gpt-4o-mini" },
  { provider: "openai", model: "gpt-4.1" },
];
const PHOTOS = [1, 2, 3, 4, 5, 6].map((n) => `${n}.jpg`);

const directory = Deno.args[0] ?? ".";
const summary = Deno.env.get("GITHUB_STEP_SUMMARY");
async function say(line: string) {
  console.log(line);
  if (summary) await Deno.writeTextFile(summary, `${line}\n`, { append: true });
}

async function ask(target: ProviderTarget, bytes: Uint8Array, systemPrompt: string) {
  const started = Date.now();
  const seen = await understandImage({
    bytes, mimeType: "image/jpeg", question: DESCRIBE_QUESTION, languageName: "العربية", systemPrompt, targets: [target],
  });
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  if (!seen) return { seconds, text: "(no answer)" };
  return { seconds, text: seen.readable ? seen.answer : `(says unreadable) ${seen.answer}` };
}

for (const target of TARGETS) {
  await say(`\n## ${target.provider} / ${target.model}`);
  await say("### One call per picture");
  for (const [i, name] of PHOTOS.entries()) {
    const answer = await ask(target, await Deno.readFile(`${directory}/${name}`), montageDescribePrompt("العربية"));
    await say(`${i + 1}. [${answer.seconds}s] ${answer.text.replace(/\s+/g, " ")}`);
  }
  await say("### One numbered sheet");
  const sheet = await ask(target, await Deno.readFile(`${directory}/sheet.jpg`), montageSheetPrompt("العربية", PHOTOS.length));
  await say(`[${sheet.seconds}s]\n${sheet.text}`);
}
