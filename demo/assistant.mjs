import { randomBytes } from "node:crypto";
import { searchAtlas } from "./search.mjs";
import { caseWorkspace } from "./case-workspace.mjs";

// Selection text only lives long enough for a local browser to collect it once.
// Public clients may use /api/ask directly, never the local handoff.
export function selectionInbox(port) {
  const pending = new Map();
  const local = `127.0.0.1:${port}`;
  const cleanup = () => {
    for (const [key, entry] of pending) if (entry.until <= Date.now()) pending.delete(key);
  };
  setInterval(cleanup,5000).unref();
  return function handle(headers,payload,claim) {
    if (headers.host !== local || (headers.origin && headers.origin !== "http://"+local) ||
        ["cf-ray","cf-connecting-ip","x-forwarded-for","x-forwarded-host","forwarded"].some(h=>headers[h])) {
      throw new RangeError("Open the MedGraph selection service on this Mac.");
    }
    cleanup();
    if (claim) {
      const entry=pending.get(payload?.token);
      if (!entry) throw new RangeError("This selection expired or has already been used. Select the text again.");
      pending.delete(payload.token);
      return {text:entry.text};
    }
    const text=payload?.text;
    if (typeof text !== "string" || !text.trim() || text.length>12000) throw new RangeError("Select 1 to 12,000 characters.");
    if (pending.size>=16) pending.delete(pending.keys().next().value);
    const token=randomBytes(32).toString("hex");
    pending.set(token,{text,until:Date.now()+60000});
    return {token};
  };
}

const forms = [
  [/^(?:what (?:is|are) |define |explain |tell me about )?(?:the )?(?:icd(?:-?10)?(?:-?cm)? )?codes? (?:for|of) (.+)$/i,"coding"],
  [/^(?:what (?:is|are) )?(?:the )?(?:symptoms?|signs|findings) (?:for|of|in) (.+)$/i,"findings"],
  [/^(?:what (?:is|are) )?(?:the )?(?:prevalence|incidence) (?:of|for) (.+)$/i,"prevalence"],
  [/^how (?:rare|common) is (.+)$/i,"prevalence"],
  [/^(?:how (?:can (?:i|we|one) )?(?:to )?prevent|prevention of) (.+)$/i,"prevention"],
  [/^(?:what (?:is|are) )?(?:the )?reported reactions (?:of|for|to) (.+)$/i,"reactions"],
  [/^(?:(?:what|which)(?: (?:is|are))? |(?:show|list)(?: me)? )?(?:the )?(?:prices?|mrps?|packs?|pack sizes?|brands?|strengths?|formulations?)(?: (?:are|is))?(?: (?:listed|available|sold|recorded))? (?:of|for) (.+)$/i,"packs"],
  [/^(.+?) (?:price|mrp|packs|brands)$/i,"packs"],
  [/^(?:what (?:is|are) |define |explain |tell me about )(.+)$/i,null],
];

const labelTopics = [
  ["dosage_and_administration", "dosage and administration|dosage|dosing|dose"],
  ["dosage_forms_and_strengths", "dosage forms and strengths|dosage forms"],
  ["adverse_reactions", "adverse reactions?|side effects?"],
  ["boxed_warning", "boxed warnings?|black.box warnings?"],
  ["warnings_and_cautions", "warnings?(?: and (?:precautions|cautions))?|precautions"],
  ["contraindications", "contraindications?"],
  ["drug_interactions", "(?:drug )?interactions?"],
  ["pediatric_use", "p(?:ae|e)diatric(?:s| (?:use|dosing|dosage))?"],
  ["pregnancy", "pregnancy"],
  ["use_in_specific_populations", "use in specific populations"],
  ["mechanism_of_action", "mechanism of action"],
  ["monitoring", "monitoring"],
  ["laboratory_tests", "laboratory tests?"],
].map(([field, text]) => [field,
  new RegExp(`^(?:(?:what (?:is|are)|show(?: me)?|list) )?(?:the )?(?:${text}) (?:of|for|to) (.+)$`, "i"),
  new RegExp(`^(.+?) (?:${text})$`, "i")]);

export async function ask(payload,run,bridges) {
  const text=typeof payload?.text==="string" ? payload.text.trim() : "";
  if (text.length<2 || text.length>12000) throw new RangeError("Enter 2 to 12,000 characters.");
  const single=text.length<=140 && !/[\r\n]/.test(text);
  const phrase=text.replace(/[?.!]+$/,"").trim();
  const isQuestion = /^(?:what|which|how|why|when|does|did|could|can|is|are|was|were|do|should|may)\b/i.test(text);
  const clinicalQuestion = /\b(?:treat\w*|therap\w*|safe\w*|unsafe|contraindicat\w*|indicat\w*|interact\w*|prescri\w*|dos(?:e|ing|age)|take|taking|recommend\w*|caus\w*|diagnos\w*|should|would|likely|most appropriate|used for)\b/i.test(text);
  let labelRoute;
  if (single) {
    for (const [field, prefix, suffix] of labelTopics) {
      const match = phrase.match(prefix) ?? (!isQuestion && phrase.match(suffix));
      if (!match) continue;
      labelRoute = { field, subject: match[1].trim() };
      break;
    }
  }
  const route = single && !labelRoute && !clinicalQuestion && forms.find(([pattern])=>pattern.test(phrase));
  const subject = labelRoute?.subject ?? (route ? phrase.match(route[0])[1].trim() : phrase);
  const lookup = q=>searchAtlas(new URL("http://localhost/api/search?"+new URLSearchParams({q})),run);
  let result;
  if (single && (!isQuestion || route || labelRoute) && subject.length>=2 && subject.length<=100 && subject.split(/\s+/).length<=10) {
    result=await lookup(subject);
    const product = result.product ? { product: result.product } : {};
    if (result.exact && !labelRoute) return {kind:"record",id:result.exact,section:route?.[1] || result.section || null,...product};
    if (labelRoute && result.subjects.some(row => row.type === "medicine")) {
      if (!result.exact) return { kind: "choices", ...result, section: "label", field: labelRoute.field };
      if (result.subjects.some(row => row.id === result.exact && row.type === "medicine"))
        return { kind: "record", id: result.exact, section: "label", field: labelRoute.field, ...product };
    }
  }
  // Report co-occurrence has a different meaning from treatment, cause or safety.
  const relational = /\b(?:connect\w*|link\w*|relationship|related|associated|reported|co-occur\w*|share\w*)\b/i.test(text);
  if (single && !clinicalQuestion && (!isQuestion || relational) && !/\b(?:no|not|denies|without|negative|possible|maybe|patient|year.old|years.old|history of|present(?:s|ed)?|mg|allergy|allergic)\b/i.test(text)
      && /[\s,+;\/]/.test(text)) {
    const related=await bridges(text,run);
    if (related.paths.length || related.entities.length>1) return {kind:"connections",...related};
  }
  if (!labelRoute && result && (result.subjects.length || result.packs.length) && (!text.includes("?") || route) &&
      !/\b(with|and|plus|versus|vs)\b|[+,;]/i.test(subject)) return {kind:"choices",...result};
  const questionOnly = single && !/[.!?]\s/.test(text) && (isQuestion || text.endsWith("?") || clinicalQuestion);
  const data = await caseWorkspace(questionOnly
    ? {action:"intake",text:"",question:text}
    : {action:"intake",text},run);
  if (data.evidenceAnswer || data.casePlan.observed.length || data.casePlan.history.length || data.suggestion)
    return {kind:"case",data};
  return {kind:"choices",subjects:result?.subjects ?? [],packs:result?.packs ?? [],total:result?.total || 0};
}
