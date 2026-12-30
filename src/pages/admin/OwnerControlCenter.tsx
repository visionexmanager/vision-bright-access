import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/contexts/LanguageContext";
import { InstallAppButton } from "@/components/InstallAppButton";
import { AILearningPanel } from "./AILearningPanel";
import { OwnerInbox } from "./OwnerInbox";
import { toast } from "@/hooks/use-toast";
import {
  useOwnerControl,
  CONTENT_APPROVAL_TYPE,
  type Approval,
  type ContentProposal,
  type Escalation,
  type EscalationState,
} from "@/hooks/useOwnerControl";

const WAITING_STATES: EscalationState[] = ["WAITING_FOR_OWNER", "OWNER_VIEWED"];

/**
 * Proposals the owner can still act on.
 *
 * Includes APPROVED, because an approved proposal still needs scheduling —
 * dropping it the moment it is approved would leave the schedule step with no
 * way to reach it. The section heading counts this same list, so the number
 * announced always matches the rows a screen-reader user can then tab through.
 */
const ACTIONABLE_PROPOSAL_STATES = ["PROPOSED", "EDITED", "APPROVED"];

/**
 * The eleven indexed sections, and nothing else.
 *
 * Mirrors CONTENT_SECTIONS in the generator registry. A section that
 * embed-content does not index cannot be discovered, so offering one in this
 * dropdown would only produce a refusal from the engine.
 */
const SECTIONS = [
  "products", "content_items", "academy_courses", "kids_games", "simulations",
  "tv_channels", "radio_stations", "communities", "events", "jobs", "services",
] as const;

const CONTENT_TYPES = ["post", "short_video", "reel", "story", "article", "carousel"] as const;

/**
 * Suggestion targets. Phase 7 dispatches to none of them.
 *
 * The order matches content_proposals_platform_check, and the list matches it
 * exactly: an option this select offers that the CHECK refuses would fail only
 * after the owner had written the proposal.
 */
const PLATFORMS = [
  "facebook", "instagram", "threads", "tiktok", "youtube", "x", "linkedin",
  "website", "newsletter",
] as const;

/** The app's screens. Each one opens on its own; none means the home list. */
const VIEWS = {
  inbox: "owner.conversations",
  escalations: "owner.escalations",
  approvals: "owner.approvals",
  content: "content.proposals",
  activity: "owner.activity",
  learning: "owner.learning.title",
  feedback: "owner.feedback",
  number: "owner.ownerNumber",
} as const;
type View = keyof typeof VIEWS;

/** How long a case has been waiting, in words rather than a coloured dot. */
function waitedFor(iso: string, t: (k: string) => string): string {
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 60) return t("owner.waitedMinutes").replace("{n}", String(minutes));
  const hours = Math.round(minutes / 60);
  if (hours < 48) return t("owner.waitedHours").replace("{n}", String(hours));
  return t("owner.waitedDays").replace("{n}", String(Math.round(hours / 24)));
}

/**
 * Owner Control Centre.
 *
 * Every action here goes through the `owner-control` edge function and the
 * Phase 4 engines. Nothing on this page authorizes anything — it asks, and the
 * database decides. A 409 means somebody else decided first, which is reported
 * as information rather than as a failure to retry.
 *
 * Built to be operated without sight: real tables with column headers, state
 * as words, dialogs replaced by inline expandable regions with managed focus,
 * and every change announced through a live region.
 */
export default function OwnerControlCenter() {
  const { t, dir } = useLanguage();
  const control = useOwnerControl();
  // The screen and the open item live in the address, so the phone's back
  // button and the VoiceOver back gesture step out of them.
  const [params, setParams] = useSearchParams();
  const requested = params.get("view") ?? "";
  const view = Object.prototype.hasOwnProperty.call(VIEWS, requested) ? (requested as View) : null;
  const item = params.get("item");
  const openItem = (id: string | null) => setParams(id ? { view: view ?? "", item: id } : { view: view ?? "" });
  const openEscalation = view === "escalations" ? item : null;
  const openApproval = view === "approvals" ? item : null;
  const openProposal = view === "content" ? item : null;
  const titleRef = useRef<HTMLHeadingElement>(null);
  const title = t(view ? VIEWS[view] : "owner.title");

  useEffect(() => {
    document.title = `${title} — Visionex`;
  }, [title]);

  // A new screen, or an item just closed: start reading from its heading.
  useEffect(() => {
    if (!item) titleRef.current?.focus();
  }, [view, item]);
  const [note, setNote] = useState("");
  const [announcement, setAnnouncement] = useState("");
  const detailRef = useRef<HTMLHeadingElement>(null);

  // ── Owner contact ──────────────────────────────────────────────────────
  // Starts empty rather than pre-filled with the stored number: the field is
  // for entering a replacement, and the current value is shown masked beside
  // it, so a full number is never put into a text input a shared screen or a
  // browser autofill store could keep.
  const [ownerNumberDraft, setOwnerNumberDraft] = useState("");
  const [savingOwnerNumber, setSavingOwnerNumber] = useState(false);

  // ── Phase 7 content proposals ──────────────────────────────────────────
  const [generating, setGenerating] = useState(false);
  const [genSection, setGenSection] = useState<string>("products");
  const [genType, setGenType] = useState<string>("post");
  const [genPlatform, setGenPlatform] = useState<string>("website");
  const [genLanguage, setGenLanguage] = useState<"en" | "ar">("en");
  const [editHook, setEditHook] = useState("");
  const [editBody, setEditBody] = useState("");
  const proposalDetailRef = useRef<HTMLHeadingElement>(null);

  const waiting = useMemo(
    () => control.escalations.filter((e) => WAITING_STATES.includes(e.state)),
    [control.escalations],
  );
  // Content proposals also create an owner_approvals row, and deciding one from
  // here would update that row while leaving content_proposals.state behind —
  // after which the proposal can never be decided, because its own path asks
  // the same engine and is told the approval is already answered. They have
  // their own section below; this one lists everything else.
  const pending = useMemo(
    () => control.approvals.filter(
      (a) => a.state === "WAITING_FOR_APPROVAL" && a.action_type !== CONTENT_APPROVAL_TYPE,
    ),
    [control.approvals],
  );
  const humanControlled = useMemo(
    () => control.conversations.filter((c) => c.control === "human"),
    [control.conversations],
  );
  const actionableProposals = useMemo(
    () => control.proposals.filter((p) => ACTIONABLE_PROPOSAL_STATES.includes(p.state)),
    [control.proposals],
  );
  const failed = useMemo(
    () => control.approvals.filter((a) => a.state === "FAILED")
      .concat(control.escalations.filter((e) => e.state === "FAILED") as unknown as Approval[]),
    [control.approvals, control.escalations],
  );

  const announce = (message: string) => {
    setAnnouncement(message);
    toast({ title: message });
  };

  const focusDetail = () => requestAnimationFrame(() => detailRef.current?.focus());

  const handleDecision = async (approval: Approval, approve: boolean) => {
    const result = await control.decideApproval(approval.reference, approve, note || undefined);
    if (result.ok) {
      announce(t(approve ? "owner.approved" : "owner.rejected").replace("{ref}", approval.reference));
      openItem(null);
      setNote("");
    } else {
      // A content approval refused here is not a concurrency clash — it is the
      // owner being sent to the path that moves the proposal too.
      announce(result.reason === "use_content_proposals"
        ? t("owner.useContentProposals")
        : t("owner.alreadyDecided").replace("{ref}", approval.reference));
    }
  };

  const handleTransition = async (escalation: Escalation, next: EscalationState) => {
    const result = await control.transitionEscalation(escalation.id, next, note || undefined);
    announce(result.ok
      ? t("owner.escalationMoved").replace("{state}", t(`owner.state.${next}`))
      : t("owner.transitionRefused"));
    if (result.ok) setNote("");
  };

  const openEscalationDetail = async (escalation: Escalation) => {
    openItem(escalation.id);
    if (escalation.state === "WAITING_FOR_OWNER") await control.markViewed(escalation.id);
    focusDetail();
  };

  const escalationDetail = control.escalations.find((e) => e.id === openEscalation);
  const approvalDetail = control.approvals.find((a) => a.id === openApproval);
  const proposalDetail = control.proposals.find((p) => p.id === openProposal);

  const focusProposal = () => requestAnimationFrame(() => proposalDetailRef.current?.focus());

  const openProposalDetail = (proposal: ContentProposal) => {
    openItem(proposal.id);
    // Seed the edit fields from the draft so "edit" starts from what the AI
    // wrote rather than from an empty box.
    setEditHook(proposal.hook);
    setEditBody(proposal.body);
    focusProposal();
  };

  const handleGenerate = async () => {
    setGenerating(true);
    announce(t("content.generating"));
    const result = await control.proposeContent(genSection, genType, genPlatform, genLanguage);
    setGenerating(false);
    // A refusal is usually the engine doing its job — a duplicate topic, a
    // section on cooldown, a draft that named something confidential. Each gets
    // its own sentence, because "try again" is wrong advice for most of them.
    announce(result.ok
      ? t("content.generated").replace("{ref}", result.proposal_ref ?? "")
      : t(`content.refused.${result.reason ?? "unknown"}`));
  };

  const handleProposalDecision = async (proposal: ContentProposal, approve: boolean) => {
    const result = await control.decideProposal(proposal.proposal_ref, approve, note || undefined);
    if (result.ok) {
      announce(t(approve ? "content.approved" : "content.rejected").replace("{ref}", proposal.proposal_ref));
      openItem(null);
      setNote("");
    } else {
      announce(t("owner.alreadyDecided").replace("{ref}", proposal.proposal_ref));
    }
  };

  const handleProposalEdit = async (proposal: ContentProposal) => {
    const result = await control.editProposal(proposal.proposal_ref, {
      hook: editHook, body: editBody, note: note || undefined,
    });
    announce(result.ok ? t("content.edited").replace("{ref}", proposal.proposal_ref) : t("content.editRefused"));
    if (result.ok) setNote("");
  };

  const handleRegenerate = async (proposal: ContentProposal) => {
    setGenerating(true);
    const result = await control.regenerateProposal(proposal.proposal_ref);
    setGenerating(false);
    announce(result.ok
      ? t("content.regenerated").replace("{ref}", result.proposal_ref ?? "")
      : t(`content.refused.${result.reason ?? "unknown"}`));
    if (result.ok) openItem(null);
  };

  const handleSchedule = async (proposal: ContentProposal) => {
    const when = proposal.proposed_publish_at ?? new Date(Date.now() + 86_400_000).toISOString();
    const result = await control.scheduleProposal(proposal.proposal_ref, when, note || undefined);
    announce(result.ok
      ? t("content.scheduled").replace("{ref}", proposal.proposal_ref)
      : t("content.scheduleRefused"));
  };

  const backToList = (
    <Button variant="outline" size="sm" className="mb-3" onClick={() => openItem(null)}>
      {t("nav.back")}: {title}
    </Button>
  );
  const counts: Partial<Record<View, number>> = {
    escalations: waiting.length, approvals: pending.length, content: actionableProposals.length,
  };

  return (
    <main id="main-content" className="min-h-screen">
      <section className="mx-auto max-w-6xl px-4 py-6" dir={dir} aria-labelledby="owner-control-heading">
        <div className="mb-6 flex items-center gap-3">
          <Button asChild variant="ghost" size="icon">
            <Link to={view ? "/admin/control-center" : "/admin"} aria-label={t("nav.back")}><ArrowLeft className="h-5 w-5 rtl:rotate-180" aria-hidden="true" /></Link>
          </Button>
          <h1 ref={titleRef} tabIndex={-1} id="owner-control-heading" className="text-2xl font-bold">
            {view && counts[view] !== undefined ? `${title} (${counts[view]})` : title}
          </h1>
        </div>

        {/* Every change is announced, whether it came from a button here or a
            refresh. aria-atomic so the sentence is read whole. */}
        <p role="status" aria-live="polite" aria-atomic="true" className="sr-only">{announcement}</p>

        {/* The site's own install button lives in the footer, which the app does
            not draw, so the home screen carries it. */}
        {view === null && (
          <div className="mb-4">
            <InstallAppButton />
          </div>
        )}

        {view === null && (
        <nav aria-labelledby="owner-control-heading" className="mb-6">
          <ul className="space-y-2">
            {(Object.keys(VIEWS) as View[]).map((key) => (
              <li key={key}>
                <Button asChild variant="outline" className="h-auto min-h-12 w-full justify-start whitespace-normal py-3 text-base">
                  <Link to={`?view=${key}`}>{t(VIEWS[key])}{counts[key] === undefined ? "" : ` (${counts[key]})`}</Link>
                </Button>
              </li>
            ))}
          </ul>
        </nav>
        )}

        {/* Status is a word, never a coloured pill on its own. */}
        {view === null && (
        <Card className="mb-6">
          <CardContent className="flex flex-wrap items-center gap-x-6 gap-y-2 p-4 text-sm">
            <span><strong>{t("owner.whatsappStatus")}:</strong>{" "}{t(`owner.wa.${control.whatsappStatus}`)}</span>
            <span><strong>{t("owner.waitingCount")}:</strong> {waiting.length}</span>
            <span><strong>{t("owner.pendingCount")}:</strong> {pending.length}</span>
            <span><strong>{t("owner.humanControlledCount")}:</strong> {humanControlled.length}</span>
            <Button variant="outline" size="sm" onClick={() => void control.reload()}>{t("owner.refresh")}</Button>
          </CardContent>
        </Card>
        )}

        {/* ── Owner WhatsApp number ───────────────────────────────────────
            Which handset may command the assistant. Until it is set, isOwner()
            matches nobody and every WhatsApp message is treated as a customer
            message — so an empty value is a safe default, not a broken one. */}
        {view === "number" && (
        <Card className="mb-6">
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <label htmlFor="owner-whatsapp-number" className="text-sm font-bold">
                {t("owner.ownerNumber")}
              </label>
              {/* Masked for the same reason the conversation list masks: this
                  screen is often shared, and the last digits are enough to
                  confirm which handset is configured. */}
              <span className="font-mono text-sm" dir="ltr">
                {control.ownerWhatsappNumber
                  ? `•••${control.ownerWhatsappNumber.slice(-4)}`
                  : t("owner.ownerNumberNotSet")}
              </span>
            </div>
            <p id="owner-whatsapp-number-hint" className="text-sm text-muted-foreground">
              {t("owner.ownerNumberHint")}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <input
                id="owner-whatsapp-number"
                type="tel"
                inputMode="tel"
                autoComplete="off"
                dir="ltr"
                aria-describedby="owner-whatsapp-number-hint"
                className="flex h-10 w-full max-w-xs rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                value={ownerNumberDraft}
                onChange={(e) => setOwnerNumberDraft(e.target.value)}
              />
              <Button
                disabled={savingOwnerNumber || ownerNumberDraft.trim() === ""}
                onClick={async () => {
                  setSavingOwnerNumber(true);
                  const result = await control.setOwnerWhatsappNumber(ownerNumberDraft);
                  setSavingOwnerNumber(false);
                  if (result.ok) setOwnerNumberDraft("");
                  // The server is the authority on what a usable owner number
                  // is, so the message follows its answer rather than a second
                  // rule written here that could drift from it.
                  announce(result.ok ? t("owner.ownerNumberSaved") : t("owner.ownerNumberInvalid"));
                }}
              >
                {savingOwnerNumber ? t("admin.settings.saving") : t("admin.settings.save")}
              </Button>
            </div>
          </CardContent>
        </Card>
        )}

        {control.loading && <p role="status">{t("owner.loading")}</p>}
        {control.error && <p role="alert" className="text-destructive">{control.error}</p>}

        {/* ── Escalations ─────────────────────────────────────────────── */}
        {view === "escalations" && (
        <section aria-labelledby="owner-control-heading" className="mb-8">
          {escalationDetail ? backToList : waiting.length === 0 ? (
            <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">{t("owner.noEscalations")}</p>
          ) : (
            <Card><CardContent className="p-0">
              <Table>
                <caption className="sr-only">{t("owner.escalationsCaption")}</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t("owner.customer")}</TableHead>
                    <TableHead scope="col">{t("owner.channel")}</TableHead>
                    <TableHead scope="col">{t("owner.reason")}</TableHead>
                    <TableHead scope="col">{t("owner.waiting")}</TableHead>
                    <TableHead scope="col">{t("owner.status")}</TableHead>
                    <TableHead scope="col">{t("admin.common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {waiting.map((escalation) => (
                    <TableRow key={escalation.id}>
                      <TableCell className="font-medium">{escalation.customer_name ?? escalation.customer_ref ?? "—"}</TableCell>
                      <TableCell>{escalation.channel}</TableCell>
                      <TableCell>{t(`owner.reason.${escalation.reason}`)}</TableCell>
                      <TableCell>{waitedFor(escalation.created_at, t)}</TableCell>
                      <TableCell>{t(`owner.state.${escalation.state}`)}</TableCell>
                      <TableCell>
                        <Button
                          size="sm" variant="outline"
                          onClick={() => void openEscalationDetail(escalation)}
                        >
                          {t("owner.open")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent></Card>
          )}

          {escalationDetail && (
            <Card id="owner-escalation-detail" className="mt-3">
              <CardContent className="p-4">
                <h3 ref={detailRef} tabIndex={-1} className="mb-2 font-bold outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  {t("owner.caseDetail")}
                </h3>
                <dl className="grid gap-2 text-sm">
                  <div><dt className="inline font-medium">{t("owner.request")}: </dt><dd className="inline">{escalationDetail.customer_request}</dd></div>
                  {escalationDetail.ai_summary && (
                    <div><dt className="inline font-medium">{t("owner.aiSummary")}: </dt><dd className="inline">{escalationDetail.ai_summary}</dd></div>
                  )}
                  {escalationDetail.suggested_action && (
                    <div><dt className="inline font-medium">{t("owner.suggestedAction")}: </dt><dd className="inline">{escalationDetail.suggested_action}</dd></div>
                  )}
                  {escalationDetail.subject_type && (
                    <div><dt className="inline font-medium">{t("owner.subject")}: </dt><dd className="inline">{escalationDetail.subject_type} {escalationDetail.subject_id}</dd></div>
                  )}
                </dl>

                <div className="mt-3">
                  <label htmlFor="owner-note" className="text-sm font-medium">{t("owner.note")}</label>
                  <Textarea id="owner-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1" />
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void handleTransition(escalationDetail, "OWNER_RESPONDED")}>{t("owner.takeOver")}</Button>
                  <Button size="sm" variant="outline" onClick={() => void handleTransition(escalationDetail, "RETURNED_TO_AI")}>{t("owner.returnToAi")}</Button>
                  <Button size="sm" variant="outline" onClick={() => void handleTransition(escalationDetail, "RESOLVED")}>{t("owner.resolve")}</Button>
                </div>
              </CardContent>
            </Card>
          )}
        </section>
        )}

        {/* ── Approvals ───────────────────────────────────────────────── */}
        {view === "approvals" && (
        <section aria-labelledby="owner-control-heading" className="mb-8">
          {approvalDetail ? backToList : pending.length === 0 ? (
            <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">{t("owner.noApprovals")}</p>
          ) : (
            <Card><CardContent className="p-0">
              <Table>
                <caption className="sr-only">{t("owner.approvalsCaption")}</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t("owner.reference")}</TableHead>
                    <TableHead scope="col">{t("owner.actionType")}</TableHead>
                    <TableHead scope="col">{t("owner.whatAiWants")}</TableHead>
                    <TableHead scope="col">{t("owner.waiting")}</TableHead>
                    <TableHead scope="col">{t("admin.common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pending.map((approval) => (
                    <TableRow key={approval.id}>
                      <TableCell className="font-mono">{approval.reference}</TableCell>
                      <TableCell>{t(`owner.action.${approval.action_type}`)}</TableCell>
                      <TableCell>{approval.title}</TableCell>
                      <TableCell>{waitedFor(approval.created_at, t)}</TableCell>
                      <TableCell>
                        <Button
                          size="sm" variant="outline"
                          onClick={() => { openItem(approval.id); focusDetail(); }}
                        >
                          {t("owner.review")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent></Card>
          )}

          {approvalDetail && (
            <Card id="owner-approval-detail" className="mt-3">
              <CardContent className="p-4">
                <h3 ref={detailRef} tabIndex={-1} className="mb-1 font-bold outline-none focus-visible:ring-2 focus-visible:ring-primary">
                  {t("owner.aiProposes")}
                </h3>
                {/* The framing is deliberate: the AI proposes, the human
                    authorizes. It must not read as the system announcing a
                    decision already taken. */}
                <p className="mb-3 text-xs text-muted-foreground">{t("owner.youAuthorize")}</p>

                <dl className="grid gap-2 text-sm">
                  <div><dt className="inline font-medium">{t("owner.whatAiWants")}: </dt><dd className="inline">{approvalDetail.title}</dd></div>
                  {approvalDetail.summary && (
                    <div><dt className="inline font-medium">{t("owner.why")}: </dt><dd className="inline">{approvalDetail.summary}</dd></div>
                  )}
                  <div><dt className="inline font-medium">{t("owner.reference")}: </dt><dd className="inline font-mono">{approvalDetail.reference}</dd></div>
                  <div><dt className="inline font-medium">{t("owner.expires")}: </dt><dd className="inline">{new Date(approvalDetail.expires_at).toLocaleString()}</dd></div>
                </dl>

                {/* Internal sourcing detail — supplier, source price, margin.
                    Admin-only by RLS and deliberately absent from anything a
                    customer sees. */}
                {Object.keys(approvalDetail.payload ?? {}).length > 0 && (
                  <details className="mt-3">
                    <summary className="cursor-pointer text-sm font-medium">{t("owner.internalDetail")}</summary>
                    <pre className="mt-2 overflow-x-auto rounded bg-muted p-2 text-xs" tabIndex={0}>
                      {JSON.stringify(approvalDetail.payload, null, 2)}
                    </pre>
                  </details>
                )}

                <div className="mt-3">
                  <label htmlFor="owner-approval-note" className="text-sm font-medium">{t("owner.note")}</label>
                  <Textarea id="owner-approval-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1" />
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void handleDecision(approvalDetail, true)}>{t("owner.approve")}</Button>
                  <Button size="sm" variant="destructive" onClick={() => void handleDecision(approvalDetail, false)}>{t("owner.reject")}</Button>
                  <Button size="sm" variant="outline" onClick={() => announce(t("owner.moreInfoRequested"))}>{t("owner.requestMoreInfo")}</Button>
                </div>
              </CardContent>
            </Card>
          )}
        </section>
        )}

        {/* ── Content proposals (Phase 7) ─────────────────────────────── */}
        {view === "content" && (
        <section aria-labelledby="owner-control-heading" className="mb-8">
          {/* Counts what the table below actually renders. A heading that says
              0 above a visible, actionable row is worse than useless to someone
              navigating by heading — it invites skipping the section entirely,
              and an approved proposal still waiting to be scheduled lives here. */}

          {/* Generation form. Native selects: they are the most reliably
              announced control in every screen reader, and this page is
              operated without sight. */}
          {!proposalDetail && (
          <Card className="mb-3">
            <CardContent className="p-4">
              <h3 className="mb-2 text-sm font-bold">{t("content.askAi")}</h3>
              <div className="flex flex-wrap items-end gap-3">
                <div>
                  <label htmlFor="content-section" className="block text-sm font-medium">{t("content.section")}</label>
                  <select
                    id="content-section" value={genSection} onChange={(e) => setGenSection(e.target.value)}
                    className="mt-1 rounded-md border bg-background px-2 py-1.5 text-sm"
                  >
                    {SECTIONS.map((s) => <option key={s} value={s}>{t(`content.section.${s}`)}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="content-type" className="block text-sm font-medium">{t("content.type")}</label>
                  <select
                    id="content-type" value={genType} onChange={(e) => setGenType(e.target.value)}
                    className="mt-1 rounded-md border bg-background px-2 py-1.5 text-sm"
                  >
                    {CONTENT_TYPES.map((c) => <option key={c} value={c}>{t(`content.type.${c}`)}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="content-platform" className="block text-sm font-medium">{t("content.platform")}</label>
                  <select
                    id="content-platform" value={genPlatform} onChange={(e) => setGenPlatform(e.target.value)}
                    className="mt-1 rounded-md border bg-background px-2 py-1.5 text-sm"
                    aria-describedby="content-platform-hint"
                  >
                    {PLATFORMS.map((p) => <option key={p} value={p}>{t(`content.platform.${p}`)}</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor="content-language" className="block text-sm font-medium">{t("content.language")}</label>
                  <select
                    id="content-language" value={genLanguage}
                    onChange={(e) => setGenLanguage(e.target.value === "ar" ? "ar" : "en")}
                    className="mt-1 rounded-md border bg-background px-2 py-1.5 text-sm"
                  >
                    <option value="en">{t("content.lang.en")}</option>
                    <option value="ar">{t("content.lang.ar")}</option>
                  </select>
                </div>
                <Button size="sm" onClick={() => void handleGenerate()} disabled={generating}>
                  {generating ? t("content.generating") : t("content.generate")}
                </Button>
              </div>
              {/* Says plainly that choosing a platform does not post anywhere. */}
              <p id="content-platform-hint" className="mt-2 text-xs text-muted-foreground">
                {t("content.noPublishNotice")}
              </p>
            </CardContent>
          </Card>

          )}

          {proposalDetail ? backToList : actionableProposals.length === 0 ? (
            <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">{t("content.noProposals")}</p>
          ) : (
            <Card><CardContent className="p-0">
              <Table>
                <caption className="sr-only">{t("content.proposalsCaption")}</caption>
                <TableHeader>
                  <TableRow>
                    <TableHead scope="col">{t("owner.reference")}</TableHead>
                    <TableHead scope="col">{t("content.type")}</TableHead>
                    <TableHead scope="col">{t("content.section")}</TableHead>
                    <TableHead scope="col">{t("content.topic")}</TableHead>
                    <TableHead scope="col">{t("content.platform")}</TableHead>
                    {/* State as a word, never a colour alone. */}
                    <TableHead scope="col">{t("owner.status")}</TableHead>
                    <TableHead scope="col">{t("admin.common.actions")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {actionableProposals.map((proposal) => (
                    <TableRow key={proposal.id}>
                      <TableCell className="font-mono">{proposal.proposal_ref}</TableCell>
                      <TableCell>{t(`content.type.${proposal.content_type}`)}</TableCell>
                      <TableCell>{t(`content.section.${proposal.section}`)}</TableCell>
                      <TableCell>{proposal.topic}</TableCell>
                      <TableCell>{t(`content.platform.${proposal.platform}`)}</TableCell>
                      <TableCell>{t(`content.state.${proposal.state}`)}</TableCell>
                      <TableCell>
                        <Button
                          size="sm" variant="outline"
                          onClick={() => openProposalDetail(proposal)}
                        >
                          {t("owner.review")}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </CardContent></Card>
          )}

          {proposalDetail && (
            <Card id="owner-proposal-detail" className="mt-3">
              <CardContent className="p-4">
                <h3
                  ref={proposalDetailRef} tabIndex={-1}
                  className="mb-1 font-bold outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  {t("content.aiProposes")}
                </h3>
                <p className="mb-3 text-xs text-muted-foreground">{t("owner.youAuthorize")}</p>

                <dl className="grid gap-2 text-sm">
                  <div><dt className="inline font-medium">{t("content.topic")}: </dt><dd className="inline">{proposalDetail.topic}</dd></div>
                  <div><dt className="inline font-medium">{t("content.hook")}: </dt><dd className="inline">{proposalDetail.hook}</dd></div>
                  <div><dt className="inline font-medium">{t("content.why")}: </dt><dd className="inline">{proposalDetail.rationale}</dd></div>
                  <div><dt className="inline font-medium">{t("content.audience")}: </dt><dd className="inline">{proposalDetail.target_audience ?? "—"}</dd></div>
                  <div><dt className="inline font-medium">{t("content.proposedTime")}: </dt><dd className="inline">
                    {proposalDetail.proposed_publish_at ? new Date(proposalDetail.proposed_publish_at).toLocaleString() : "—"}
                  </dd></div>
                  <div><dt className="inline font-medium">{t("owner.status")}: </dt><dd className="inline">{t(`content.state.${proposalDetail.state}`)}</dd></div>
                  <div><dt className="inline font-medium">{t("content.revision")}: </dt><dd className="inline">{proposalDetail.revision}</dd></div>
                </dl>

                <h4 className="mt-3 text-sm font-bold">{t("content.preview")}</h4>
                <p className="mt-1 whitespace-pre-wrap rounded bg-muted/50 p-2 text-sm">{proposalDetail.body}</p>
                {proposalDetail.hashtags.length > 0 && (
                  <p className="mt-1 text-sm">
                    <span className="font-medium">{t("content.hashtags")}: </span>
                    {proposalDetail.hashtags.join(" ")}
                  </p>
                )}

                {/* Which indexed rows the draft was grounded in — this is what
                    makes "why did the AI propose this" answerable later. These
                    are internal record ids, and this page is admin-only. */}
                <h4 className="mt-3 text-sm font-bold">{t("content.sources")}</h4>
                {proposalDetail.source_refs.length === 0 ? (
                  <p className="text-sm text-muted-foreground">—</p>
                ) : (
                  <ul className="mt-1 list-inside list-disc text-sm">
                    {proposalDetail.source_refs.map((ref) => (
                      <li key={`${ref.source_table}:${ref.source_id}`}>
                        {t(`content.section.${ref.source_table}`)} — <span className="font-mono text-xs">{ref.source_id}</span>
                      </li>
                    ))}
                  </ul>
                )}

                <div className="mt-3 grid gap-2">
                  <div>
                    <label htmlFor="content-edit-hook" className="text-sm font-medium">{t("content.editHook")}</label>
                    <Textarea id="content-edit-hook" rows={2} value={editHook} onChange={(e) => setEditHook(e.target.value)} className="mt-1" />
                  </div>
                  <div>
                    <label htmlFor="content-edit-body" className="text-sm font-medium">{t("content.editBody")}</label>
                    <Textarea id="content-edit-body" rows={6} value={editBody} onChange={(e) => setEditBody(e.target.value)} className="mt-1" />
                  </div>
                  <div>
                    <label htmlFor="content-note" className="text-sm font-medium">{t("owner.note")}</label>
                    <Textarea id="content-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} className="mt-1" />
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => void handleProposalDecision(proposalDetail, true)}>{t("owner.approve")}</Button>
                  <Button size="sm" variant="outline" onClick={() => void handleProposalEdit(proposalDetail)}>{t("content.saveEdit")}</Button>
                  <Button size="sm" variant="destructive" onClick={() => void handleProposalDecision(proposalDetail, false)}>{t("owner.reject")}</Button>
                  <Button size="sm" variant="outline" disabled={generating} onClick={() => void handleRegenerate(proposalDetail)}>
                    {t("content.regenerate")}
                  </Button>
                  {proposalDetail.state === "APPROVED" && (
                    <Button size="sm" variant="outline" onClick={() => void handleSchedule(proposalDetail)}>
                      {t("content.schedule")}
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          )}
        </section>
        )}

        {view === "inbox" && (
          <OwnerInbox
            announce={announce}
            chatId={item}
            onOpen={openItem}
          />
        )}

        {/* ── Agent activity ──────────────────────────────────────────── */}
        {view === "activity" && (
        <section aria-labelledby="owner-control-heading" className="mb-8">
          <Card><CardContent className="p-0">
            <Table>
              <caption className="sr-only">{t("owner.activityCaption")}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t("owner.when")}</TableHead>
                  <TableHead scope="col">{t("owner.whatHappened")}</TableHead>
                  <TableHead scope="col">{t("owner.relatedTo")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {control.activity.slice(0, 25).map((entry) => (
                  <TableRow key={entry.id}>
                    <TableCell>{new Date(entry.created_at).toLocaleString()}</TableCell>
                    <TableCell>{entry.action}</TableCell>
                    <TableCell>{entry.entity_type ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
        </section>
        )}

        {view === "learning" && <AILearningPanel />}

        {/* ── Feedback ────────────────────────────────────────────────── */}
        {view === "feedback" && (
        <section aria-labelledby="owner-control-heading">
          <p className="mb-2 text-xs text-muted-foreground">{t("owner.feedbackNote")}</p>
          <Card><CardContent className="p-0">
            <Table>
              <caption className="sr-only">{t("owner.feedbackCaption")}</caption>
              <TableHeader>
                <TableRow>
                  <TableHead scope="col">{t("owner.when")}</TableHead>
                  <TableHead scope="col">{t("owner.event")}</TableHead>
                  <TableHead scope="col">{t("owner.summary")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {control.feedback.slice(0, 25).map((event) => (
                  <TableRow key={event.id}>
                    <TableCell>{new Date(event.created_at).toLocaleString()}</TableCell>
                    <TableCell>{t(`owner.feedbackType.${event.event_type}`)}</TableCell>
                    <TableCell>{event.summary}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent></Card>
          {failed.length > 0 && (
            <p role="status" className="mt-3 text-sm">
              {t("owner.failedCount").replace("{n}", String(failed.length))}
            </p>
          )}
        </section>
        )}

      </section>
    </main>
  );
}
