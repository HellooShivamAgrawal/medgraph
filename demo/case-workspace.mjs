import { splitExam } from "./teaching-case.mjs";
import { answerCase, localChoice, ontologyTerms } from "./case-evidence.mjs";
import { completedYears, readCaseAge, readCaseVitals } from "./case-vitals.mjs";
import { findFindingPassages } from "./finding-passages.mjs";
import { exploreApi, questionBank } from "./explorer.mjs";
import { isMedicineId, researchDisease, researchMedicine, resolveMedicine } from "./research-topics.mjs";

const normalize = (text) => text.toLowerCase().replace(/[‐‑–—]/g, "-").replace(/\s+/g, " ").trim();
const findings = [
  ["HP:0000952", "Jaundice", "yellow eyes", "yellow skin", "yellowing of the eyes", "yellowing of the skin", "icterus"],
  ["HP:0002094", "Shortness of breath", "breathlessness", "difficulty breathing", "dyspnea", "dyspnoea",
    "breathing difficulty", "trouble breathing", "difficult to breathe"],
  ["HP:0001945", "Fever", "high temperature", "pyrexia"],
  ["HP:0012735", "Cough", "coughing"],
  ["HP:0100749", "Chest pain"],
  ["HP:0033771", "Pleuritic chest pain"],
  ["HP:0001698", "Pericardial effusion"],
  ["HP:0034788", "Pericardial friction rub", "pericardial rub"],
  ...[["HP:0012251", "ST", "elevation"], ["HP:0031594", "PR", "depression"]].map(([id, segment, change]) => [
    id, `${segment} segment ${change}`,
    ...["", "-segment", " segment"].flatMap((suffix) => ["", "s"].map((plural) => `${segment}${suffix} ${change}${plural}`)),
  ]),
  ["HP:0025143", "Chills"],
  ["HP:0002027", "Abdominal pain", "belly pain", "stomach pain"],
  ["HP:0040319", "Dark urine"],
  ["HP:0011985", "Pale stools", "pale stool"],
  ["HP:0000989", "Itching", "itchy skin", "pruritus"],
  ["HP:0012378", "Fatigue", "tiredness"],
  ["HP:0002013", "Vomiting", "throwing up"],
  ["HP:0002018", "Nausea"],
  ["HP:0002014", "Diarrhea", "diarrhoea"],
  ["HP:0001824", "Weight loss"],
  ["HP:0000651", "Double vision", "diplopia"],
  ["HP:0000365", "Hearing impairment", "hearing loss", "reduced hearing"],
  ["HP:0000988", "Skin rash", "rash"],
  ["HP:0002315", "Headache", "headaches"],
  ["HP:0002105", "Coughing up blood", "hemoptysis", "haemoptysis"],
];
// Every follow-up the case engine can ask also participates in note extraction.
const followUps = [...findings];
for (const [id, name] of questionBank) {
  const entry = followUps.find(([key]) => key === id);
  if (!entry) followUps.push([id, name]);
  else if (!entry.includes(name)) entry.push(name);
}

// The free-text matcher normally skips single-word HPO terms. These names and
// EXACT aliases were checked against Phenotype nodes and positive HPO annotations.
// Keep the follow-up pool independent of new vocabulary for reading a note.
const followUpAliases = new Map([
  ["HP:0000508", ["ptosis", "drooping upper eyelid", "eyelid ptosis"]],
  ["HP:0001903", ["anaemia"]],
  ["HP:0002240", ["hepatomegaly"]],
  ["HP:0002205", ["recurrent respiratory infections"]],
  ["HP:0001324", ["muscular weakness"]],
]);
export const caseVocabulary = [
  ...followUps.map(([id, ...names]) => [id, ...names, ...(followUpAliases.get(id) ?? [])]),
  ["HP:0000622", "Blurred vision"],
  ["HP:0001962", "Palpitations", "heart palpitations", "skipped heart beat"],
  ["HP:0030828", "Wheezing"],
  ["HP:0031417", "Runny nose", "rhinorrhea", "nasal discharge"],
  ["HP:0033050", "Sore throat", "pharyngalgia", "throat pain"],
  ["HP:0001742", "Nasal congestion", "stuffy nose", "nasal obstruction"],
  ["HP:0003326", "Muscle pain", "myalgia", "muscle ache"],
  ["HP:0002829", "Joint pain", "arthralgia", "arthralgias"],
  ["HP:0000458", "Loss of smell", "anosmia"],
  ["HP:0002015", "Difficulty swallowing", "dysphagia", "swallowing difficulty"],
  ["HP:0000975", "Sweating", "diaphoresis", "hyperhidrosis"],
  ["HP:0002321", "Vertigo", "dizzy spell"],
  ["HP:0001279", "Syncope", "fainting spell"],
  ["HP:0000360", "Tinnitus", "ringing in the ears"],
  ["HP:0010307", "Stridor"],
  ["HP:0002019", "Constipation"],
  ["HP:0000421", "Nosebleed", "epistaxis", "nose bleed"],
  ["HP:0000790", "Blood in urine", "hematuria"],
  ["HP:0100518", "Dysuria"],
  ["HP:0000103", "Polyuria"],
  ["HP:0001959", "Extreme thirst", "polydipsia"],
];
const keyConditions = [
  ["MONDO:0005249", "Pneumonia", "neumonia"],
  ["MONDO:0004979", "Asthma"],
  ["MONDO:0005015", "Diabetes mellitus", "diabetes", "type 2 diabetes", "type 1 diabetes"],
  ["MONDO:0005002", "Chronic obstructive pulmonary disease", "copd"],
  ["MONDO:0005044", "Hypertensive disorder", "hypertension", "high blood pressure"],
  ["MONDO:0005252", "Heart failure", "cardiac failure"],
  ["MONDO:0005790", "Hepatitis A"],
  ["MONDO:0005344", "Hepatitis B"],
  ["MONDO:0005136", "Malaria"],
  ["MONDO:0005810", "Infectious mononucleosis", "mononucleosis"],
];
const intents = ["overview", "prevention", "guidance", "coding", "findings", "medicines", "resources"];
const modes = new Set(["yes", "no", "unknown"]);
const pattern = (term) => new RegExp(`\\b${normalize(term).replace(/[.*+?^$${}()|[\]\\]/g, "\\$&")}\\b`, "g");

// Extend a plural predicate across a list only when each item was recognized.
// "Fever and cough are absent" shares a status. "No cough, fever present" does not.
function predicateAfter(text, end, spans) {
  const direct = text.slice(end);
  for (;;) {
    const join = text.slice(end).match(/^\s*(?:,\s*(?:(?:and|or|nor)\s+)?|(?:and|or|nor)\s+)/);
    const next = join && spans.get(end + join[0].length);
    if (!next) break;
    end = next;
  }
  const tail = text.slice(end);
  return /^\s*(?:(?:are|were)(?:n['’]t)?|have been)\b/.test(tail) ? tail : direct;
}

function mentionValue(text, { index, 0: literal }, spans) {
  const prefix = text.slice(0, index)
    .replace(/\b(present(?:ing|ed)?|diagnosed) with\b/g, "$1")
    .split(/[.;!?]|\b(?:but|however|yet|with|reports|developed|currently|and (?:does have|has|have))\b/).at(-1);
  const tail = predicateAfter(text, index + literal.length, spans).trimStart()
    .replace(/^(is|are|was|were)n['’]t\b/, "$1 not");
  const status = tail.replace(/^(?:[:=]\s*)?(?:(?:is|are|was|were|has been|have been)\s+)?/, "");
  if (/^(?:unclear|unknown|uncertain|unlikely|possible|suspected|(?:has |have )?resolved|(?:may|might|could) be|not (?:ruled out|excluded|absent)|cannot be (?:excluded|ruled out))\b/.test(status)) return "unknown";
  if (/^(?:-free|absent|negative|denied|ruled out|not present|not detected|not observed)\b/.test(status) ||
      /^[:=]\s*no\b/.test(tail)) return "no";
  const affirmative = /^(?:present|positive)\b/.test(status) || /^[:=]\s*yes\b/.test(tail);
  const scope = affirmative ? prefix.split(",").at(-1) : prefix;
  if (/\b(?:possible|possibly|maybe|may have|might have|unclear|unsure|unknown|unlikely|whether|suspected|not sure|rule out|(?:not|never|\w+n['’]t) den(?:y|ied))\b/.test(scope)) return "unknown";
  if (/\b(?:no|not|denies|deny|denied|without|negative for|never|neither|nor|free of|absence of|\w+n['’]t)\b/.test(scope)) return "no";
  return "yes";
}

function mentions(text, dictionary, preferSpecific = false) {
  const normalized = normalize(text);
  const spans = new Map();
  const found = dictionary.flatMap(([id, label, ...aliases]) => {
    const hits = [label, ...aliases].flatMap((term) => Array.from(normalized.matchAll(pattern(term))));
    for (const hit of hits) spans.set(hit.index, Math.max(spans.get(hit.index) ?? 0, hit.index + hit[0].length));
    return hits.length ? [{ id, label, hits }] : [];
  });
  // Drop only occurrences contained in longer matches. A second, standalone
  // occurrence of the broader term can have its own qualifier.
  if (preferSpecific) {
    let end = -1;
    for (const [start, stop] of [...spans].sort(([a], [b]) => a - b)) {
      if (stop <= end) spans.delete(start);
      else end = stop;
    }
  }
  return found.flatMap(({ id, label, hits }) => {
    if (preferSpecific) hits = hits.filter(hit => spans.get(hit.index) === hit.index + hit[0].length);
    if (!hits.length) return [];
    hits.sort((a, b) => a.index - b.index || b[0].length - a[0].length);
    const states = new Set(hits.map(hit => mentionValue(normalized, hit, spans)));
    return { id, label, value: states.size === 1 ? [...states][0] : "unknown", position: hits[0].index, literal: hits[0][0] };
  }).sort((a, b) => a.position - b.position);
}

function graphUrl(path, params) {
  return new URL(`/api/explore/${path}?${new URLSearchParams(params)}`, "http://localhost");
}

function isPreventionQuestion(text) {
  return /\b(?:avoid (?:getting|catching|developing)|keep from (?:getting|catching)|lower (?:my |the )?risk)\b/i.test(text);
}

function intentFromText(text) {
  if (/\b(icd|codes?|coding)\b/i.test(text)) return "coding";
  if (/\b(?:medlineplus|health resources?|public resources?)\b/i.test(text)) return "resources";
  if (/\b(prevent\w*|vaccin\w*|immuni[sz]\w*|reduce risk)\b/i.test(text)) return "prevention";
  if (/\b(medicine|medication|drug|side effect|reaction|brand|allergy|pack|ingredient|indication|contraindication|off-label)s?\b/i.test(text)) return "medicines";
  if (/\b(signs?|symptoms?|findings?|causes?|associated|record\w*|list\w*|mention\w*)\b/i.test(text)) return "findings";
  if (/\b(guidance|guidelines?|workflow|manage\w*|treatment|clinical|when to)\b/i.test(text)) return "guidance";
  return "overview";
}

const localIntent = (query) => localChoice(query, intents,
  "Classify this reference search. Return one category and no answer. " +
  "Categories: overview (definition), prevention (avoid disease), guidance (published workflows), " +
  "coding (classification numbers), findings (symptoms or features), medicines (drug evidence), resources (health reading).");

async function suggestFinding(text, observed) {
  const clues = {
    "HP:0000952": /\byellow\w*\b.{0,40}\b(?:eyes?|skin)\b|\b(?:eyes?|skin)\b.{0,40}\byellow\w*\b/i,
    "HP:0000651": /\b(?:seeing|vision|images?)\b.{0,35}\b(?:double|twice|two|duplicat\w*)\b/i,
    "HP:0002094": /\b(?:catch|draw|get)\b.{0,25}\b(?:breath|air)\b/i,
  };
  const candidates = findings.filter(([id]) => clues[id] && !observed.some((item) => item.id === id));
  for (const clause of text.split("\n")) {
    if (/\b(?:no|not|denies|without|never|unsure|possible|possibly|maybe|unclear|if|whether)\b/i.test(clause)) continue;
    const eligible = candidates.filter(([id]) => clues[id].test(clause));
    if (!eligible.length) continue;
    const start = Math.max(0, clause.search(clues[eligible[0][0]]) - 150);
    const choices = eligible.map(([, name]) => name);
    const answer = await localChoice(clause.slice(start, start + 480), ["Unclear", ...choices],
      "Find one symptom explicitly present in the input, using a paraphrase only. Ignore diagnoses, symptoms marked absent, and vague text. " +
      `If there is no clear match, return Unclear. Return one of: ${choices.join(", ")}.`);
    const entry = eligible.find(([, name]) => answer === name);
    return entry ? { id: entry[0], label: entry[1] } : null;
  }
  return null;
}

function exactName(text, rows) {
  const matches = rows.filter((row) => normalize(row.name) === normalize(text));
  return matches.length === 1 ? matches[0] : null;
}

function questionSubject(text) {
  const question = text.replace(/\?\s*$/, "");
  const subject = question.match(/^(?:what|which) (?:medicines|drugs) (?:are )?(?:linked to|associated with|for) (.+)$/i)?.[1]
    ?? question.match(/^(?:what|which) (?:are )?(?:the )?(?:indications|contraindications|off-label uses|health resources) (?:for|of) (.+)$/i)?.[1]
    ?? question.match(/^how (?:is|are) (.+?) (?:prevented|diagnosed|managed|treated|coded)$/i)?.[1]
    ?? question.match(/^how (?:can|could|do|does|might|should) (?:i|we|one|someone|a person|you) (?:prevent|avoid (?:getting|catching|developing)|manage|diagnose|treat|code) (.+)$/i)?.[1]
    ?? question.match(/^what (?:is|are) (?:the (?:symptoms|signs|causes|risk factors|codes|guidelines) (?:of|for) )?(.+)$/i)?.[1];
  return subject?.trim();
}

async function resolveTopic(text, run) {
  const subject = questionSubject(text) ?? text;
  const alias = [...keyConditions, ...findings].find(([, name, ...aliases]) =>
    [name, ...aliases].some((entry) => normalize(entry) === normalize(subject)));
  if (alias) return { term: { id: alias[0] }, rows: [] };
  if (subject.length < 2) return { term: null, rows: [] };
  const rows = (await exploreApi(graphUrl("search", { q: subject.slice(0, 100) }), run)).rows;
  return { term: exactName(subject, rows), rows };
}

function displayName(concept) {
  return [...findings, ...keyConditions].find(([id]) => id === concept.id)?.[1]
    ?? concept.name.charAt(0).toUpperCase() + concept.name.slice(1);
}

const sourceMax = 200;
const headingPattern = /^(presenting (?:symptoms|complaint)|(?:current )?symptoms|hpi|diagnosis|assessment|(?:past )?(?:medical )?history|pmh|background|pre-existing conditions?|family history|medications?|meds|allergies|vitals?|vital signs|observations)\s*:\s*/i;
const familyContext = /\bfamily history\b|\b(?:reports?|states?|notes?|says?)\s+(?:that\s+)?(?:(?:the )?patient['’]s |(?:my|her|his|their) )?(?:mother|father|sister|brother|parent|son|daughter|grandmother|grandfather|spouse|partner)\b|^(?:(?:the )?patient['’]s |(?:my|her|his|their) )?(?:mother|father|sister|brother|parent|son|daughter|grandmother|grandfather|spouse|partner)\b|^(?:(?:the )?patient['’]s|my|her|his|their) child\b/i;
const medicationContext = /^(?:(?:the )?patient\s+)?(?:takes|taking|started taking|was prescribed|on medication|medications? (?:include|for))\b/i;

function plan(text, additionalFindings = [], additionalConditions = []) {
  // Preserve exact multiword synonyms from this note even for curated IDs.
  const entries = new Map(caseVocabulary.map(row => [row[0], row]));
  for (const [id, name, ...aliases] of additionalFindings) {
    const row = entries.get(id) ?? [id, name];
    entries.set(id, [...row, ...aliases.filter(alias => !row.includes(alias))]);
  }
  const vocabulary = [...entries.values()];
  const conditions = [...keyConditions, ...additionalConditions];
  const grouped = { observed: new Map(), history: new Map() };
  const unlinked = [];
  const narrative = [];
  let blockSection = "narrative";
  let previousChestPain = false;

  function record(item, kind, sourceText, confirmed = false) {
    const existing = grouped[kind].get(item.id);
    const value = existing && existing.value !== item.value ? "unknown" : item.value;
    const index = sourceText.toLowerCase().indexOf(item.literal, item.position);
    const start = Math.max(0, index - 75);
    const literal = index >= 0 ? sourceText.slice(index, index + item.literal.length) : item.literal;
    const preceding = index >= 0 ? sourceText.slice(Math.max(0, index - 14), index) : "";
    const qualifier = preceding.match(/(?:^|\s)((?:no|denies|without|possible|possibly|maybe|not)\s*)$/i)?.[1] ?? "";
    const excerpt = `${start ? "…" : ""}${sourceText.slice(start, start + sourceMax)}${sourceText.length > start + sourceMax ? "…" : ""}`;
    grouped[kind].set(item.id, { id: item.id, label: item.label, value, excerpt, wording: qualifier + literal,
      ...((confirmed || existing?.confirmed) && value === "yes" ? { confirmed: true } : {}),
      ...(existing && value === "unknown" && existing.excerpt !== excerpt ? { priorExcerpt: existing.excerpt } : {}),
    });
  }

  for (const line of text.split(/\r?\n/)) {
    let current = blockSection;
    for (const fragment of line.trim().split(/(?<=[.!?])\s+|;\s*|,\s*(?=(?:but\s+)?(?:the\s+)?patient\b)/i)) {
      const heading = fragment.match(headingPattern);
      const clause = heading ? fragment.slice(heading[0].length) : fragment;
      if (heading) {
        previousChestPain = false;
        const title = heading[1].toLowerCase();
        current = title === "diagnosis" ? "diagnosis" : /^(?:family|medications?|meds|allerg|assessment)/.test(title) ? "context"
          : /^(?:medical|past|history|pmh|background|pre-existing)/.test(title) ? "history" : "narrative";
        // A filled-in history field ends at its sentence or line boundary.
        // A standalone heading applies to the block below it.
        blockSection = current === "history" && clause ? "narrative" : current;
      }
      const section = current;
      if (/[.!?]$/.test(clause)) current = blockSection;
      if (!clause) continue;
      if (section === "context" || familyContext.test(clause) || medicationContext.test(clause)) {
        previousChestPain = false;
        unlinked.push(heading ? `${heading[1]}: ${clause}` : clause);
        continue;
      }
      const explicitDiagnosis = /\b(?:was diagnosed with|diagnosed with|has confirmed|(?:confirmed|established) diagnosis of|known (?:case of|to have))\b/i;
      const markers = clause.matchAll(/\b(?:history of|known (?:case of|to have)|pre-existing conditions?|diagnosed with|has confirmed|(?:confirmed|established) diagnosis of)\b/gi);
      // A duration before “history of” describes the current episode.
      const marker = Array.from(markers).find((match) => !/^history of$/i.test(match[0]) ||
        !/\b(?:\d+|one|two|three|several|few)[-\s]+(?:hours?|days?|weeks?|months?|years?)[’']?\s+$/i.test(clause.slice(0, match.index)))?.index ?? -1;
      const precedingEvent = clause.search(/\b(?:began|started|developed|occurred)\b[^.!?]{0,65}\bafter\b/i);
      const active = section === "history" || section === "diagnosis" ? ""
        : marker >= 0 ? clause.slice(0, marker) : precedingEvent >= 0 ? clause.slice(0, precedingEvent) : clause;
      if (precedingEvent >= 0 && marker < 0 && active) unlinked.push(clause.slice(precedingEvent));
      if (active.trim()) narrative.push(active.trim());
      const linkedFindings = mentions(active, vocabulary, true);
      const chestPain = linkedFindings.some((item) => item.id === "HP:0100749" && item.value === "yes");
      if (chestPain || previousChestPain) {
        const trigger = active.match(/\b(?:chest pain|the pain|pain)\s+(?:that\s+)?(?:is worse|worsens|increases)\s+(?:with|on|during)\s+(?:deep (?:inspiration|breathing)|inspiration|inhalation)\b/i);
        if (trigger && !linkedFindings.some((item) => item.id === "HP:0033771")) {
          linkedFindings.push(...mentions(active, [["HP:0033771", "Pleuritic chest pain", trigger[0]]]));
        }
      }
      previousChestPain = chestPain;
      const patientStatement = clause.match(/^(?:(?:(?:the|a|an) )?(?:patient|adult|person|child|man|woman|boy|girl)|they|he|she|i)\s+(has|have|may have|might have|does not have|do not have|is suspected to have)\s+/i);
      const affirmative = patientStatement && /^(?:has|have)$/i.test(patientStatement[1]);
      const history = marker >= 0 || section === "history" || section === "diagnosis" || patientStatement ? clause : "";
      const historyStart = marker >= 0 ? normalize(clause.slice(0, marker)).length : 0;
      const linkedConditions = mentions(history, conditions).filter(({ position }) => position >= historyStart);
      linkedFindings.forEach((item) => record(item, "observed", clause));
      linkedConditions.forEach((item) => record(item, "history", clause,
        section === "diagnosis" || section !== "history" && marker >= 0 && explicitDiagnosis.test(clause.slice(Math.max(0, marker - 8))) ||
        section === "narrative" && affirmative));
      if (!linkedFindings.length && !linkedConditions.length) unlinked.push(clause);
    }
  }
  const narrativeText = narrative.join("\n");
  const vitals = readCaseVitals(narrativeText);
  const readings = vitals.flatMap((vital) => vital.readings.map(({ excerpt }) => normalize(excerpt)));
  const context = unlinked.filter((part) => {
    let remaining = normalize(part).replace(/^vital(?: signs|s)?\s*:\s*/, "");
    for (const reading of readings) remaining = remaining.replaceAll(reading, "");
    return /[\p{L}\p{N}]/u.test(remaining);
  });
  return {
    narrativeText,
    casePlan: { ...readCaseAge(narrativeText), vitals,
      observed: [...grouped.observed.values()], history: [...grouped.history.values()],
      unlinked: context.slice(0, 5).map((part) => part.slice(0, sourceMax)),
      moreUnlinked: context.length > 5 },
  };
}

async function buildCasePlan(text, run) {
  const [phenotypes, diseases] = text ? await Promise.all([
    ontologyTerms(text, run, "Phenotype"),
    /\b(?:history|pmh|background|known|pre-existing|diagnos\w*|has|have)\b/i.test(text) ? ontologyTerms(text, run, "Disease") : [],
  ]) : [[], []];
  const curatedConditionAliases = new Set(keyConditions.flatMap(([, ...aliases]) => aliases.map(normalize)));
  const extraConditions = diseases.filter(([id, , ...aliases]) =>
    !keyConditions.some(([key]) => key === id) && !aliases.some((alias) => curatedConditionAliases.has(normalize(alias))));
  const known = new Set(caseVocabulary.flatMap(([, ...names]) => names.map(normalize)));
  const terms = new Set();
  for (const line of text.split(/\r?\n/)) {
    const heading = line.trim().match(headingPattern);
    if (!heading || !/^(?:presenting|(?:current )?symptoms|hpi)/i.test(heading[1])) continue;
    for (const phrase of line.trim().slice(heading[0].length).split(/[,;.]/)) {
      const term = normalize(phrase).replace(/^(?:no|denies|not|without|possibly|possible|maybe)\s+/, "");
      if (term.length >= 3 && term.length <= 55 && !known.has(term)) terms.add(term);
    }
  }
  if (terms.size) {
    const { rows } = await run(`MATCH (n:Phenotype)
      WHERE toLower(n.name) IN $terms
      WITH toLower(n.name) AS term, collect(n.id) AS ids, collect(n.name) AS names
      WHERE size(ids) = 1 RETURN head(ids) AS id, head(names) AS name`, { terms: [...terms].slice(0, 30).sort() });
    phenotypes.push(...rows.map(({ id, name }) => [id, name]));
  }
  if (!phenotypes.length) return plan(text, [], extraConditions);
  // HPO also indexes modifiers, history fields and inheritance terms.
  // Only descendants of Phenotypic abnormality can seed a findings search.
  const { rows } = await run(`MATCH (:Phenotype {id:'HP:0000118'})<-[:IS_A*1..]-(p:Phenotype)
    RETURN collect(DISTINCT p.id) AS ids`);
  const allowed = new Set(rows[0].ids);
  return plan(text, phenotypes.filter(([id]) => allowed.has(id)), extraConditions);
}

async function reviewPlan(text, run, teaching) {
  const { casePlan, narrativeText } = await buildCasePlan(text, run);
  const [verified, suggested] = await Promise.all([
    run(`MATCH (n)
      WHERE n.id IN $ids AND (n:Disease OR n:Phenotype)
      RETURN DISTINCT n.id AS id`, { ids: [...casePlan.observed, ...casePlan.history].map(({ id }) => id) }),
    teaching || casePlan.observed.some((item) => item.value === "yes") ? null : suggestFinding(narrativeText, casePlan.observed),
  ]);
  const checks = new Set(verified.rows.map(({ id }) => id));
  casePlan.observed = casePlan.observed.filter(({ id }) => checks.has(id));
  casePlan.history = casePlan.history.filter(({ id }) => checks.has(id));
  return { casePlan, suggestion: suggested };
}

function useReviewed(casePlan, reviewed) {
  if (reviewed == null) return;
  const selected = new Map();
  if (!Array.isArray(reviewed.items) || reviewed.items.length > 80 || typeof reviewed.includeAge !== "boolean") {
    throw new RangeError("Review the recognized details before continuing.");
  }
  for (const row of reviewed.items) {
    if (typeof row?.id !== "string" || selected.has(row.id) || !modes.has(row.value)) {
      throw new RangeError("Choose one status for each recognized detail.");
    }
    selected.set(row.id, row.value);
  }
  const candidates = [...casePlan.observed, ...casePlan.history];
  if ([...selected.keys()].some((id) => !candidates.some((item) => item.id === id))) {
    throw new RangeError("The note changed. Review the latest recognized details.");
  }
  if (reviewed.includeVitals !== undefined) {
    const included = reviewed.includeVitals;
    if (!Array.isArray(included) || new Set(included).size !== included.length ||
        included.some((id) => !casePlan.vitals.some((vital) => vital.id === id))) {
      throw new RangeError("Review the measurements in this note.");
    }
    casePlan.vitals = casePlan.vitals.filter(({ id }) => included.includes(id));
  }
  if (!reviewed.includeAge) {
    casePlan.age = casePlan.ageUnit = null;
    delete casePlan.ageExcerpt;
  }
  for (const kind of ["observed", "history"]) {
    casePlan[kind] = casePlan[kind].filter(({ id }) => selected.has(id)).map((item) =>
      ({ ...item, value: selected.get(item.id), corrected: selected.get(item.id) !== item.value }));
  }
}

async function findingRound(casePlan, replies, run) {
  const start = casePlan.observed.find((item) => item.value === "yes");
  if (!start) {
    if (replies.length) throw new RangeError("Review an observed finding before answering a follow-up.");
    return null;
  }
  const dictionary = new Map([...questionBank, ...followUps].map(([id, label]) => [id, { id, label }]));
  const answers = new Map(casePlan.observed.map((item) => [item.id, item]));
  let previousCount = null;
  let previousStep = null;
  const query = `MATCH (seed:Phenotype {id: $seed})<-[a:ANNOTATED_WITH]-(s:SourceDisease)<-[:EXACT_MATCH]-(d:Disease)
    WHERE a.aspect = 'P' AND a.qualifier IS NULL
    WITH DISTINCT d, s
    OPTIONAL MATCH (s)-[b:ANNOTATED_WITH]->(p:Phenotype)
    WHERE p.id IN $ids AND b.aspect = 'P' AND (b.qualifier IS NULL OR b.qualifier = 'NOT')
    RETURN d.id AS id, d.name AS name, s.id AS source,
      collect(DISTINCT CASE WHEN b.qualifier IS NULL THEN p.id END) AS recorded,
      collect(DISTINCT CASE WHEN b.qualifier = 'NOT' THEN p.id END) AS negated
    ORDER BY name, id, source`;
  const data = await run(query, { seed: start.id, ids: [...new Set([...dictionary.keys(), ...casePlan.observed.map(({ id }) => id)])].sort() });
  const status = (row, id) => row.recorded.includes(id) ? (row.negated.includes(id) ? "conflict" : "yes")
    : row.negated.includes(id) ? "no" : "missing";
  const supports = (state, value) => value === "unknown" || state === value || (value === "no" && state === "missing");
  const filter = () => data.rows.filter((row) => [...answers.values()].every(({ id, value }) =>
    supports(status(row, id), value)));
  let matches = filter();
  const splitQuestions = () => [...dictionary.values()].filter(({ id }) => !answers.has(id))
    .map((item) => {
      const counts = { yes: 0, no: 0, missing: 0, conflict: 0 };
      for (const row of matches) counts[status(row, item.id)]++;
      const no = counts.no + counts.missing;
      return { ...item, yes: counts.yes, no, explicitNo: counts.no, unrecorded: counts.missing,
        conflict: counts.conflict, balance: Math.min(counts.yes, no) };
    })
    .filter((item) => item.balance > 0).sort((a, b) => b.balance - a.balance).slice(0, 4);
  for (const reply of replies) {
    const option = splitQuestions().find(({ id }) => id === reply?.id);
    if (!option || !modes.has(reply.value)) {
      throw new RangeError("Answer the follow-up shown for this case.");
    }
    previousCount = matches.length;
    previousStep = { id: option.id, label: option.label, value: reply.value };
    answers.set(option.id, previousStep);
    matches = filter();
  }
  const options = (replies.length >= 12 ? [] : splitQuestions()).map((option) => {
    const select = (value) => matches.filter((row) => supports(status(row, option.id), value))
      .slice(0, 2).map(({ id, name, source }) => ({ id, name, source }));
    return { ...option, branches: { yes: select("yes"), no: select("no") } };
  });
  const displayed = matches.slice(0, 5);
  const confirmed = [...answers.values()].filter(({ value }) => value !== "unknown");
  const conflicts = data.rows.filter((row) => {
    const states = confirmed.map(({ id, value }) => ({ state: status(row, id), value }));
    return states.some(({ state }) => state === "conflict") &&
      states.every(({ state, value }) => state === "conflict" || supports(state, value));
  }).length;
  const [{ rows: sources }, evidence] = await Promise.all([
    run(`MATCH (release:SourceRelease {id: 'phenotype.hpoa'})
      RETURN 'Human Phenotype Ontology' AS publisher, 'Phenotype annotations' AS title, release.url AS url`),
    displayed.length ? run(`UNWIND $records AS record
      MATCH (d:Disease {id:record.id})-[:EXACT_MATCH]->(s:SourceDisease {id:record.source})-[a:ANNOTATED_WITH]->(p:Phenotype)
      WHERE p.id IN $findings AND a.aspect = 'P' AND (a.qualifier IS NULL OR a.qualifier = 'NOT')
      RETURN d.id AS disease, s.id AS source, p.name AS finding, a.qualifier AS qualifier, min(a.source_line) AS line
      ORDER BY disease, source, finding, qualifier`, {
      records: displayed.map(({ id, source }) => ({ id, source })), findings: confirmed.map(({ id }) => id),
    }) : { rows: [] },
  ]);
  return { start, total: data.rows.length, count: matches.length, conflicts, previousCount, previousStep, next: options[0] ?? null, options,
    matches: displayed.map((row) => ({ ...row,
      missing: confirmed.filter(({ id }) => status(row, id) === "missing").map(({ label }) => label),
      evidence: evidence.rows.filter(({ disease, source }) => disease === row.id && source === row.source),
    })), sources, query };
}

async function topicAnswer(term, question, run) {
  const disease = term.id.startsWith("MONDO:");
  const [topic, research] = await Promise.all([
    exploreApi(graphUrl("term", { id: term.id }), run),
    disease ? researchDisease(term.id, run) : { assertions: [], grouped: { rows: [], more: false }, healthResources: [] },
  ]);
  if (!topic.concept) return null;
  const rule = intentFromText(question);
  const model = question && rule === "overview" ? await localIntent(question) : null;
  const intent = model ?? (rule === "overview" && isPreventionQuestion(question) ? "prevention" : rule);
  const { rows: documented } = await run(`MATCH (d:Disease {id: $id})-[e:HAS_PUBLIC_FINDING]->(p:Phenotype)
    MATCH (r:TopicReference {id: e.reference_id})
    RETURN p.id AS id, e.name AS name, r.title AS title, r.kind AS source_kind, r.url AS url ORDER BY e.position`, { id: term.id });
  const specific = mentions(question, findings).map((item) => item.id);
  const requestedFinding = question.match(/^(?:does\s+.+?\s+(?:mention|record|list|document)|is)\s+(.+?)(?:\s+(?:mentioned|recorded|listed|documented))?\??$/i)?.[1].trim();
  if (!specific.length && requestedFinding?.length >= 2 && requestedFinding.length <= 100) {
    const { rows } = await exploreApi(graphUrl("search", { q: requestedFinding }), run);
    const exact = exactName(requestedFinding, rows.filter(({ type }) => type === "finding"));
    if (exact) specific.push(exact.id);
  }
  const needsGeneral = disease && !documented.length && !specific.length;
  const missing = specific.filter((id) => !documented.some((row) => row.id === id));
  const needsSpecific = disease && Boolean(missing.length);
  const recorded = needsGeneral || needsSpecific
    ? (await exploreApi(graphUrl("neighbors", [["id", term.id], ...missing.map((id) => ["finding", id])]), run)).rows
    : [];
  const hpoSource = recorded.length ? (await run(`MATCH (r:SourceRelease {id: 'phenotype.hpoa'})
    RETURN r.url AS url LIMIT 1`)).rows[0] : null;
  const allFindings = [
    ...documented,
    ...recorded.map((row) => ({ ...row, source_kind: "HPO annotations", url: hpoSource?.url, title: "HPO annotation release" })),
  ];
  const codes = new Map();
  for (const row of topic.related) {
    if (row.code) codes.set(JSON.stringify([row.code_system, row.code_release, row.code]), row);
  }
  return {
    id: term.id, label: displayName(topic.concept), intent, interpreter: model ? "Local LLM + graph" : "Local keyword search",
    definition: topic.concept.definition?.match(/^"((?:[^"\\]|\\.)*)"/)?.[1] ?? "",
    references: topic.references, codes: [...codes.values()],
    medicines: topic.medicines, examples: topic.examples, findings: allFindings, ...research,
    focusedFindings: specific.length || requestedFinding
      ? allFindings.filter((item) => specific.includes(item.id))
      : null,
  };
}

async function answerNoteQuestion(question, casePlan, replies, run) {
  const target = (question.match(/^(?:does|did)\s+(?:the\s+)?(?:note|case|vignette|history|patient|person|she|he|they)\s+(?:mention|record|document|report|experience|have|show)\s+(.+?)\s*\?$/i)?.[1]
    ?? question.match(/^(?:is|was|were)\s+(.+?)\s+(?:present|reported|recorded|documented)\s*\?$/i)?.[1])?.trim();
  if (!target) return null;
  const subject = target.replace(/^(?:a|an|any|the)\s+/i, "");
  const extracted = [...casePlan.observed, ...casePlan.history];
  const vocab = [...caseVocabulary, ...keyConditions, ...extracted.map(({ id, label, wording }) => [id, label, ...(wording ? [wording] : [])])];
  const mapped = vocab.find(([, ...names]) => names.some((name) => normalize(name) === normalize(subject)))
    ?? (await ontologyTerms(subject, run, "Phenotype"))[0]
    ?? (await ontologyTerms(subject, run, "Disease"))[0];
  const [id, label] = mapped ?? [null, subject];
  const reply = replies.find((item) => item.id === id);
  const detail = extracted.find((item) => item.id === id);
  const value = reply?.value ?? detail?.value;
  const statusLabel = { yes: "present", no: "absent", unknown: "uncertain" }[value];
  const excerpts = reply ? [] : [detail?.excerpt, detail?.priorExcerpt].filter(Boolean);
  const trace = reply ? "Your follow-up marks" : detail?.corrected ? "Your review marks" : "The note records";
  const answer = statusLabel ? `${trace} ${label.toLowerCase()} as ${statusLabel}.`
    : `The note does not establish whether ${label.toLowerCase()} is present or absent.`;
  return { question, answer, status: value === "yes" || value === "no" ? "grounded" : "insufficient",
    interpreter: "Local note evidence", citations: excerpts.map((excerpt, i) =>
      ({ id: `note:${i + 1}`, title: "Pasted note", url: null, excerpt })) };
}

export async function caseWorkspace(body, run, { teaching = false } = {}) {
  if (!body || typeof body !== "object" || !["intake", "review", "question", "topic"].includes(body.action)) {
    throw new RangeError("Choose a case or topic.");
  }
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const replies = body.replies ?? [];
  const questionOnly = body.action === "intake" && !text && typeof body.question === "string" && body.question.trim().length >= 2;
  if ((text.length < 2 && body.action !== "question" && !questionOnly) || text.length > (body.action === "topic" ? 1000 : 12000) || !Array.isArray(replies) || replies.length > 12) {
    throw new RangeError("The note can contain up to 12,000 characters with up to 12 follow-up answers.");
  }
  if (body.action === "topic") {
    const question = typeof body.question === "string" ? body.question.trim() : "";
    if (question.length > 300) throw new RangeError("Keep the question under 300 characters.");
    if (isMedicineId(text)) {
      const { term } = await resolveMedicine(text, run);
      return term ? { topic: await researchMedicine(term, run) } : { suggestions: [] };
    }
    const { term, rows } = /^(MONDO|HP):\d{7}$/i.test(text)
      ? { term: { id: text.toUpperCase() }, rows: [] }
      : await resolveTopic(text, run);
    const query = question || (intentFromText(text) !== "overview" || isPreventionQuestion(text) ? text : "");
    if (term) return { topic: await topicAnswer(term, query, run) };
    const medicine = await resolveMedicine((questionSubject(text) ?? text).slice(0, 100), run);
    if (medicine.term) return { topic: await researchMedicine(medicine.term, run) };
    return { suggestions: [...rows.slice(0, medicine.rows.length ? 4 : 6), ...medicine.rows].slice(0, 6) };
  }
  let { note, exam: embeddedExam } = splitExam(text);
  const suppliedQuestion = typeof body.question === "string" ? body.question.trim() : "";
  if (suppliedQuestion.length > 3000) throw new RangeError("Keep the case question under 3,000 characters.");
  const trailingQuestion = !embeddedExam && note.match(/(?:^|[.!?]\s+|\n)\s*(?:Question:\s*)?((?:what|which|how|why|when|does|did|could|can|is|are|was|were|do|should|may)\b[^?\n]{2,500}\?)\s*$/i);
  if (trailingQuestion) {
    const questionStart = trailingQuestion.index + trailingQuestion[0].indexOf(trailingQuestion[1]);
    note = note.slice(0, questionStart).trim().replace(/\bQuestion:\s*$/i, "").trim();
  }
  let exam = embeddedExam;
  if (body.exam) {
    if (typeof body.exam !== "string" || body.exam.length > 3000) throw new RangeError("Keep the question and choices under 3,000 characters.");
    exam = splitExam(body.exam).exam;
    if (!exam) throw new RangeError("Include the question and at least two lettered answer choices.");
  }
  const parsedExam = suppliedQuestion ? splitExam(suppliedQuestion).exam : null;
  const relevantExam = parsedExam ?? (!suppliedQuestion ? exam : null);
  const question = teaching ? "" : relevantExam?.question || suppliedQuestion || trailingQuestion?.[1] || "";
  if (body.action === "review") {
    const review = await reviewPlan(note, run, teaching);
    return question ? { ...review, question } : review;
  }
  const { casePlan, narrativeText } = await buildCasePlan(note, run);
  useReviewed(casePlan, body.reviewed);
  if (body.confirmedFinding) {
    const entry = findings.find(([id]) => id === body.confirmedFinding);
    if (!entry || casePlan.observed.some((item) => item.id === entry[0])) {
      throw new RangeError("Choose a new, recognized finding.");
    }
    casePlan.observed.push({ id: entry[0], label: entry[1], value: "yes" });
  }
  if (body.action === "question" && !question) throw new RangeError("Enter a question about this case.");
  const round = await findingRound(casePlan, replies, run);
  const activeFindings = new Map(casePlan.observed.map((item) => [item.id, item]));
  const labeledReplies = replies.map((reply) => ({
    ...reply, label: activeFindings.get(reply.id)?.label ?? questionBank.find(([id]) => id === reply.id)?.[1],
  }));
  for (const reply of labeledReplies) activeFindings.set(reply.id, reply);
  const findingPassages = teaching ? [] : await findFindingPassages(run, [...activeFindings.values()]);
  const differentialSearch = !relevantExam && /\b(?:conditions?|diseases?|records?|disorders?|illness(?:es)?)\b.*\b(?:shar\w*|match\w*|record\w*|associated with|mention\w*)\b.*\b(?:findings?|symptoms?|signs?|clues?)\b/i.test(question);
  let evidenceAnswer = null;
  if (differentialSearch && findingPassages.length) {
    const wording = new Map([...activeFindings.values()].filter(({ value }) => value === "yes")
      .map(({ label, wording }) => [label, (wording ?? label).toLowerCase()]));
    const examples = findingPassages.slice(0,3);
    const linked = examples.map(({ title, matched }) =>
      `${title} mentions ${matched.map((label) => wording.get(label) ?? label.toLowerCase()).join(", ")}.`);
    evidenceAnswer = { question, answer: linked.join("\n") + "\nThe sources establish shared findings. The likelihood for this patient remains unknown.", status: "grounded", interpreter: "Local source retrieval",
      citations: examples.map(({ id, title, url, excerpt }) =>
        ({ id, title: `${title} · Source: MedlinePlus, National Library of Medicine`, url, excerpt })) };
  } else if (question) {
    evidenceAnswer = (!relevantExam ? await answerNoteQuestion(question, casePlan, replies, run) : null)
      ?? await answerCase(question, relevantExam, casePlan, labeledReplies, run);
  }
  if (body.action === "question") return { casePlan, evidenceAnswer, findingPassages };
  const positives = [...casePlan.observed, ...replies].filter((item) => item.value === "yes").map((item) => item.id);
  const negatives = [...casePlan.observed, ...replies].filter((item) => item.value === "no").map((item) => item.id);
  const publicTopics = teaching || positives.length < 2 ? [] : (await run(`MATCH (d:Disease)-[edge:HAS_PUBLIC_FINDING]->(p:Phenotype),
          (d)-[:HAS_TOPIC_REFERENCE]->(ref:TopicReference)
    WHERE ref.id = edge.reference_id
    WITH d, ref, collect(DISTINCT CASE WHEN p.id IN $ids THEN edge.name ELSE null END) AS matched,
         collect(DISTINCT CASE WHEN p.id IN $negative THEN edge.name ELSE null END) AS denied
    WITH d, ref, matched, denied, size(matched) AS overlap WHERE overlap >= 2
    RETURN d.id AS id, d.name AS name, ref.title AS title, ref.publisher AS publisher,
           ref.url AS url, matched, denied, overlap ORDER BY overlap DESC, name, title LIMIT 3`, { ids: positives, negative: negatives })).rows;
  const partialMatches = !publicTopics.length && round?.count === 0 && positives.length >= 2
    ? (await run(`MATCH (d:Disease)-[:EXACT_MATCH]->(s:SourceDisease)-[a:ANNOTATED_WITH]->(p:Phenotype)
        WHERE p.id IN $answered AND a.aspect = 'P' AND (a.qualifier IS NULL OR a.qualifier = 'NOT')
        WITH d, s, p, max(CASE WHEN a.qualifier IS NULL THEN 1 ELSE 0 END) AS positive,
             max(CASE WHEN a.qualifier = 'NOT' THEN 1 ELSE 0 END) AS negative
        WITH d, s, collect(CASE WHEN p.id IN $yes AND positive = 1 AND negative = 0 THEN p.name END) AS matched,
                collect(CASE WHEN p.id IN $no AND positive = 1 THEN p.name END) AS denied
        WHERE size(matched) >= 2 AND size(denied) = 0
        RETURN d.id AS id, d.name AS name, s.id AS source, matched, size(matched) AS overlap
        ORDER BY overlap DESC, name, id, source LIMIT 5`,
      { answered: [...positives, ...negatives], yes: positives, no: negatives })).rows : [];
  // Graph age ranges are inclusive and expressed in completed years.
  const ageYears = completedYears(casePlan.age, casePlan.ageUnit);
  const publicContexts = !publicTopics.length ? [] : (await run(`MATCH (d:Disease)-[:HAS_PUBLIC_CONTEXT]->(c:TopicContext)
      -[:DOCUMENTED_IN]->(r:TopicReference)
    WHERE d.id IN $topics
    OPTIONAL MATCH (c)-[:ABOUT_CONDITION]->(condition:Disease)
    WITH c, r, condition
    WHERE (c.minimum_age IS NOT NULL AND c.minimum_age <= $age AND c.maximum_age >= $age)
       OR condition.id IN $history
    RETURN c.label AS label, r.title AS title, r.url AS url ORDER BY label`,
    { topics: publicTopics.map(({ id }) => id), age: ageYears,
      history: casePlan.history.filter(({ value }) => value === "yes").map(({ id }) => id) })).rows;
  const suggestion = !teaching && !body.reviewed && !casePlan.observed.some((item) => item.value === "yes")
    ? await suggestFinding(narrativeText, casePlan.observed) : null;
  const answers = new Map(followUps.map(([id, label]) => [id, { id, label, value: "unknown" }]));
  for (const finding of casePlan.observed) answers.set(finding.id, finding);
  for (const reply of replies) answers.set(reply.id, { ...answers.get(reply.id), ...reply, manual: true });
  return { casePlan, round, suggestion, publicTopics, publicContexts, partialMatches, findingPassages, evidenceAnswer, examAsked: !teaching && Boolean(exam), answers: [...answers.values()] };
}
