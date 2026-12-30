import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exampleRequest, examplesDirective, translationLanguage } from "../../supabase/functions/_shared/whatsappExamples.ts";
import { checkExampleRequest, findExamples } from "../../services/media-processor/src/examples.mjs";

describe("a request for example sentences", () => {
  it.each([
    ["أعطيني جمل فيها كلمة كتاب", "ar", "كتاب", "ara"],
    ["بدي أمثلة على كلمة beautiful", "ar", "beautiful", "eng"],
    ["example sentences with the word garden", "en", "garden", "eng"],
    ["des phrases avec le mot maison", "fr", "maison", "fra"],
    ["Beispielsätze mit Haus", "de", "Haus", "deu"],
    ["frases con la palabra perro", "es", "perro", "spa"],
    ["frasi con la parola casa", "it", "casa", "ita"],
    ["frases com a palavra livro", "pt", "livro", "por"],
    ["voorbeeldzinnen met het woord huis", "nl", "huis", "nld"],
    ["zdania ze słowem dom", "pl", "dom", "pol"],
    ["предложения со словом книга", "ru", "книга", "rus"],
    ["contoh kalimat dengan kata rumah", "id", "rumah", "ind"],
    ["đặt câu với từ sách", "vi", "sách", "vie"],
    ["جمله با کلمه کتاب", "fa", "کتاب", "pes"],
    ["kitap kelimesiyle cümle kur", "tr", "kitap", "tur"],
    ["किताब शब्द से वाक्य बनाओ", "hi", "किताब", "hin"],
    ["বই দিয়ে বাক্য", "bn", "বই", "ben"],
    ["کتاب سے جملے بنائیں", "ur", "کتاب", "urd"],
    ["猫を使った例文", "ja", "猫", "jpn"],
    ["사랑 들어간 예문", "ko", "사랑", "kor"],
    ["用猫造句", "zh", "猫", "cmn"],
  ])("reads %s", (text, language, term, lang) => {
    expect(exampleRequest(text, language)).toEqual({ term, lang });
  });

  it.each(["شو الطقس اليوم", "for example, what is paracetamol", "مثال بسيط"])("leaves %s alone", (text) => {
    expect(exampleRequest(text, "ar")).toBeNull();
  });

  it("says nothing when nothing was found", () => {
    expect(examplesDirective({ term: "x", lang: "eng" }, [])).toBeNull();
  });
});

describe("which translation to show", () => {
  it("uses the person's language, else English", () => {
    expect(translationLanguage({ term: "cat", lang: "eng" }, "ar")).toBe("ara");
    expect(translationLanguage({ term: "maison", lang: "fra" }, "fr")).toBe("eng");
    expect(translationLanguage({ term: "cat", lang: "eng" }, "en")).toBeUndefined();
  });
});

describe("the search on the server", () => {
  it.skipIf(process.platform === "win32")("pairs a sentence with its translation, in both directions", async () => {
    const root = mkdtempSync(join(tmpdir(), "hub-"));
    const put = (name: string, content: string) => {
      const base = join(root, "datasets", "education", name);
      mkdirSync(join(base, "versions", "v1"), { recursive: true });
      writeFileSync(join(base, "versions", "v1", name), content);
      writeFileSync(join(base, "versions", "v1", "MANIFEST.json"), "{}");
      symlinkSync(join("versions", "v1"), join(base, "current"));
    };
    put("tatoeba-ara-sentences", "7\tara\tهذا كتاب جديد.\n");
    put("tatoeba-eng-sentences", "9\teng\tThis is a new book.\n");
    put("tatoeba-ara-eng-links", "7\t9\n");
    expect(await findExamples(root, { lang: "eng", term: "book", to: "ara" })).toEqual(["This is a new book. = هذا كتاب جديد."]);
    expect(await findExamples(root, { lang: "ara", term: "كتاب", to: "eng" })).toEqual(["هذا كتاب جديد. = This is a new book."]);
  });

  it("refuses a language or word it does not take", () => {
    expect(checkExampleRequest({ lang: "../x", term: "word" })).toBe("bad_language");
    expect(checkExampleRequest({ lang: "eng", term: "a" })).toBe("bad_term");
    expect(checkExampleRequest({ lang: "eng", term: "word" })).toBeNull();
    expect(checkExampleRequest({ lang: "cmn", term: "猫" })).toBeNull();
  });

  it.skipIf(process.platform === "win32")("finds whole words only", async () => {
    const root = mkdtempSync(join(tmpdir(), "hub-"));
    const name = "tatoeba-eng-sentences";
    const base = join(root, "datasets", "education", name);
    mkdirSync(join(base, "versions", "v1"), { recursive: true });
    writeFileSync(join(base, "versions", "v1", name), "1\teng\tThe cat sat on the mat.\n2\teng\tConcatenate these two strings.\n");
    writeFileSync(join(base, "versions", "v1", "MANIFEST.json"), "{}");
    symlinkSync(join("versions", "v1"), join(base, "current"));
    expect(await findExamples(root, { lang: "eng", term: "cat" })).toEqual(["The cat sat on the mat."]);
  });
});
