/**
 * Tarifs Claude (API Anthropic, prix publics en $ par million de tokens) et
 * calcul du coût estimé d'une ligne de `usage_logs`. Source unique pour la
 * page admin (/admin et /admin/logs), le bilan mensuel Slack et l'outil
 * get_ai_usage : un même appel coûte partout le même prix.
 *
 * Conventions (doc Anthropic, vérifiée le 2026-12-04) :
 *  - écriture cache (TTL 5 min, le seul utilisé ici) = 1,25x le prix input ;
 *  - lecture cache = prix propre au modèle (0,1x sur Haiku 4.5, Sonnet 4.6 et
 *    Opus 4.x, 0,05x sur Sonnet 5.5 et Opus 5.5) ;
 *  - Batch API = -50 % sur tout, repérée par une feature suffixée `_batch`.
 *
 * C'est une ESTIMATION à partir de nos logs, pas la facture Anthropic : un
 * appel fait hors CoachelloHQ avec la même clé n'y figure pas.
 */

export type ModelPrice = { input: number; output: number; cacheRead: number };

const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-haiku-4-5": { input: 1, output: 5, cacheRead: 0.1 },
  "claude-sonnet-4-6": { input: 3, output: 15, cacheRead: 0.3 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-opus-4-6": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-4-8": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
};

/** Modèle inconnu du tableau : facturé au tarif Sonnet 4.6 (le plus cher des
 *  modèles courants du produit) et signalé dans les rapports, pour ne jamais
 *  sous-estimer en silence. */
const FALLBACK_PRICE: ModelPrice = MODEL_PRICES["claude-sonnet-4-6"];

const CACHE_WRITE_MULTIPLIER = 1.25;
const BATCH_DISCOUNT = 0.5;

export const PRICING_NOTE =
  "Estimated from CoachelloHQ usage logs at Anthropic list prices (cache write 1.25x, model-specific cache read, Batch API -50%). Not the Anthropic invoice: calls made outside CoachelloHQ are not included.";

/** "claude-haiku-4-5-20251001" -> "claude-haiku-4-5" */
export function normalizeModel(model: string): string {
  return model.replace(/-\d{8}$/, "");
}

export function isPricedModel(model: string): boolean {
  return normalizeModel(model) in MODEL_PRICES;
}

export function modelPrice(model: string): ModelPrice {
  return MODEL_PRICES[normalizeModel(model)] ?? FALLBACK_PRICE;
}

export type UsageTokens = {
  model: string;
  feature?: string | null;
  input_tokens: number;
  output_tokens: number;
  cache_read_tokens?: number | null;
  cache_write_tokens?: number | null;
};

export function isBatchFeature(feature: string | null | undefined): boolean {
  return !!feature && feature.endsWith("_batch");
}

/** Coût estimé en dollars d'une ligne de usage_logs. */
export function estimateCostUsd(row: UsageTokens): number {
  const p = modelPrice(row.model);
  const cost =
    row.input_tokens * p.input +
    (row.cache_write_tokens ?? 0) * p.input * CACHE_WRITE_MULTIPLIER +
    (row.cache_read_tokens ?? 0) * p.cacheRead +
    row.output_tokens * p.output;
  return (cost / 1_000_000) * (isBatchFeature(row.feature) ? BATCH_DISCOUNT : 1);
}

/**
 * Tokens de cache convertis en tokens input "équivalent-coût" pour ce modèle.
 * Sert seulement de repli quand les colonnes cache de usage_logs n'existent
 * pas encore (migration usage_logs_cache_tokens.sql non appliquée).
 */
export function cacheEquivalentInput(model: string, cacheRead: number, cacheWrite: number): number {
  const p = modelPrice(model);
  return Math.round(cacheWrite * CACHE_WRITE_MULTIPLIER + (cacheRead * p.cacheRead) / p.input);
}
