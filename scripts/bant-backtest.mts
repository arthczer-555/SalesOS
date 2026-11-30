/**
 * Backtest du score BANT (décision du 30/11/2026) : LECTURE SEULE.
 *
 * Pour chaque deal ouvert des pipelines Prospection et Sales (hors nurture) qui
 * a un KUNA en base : score en service et sa bande, score BANT recalculé depuis
 * le KUNA stocké et sa bande, et si la carte changerait de colonne HubSpot à son
 * prochain call scoré (workflow [PIPE] 01 : seules les cartes de Prospection
 * hors R1 scheduled, avec forced_move faux et sale_type différent de rfp).
 * Sert à prévenir Gaëlle avant la bascule.
 *
 * Limite : le KUNA stocké a été produit par l'ancien prompt (base des hypothèses
 * déduite de la source). Le BANT du prochain call, avec le nouveau prompt, peut
 * différer de quelques points.
 *
 * Usage :
 *   node --env-file=.env.local --no-warnings --import ./scripts/ts-hooks/register.mjs scripts/bant-backtest.mts [--out fichier.md]
 */

import { writeFileSync } from "node:fs";
import { db } from "@/lib/db";
import { hubspotFetch } from "@/lib/hubspot";
import { computeBantScore, scoreBand, SCORE_BAND_DISPLAY, type ScoreBand } from "@/lib/deals/bant";
import { sanitizeKuna } from "@/lib/deals/kuna";
import { isEnrollableByScoreWorkflow, isNurtureStage, PIPELINE_IDS, pipelineKeyOf, stageDef } from "@/lib/hubspot/pipeline-model";

type Deal = { id: string; properties: Record<string, string | null> };

const outIdx = process.argv.indexOf("--out");
const outPath = outIdx > 0 ? process.argv[outIdx + 1] : null;

async function openDeals(): Promise<Deal[]> {
  const all: Deal[] = [];
  let after: string | undefined;
  do {
    const res = await hubspotFetch<{ results: Deal[]; paging?: { next?: { after?: string } } }>("/crm/v3/objects/deals/search", "POST", {
      filterGroups: [{
        filters: [
          { propertyName: "pipeline", operator: "IN", values: [PIPELINE_IDS.prospection, PIPELINE_IDS.sales] },
          { propertyName: "hs_is_closed", operator: "EQ", value: "false" },
        ],
      }],
      properties: ["dealname", "pipeline", "dealstage", "hubspot_owner_id", "score_medic_kuna", "forced_move", "sale_type"],
      limit: 200,
      ...(after ? { after } : {}),
    });
    all.push(...res.results);
    after = res.paging?.next?.after;
  } while (after);
  return all.filter((d) => !isNurtureStage(d.properties.dealstage));
}

async function owners(): Promise<Map<string, string>> {
  const res = await hubspotFetch<{ results: { id: string; firstName?: string; lastName?: string }[] }>("/crm/v3/owners?limit=500");
  return new Map(res.results.map((o) => [o.id, [o.firstName, o.lastName].filter(Boolean).join(" ")]));
}

async function main() {
  const [deals, ownerNames] = await Promise.all([openDeals(), owners()]);
  const scores = new Map<string, { score: { total?: number; components?: { key?: string }[] } | null; kuna: unknown; hubspot_score: number | null }>();
  const ids = deals.map((d) => d.id);
  for (let i = 0; i < ids.length; i += 150) {
    const { data, error } = await db.from("deal_scores").select("deal_id, score, kuna, hubspot_score").in("deal_id", ids.slice(i, i + 150));
    if (error) throw new Error(`deal_scores: ${error.message}`);
    for (const r of data ?? []) scores.set(r.deal_id as string, r as never);
  }

  type Row = { name: string; owner: string; pipeline: string; stage: string; before: number | null; beforeBand: ScoreBand | null; after: number; afterBand: ScoreBand; capped: boolean; letters: string; synced: boolean; moves: string };
  const rows: Row[] = [];
  let noKuna = 0;
  for (const d of deals) {
    const p = d.properties;
    const s = scores.get(d.id);
    const kuna = sanitizeKuna(s?.kuna);
    if (!kuna) { noKuna++; continue; }
    const bant = computeBantScore(kuna);
    const before = typeof s?.score?.total === "number" ? Math.round(s.score.total) : null;
    const beforeBand = before !== null ? scoreBand(before) : null;
    const enroll = isEnrollableByScoreWorkflow({ pipeline: p.pipeline, dealstage: p.dealstage, forced_move: p.forced_move, sale_type: p.sale_type });
    const changesBand = beforeBand !== bant.band;
    rows.push({
      name: p.dealname ?? d.id,
      owner: ownerNames.get(p.hubspot_owner_id ?? "") ?? "-",
      pipeline: pipelineKeyOf(p.pipeline) ?? "?",
      stage: stageDef(p.dealstage)?.label ?? p.dealstage ?? "?",
      before,
      beforeBand,
      after: bant.total,
      afterBand: bant.band,
      capped: bant.capped,
      letters: bant.pillars.map((x) => `${x.letter}${x.earned}`).join(" "),
      synced: typeof s?.hubspot_score === "number",
      moves: !changesBand ? "same band" : enroll.enrollable ? `moves to ${SCORE_BAND_DISPLAY[bant.band]} at next call` : `band changes, card not moved (${enroll.reason})`,
    });
  }

  rows.sort((a, z) => Number(z.beforeBand !== z.afterBand) - Number(a.beforeBand !== a.afterBand) || z.after - a.after);
  const dist = (pick: (r: Row) => ScoreBand | null) => {
    const c: Record<string, number> = { low: 0, medium: 0, high: 0, qualified: 0 };
    for (const r of rows) { const b = pick(r); if (b) c[b]++; }
    return `${c.low} low · ${c.medium} medium · ${c.high} high · ${c.qualified} qualified`;
  };
  const changed = rows.filter((r) => r.beforeBand !== r.afterBand);
  const md = [
    `# Score BANT : backtest du ${new Date().toLocaleDateString("fr-FR")}`,
    ``,
    `${rows.length} deals ouverts (Prospection + Sales, hors nurture) avec un KUNA ; ${noKuna} sans KUNA (pas de score tant qu'ils ne sont pas rescorés).`,
    ``,
    `- Score actuel : ${dist((r) => r.beforeBand)}`,
    `- Score BANT : ${dist((r) => r.afterBand)}`,
    `- ${changed.length} changent de bande ; ${changed.filter((r) => r.moves.startsWith("moves")).length} changeraient de colonne HubSpot au prochain call.`,
    ``,
    `KUNA stocké produit par l'ancien prompt : le BANT du prochain call peut différer de quelques points.`,
    ``,
    `| Deal | Owner | Pipeline | Étape | Actuel | BANT | Lettres | Synchro | Effet |`,
    `|---|---|---|---|---|---|---|---|---|`,
    ...rows.map((r) => `| ${r.name.replace(/\|/g, "/")} | ${r.owner} | ${r.pipeline} | ${r.stage} | ${r.before ?? "-"} ${r.beforeBand ?? ""} | ${r.after} ${r.afterBand}${r.capped ? " (plafonné)" : ""} | ${r.letters} | ${r.synced ? "oui" : "non"} | ${r.moves} |`),
  ].join("\n");
  if (outPath) {
    writeFileSync(outPath, md);
    console.log(`Written to ${outPath}`);
  }
  console.log(md.split("\n").slice(0, 10).join("\n"));
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
