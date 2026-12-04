/**
 * Catalogue des sources qu'un agent peut lire. Une source = une famille
 * d'outils de CoachelloAI (lib/chat/tools/). Isomorphe : la correspondance
 * source -> outils réels vit côté serveur dans lib/agents/tools.ts.
 *
 * Les descriptions sont lues par le designer IA pour choisir les sources :
 * elles disent ce que la source contient vraiment, pas un slogan.
 */

import type { LogoKey } from "@/app/_components/tool-logo";

export type AgentSourceKey =
  | "hubspot"
  | "clients"
  | "revenue"
  | "claap"
  | "slack"
  | "gmail"
  | "drive"
  | "improvement_plan"
  | "notion"
  | "linkedin"
  | "web"
  | "ai_usage";

export type AgentSourceDef = {
  key: AgentSourceKey;
  label: string;
  description: string;
  logo: LogoKey;
  /** Avertissement affiché quand la source est cochée (coût, connexion...). */
  note?: string;
};

export const AGENT_SOURCES: AgentSourceDef[] = [
  {
    key: "hubspot",
    label: "HubSpot CRM",
    description:
      "Deals, pipeline, contacts, companies and their activity (emails, calls, meetings, notes). Sales activity per salesperson by week, month or quarter, same numbers as the AE Activity dashboard: calls (connected, cold), emails sent, meetings declared in #1y-new-meetings with their acquisition channel, inbound leads, deals opened, won and lost. Lost deals to reopen, from the CoachelloHQ loss analyses (Deals page, Closed lost column): reopen date (filter by date window, overdue included on request), why the deal was lost (reason, root cause), who to contact and how to reopen. Deal qualification as shown on the Deals page: the one-sentence summary at the top of the deal (offer AI, Hybrid or Human, how far the deal has gone, what will decide it; written at each rescoring since 4 Dec 2026), BANT qualification score /100 (Budget, Authority, Need, Timeline, 25 each, computed in code from the KUNA evidence; 40 = Opportunity medium, 60 = high, 80 = Qualified opportunity, which moves the card to the Sales pipeline), the detail of each letter and what to confirm to reach the next band, next move, KUNA on 10 dimensions, buying committee, active contacts (competition, executive sponsor and threading are shown, not scored). Every deal in the pipeline list carries its BANT score and band. Pipeline review of a salesperson (the private Slack message AEs get after the scoring of the 1st and the 15th, recomputed live): open cards per column, score levels up or down since the last scoring, the BANT criterion missing most often, Sales cards with a weak score, Prospection cards within 10 points of the next column, cards with no contact for 30+ days. Deals moved to Closed lost in both pipelines, as in the #15-closed-lost Slack alert: date lost, owner, lost reason (category) and the detail typed by the salesperson, reactivable, reactivation date. Two card pipelines since 30 Nov: Prospection (leads: R1 scheduled, Scoping (SQL), Opportunity low / medium / high) then Sales (deals, from Qualified opportunity). What CoachelloHQ wrote to HubSpot card by card (card created from a meeting announced in #1y-new-meetings, call task created when a lead is validated and closed when the card is created, move from R1 scheduled to Scoping after the R1, qualification score written) and the meetings waiting for a person's confirmation (✅ on Slack) before anything is written. What CoachelloHQ wrote on the deal after each analyzed call (since 3 Dec 2026): fields filled with the exact sentence of the prospect, values kept because a person typed them, recap note posted in the activities, next step agreed. Since 30 Nov, a validated lead gives a contact and a call task, no card: the salesperson creates the card by hand in HubSpot (contact, company, R1 date, owner, Source, Sale type) and CoachelloHQ posts each new Prospection card in #1y-new-meetings, each one tracked (who created it, fields, missing fields, inbound lead linked). In #1y the bot replies to an announcement only when no card exists (reminder + offer to create it) or when unsure; each announcement is tracked (contact, company, meeting date, Source, owner, status, HubSpot card). Coverage gaps between cards and Claap meetings: Prospection cards whose R1 date passed with no Claap meeting on the card, meetings with no card, meetings sitting on a card already lost (duplicate card likely).",
    logo: "hubspot",
  },
  {
    key: "clients",
    label: "Client accounts",
    description: "CoachelloHQ client files: account tier (Tier 1 = most important), health score, programs (one per program: status Not started / Set up / POC / Live / Turned off, Human or AI Role-Play, tripartite, objective, risk), contacts, goals, deal recap (the pain that brought the client to coaching, how the deal was signed, objections, sales promises, onboarding risks), next actions, key dates (signature, kickoff, last contact, next billing, contract start and end), billed revenue, Claap meetings of the account, live HubSpot deal fields (qualification, champion, budget, contract duration, billing). Can list the accounts whose contract ends in the next N days (renewals).",
    logo: "coachello",
  },
  {
    key: "revenue",
    label: "Revenue sheet",
    description:
      "Every invoice with its date, client, amount and AE/AM/CSM (any period: week, month, quarter), billed revenue per client and per year, target vs billed per client (year and quarters, YoY status: expansion, churn), target vs billed per salesperson, the 2026 forecast and weekly sales review, company KPIs vs targets, the 2026 team pot (pot amount, €50k milestones reached and who pushed us over, invoices since 30 Oct, AI Roleplay bonus, pace to €2.7M / €3M). Source of truth for revenue, not HubSpot.",
    logo: "sheets",
  },
  {
    key: "claap",
    label: "Claap meetings",
    description:
      "Recorded meetings with prospects and clients, and their transcripts. All the meetings analyzed by the Sales Coach on an account (all its cards), as on the deal page: meeting type, coaching score /10, the deal's qualification score before and after each meeting (recorded since 30 Nov 2026) and its band, and for meetings linked to no card, whether the sales reps were messaged on Slack and why (partner, client and other non-sales meetings get no message). What CoachelloHQ wrote on the deal after each analyzed call (since 3 Dec 2026): fields filled with the exact sentence of the prospect, values kept because a person typed them, recap note posted in the activities, next step agreed. Coverage gaps between Claap meetings and HubSpot cards, as in Arthur's Monday Slack report: meetings of the last 30 days left with no card (and what the automatic check decided), meetings linked to a card already lost before the meeting (with the open card of the same company, if any), Prospection cards whose R1 date passed in the last 7 days with no Claap meeting on the card, Sales Coach analyses of the last 7 days to re-run (error, stuck, incomplete, no transcript).",
    logo: "claap",
  },
  {
    key: "slack",
    label: "Slack",
    description:
      "List channels, read a channel over a date range and search messages in Coachello's Slack. Knows the key channels: #1a-new-incoming-leads (inbound leads), #1y-new-meetings (sales meetings booked), #2x-booking-notifications (coaching session bookings). Counted in code: inbound leads (posted, qualified = validated by the team, awaiting review, with their call task, and the bot's proposal in the lead's thread: waiting for Quentin, validated by tagging the owner, rejected, or skipped for email-only forms) and coaching bookings (new, orientation calls, reschedules, cancellations, internal coaches apart). Meetings announced in #1y-new-meetings as read by CoachelloHQ (contact, company, meeting date, Source, owner, whether a card existed, was created by the bot or created by hand afterwards), and the cards created by hand in HubSpot that CoachelloHQ posted there (creator, fields, missing fields).",
    logo: "slack",
  },
  {
    key: "gmail",
    label: "Gmail",
    description: "Your own inbox: search and read emails.",
    logo: "gmail",
    note: "Reads your inbox. Requires Gmail connected in Settings.",
  },
  {
    key: "drive",
    label: "Google Drive",
    description: "Search and read Google Docs, Sheets and files shared with Coachello. Not the improvement plan (see Improvement plan).",
    logo: "drive",
  },
  {
    key: "improvement_plan",
    label: "Improvement plan",
    description:
      "Coachello's improvement plan + ownership (Drive workbook, one tab per team: Cross team, Legal Security, HR, Finance, Founders, Marketing, Sales, Product-Dev, To do). Every task with its theme, concrete actions, priority, owner(s) matched to CoachelloHQ people or groups (Everyone, Founders, Sales team, AEs, AMs, CSMs, Marketing, Product), deadline (exact date, end of month, end of quarter, or continuous) and status (to do, in progress, done, not filled in), with an overdue flag. Filter by owner, tab, status, priority, deadline. Built for reminders: send each owner their open, overdue or upcoming tasks (personalized send to a group), or a weekly digest of what is due. Admins see the whole plan; anyone else only their own tasks. Read-only: cannot tick a task or edit the file, and the file has no history (no \"new tasks since\"). Agents only, not available in CoachelloAI.",
    logo: "sheets",
  },
  {
    key: "notion",
    label: "Coachello knowledge",
    description: "Notion knowledge base: programs, pricing, playbooks, positioning, processes.",
    logo: "notion",
  },
  {
    key: "linkedin",
    label: "LinkedIn",
    description: "People and company profiles, posts and job openings.",
    logo: "linkedin",
    note: "Paid data provider, slower. Use only when it adds real value.",
  },
  {
    key: "web",
    label: "Web search",
    description: "News and public web pages (companies, competitors, market).",
    logo: "web",
  },
  {
    key: "ai_usage",
    label: "AI usage costs",
    description:
      "What CoachelloHQ's Claude API calls cost, as on Admin > Logs & Usage and in the monthly Slack report: total in dollars, calls and tokens for a month or the last N days, split by product feature (CoachelloAI, Agents, Clients, Sales Coach, Deals, New meetings, Inbound leads, Prospecting, Signals, Marketing, Watch List, Org chart, Briefing, RAG Insights), by call inside each feature, and by person (System = crons and webhooks). Admins see everyone, anyone else only their own calls. Estimated from CoachelloHQ logs at Anthropic list prices: not the Anthropic invoice, and calls made outside CoachelloHQ are not included.",
    logo: "coachello",
  },
];

export const AGENT_SOURCE_KEYS = AGENT_SOURCES.map((s) => s.key);

export function isAgentSourceKey(v: unknown): v is AgentSourceKey {
  return typeof v === "string" && (AGENT_SOURCE_KEYS as string[]).includes(v);
}

export function sourceDef(key: AgentSourceKey): AgentSourceDef {
  return AGENT_SOURCES.find((s) => s.key === key) ?? AGENT_SOURCES[0];
}

export function normalizeSources(input: unknown): AgentSourceKey[] {
  if (!Array.isArray(input)) return [];
  // Ordre du catalogue, pas celui de la saisie : affichage stable.
  const set = new Set(input.filter(isAgentSourceKey));
  return AGENT_SOURCE_KEYS.filter((k) => set.has(k));
}
