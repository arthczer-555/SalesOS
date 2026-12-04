"use client";

import { useState } from "react";

/**
 * Aperçu et envoi manuel du bilan mensuel Slack (POST /api/usage/monthly-report).
 * Le cron l'envoie seul le 1er du mois ; ce bouton sert à le relire ou à le
 * renvoyer sans attendre.
 */
export function MonthlyReportButton() {
  const [busy, setBusy] = useState<"preview" | "send" | null>(null);
  const [text, setText] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function call(dryRun: boolean) {
    setBusy(dryRun ? "preview" : "send");
    setStatus(null);
    try {
      const res = await fetch("/api/usage/monthly-report", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ dryRun }),
      });
      const data = (await res.json()) as { ok?: boolean; text?: string; error?: string; sent?: boolean; month?: string };
      if (!res.ok || !data.ok) {
        setStatus(`Error: ${data.error ?? `HTTP ${res.status}`}`);
        return;
      }
      if (dryRun) setText(data.text ?? "");
      else setStatus(`Report for ${data.month} sent to Arthur on Slack.`);
    } catch (e) {
      setStatus(`Error: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col items-end gap-2 max-w-md">
      <div className="flex items-center gap-2">
        <span className="text-[11px]" style={{ color: "#aaa" }}>Last month&apos;s Slack report</span>
        <button
          onClick={() => call(true)}
          disabled={busy !== null}
          className="text-xs px-3 py-1.5 rounded-lg font-medium"
          style={{ background: "#f5f5f5", color: "#555", opacity: busy ? 0.6 : 1 }}
        >
          {busy === "preview" ? "Loading…" : "Preview"}
        </button>
        <button
          onClick={() => {
            if (window.confirm("Send last month's AI usage report to Arthur on Slack?")) void call(false);
          }}
          disabled={busy !== null}
          className="text-xs px-3 py-1.5 rounded-lg font-medium"
          style={{ background: "#f01563", color: "#fff", opacity: busy ? 0.6 : 1 }}
        >
          {busy === "send" ? "Sending…" : "Send now"}
        </button>
      </div>
      {status && <p className="text-[11px]" style={{ color: status.startsWith("Error") ? "#991b1b" : "#166534" }}>{status}</p>}
      {text !== null && (
        <div className="w-full rounded-xl border p-3 relative" style={{ borderColor: "#eee", background: "#fafafa" }}>
          <button onClick={() => setText(null)} className="absolute top-2 right-3 text-xs" style={{ color: "#aaa" }}>Close</button>
          <pre className="text-[11px] whitespace-pre-wrap max-h-96 overflow-y-auto pr-8" style={{ color: "#333", fontFamily: "inherit" }}>{text}</pre>
        </div>
      )}
    </div>
  );
}
