// Operator screen: one test card payment through the Cybersource sandbox.
//
// No money moves and no plan changes. English literals, as the other internal
// tooling screens do; this is not a customer surface.

import { useState } from "react";
import { Link } from "react-router-dom";
import { Layout } from "@/components/Layout";
import { Button } from "@/components/ui/button";
import { callEdge } from "@/lib/api/edgeFunctions";

interface Checkout {
  mount(targets: { paymentSelection: string; paymentScreen: string }): Promise<string>;
  destroy(): void;
}
interface Client {
  createCheckout(options: { autoProcessing: boolean }): Promise<Checkout>;
  destroy(): void;
}
declare global {
  interface Window {
    VAS?: { UnifiedCheckout(captureContext: string): Promise<Client> };
  }
}

type Reply = { ok?: boolean; error?: string };

async function billing<T>(body: Record<string, unknown>): Promise<T> {
  const reply = (await callEdge({ fn: "billing-engine", body, auth: "user-jwt" })) as Reply & T;
  if (!reply?.ok) throw new Error(reply?.error ?? "The request failed.");
  return reply;
}

/** Cybersource's library, checked against the hash that came with the session. */
function loadLibrary(src: string, integrity: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.integrity = integrity;
    script.crossOrigin = "anonymous";
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("The payment library did not load."));
    document.head.appendChild(script);
  });
}

export default function AdminCardTest() {
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  const run = async () => {
    setBusy(true);
    setStatus("Opening a test session.");
    let client: Client | undefined;
    let checkout: Checkout | undefined;
    try {
      const session = await billing<{ captureContext: string; clientLibrary: string; integrity: string }>({
        action: "card_test_session",
      });
      await loadLibrary(session.clientLibrary, session.integrity);
      if (!window.VAS) throw new Error("The payment library did not start.");
      client = await window.VAS.UnifiedCheckout(session.captureContext);
      checkout = await client.createCheckout({ autoProcessing: false });
      setStatus("The card form is below. Use a test card only.");
      const token = await checkout.mount({ paymentSelection: "#card-test-buttons", paymentScreen: "#card-test-form" });
      setStatus("Checking the test payment.");
      const result = await billing<{ status: string; id: string | null }>({
        action: "card_test_pay",
        transient_token: token,
      });
      setStatus(`Test payment result: ${result.status}. Reference: ${result.id ?? "none"}.`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "The test failed.");
    } finally {
      checkout?.destroy();
      client?.destroy();
      setBusy(false);
    }
  };

  return (
    <Layout>
      <div className="mx-auto max-w-2xl px-4 py-12" dir="ltr" lang="en">
        <Link to="/admin" className="text-sm font-medium text-primary hover:underline">Back to admin</Link>
        <h1 className="mt-4 text-3xl font-black">Card payment test</h1>
        <p className="mt-2 text-muted-foreground">
          Cybersource sandbox. A fixed 1 US dollar authorization with a test card. No money moves and no plan changes.
        </p>
        <Button className="mt-6" onClick={run} disabled={busy}>Start test payment</Button>
        <p className="mt-4 font-medium" role="status">{status}</p>
        <div id="card-test-buttons" className="mt-4" />
        <div id="card-test-form" className="mt-4" />
      </div>
    </Layout>
  );
}
