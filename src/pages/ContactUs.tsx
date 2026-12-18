import { useEffect, useRef, useState } from "react";
import { Layout } from "@/components/Layout";
import { SUPPORT_WHATSAPP_NUMBER, SUPPORT_WHATSAPP_DISPLAY } from "@/lib/supportContact";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Send, Mail, Clock, MessageSquare, CheckCircle2, MessageCircle, Paperclip, X } from "lucide-react";
import { useLanguage } from "@/contexts/LanguageContext";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "@/hooks/use-toast";
import {
  CONTACT_DEPARTMENTS,
  DEFAULT_DEPARTMENT,
  isContactDepartmentId,
} from "@/features/contact/departments";
import { z } from "zod";

const serviceTypes = [
  "contact.sWebDesign",
  "contact.sMarketing",
  "contact.sImport",
  "contact.sConsulting",
  "contact.sTraining",
  "contact.sCustomProduct",
  "contact.sOther",
] as const;

const MESSAGE_MAX = 2000;

// The Cloud API number. Messages to it reach whatsapp-webhook and are answered
// by the assistant; the previous Lebanese number was a personal handset with no
// webhook behind it, so nothing sent there was ever seen by the server.
const WHATSAPP_NUMBER  = SUPPORT_WHATSAPP_NUMBER;
const WHATSAPP_DISPLAY = SUPPORT_WHATSAPP_DISPLAY;

// The stored name takes its extension from the type: the bucket accepts only
// "<uuid>.<one of these>", whatever the file was called on the sender's device.
const ATTACHMENT_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "application/pdf": "pdf",
};
const ATTACHMENT_TYPES    = Object.keys(ATTACHMENT_EXTENSIONS);
const ATTACHMENT_MAX_SIZE = 5 * 1024 * 1024; // matches the storage bucket limit

const requestSchema = z.object({
  fullName: z.string().trim().min(1, "This field is required.").max(100),
  email: z.string().trim().email().max(255),
  phone: z.string().trim().max(30).optional(),
  serviceType: z.string().min(1, "This field is required."),
  department: z.string().refine(isContactDepartmentId),
  message: z.string().trim().min(1, "This field is required.").max(MESSAGE_MAX),
});

export default function ContactUs() {
  const { t, dir, lang } = useLanguage();
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [attachment, setAttachment] = useState<File | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [form, setForm] = useState({
    fullName: "",
    email: "",
    phone: "",
    serviceType: "",
    // Pre-selected so routing always resolves and the form is no harder to
    // complete than before; General is the catch-all inbox either way.
    department: DEFAULT_DEPARTMENT as string,
    message: "",
  });

  // Prefill email for logged-in users (only while the field is still empty)
  useEffect(() => {
    if (user?.email) {
      setForm((prev) => (prev.email ? prev : { ...prev, email: user.email! }));
    }
  }, [user?.email]);

  const set = (field: string, value: string) =>
    setForm((prev) => ({ ...prev, [field]: value }));

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!ATTACHMENT_TYPES.includes(file.type)) {
      toast({ title: t("contact.fileTypeUnsupported"), variant: "destructive" });
      e.target.value = "";
      return;
    }
    if (file.size > ATTACHMENT_MAX_SIZE) {
      toast({
        // The limit is the only actionable part of this message, and it lives
        // in the string as {size}: unsubstituted, every locale read
        // "Maximum size is {size}." back to the person who just picked a file.
        title: t("contact.fileTooLarge").replace(
          "{size}",
          `${ATTACHMENT_MAX_SIZE / (1024 * 1024)} MB`
        ),
        variant: "destructive",
      });
      e.target.value = "";
      return;
    }
    setAttachment(file);
  };

  const clearAttachment = () => {
    setAttachment(null);
    if (fileRef.current) fileRef.current.value = "";
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = requestSchema.safeParse(form);
    if (!parsed.success) {
      const errs: Record<string, string> = {};
      parsed.error.issues.forEach((e) => {
        if (e.path[0]) errs[String(e.path[0])] = e.message;
      });
      setFieldErrors(errs);
      return;
    }
    setFieldErrors({});

    setLoading(true);

    // Upload the attachment first so its public URL goes with the request
    let attachmentUrl: string | null = null;
    if (attachment) {
      const path = `${crypto.randomUUID()}.${ATTACHMENT_EXTENSIONS[attachment.type]}`;
      const { error: uploadError } = await supabase.storage
        .from("contact-attachments")
        .upload(path, attachment);
      if (uploadError) {
        setLoading(false);
        toast({ title: t("contact.error"), variant: "destructive" });
        return;
      }
      attachmentUrl = supabase.storage.from("contact-attachments").getPublicUrl(path).data.publicUrl;
    }

    const { error } = await supabase.functions.invoke("contact-form", {
      body: {
        user_id: user?.id ?? null,
        full_name: parsed.data.fullName,
        email: parsed.data.email,
        phone: parsed.data.phone || null,
        service_type: t(parsed.data.serviceType as Parameters<typeof t>[0]),
        department: parsed.data.department,
        // Decides whether the acknowledgement is written in Arabic or English.
        locale: lang,
        message: parsed.data.message,
        attachment_url: attachmentUrl,
      },
    });

    setLoading(false);

    if (error) {
      toast({ title: t("contact.error"), variant: "destructive" });
      return;
    }

    toast({
      title: t("contact.success"),
      description: t("contact.successDesc"),
    });
    setForm({ fullName: "", email: user?.email ?? "", phone: "", serviceType: "", department: DEFAULT_DEPARTMENT, message: "" });
    clearAttachment();
    setSubmitted(true);
  };

  const infoCards = (
    <>
      {/* One card per public department. A list so a screen reader announces
          how many addresses there are and can jump between them. */}
      <ul className="contents" aria-label={t("contact.emailUs")}>
        {CONTACT_DEPARTMENTS.map(({ id, email, labelKey }) => {
          const label = t(labelKey as Parameters<typeof t>[0]);
          return (
            <li key={id} className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
              <Mail className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <div className="min-w-0">
                <p className="text-xs text-muted-foreground">{label}</p>
                <a
                  href={`mailto:${email}`}
                  className="block truncate text-sm font-semibold text-primary hover:underline"
                  aria-label={`${label}: ${email}`}
                  dir="ltr"
                >
                  {email}
                </a>
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
        <MessageCircle className="h-4 w-4 shrink-0 text-green-500" aria-hidden="true" />
        <div>
          <p className="text-xs text-muted-foreground">{t("contact.whatsapp")}</p>
          {/* Same link, same place, same styling. The prefilled first message
              is what starts the assistant: WhatsApp only notifies the webhook
              once the user actually sends something, so an empty chat would
              sit silent until they thought of an opening line. */}
          <a
            href={`https://wa.me/${WHATSAPP_NUMBER}?text=${encodeURIComponent(t("contact.whatsappPrefill"))}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-sm font-semibold text-primary hover:underline"
            dir="ltr"
          >
            {WHATSAPP_DISPLAY}
          </a>
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
        <Clock className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div>
          <p className="text-xs text-muted-foreground">{t("contact.responseLabel")}</p>
          <p className="text-sm font-semibold">{t("contact.responseTime")}</p>
        </div>
      </div>
      <div className="flex items-center gap-3 rounded-lg border bg-muted/30 px-4 py-3">
        <MessageSquare className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div>
          <p className="text-xs text-muted-foreground">{t("contact.supportLabel")}</p>
          <p className="text-sm font-semibold">{t("contact.supportHours")}</p>
        </div>
      </div>
    </>
  );

  return (
    <Layout>
      <section className="section-container py-12" aria-labelledby="contact-heading" dir={dir}>
        <h1 id="contact-heading" className="mb-2 text-3xl font-bold">
          {t("contact.title")}
        </h1>
        <p className="mb-6 text-lg text-muted-foreground">{t("contact.subtitle")}</p>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-3 lg:items-start">
          {/* Form */}
          <Card className="lg:col-span-2">
            <CardContent className="p-6">
              {submitted ? (
                <div className="flex flex-col items-center gap-4 py-10 text-center" role="status">
                  <CheckCircle2 className="h-12 w-12 text-green-500" aria-hidden="true" />
                  <div>
                    <h2 className="text-xl font-bold">{t("contact.success")}</h2>
                    <p className="mt-1 text-muted-foreground">{t("contact.successDesc")}</p>
                    <p className="mt-1 text-sm text-muted-foreground">{t("contact.autoReplyNote")}</p>
                  </div>
                  <Button variant="outline" onClick={() => setSubmitted(false)}>
                    {t("contact.sendAnother")}
                  </Button>
                </div>
              ) : (
              <form onSubmit={handleSubmit} className="flex flex-col gap-5">
                <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="fullName" className="text-base font-semibold">
                      {t("contact.fullName")}
                    </Label>
                    <Input
                      id="fullName"
                      required
                      maxLength={100}
                      autoComplete="name"
                      value={form.fullName}
                      onChange={(e) => { set("fullName", e.target.value); if (fieldErrors.fullName) setFieldErrors(p => ({...p, fullName: ""})); }}
                      className={`text-base ${fieldErrors.fullName ? "border-destructive focus-visible:ring-destructive" : ""}`}
                      aria-describedby={fieldErrors.fullName ? "fullName-error" : undefined}
                    />
                    {fieldErrors.fullName && <p id="fullName-error" className="mt-1 text-xs text-destructive" role="alert">{fieldErrors.fullName}</p>}
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="email" className="text-base font-semibold">
                      {t("contact.email")}
                    </Label>
                    <Input
                      id="email"
                      type="email"
                      required
                      maxLength={255}
                      autoComplete="email"
                      value={form.email}
                      onChange={(e) => { set("email", e.target.value); if (fieldErrors.email) setFieldErrors(p => ({...p, email: ""})); }}
                      className={`text-base ${fieldErrors.email ? "border-destructive focus-visible:ring-destructive" : ""}`}
                      aria-describedby={fieldErrors.email ? "email-error" : undefined}
                    />
                    {fieldErrors.email && <p id="email-error" className="mt-1 text-xs text-destructive" role="alert">{fieldErrors.email}</p>}
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="phone" className="text-base font-semibold">
                      {t("contact.phone")}
                    </Label>
                    <Input
                      id="phone"
                      type="tel"
                      maxLength={30}
                      autoComplete="tel"
                      value={form.phone}
                      onChange={(e) => set("phone", e.target.value)}
                      className="text-base"
                    />
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="department" className="text-base font-semibold">
                      {t("contact.department")}
                    </Label>
                    <Select
                      value={form.department}
                      onValueChange={(v) => set("department", v)}
                      required
                    >
                      <SelectTrigger id="department" className="text-base">
                        <SelectValue placeholder={t("contact.selectDepartment")} />
                      </SelectTrigger>
                      <SelectContent>
                        {CONTACT_DEPARTMENTS.map(({ id, labelKey }) => (
                          <SelectItem key={id} value={id} className="text-base">
                            {t(labelKey as Parameters<typeof t>[0])}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex flex-col gap-2">
                    <Label htmlFor="serviceType" className="text-base font-semibold">
                      {t("contact.serviceType")}
                    </Label>
                    <Select
                      value={form.serviceType}
                      onValueChange={(v) => set("serviceType", v)}
                      required
                    >
                      <SelectTrigger id="serviceType" className="text-base">
                        <SelectValue placeholder={t("contact.selectService")} />
                      </SelectTrigger>
                      <SelectContent>
                        {serviceTypes.map((key) => (
                          <SelectItem key={key} value={key} className="text-base">
                            {t(key)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-col gap-2">
                  <div className="flex items-baseline justify-between">
                    <Label htmlFor="message" className="text-base font-semibold">
                      {t("contact.message")}
                    </Label>
                    <span className="text-xs text-muted-foreground" aria-hidden="true">
                      {form.message.length}/{MESSAGE_MAX}
                    </span>
                  </div>
                  <Textarea
                    id="message"
                    required
                    maxLength={MESSAGE_MAX}
                    rows={5}
                    value={form.message}
                    onChange={(e) => { set("message", e.target.value); if (fieldErrors.message) setFieldErrors(p => ({...p, message: ""})); }}
                    className={`text-base ${fieldErrors.message ? "border-destructive focus-visible:ring-destructive" : ""}`}
                    aria-describedby={fieldErrors.message ? "message-error" : undefined}
                  />
                  {fieldErrors.message && <p id="message-error" className="mt-1 text-xs text-destructive" role="alert">{fieldErrors.message}</p>}
                </div>

                <div className="flex flex-col gap-2">
                  <Label htmlFor="attachment" className="text-base font-semibold">
                    {t("contact.attachment")}
                  </Label>
                  {attachment ? (
                    <div className="flex items-center gap-2 rounded-lg border px-3 py-2">
                      <Paperclip className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                      <span className="flex-1 truncate text-sm">{attachment.name}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-7 w-7"
                        onClick={clearAttachment}
                        aria-label={t("contact.removeFile")}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => fileRef.current?.click()}
                      className="justify-start font-normal text-muted-foreground"
                    >
                      <Paperclip className="me-2 h-4 w-4" aria-hidden="true" />
                      {t("contact.attachmentHint")}
                    </Button>
                  )}
                  <input
                    ref={fileRef}
                    id="attachment"
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif,application/pdf"
                    className="hidden"
                    onChange={handleFileChange}
                  />
                </div>

                <Button
                  type="submit"
                  size="lg"
                  disabled={loading}
                  className="w-full text-base font-semibold"
                >
                  <Send className="me-2 h-5 w-5" aria-hidden="true" />
                  {loading ? t("contact.sending") : t("contact.submit")}
                </Button>
              </form>
              )}
            </CardContent>
          </Card>

          {/* Contact info — side column on desktop, stacked below form on mobile */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-1">
            {infoCards}
          </div>
        </div>
      </section>
    </Layout>
  );
}
