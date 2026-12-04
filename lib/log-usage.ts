import { db } from "@/lib/db";
import { cacheEquivalentInput } from "@/lib/usage/pricing";

/** Tokens de cache d'un appel (usage.cache_read_input_tokens /
 *  usage.cache_creation_input_tokens), seulement pour les appels qui posent
 *  un cache_control. */
export type CacheTokens = { read?: number | null; write?: number | null };

/**
 * Fire-and-forget usage logging to usage_logs table.
 * Call after every client.messages.create() call.
 *
 * userId peut être null pour les appels système (cron, webhooks, résolveurs
 * internes sans contexte user). Ces appels sont quand même loggués (user_id
 * = null) sinon ils sont invisibles dans l'admin et on découvre la facture
 * sans pouvoir l'attribuer. Pré-requis : la colonne user_id doit être
 * nullable (cf. migration usage_logs_allow_null_user.sql).
 *
 * `feature` : clé décrite dans lib/usage/catalog.ts (groupe produit + libellé
 * du bilan mensuel et de /admin/logs). `inputTokens` = tokens input NON cachés
 * (usage.input_tokens), le cache passe par `cache` : son prix dépend du modèle
 * (lib/usage/pricing.ts).
 */
export function logUsage(
  userId: string | null,
  model: string,
  inputTokens: number,
  outputTokens: number,
  feature?: string,
  cache?: CacheTokens,
): void {
  if (!process.env.SUPABASE_URL) return;
  const cacheRead = Math.max(0, Math.round(cache?.read ?? 0));
  const cacheWrite = Math.max(0, Math.round(cache?.write ?? 0));
  const base = {
    user_id: userId,
    model,
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    feature: feature ?? null,
  };
  const withCache = cacheRead > 0 || cacheWrite > 0;
  const row = withCache ? { ...base, cache_read_tokens: cacheRead, cache_write_tokens: cacheWrite } : base;

  void db.from("usage_logs").insert(row).then(({ error }) => {
    if (!error) return;
    // Colonnes cache absentes (migration usage_logs_cache_tokens.sql pas
    // encore appliquée) : on replie le cache dans input_tokens en
    // "équivalent-coût" plutôt que de perdre la ligne.
    if (withCache && (error.code === "PGRST204" || error.code === "42703" || /cache_(read|write)_tokens/.test(error.message))) {
      void db
        .from("usage_logs")
        .insert({ ...base, input_tokens: inputTokens + cacheEquivalentInput(model, cacheRead, cacheWrite) })
        .then(({ error: e2 }) => {
          if (e2) console.error("[logUsage] insert failed:", e2.message);
        });
      return;
    }
    console.error("[logUsage] insert failed:", error.message);
  });
}
