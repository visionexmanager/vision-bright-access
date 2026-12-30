import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useLanguage } from "@/contexts/LanguageContext";
import { supabase } from "@/integrations/supabase/client";

type Channel = "whatsapp" | "messenger" | "instagram";

interface Thread {
  id: string;
  channel: Channel;
  /** The name they gave, else the last four characters: never the whole
   *  number, since this screen may be shared or cached. */
  who: string;
  phone: string | null;
  control: "ai" | "human";
  lastMessageAt: string;
}

interface Message {
  id: string;
  direction: "inbound" | "outbound";
  body: string;
  created_at: string;
  sent_by?: string | null;
}

interface Stats { people: number; messages: number; paid: number }

const CHANNEL_NAMES: Record<Channel, string> = {
  whatsapp: "WhatsApp", messenger: "Messenger", instagram: "Instagram",
};

const REFRESH_MS = 30_000;

/**
 * Every conversation with the assistant, and the owner's way into one.
 *
 * Reads go through the admin-only SELECT policies; every write goes through the
 * `owner-control` function. New messages are announced only for the thread that
 * is open, so the screen never talks over somebody who is reading something else.
 */
export function OwnerInbox({ announce, chatId, onOpen }: {
  announce: (message: string) => void;
  /** The conversation on screen, or null for the list. */
  chatId: string | null;
  onOpen: (id: string | null) => void;
}) {
  const { t } = useLanguage();
  const [threads, setThreads] = useState<Thread[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const newestInbound = useRef<string | null>(null);
  const logRef = useRef<HTMLUListElement>(null);

  // Like any chat: the newest message is the one in view.
  useEffect(() => {
    const log = logRef.current;
    if (log) log.scrollTop = log.scrollHeight;
  }, [messages]);

  const open = threads.find((thread) => thread.id === chatId) ?? null;
  const openId = open?.id ?? null;
  const openChannel = open?.channel ?? null;

  const loadThreads = useCallback(async () => {
    const [whatsapp, meta, numbers] = await Promise.all([
      supabase.from("whatsapp_conversations").select("*")
        .order("last_message_at", { ascending: false }).limit(50),
      supabase.from("meta_conversations").select("*")
        .order("last_message_at", { ascending: false }).limit(50),
      supabase.functions.invoke("owner-control", { body: { action: "inbox_stats" } }),
    ]);
    setFailed(Boolean(whatsapp.error || meta.error));
    const rows: Thread[] = [
      ...((whatsapp.data ?? []) as unknown as Record<string, string>[]).map((row) => ({
        id: row.id, channel: "whatsapp" as const,
        who: row.full_name?.trim() || `•••${row.wa_phone.slice(-4)}`, phone: row.wa_phone,
        control: row.control === "human" ? "human" as const : "ai" as const,
        lastMessageAt: row.last_message_at,
      })),
      ...((meta.data ?? []) as unknown as Record<string, string>[]).map((row) => ({
        id: row.id, channel: row.channel as Channel, who: `•••${row.external_user_id.slice(-4)}`, phone: null,
        control: row.control === "human" ? "human" as const : "ai" as const,
        lastMessageAt: row.last_message_at,
      })),
    ].sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt));
    setThreads(rows);
    const data = numbers.data as (Stats & { ok?: boolean }) | null;
    if (data?.ok) setStats(data);
  }, []);

  const loadMessages = useCallback(async (id: string, channel: Channel) => {
    const table = channel === "whatsapp" ? "whatsapp_messages" : "meta_messages";
    const { data, error } = await supabase.from(table).select("*")
      .eq("conversation_id", id).order("created_at", { ascending: false }).limit(100);
    if (error) {
      setFailed(true);
      return;
    }
    const rows = ((data ?? []) as unknown as Message[]).slice().reverse();
    setMessages(rows);
    const latest = [...rows].reverse().find((m) => m.direction === "inbound")?.id ?? null;
    if (newestInbound.current && latest && latest !== newestInbound.current) {
      announce(t("inbox.newMessage"));
    }
    newestInbound.current = latest;
  }, [announce, t]);

  // Held in a ref so the timer is not restarted by every render of the parent.
  const refresh = useRef<() => void>(() => {});
  refresh.current = () => {
    void loadThreads();
    if (openId && openChannel) void loadMessages(openId, openChannel);
  };

  useEffect(() => {
    refresh.current();
    const timer = setInterval(() => refresh.current(), REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  // Runs once the chosen thread is known, whether it was picked here or the
  // app was reopened on its address.
  useEffect(() => {
    newestInbound.current = null;
    setMessages([]);
    setDraft("");
    if (!openId || !openChannel) return;
    void loadMessages(openId, openChannel);
    requestAnimationFrame(() => headingRef.current?.focus());
  }, [openId, openChannel]); // eslint-disable-line react-hooks/exhaustive-deps

  const toggleControl = async (thread: Thread) => {
    const control = thread.control === "human" ? "ai" : "human";
    const { data, error } = await supabase.functions.invoke("owner-control", {
      body: thread.phone
        ? { action: "set_conversation_control", wa_phone: thread.phone, control }
        : { action: "set_conversation_control", conversation_id: thread.id, control },
    });
    if (error || !(data as { ok?: boolean })?.ok) {
      announce(t("owner.transitionRefused"));
      return;
    }
    announce(t(control === "human" ? "owner.nowHumanControlled" : "owner.aiResumed"));
    await loadThreads();
  };

  const send = async () => {
    const text = draft.trim();
    if (!open || !text || sending) return;
    setSending(true);
    const { data, error } = await supabase.functions.invoke("owner-control", {
      body: { action: "send_reply", channel: open.channel, conversation_id: open.id, text },
    });
    // A refusal arrives as a non-2xx, whose body supabase-js leaves unread.
    let reason = (data as { reason?: string } | null)?.reason;
    const response = (error as { context?: Response } | null)?.context;
    if (!reason && response) reason = (await response.json().catch(() => ({}))).reason;
    setSending(false);
    if (error || !(data as { ok?: boolean })?.ok) {
      announce(t(reason === "window_closed" ? "inbox.windowClosed" : "inbox.sendFailed"));
      return;
    }
    setDraft("");
    announce(t("inbox.sent"));
    await loadMessages(open.id, open.channel);
    await loadThreads();
  };

  const controlLabel = (thread: Thread) =>
    t(thread.control === "human" ? "owner.humanControlled" : "owner.aiControlled");

  const sender = (message: Message) =>
    t(message.direction === "inbound"
      ? "inbox.customer"
      : message.sent_by === "owner" ? "inbox.you" : "inbox.assistant");

  return (
    <section aria-labelledby="owner-control-heading" className="mb-8">
      <div className="mb-3 flex flex-wrap items-center justify-end gap-2">
        <Button size="sm" variant="outline" onClick={() => refresh.current()}>{t("owner.refresh")}</Button>
      </div>

      {stats && (
        <p className="mb-3 text-sm">
          {t("inbox.today")
            .replace("{people}", String(stats.people))
            .replace("{messages}", String(stats.messages))
            .replace("{paid}", String(stats.paid))}
        </p>
      )}
      {failed && <p role="alert" className="mb-3 text-sm text-destructive">{t("inbox.loadFailed")}</p>}

      {open ? (
        <Button variant="outline" size="sm" onClick={() => onOpen(null)}>
          {t("nav.back")}: {t("owner.conversations")}
        </Button>
      ) : threads.length === 0 ? (
        <p className="rounded-lg border bg-muted/30 p-4 text-sm text-muted-foreground">{t("owner.noConversations")}</p>
      ) : (
        <ul className="space-y-1 rounded-lg border p-2">
          {threads.map((thread) => (
            <li key={thread.id}>
              <Button
                variant="ghost"
                className="h-auto w-full flex-wrap justify-start gap-x-3 whitespace-normal text-start"
                onClick={() => onOpen(thread.id)}
              >
                <span dir="auto" className="font-semibold">{thread.who}</span>
                <span>{CHANNEL_NAMES[thread.channel]}</span>
                <span className="text-muted-foreground">{controlLabel(thread)}</span>
                <span className="text-muted-foreground">{new Date(thread.lastMessageAt).toLocaleString()}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}

      {open && (
        <div className="mt-3 flex h-[calc(100dvh-13rem)] min-h-96 flex-col overflow-hidden rounded-lg border">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 p-3">
            <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">
              <bdi>{open.who}</bdi>, {CHANNEL_NAMES[open.channel]}
            </h2>
            <Button size="sm" variant="outline" onClick={() => void toggleControl(open)}>
              {t(open.control === "human" ? "owner.returnToAi" : "owner.takeOver")}
            </Button>
          </div>

          {/* Ours on one side, theirs on the other. Who sent it is also in the
              words, for anyone who cannot see which side it sits on. */}
          <ul ref={logRef} tabIndex={0} aria-label={t("owner.conversations")} className="flex flex-1 flex-col gap-2 overflow-y-auto p-3">
            {messages.map((message) => (
              <li
                key={message.id}
                className={`max-w-[85%] rounded-2xl px-3 py-2 ${message.direction === "inbound" ? "self-start bg-muted" : "self-end bg-primary/15"}`}
              >
                <p className="sr-only">{sender(message)}</p>
                <p dir="auto" className="whitespace-pre-wrap break-words">{message.body}</p>
                <p className="mt-1 text-end text-xs text-muted-foreground">{new Date(message.created_at).toLocaleString()}</p>
              </li>
            ))}
          </ul>

          <div className="border-t p-3">
            <label htmlFor="owner-inbox-reply" className="sr-only">{t("inbox.reply")}</label>
            <div className="flex items-end gap-2">
              <Textarea
                id="owner-inbox-reply"
                dir="auto"
                rows={1}
                maxLength={4000}
                placeholder={t("inbox.reply")}
                aria-describedby="owner-inbox-hint"
                className="min-h-11 flex-1"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  // Enter sends, Shift+Enter is a new line. Not while an input
                  // method is still composing a word.
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
                  // A phone keyboard has no Shift+Enter, so there Enter stays a new line.
                  if (window.matchMedia?.("(pointer: coarse)").matches) return;
                  event.preventDefault();
                  void send();
                }}
              />
              <Button disabled={sending || !draft.trim()} onClick={() => void send()}>{t("inbox.send")}</Button>
            </div>
            <p id="owner-inbox-hint" className="mt-1 text-xs text-muted-foreground">{t("inbox.replyHint")}</p>
          </div>
        </div>
      )}
    </section>
  );
}
