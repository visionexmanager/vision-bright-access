import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// kids_coin_balance, kids_habit_streak and kids_has_achievement take any user id
// and check nothing, so only database functions may call them.

const MIGRATION = "20261209000000_kids_helpers_internal_only.sql";
const dir = "supabase/migrations";
const helpers = ["kids_coin_balance", "kids_habit_streak", "kids_has_achievement"];

describe("kids helper functions stay internal", () => {
  const sql = readFileSync(join(dir, MIGRATION), "utf8");

  it("revokes every API role and keeps the server's", () => {
    for (const name of helpers) {
      expect(sql).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`));
      expect(sql).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) TO service_role;`));
    }
  });

  it("is not undone by a later migration", () => {
    const later = readdirSync(dir).filter((file) => file > MIGRATION);
    for (const file of later) {
      const text = readFileSync(join(dir, file), "utf8");
      for (const name of helpers) {
        expect(text).not.toMatch(new RegExp(`GRANT[^;]*${name}[^;]*\\b(anon|authenticated|PUBLIC)\\b`, "i"));
      }
    }
  });
});
