import { readFileSync } from "node:fs";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/en";
import ar from "@/i18n/ar";

// Phase 7 in the existing control centre. The dashboard gains a section, not a
// second page and not a second approval path. These cover what the owner has to
// be able to do without sight, and the guarantee that choosing "Instagram" here
// posts nothing to Instagram.

const invoke = vi.fn();
const tables: Record<string, unknown[]> = {};
const language = { lang: "en", dir: "ltr" as "ltr" | "rtl", dict: en as Record<string, string> };

function queryFor(table: string) {
  const rows = tables[table] ?? [];
  const chain: Record<string, unknown> = {};
  const self = () => chain;
  Object.assign(chain, {
    select: self, order: self, eq: self, gt: self, or: self,
    limit: () => Promise.resolve({ data: rows, error: null }),
    maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
    then: (resolve: (v: unknown) => void) => resolve({ data: rows, error: null }),
  });
  return chain;
}

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => queryFor(table),
    functions: { invoke: (...args: unknown[]) => invoke(...args) },
  },
}));

vi.mock("@/contexts/LanguageContext", () => ({
  useLanguage: () => ({
    t: (key: string) => language.dict[key] ?? key,
    lang: language.lang, dir: language.dir, translateText: (text: string) => text,
  }),
}));

vi.mock("@/components/Layout", () => ({ Layout: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/hooks/use-toast", () => ({ toast: vi.fn() }));
const route = vi.hoisted(() => ({ search: "view=content" }));
vi.mock("react-router-dom", async () => {
  const { useState } = await import("react");
  return {
    Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
    useSearchParams: () => {
      const [search, setSearch] = useState(route.search);
      return [new URLSearchParams(search), (next: Record<string, string>) => setSearch(new URLSearchParams(next).toString())];
    },
  };
});

const { default: OwnerControlCenter } = await import("@/pages/admin/OwnerControlCenter");

const proposal = {
  id: "cp-1", proposal_ref: "H7K3M", content_type: "post", section: "products",
  platform: "instagram", topic: "Braille displays for students",
  hook: "Reading without looking at a screen",
  body: "A 40-cell braille display turns any page into something you can feel.",
  hashtags: ["#accessibility", "#braille"],
  rationale: "Three braille displays are indexed and none has been posted about.",
  target_audience: "Blind students and their families", language: "en",
  source_refs: [{ source_table: "products", source_id: "prod-11" }],
  proposed_publish_at: new Date(Date.now() + 86400000).toISOString(),
  state: "PROPOSED", revision: 1, rejection_reason: null, owner_notes: null,
  supersedes_id: null, superseded_by_id: null,
  created_at: new Date(Date.now() - 20 * 60000).toISOString(),
};

beforeEach(() => {
  vi.clearAllMocks();
  route.search = "view=content";
  language.lang = "en"; language.dir = "ltr"; language.dict = en as Record<string, string>;
  tables.support_escalations = [];
  tables.owner_approvals = [];
  tables.ai_feedback_events = [];
  tables.audit_logs = [];
  tables.whatsapp_conversations = [];
  tables.content_proposals = [proposal];
  tables.content_calendar = [];
  tables.site_settings = [{ value: { whatsapp_number: null } }];
  invoke.mockResolvedValue({ data: { ok: true, proposal_ref: "H7K3M" }, error: null });
});

const click = async (element: HTMLElement) => { await act(async () => { element.click(); }); };

const openDetail = async () => {
  const row = (await screen.findByText("H7K3M")).closest("tr")!;
  await click(within(row).getByRole("button", { name: en["owner.review"] }));
};

describe("proposals are readable without sight", () => {
  it("lists them in a real table with a caption and column headers", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");

    const table = screen.getByRole("table", { name: en["content.proposalsCaption"] });
    for (const header of [
      en["owner.reference"], en["content.type"], en["content.section"],
      en["content.topic"], en["content.platform"], en["owner.status"],
    ]) {
      expect(within(table).getByRole("columnheader", { name: header })).toBeTruthy();
    }
  });

  it("counts in the heading exactly what the table lets the owner act on", async () => {
    // A heading that says 0 above a visible, actionable row invites a
    // heading-navigating user to skip the section — and an approved proposal
    // still waiting to be scheduled lives in exactly that state.
    const approved = { ...proposal, id: "cp-2", proposal_ref: "K4M9P", state: "APPROVED" };
    tables.content_proposals = [proposal, approved];

    render(<OwnerControlCenter />);
    await screen.findByText("K4M9P");

    const heading = screen.getByRole("heading", { name: /^Content proposals/ });
    const rows = within(screen.getByRole("table", { name: en["content.proposalsCaption"] }))
      .getAllByRole("row")
      .slice(1); // drop the header row

    expect(rows).toHaveLength(2);
    expect(heading.textContent).toContain(`(${rows.length})`);
  });

  it("keeps an approved proposal reachable so it can be scheduled", async () => {
    tables.content_proposals = [{ ...proposal, state: "APPROVED" }];
    render(<OwnerControlCenter />);
    await openDetail();

    // The schedule step is the only thing left for it, so it must be offered.
    expect(await screen.findByRole("button", { name: en["content.schedule"] })).toBeTruthy();
  });

  it("states status in words, not by colour alone", async () => {
    render(<OwnerControlCenter />);
    const row = (await screen.findByText("H7K3M")).closest("tr")!;
    // "Waiting for your decision", not a coloured dot.
    expect(within(row).getByText(en["content.state.PROPOSED"])).toBeTruthy();
    expect(within(row).getByText(en["content.section.products"])).toBeTruthy();
    expect(within(row).getByText(en["content.platform.instagram"])).toBeTruthy();
  });

  it("gives every generation control a real label", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    for (const label of [
      en["content.section"], en["content.type"], en["content.platform"], en["content.language"],
    ]) {
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
  });

  it("announces changes through a live region", async () => {
    const { container } = render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    const live = container.querySelector('[role="status"][aria-live="polite"]');
    expect(live).toBeTruthy();
    expect(live?.getAttribute("aria-atomic")).toBe("true");
  });

  it("moves to the detail heading when a proposal is opened", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    const heading = await screen.findByRole("heading", { name: en["content.aiProposes"] });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("follows the page direction in Arabic", async () => {
    language.lang = "ar"; language.dir = "rtl"; language.dict = ar as Record<string, string>;
    const { container } = render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    expect(container.querySelector('[dir="rtl"]')).toBeTruthy();
    expect(screen.getByText(ar["content.state.PROPOSED"])).toBeTruthy();
  });
});

describe("the owner sees why the AI proposed it", () => {
  it("shows the rationale, the audience and the proposed time", async () => {
    render(<OwnerControlCenter />);
    await openDetail();

    expect(await screen.findByText(proposal.rationale)).toBeTruthy();
    expect(screen.getByText(proposal.target_audience)).toBeTruthy();
    expect(screen.getByText(en["content.aiProposes"])).toBeTruthy();
    // Framing: the AI proposes, the human authorizes.
    expect(screen.getByText(en["owner.youAuthorize"])).toBeTruthy();
  });

  it("lists the indexed records the draft was grounded in", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    expect(await screen.findByText("prod-11")).toBeTruthy();
  });

  it("previews the content and its hashtags", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    await screen.findByText(en["content.preview"]);

    // The draft appears twice on purpose: once as a read-only preview and once
    // seeded into the edit box. Assert the preview specifically, so a change
    // that dropped it and left only the textarea would fail here.
    const matches = screen.getAllByText(proposal.body);
    expect(matches.some((node) => node.tagName === "P")).toBe(true);
    expect(matches.some((node) => node.tagName === "TEXTAREA")).toBe(true);
    expect(screen.getByText("#accessibility #braille")).toBeTruthy();
  });

  it("says plainly that a platform choice posts nothing", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    expect(screen.getByText(en["content.noPublishNotice"])).toBeTruthy();
  });
});

describe("every owner action goes through owner-control", () => {
  const lastBody = () => (invoke.mock.calls.at(-1)?.[1] as { body: Record<string, unknown> }).body;

  it("approves through decide_proposal", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    await click(await screen.findByRole("button", { name: en["owner.approve"] }));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("owner-control", expect.anything()));
    expect(lastBody()).toMatchObject({ action: "decide_proposal", proposal_ref: "H7K3M", approve: true });
  });

  it("rejects through the same action with approve false", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    await click(await screen.findByRole("button", { name: en["owner.reject"] }));

    await waitFor(() => expect(lastBody()).toMatchObject({ action: "decide_proposal", approve: false }));
  });

  it("sends an edit as edit_proposal, seeded from the draft", async () => {
    render(<OwnerControlCenter />);
    await openDetail();

    const body = await screen.findByLabelText(en["content.editBody"]);
    // Editing starts from what the AI wrote, not an empty box.
    expect((body as HTMLTextAreaElement).value).toBe(proposal.body);
    await act(async () => {
      fireEvent.change(body, { target: { value: "Owner rewrite." } });
    });
    await click(screen.getByRole("button", { name: en["content.saveEdit"] }));

    await waitFor(() => expect(lastBody()).toMatchObject({
      action: "edit_proposal", proposal_ref: "H7K3M", body: "Owner rewrite.",
    }));
  });

  it("asks for another take through regenerate_proposal", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    await click(await screen.findByRole("button", { name: en["content.regenerate"] }));

    // Carries only the reference: the engine reuses the original brief and
    // creates a linked replacement rather than editing this one.
    await waitFor(() => expect(lastBody()).toMatchObject({
      action: "regenerate_proposal", proposal_ref: "H7K3M",
    }));
  });

  it("generates a new proposal through propose_content", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    await click(screen.getByRole("button", { name: en["content.generate"] }));

    await waitFor(() => expect(lastBody()).toMatchObject({
      action: "propose_content", section: "products", content_type: "post", language: "en",
    }));
  });

  it("offers scheduling only once a proposal is approved", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    expect(screen.queryByRole("button", { name: en["content.schedule"] })).toBeNull();
  });

  it("reports a refusal in words instead of retrying", async () => {
    invoke.mockResolvedValue({ data: { ok: false, reason: "near_duplicate" }, error: null });
    render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    await click(screen.getByRole("button", { name: en["content.generate"] }));

    const { container } = { container: document.body };
    await waitFor(() => {
      const live = container.querySelector('[role="status"][aria-live="polite"]');
      expect(live?.textContent).toBe(en["content.refused.near_duplicate"]);
    });
  });
});

describe("the section offers only what exists", () => {
  it("lists the eleven indexed sections and nothing else", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText("H7K3M");
    const select = screen.getByLabelText(en["content.section"]) as HTMLSelectElement;
    expect(select.options).toHaveLength(11);

    const values = [...select.options].map((o) => o.value);
    for (const invented of ["library_books", "news", "arcade_games", "features"]) {
      expect(values).not.toContain(invented);
    }
  });

  it("keeps the dashboard free of any direct table write", () => {
    const page = readFileSync("src/pages/admin/OwnerControlCenter.tsx", "utf8");
    expect(page).not.toMatch(/\.from\(["']content_/);
    expect(page).not.toMatch(/\.insert\(|\.update\(|\.delete\(/);
  });
});

describe("content approvals stay out of the generic Approvals surface", () => {
  // Deciding a content proposal from the generic section would answer its
  // approval and leave content_proposals.state behind, after which the proposal
  // can never be decided at all.

  const contentApproval = {
    id: "ap-content", reference: "H7K3M", action_type: "content_publish",
    title: "Reading without looking at a screen", summary: "Three braille displays are indexed",
    payload: {}, state: "WAITING_FOR_APPROVAL", escalation_id: null,
    created_at: new Date(Date.now() - 10 * 60000).toISOString(),
    expires_at: new Date(Date.now() + 3650 * 86400000).toISOString(),
    decided_at: null, decided_via: null, decision_note: null,
  };
  const escalationApproval = {
    ...contentApproval, id: "ap-esc", reference: "A7K2M",
    action_type: "customer_escalation", title: "Customer needs help: braille display",
    escalation_id: "esc-1",
    expires_at: new Date(Date.now() + 6 * 86400000).toISOString(),
  };

  beforeEach(() => {
    route.search = "view=approvals";
    tables.owner_approvals = [contentApproval, escalationApproval];
  });

  it("hides the content approval and keeps the escalation", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText(escalationApproval.title);

    const approvals = screen.getByRole("table", { name: en["owner.approvalsCaption"] });
    expect(within(approvals).getByText("A7K2M")).toBeTruthy();
    // H7K3M is the content proposal's reference; it belongs to the other section.
    expect(within(approvals).queryByText("H7K3M")).toBeNull();
  });

  it("excludes it from the Approvals heading count", async () => {
    render(<OwnerControlCenter />);
    await screen.findByText(escalationApproval.title);
    const heading = screen.getByRole("heading", { level: 1 });
    // One escalation, not two.
    expect(heading.textContent).toContain("(1)");
    expect(heading.textContent).not.toContain("(2)");
  });

  it("excludes it from the summary-card count", async () => {
    route.search = "";
    render(<OwnerControlCenter />);
    const label = screen.getByText(`${en["owner.pendingCount"]}:`);
    await waitFor(() => expect(label.parentElement?.textContent).toContain("1"));
  });

  it("still lets a customer escalation be reviewed and decided", async () => {
    render(<OwnerControlCenter />);
    const row = (await screen.findByText("A7K2M")).closest("tr")!;
    await click(within(row).getByRole("button", { name: en["owner.review"] }));
    await click(await screen.findByRole("button", { name: en["owner.reject"] }));

    await waitFor(() => {
      const body = (invoke.mock.calls.at(-1)?.[1] as { body: Record<string, unknown> }).body;
      expect(body).toMatchObject({ action: "decide_approval", reference: "A7K2M", approve: false });
    });
  });

  it("tells the owner where to go if the server refuses a content approval", async () => {
    // Defence in depth: even if a content approval reached this surface, the
    // server refuses and the owner is pointed at the right path rather than
    // being told someone else already decided.
    invoke.mockResolvedValue({ data: { ok: false, reason: "use_content_proposals" }, error: null });
    render(<OwnerControlCenter />);
    const row = (await screen.findByText("A7K2M")).closest("tr")!;
    await click(within(row).getByRole("button", { name: en["owner.review"] }));
    await click(await screen.findByRole("button", { name: en["owner.approve"] }));

    await waitFor(() => {
      const live = document.body.querySelector('[role="status"][aria-live="polite"]');
      expect(live?.textContent).toBe(en["owner.useContentProposals"]);
    });
  });
});

describe("the existing control centre still works", () => {
  it("renders with no proposals at all", async () => {
    tables.content_proposals = [];
    render(<OwnerControlCenter />);
    expect(await screen.findByText(en["content.noProposals"])).toBeTruthy();
  });

  it("keeps the other screens working with no proposals", async () => {
    tables.content_proposals = [];
    route.search = "view=approvals";
    render(<OwnerControlCenter />);
    expect(await screen.findByText(en["owner.noApprovals"])).toBeTruthy();
  });
});

describe("the owner's app opens one screen at a time", () => {
  it("lists every screen by name on the home screen", async () => {
    route.search = "";
    render(<OwnerControlCenter />);
    for (const key of ["owner.conversations", "owner.escalations", "owner.approvals", "content.proposals"] as const) {
      expect(await screen.findByRole("link", { name: new RegExp(`^${en[key]}`) })).toBeTruthy();
    }
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("gives an opened item the screen, with a way back", async () => {
    render(<OwnerControlCenter />);
    await openDetail();
    expect(screen.queryByRole("table")).toBeNull();
    await click(screen.getByRole("button", { name: `${en["nav.back"]}: ${en["content.proposals"]}` }));
    expect(screen.getByRole("table", { name: en["content.proposalsCaption"] })).toBeTruthy();
  });
});

describe("installing the owner's app", () => {
  it("offers the install button on the home screen when the browser allows it", async () => {
    route.search = "";
    render(<OwnerControlCenter />);
    await act(async () => {
      window.dispatchEvent(Object.assign(new Event("beforeinstallprompt"), {
        prompt: async () => {}, userChoice: Promise.resolve({ outcome: "dismissed" }),
      }));
    });
    expect(screen.getByRole("button", { name: en["install.app.button"] })).toBeTruthy();
  });
});
