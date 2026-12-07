import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const dir = new URL("../skill/skill-package/", import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, dir), "utf8"));
const INTENTS = ["BatteryIntent", "LoadIntent", "SolarIntent", "GridIntent", "StatusIntent", "CompareIntent", "TodayIntent", "ModeIntent"];

for (const locale of ["en-US", "ar-SA"]) {
  test(`${locale} model covers every question intent with no repeated sentence`, () => {
    const model = read(`interactionModels/custom/${locale}.json`).interactionModel.languageModel;
    const names = model.intents.map((i) => i.name);
    for (const name of INTENTS) assert.ok(names.includes(name), `${name} missing`);
    for (const builtin of ["AMAZON.HelpIntent", "AMAZON.StopIntent", "AMAZON.CancelIntent", "AMAZON.FallbackIntent"]) {
      assert.ok(names.includes(builtin), `${builtin} missing`);
    }
    const seen = new Map();
    for (const intent of model.intents) {
      for (const sample of intent.samples) {
        assert.ok(!seen.has(sample), `"${sample}" is in both ${seen.get(sample)} and ${intent.name}`);
        seen.set(sample, intent.name);
      }
    }
    assert.ok(!/alexa|amazon/i.test(model.invocationName));
  });
}

test("manifest declares both locales and a trusted endpoint", () => {
  const { manifest } = read("skill.json");
  assert.deepEqual(Object.keys(manifest.publishingInformation.locales).sort(), ["ar-SA", "en-US"]);
  assert.equal(manifest.apis.custom.endpoint.sslCertificateType, "Trusted");
  assert.match(manifest.apis.custom.endpoint.uri, /^https:\/\//);
});
