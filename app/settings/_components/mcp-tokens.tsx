"use client";

import { useEffect, useState } from "react";

// Jetons personnels du serveur MCP (/api/mcp) : création (jeton affiché une
// seule fois), liste, révocation. API : app/api/settings/mcp-tokens.

type TokenRow = {
  id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  expires_at: string;
  revoked_at: string | null;
};

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "never");

function status(t: TokenRow): { label: string; active: boolean } {
  if (t.revoked_at) return { label: "Revoked", active: false };
  if (new Date(t.expires_at).getTime() <= Date.now()) return { label: "Expired", active: false };
  return { label: "Active", active: true };
}

export function McpTokens() {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [origin, setOrigin] = useState("");

  const serverUrl = `${origin}/api/mcp`;

  useEffect(() => {
    setOrigin(window.location.origin);
    fetch("/api/settings/mcp-tokens")
      .then((r) => r.json())
      .then((d: { tokens?: TokenRow[]; error?: string }) => {
        setTokens(d.tokens ?? []);
        if (d.error) setError(d.error);
      })
      .catch(() => setError("Could not load your tokens."))
      .finally(() => setLoaded(true));
  }, []);

  async function create() {
    setCreating(true);
    setError(null);
    try {
      const r = await fetch("/api/settings/mcp-tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label }),
      });
      const d = (await r.json()) as { token?: string; row?: TokenRow; error?: string };
      if (!r.ok || !d.token || !d.row) {
        setError(d.error ?? "Token creation failed.");
        return;
      }
      setCreated(d.token);
      setTokens((prev) => [d.row as TokenRow, ...prev]);
      setLabel("");
    } finally {
      setCreating(false);
    }
  }

  async function revoke(id: string) {
    if (!confirm("Revoke this token? Claude clients using it will lose access immediately.")) return;
    setError(null);
    const r = await fetch(`/api/settings/mcp-tokens?id=${encodeURIComponent(id)}`, { method: "DELETE" });
    const d = (await r.json()) as { ok?: boolean; error?: string };
    if (!r.ok || !d.ok) {
      setError(d.error ?? "Revocation failed.");
      return;
    }
    setTokens((prev) => prev.map((t) => (t.id === id ? { ...t, revoked_at: new Date().toISOString() } : t)));
  }

  async function copy(text: string, key: string) {
    await navigator.clipboard.writeText(text);
    setCopied(key);
    setTimeout(() => setCopied(null), 2000);
  }

  const command = created
    ? `claude mcp add --transport http coachellohq ${serverUrl} --header "Authorization: Bearer ${created}"`
    : "";

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-2">
        <span className="text-xs" style={{ color: "#888" }}>Server URL</span>
        <code className="text-xs px-2 py-1 rounded" style={{ background: "#f5f5f5", color: "#555" }}>{serverUrl}</code>
      </div>

      <div className="flex items-center gap-2">
        <input
          type="text"
          value={label}
          placeholder="Token name, e.g. Claude Code"
          maxLength={60}
          className="text-xs px-3 py-1.5 border rounded-lg outline-none"
          style={{ borderColor: "#e5e5e5", color: "#555", width: 220 }}
          onChange={(e) => setLabel(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") create(); }}
        />
        <button
          onClick={create}
          disabled={creating}
          className="text-xs px-3 py-1.5 rounded-lg font-medium"
          style={{ background: "#f01563", color: "#fff", opacity: creating ? 0.7 : 1 }}
        >
          {creating ? "Creating…" : "Create token"}
        </button>
      </div>

      {created && (
        <div className="rounded-lg border p-3 space-y-2" style={{ borderColor: "#fde68a", background: "#fffbeb" }}>
          <p className="text-xs font-medium" style={{ color: "#92400e" }}>
            Copy this token now: it will not be shown again.
          </p>
          <div className="flex items-start gap-2">
            <code className="text-[11px] px-2 py-1 rounded break-all flex-1" style={{ background: "#fff", color: "#111" }}>{created}</code>
            <button onClick={() => copy(created, "token")} className="text-xs shrink-0" style={{ color: "#f01563" }}>
              {copied === "token" ? "Copied" : "Copy"}
            </button>
          </div>
          <p className="text-xs" style={{ color: "#92400e" }}>Claude Code: run this command in a terminal.</p>
          <div className="flex items-start gap-2">
            <code className="text-[11px] px-2 py-1 rounded break-all flex-1" style={{ background: "#fff", color: "#111" }}>{command}</code>
            <button onClick={() => copy(command, "command")} className="text-xs shrink-0" style={{ color: "#f01563" }}>
              {copied === "command" ? "Copied" : "Copy"}
            </button>
          </div>
          <button onClick={() => setCreated(null)} className="text-xs" style={{ color: "#aaa" }}>Done</button>
        </div>
      )}

      {error && <p className="text-xs" style={{ color: "#f01563" }}>{error}</p>}

      {loaded && tokens.length > 0 && (
        <ul className="divide-y rounded-lg border" style={{ borderColor: "#eeeeee" }}>
          {tokens.map((t) => {
            const s = status(t);
            return (
              <li key={t.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <div className="min-w-0">
                  <p className="text-xs font-medium truncate" style={{ color: s.active ? "#111" : "#aaa" }}>{t.label}</p>
                  <p className="text-[11px]" style={{ color: "#999" }}>
                    Created {day(t.created_at)} · Last used {day(t.last_used_at)} · {s.active ? `Expires ${day(t.expires_at)}` : s.label}
                  </p>
                </div>
                {s.active && (
                  <button onClick={() => revoke(t.id)} className="text-xs shrink-0" style={{ color: "#aaa" }}>
                    Revoke
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
