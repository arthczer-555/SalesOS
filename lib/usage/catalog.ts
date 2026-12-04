/**
 * Catalogue des appels Claude loggés dans `usage_logs` : chaque clé `feature`
 * (dernier argument de logUsage) est rattachée à une feature produit (groupe)
 * avec un libellé et une description en anglais (affichés dans l'admin, le
 * bilan Slack mensuel et renvoyés par l'outil get_ai_usage).
 *
 * Une feature produit fait souvent plusieurs appels (ex. Sales Coach : choix du
 * deal, barrière meeting interne, analyse, récap, faits du call) : c'est le
 * groupe qui répond à "combien coûte le Sales Coach", la clé qui répond à
 * "quel appel coûte".
 *
 * Une clé absente du catalogue n'est jamais perdue : elle tombe dans le groupe
 * de son préfixe (clients_, deals_...) ou dans "Other", avec la clé brute en
 * libellé. Penser quand même à l'ajouter ici à chaque nouveau logUsage.
 */

export type FeatureGroup =
  | "CoachelloAI"
  | "Agents"
  | "Clients"
  | "Sales Coach"
  | "Deals"
  | "New meetings (#1y)"
  | "Inbound leads (#1a)"
  | "Prospecting"
  | "Signals"
  | "Marketing"
  | "Watch List"
  | "Org chart"
  | "Briefing"
  | "RAG Insights"
  | "Other";

export type FeatureInfo = { key: string; group: FeatureGroup; label: string; description: string };

type Entry = { group: FeatureGroup; label: string; description: string };

const CATALOG: Record<string, Entry> = {
  // CoachelloAI
  chat: { group: "CoachelloAI", label: "Chat answers", description: "Every CoachelloAI answer (web chat and Slack), agentic loop with tools, prompt caching included" },
  conversations: { group: "CoachelloAI", label: "Conversation titles", description: "Automatic title of a new conversation (first message only)" },
  "ask-context": { group: "CoachelloAI", label: "Ask context (legacy)", description: "Former contextual question widget" },

  // Agents
  agents: { group: "Agents", label: "Agent runs", description: "Scheduled and manual runs of the Agents (/agents), agentic loop with tools" },
  agents_design: { group: "Agents", label: "Agent designer", description: "AI designer that turns a request into an agent configuration" },

  // Clients
  clients_programs: { group: "Clients", label: "Programs extraction", description: "Program cards of a client account (status, offer, objective, risk)" },
  clients_refresh_fields: { group: "Clients", label: "Account fields refresh", description: "Weekly / manual refresh of the client account fields" },
  clients_enrich_fields: { group: "Clients", label: "Account fields extraction", description: "First enrichment of a client account after closed won (30 fields)" },
  clients_insights: { group: "Clients", label: "Insights and next actions", description: "Account insights, risks and next actions" },
  clients_hubspot_suggestions: { group: "Clients", label: "HubSpot field suggestions", description: "Suggested values for the missing HubSpot deal fields of an account" },
  clients_coach_brief: { group: "Clients", label: "Coach brief", description: "Brief for the coaches of an account" },
  clients_health_summary: { group: "Clients", label: "Health summary", description: "One-paragraph health summary of an account" },
  clients_health_tone: { group: "Clients", label: "Health tone", description: "Tone of the recent exchanges, used by the health score" },
  clients_deal_recap: { group: "Clients", label: "Deal recap", description: "How the deal was signed: pain, objections, promises, onboarding risks" },
  clients_news_rank: { group: "Clients", label: "News ranking", description: "Ranking of the news found about an account (enrichment)" },
  clients_refresh_news_rank: { group: "Clients", label: "News ranking (refresh)", description: "Ranking of the news found about an account (refresh)" },
  clients_missing_info_email: { group: "Clients", label: "Missing info email", description: "Email draft asking the client for missing information" },
  clients_contract_end_backfill: { group: "Clients", label: "Contract end backfill", description: "One-off backfill of contract end dates" },

  // Sales Coach
  sales_coach_deal_match: { group: "Sales Coach", label: "Deal matching", description: "Picks the HubSpot deal a Claap meeting belongs to" },
  sales_coach_internal_check: { group: "Sales Coach", label: "Internal meeting check", description: "Detects internal meetings before any sales analysis" },
  sales_coach_no_deal_check: { group: "Sales Coach", label: "No-deal check", description: "Decides whether a meeting with no deal deserves a Slack message" },
  sales_coach_analyze: { group: "Sales Coach", label: "Prospect call analysis", description: "Coaching analysis of a prospect meeting (score, strengths, improvements)" },
  sales_coach_analyze_client: { group: "Sales Coach", label: "Client call analysis", description: "Analysis of a meeting with an existing client" },
  sales_coach_recap: { group: "Sales Coach", label: "Meeting recap", description: "Meeting recap posted on Slack and in HubSpot" },
  sales_coach_call_facts: { group: "Sales Coach", label: "Call facts to HubSpot", description: "What the prospect said, written to the deal fields (with the second check)" },
  sales_coach_email_draft: { group: "Sales Coach", label: "Follow-up email", description: "Follow-up email draft after a meeting" },
  sales_coach_email_rewrite: { group: "Sales Coach", label: "Follow-up email rewrite", description: "Rewrite of a follow-up email draft" },
  claap_meeting_summary: { group: "Sales Coach", label: "Claap summary (legacy)", description: "Former Claap meeting summary" },
  ae_coaching: { group: "Sales Coach", label: "AE coaching (legacy)", description: "Former AE coaching digest" },

  // Deals
  deals_score: { group: "Deals", label: "Deal scoring", description: "BANT / KUNA scoring of a deal (on demand, webhooks, after a call)" },
  deals_score_batch: { group: "Deals", label: "Bi-monthly scoring batch", description: "Mass scoring on the 1st and the 15th through the Batch API (half price)" },
  deals_analyze: { group: "Deals", label: "Deal analysis", description: "Opportunity analysis on the deal page" },
  deals_loss_analyze: { group: "Deals", label: "Loss analysis", description: "Closed lost analysis: why, root cause, when and how to reopen" },
  deals_pipeline_review: { group: "Deals", label: "Pipeline review", description: "Private Slack pipeline review of each AE" },
  deals_email: { group: "Deals", label: "Deal email", description: "Deal follow-up email" },
  deals_email_rewrite: { group: "Deals", label: "Deal email rewrite", description: "Rewrite of a deal follow-up email" },
  deals_ae_digest: { group: "Deals", label: "AE digest (legacy)", description: "Former AE deal digest, replaced by the pipeline review" },

  // New meetings (#1y)
  meetings_extract: { group: "New meetings (#1y)", label: "Announcement reading", description: "Reads a meeting announced in #1y-new-meetings (contact, company, date, source)" },
  meetings_thread: { group: "New meetings (#1y)", label: "Thread replies", description: "Reads the replies in the thread of an announcement" },
  meetings_lead_thread: { group: "New meetings (#1y)", label: "Lead thread", description: "Links an announcement to the inbound lead thread" },

  // Inbound leads (#1a)
  lead_analysis: { group: "Inbound leads (#1a)", label: "Lead analysis", description: "Analysis of an inbound lead (fit, HubSpot match, proposal in the #1a thread)" },

  // Prospecting
  prospecting_research: { group: "Prospecting", label: "Research brief", description: "Research brief per prospect (LinkedIn, news, jobs, CRM)" },
  prospecting_write: { group: "Prospecting", label: "Sequence writing", description: "Full sequence writing per prospect" },
  prospecting_step: { group: "Prospecting", label: "Step rewrite / quick email", description: "Single step regeneration and quick email" },
  prospecting_propose: { group: "Prospecting", label: "Sequence draft (Build with AI)", description: "Build with AI sequence proposal" },
  prospecting_distill: { group: "Prospecting", label: "Persona messaging", description: "Persona messaging distilled from Notion" },
  prospection_search: { group: "Prospecting", label: "AI prospect search", description: "Natural language prospect search in HubSpot" },
  prospection_linkedin: { group: "Prospecting", label: "LinkedIn message", description: "LinkedIn message draft" },
  prospection_generate: { group: "Prospecting", label: "Email (legacy)", description: "Former prospecting email generation" },
  prospection_details: { group: "Prospecting", label: "Context fields (legacy)", description: "Former context fields inferred from HubSpot" },
  prospection_bulk: { group: "Prospecting", label: "Bulk email (legacy)", description: "Former bulk email generation" },
  mass_prospection_generate: { group: "Prospecting", label: "Mass prospecting (legacy)", description: "Former mass prospecting generation" },

  // Signals
  signals_classify: { group: "Signals", label: "Signal scoring", description: "Scoring of the buying signals found by the sweep" },
  signals_nominee: { group: "Signals", label: "Lead nominee", description: "Picks the person to contact for a signal" },
  signals_author: { group: "Signals", label: "Message writing", description: "Writes the outreach message for a signal" },

  // Marketing
  marketing_content_analyze: { group: "Marketing", label: "Content analysis", description: "Analysis of the published content" },
  marketing_content_theme: { group: "Marketing", label: "Content themes", description: "Theme suggestions for new content" },
  marketing_content_write_article: { group: "Marketing", label: "Article writing", description: "Article writing from the content page" },
  marketing_content_generate: { group: "Marketing", label: "Article generation", description: "Article generation" },
  marketing_content_generate_en: { group: "Marketing", label: "Article generation (EN)", description: "English article generation" },
  marketing_content_generate_fr: { group: "Marketing", label: "Article generation (FR)", description: "French article generation" },
  marketing_linkedin_analyze: { group: "Marketing", label: "LinkedIn analysis", description: "Analysis of the LinkedIn posts" },
  marketing_linkedin_generate: { group: "Marketing", label: "LinkedIn post", description: "LinkedIn post generation" },
  marketing_keyword_relevance: { group: "Marketing", label: "Keyword relevance", description: "SEO keyword relevance classification" },
  video_script: { group: "Marketing", label: "Video script", description: "Video Studio script" },

  // Watch List
  watchlist_ae_analysis: { group: "Watch List", label: "AE analysis", description: "Watch List account analysis for an AE" },
  watchlist_email_draft: { group: "Watch List", label: "Email draft", description: "Email draft from a Watch List brief" },
  watchlist_market_intel: { group: "Watch List", label: "Market intel", description: "Market news analysis" },
  watchlist_ai_summary: { group: "Watch List", label: "AI summary (legacy)", description: "Former Watch List summary" },
  competitive: { group: "Watch List", label: "Competitive watch (legacy)", description: "Former competitive watch" },
  market_context: { group: "Watch List", label: "Market context (legacy)", description: "Former market context" },
  market_scan: { group: "Watch List", label: "Market scan (legacy)", description: "Former market scan" },

  // Org chart
  orgchart_classify: { group: "Org chart", label: "Hierarchy classification", description: "Classifies the contacts of an org chart into levels" },
  orgchart_bu_analyze: { group: "Org chart", label: "Business unit analysis", description: "Business unit analysis of an org chart" },

  // Briefing
  briefing: { group: "Briefing", label: "Meeting briefing", description: "Pre-meeting briefing (HubSpot context + calendar)" },

  // RAG Insights
  rag_insights: { group: "RAG Insights", label: "Question judge", description: "Weekly review of the questions asked to CoachelloAI" },
  rag_gaps: { group: "RAG Insights", label: "Notion gaps", description: "Gaps of the Notion knowledge base found from the questions" },
};

// Repli par préfixe pour une clé absente du catalogue (nouvelle feature non
// déclarée) : elle reste rangée dans la bonne famille.
const PREFIX_GROUPS: [string, FeatureGroup][] = [
  ["clients_", "Clients"],
  ["sales_coach_", "Sales Coach"],
  ["deals_", "Deals"],
  ["meetings_", "New meetings (#1y)"],
  ["lead_", "Inbound leads (#1a)"],
  ["prospecting_", "Prospecting"],
  ["prospection_", "Prospecting"],
  ["signals_", "Signals"],
  ["marketing_", "Marketing"],
  ["watchlist_", "Watch List"],
  ["orgchart_", "Org chart"],
  ["rag_", "RAG Insights"],
  ["agents_", "Agents"],
];

export const UNLABELED_KEY = "(none)";

export function describeFeature(key: string | null | undefined): FeatureInfo {
  if (!key) {
    return { key: UNLABELED_KEY, group: "Other", label: "Unlabeled calls", description: "Calls logged without a feature key (before March 2026)" };
  }
  const entry = CATALOG[key];
  if (entry) return { key, ...entry };
  const group = PREFIX_GROUPS.find(([prefix]) => key.startsWith(prefix))?.[1] ?? "Other";
  return { key, group, label: key, description: "Not described in lib/usage/catalog.ts yet" };
}

/** Toutes les clés connues, pour le catalogue de l'admin. */
export function catalogEntries(): FeatureInfo[] {
  return Object.entries(CATALOG).map(([key, e]) => ({ key, ...e }));
}
