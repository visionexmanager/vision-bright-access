import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { ISP_ACTIONS } from "../../supabase/functions/_shared/whatsappIspOwner.ts";

// Executed in PGlite against the table as first created: a step for "plans" was
// refused before this migration, and one for every action is stored after it.
const sql = readFileSync(resolve(__dirname, "../../supabase/migrations/20261210000000_whatsapp_isp_pending_actions.sql"), "utf8");

describe("the ISP desk's waiting step in the database", () => {
  it("accepts every action on the menu, which an old fixed list did not", () => {
    const shape = new RegExp(/CHECK \(action ~ '([^']+)'\)/.exec(sql)![1]);
    for (const action of ISP_ACTIONS) expect(action).toMatch(shape);
    expect("DROP TABLE").not.toMatch(shape);
  });
});
