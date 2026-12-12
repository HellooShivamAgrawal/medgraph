// Only lift details from the currently selected label section. No fuzzy
// matching, interpolation of quantities, or transfer across products.
const trim = value => (value || "").replace(/\s+/g," ").trim();
const cap = value => value.charAt(0).toUpperCase()+value.slice(1);
const tidy = value => trim(value).replace(/\[\s*see [^\]]+\]/gi,"").replace(/\s+\./g,".").replace(/\s+/g," ");
const first = (value,max) => {
  const sentence=tidy(value).split(/\.(?=\s+[A-Z0-9]|$)/)[0];
  return sentence.length<=max && /[a-z]{3}/i.test(sentence) &&
    !/(?:[:;,]|\b(?:following|below)(?: conditions)?|:\s*\(?\d+|\b(?:vs|Dr|No))$/i.test(sentence) ? sentence : "";
};
const inOrder = (text,patterns) => patterns.filter(([pattern])=>pattern.test(text)).map(([,v])=>v);

export function indication(value) {
  const text=tidy(value);
  if (/^.*?\b(?:not|never) (?:been )?indicated\b/i.test(text.split(/\.\s/)[0])) return null;
  // Keep selection criteria with the use. Fall back when the clause
  // contains further restrictions we cannot safely split.
  const use=text.match(/\bindicated for (?:the )?treatment of (.{3,85}?) in (non-pregnant )?patients (\d+) years of age and older with multiple inflammatory nodules with a diameter of (\d+) mm or greater\./i);
  if (use && /unresponsive to conventional therapy/i.test(text)) {
    return {title:cap(use[1]),scope:`${use[2]?"Non-pregnant, ":""}age ${use[3]}+ · Multiple nodules ≥${use[4]} mm · Standard therapy failed`};
  }
  const otc=text.match(/^Uses\s*•\s*([^•:]+) due to:.+•\s*(temporarily reduces fever)$/i);
  if (otc) return {title:cap(otc[1])+" · "+otc[2]};
  if (/management of mild to moderate pain in adult and pediatric patients 2 years and older/i.test(text)
    && /moderate to severe pain with adjunctive opioid analgesics in adult and pediatric patients 2 years and older/i.test(text) && /reduction of fever/i.test(text))
    return {title:"Pain and fever",scope:"Pain from age 2 · Moderate to severe pain only with adjunctive opioid analgesics"};
  const direct=text.match(/^[^.]*?\bindicated for (?:the )?(?:treatment of )?([^.;]{3,135})\.(?:\s|$)/i);
  if (direct) return {title:cap(direct[1]),scope:/unresponsive to conventional therapy/i.test(text)?"Reserved for cases unresponsive to conventional therapy":""};
  const firstUse=first(text.replace(/^[^.]+?\b(?:is|are) indicated (?:for|as)[: ]+/i,""),165);
  if (firstUse && !/[:;,]$/.test(firstUse) && firstUse.length>5) return {title:cap(firstUse)};
  return null;
}

export function warningLine(value) {
  const text=tidy(value);
  const program=/available only through a restricted program called the iPLEDGE|only be dispensed to patients who are enrolled and meet all the requirements of iPLEDGE/i.test(text) ? " · iPLEDGE required" : "";
  if (/is contraindicated in pregnancy/i.test(text) && /life-threatening birth defects/i.test(text))
    return "Contraindicated in pregnancy · Risk of life-threatening birth defects"+program;
  if (/must not be used by patients who are or may become pregnant/i.test(text))
    return "Must not be used during pregnancy or if pregnancy is possible"+program;
  if (/hepatic injury/i.test(text) && /liver failure and death/i.test(text) && /higher than recommended/i.test(text))
    return "Exceeding the recommended dose can cause liver failure and death";
  if (/liver warning/i.test(text) && /severe liver damage may occur/i.test(text)) return "Risk of severe liver damage · Check the label limits and other medicines";
  const headline=text.match(/^([A-Z][A-Z0-9 ,/&\-–—]{3,138})\s+(?=[A-Z][a-z])/);
  return headline?.[1] || first(text,145) || "Read the complete warning before use";
}

export function dosageGrid(sentence) {
  // The amount is explicitly per day. Do not calculate a dose per administration.
  const dose=sentence.match(/\b(\d+(?:\.\d+)?) to (\d+(?:\.\d+)?) (mg\/kg\/day) given in (two|three|four) divided doses (with or without meals|with food|without regard to meals) for (\d+) to (\d+) (weeks|days)\b/i);
  if (!dose) return [];
  return [["Daily dose",dose[1]+"–"+dose[2]+" "+dose[3]],["Schedule",cap(dose[4])+" divided doses"],
    ["Course",dose[6]+"–"+dose[7]+" "+dose[8]],["Food",cap(dose[5])]];
}

export function cautions(value) {
  const text=tidy(value);
  if (/\bpregnancy\b/i.test(text) && /hypersensitiv/i.test(text) && !/not contraindicated/i.test(text)) {
    if (/or Vitamin A, given the chemical similarity/i.test(text))
      return "Pregnancy · Hypersensitivity to the drug, vitamin A or components";
    if (/hypersensitive to this medication or to any of its components/i.test(text)) return "Pregnancy · Hypersensitivity to the drug or its components";
  }
  if (/severe hepatic impairment or severe active liver disease/i.test(text) && /hypersensitivity/i.test(text))
    return "Hypersensitivity · Severe hepatic impairment or severe active liver disease";
  return first(text,110);
}
export function effects(value) {
  // A subgroup, treatment arm or population may have its own list. Don't
  // reframe the first such list as representative of the entire product.
  if ((value.match(/\bmost common (?:adverse reactions|adverse events)\b/gi)||[]).length!==1) return "";
  const list=value.match(/\bmost common (?:adverse reactions|adverse events)\s*(?:\((?:incidence\s*)?[≥><= ]*\d+(?:\.\d+)?\s*%\)\s*)?(?:are|were)\s*:?\s+([^.;]{8,360})\./i);
  if (!list || /[():•]/.test(list[1]) || /:\s*(?:the )?$/i.test(value.slice(0,list.index))) return "";
  const terms=list[1].split(/,\s+/);
  return terms.length>=3 && terms.every(t=>t.length<=48) ? cap(terms.slice(0,4).join(", ")) : "";
}
export function checks(value) {
  return inOrder(value,[
    [/fasting lipid profile|blood lipids should be obtained under fasting/i,"Fasting lipids"],[/liver function tests/i,"Liver function"],
    [/pregnancy test|verification and documentation that they are not pregnant/i,"Pregnancy status"],
  ]).join(" · ");
}

// A class mentioned for another drug in this section is not an identity match.
export function labelClass(value,brand) {
  if(!brand) return "";
  const prefix=brand.toLowerCase()+" is ";
  const sentence=trim(value).split(/(?<=[.!?])\s+/).find(s=>s.toLowerCase().startsWith(prefix));
  const match=sentence?.slice(prefix.length).match(/^an? ((?:[\w-]+ ){0,3}(?:inhibitor|antagonist|agonist|blocker|retinoid|corticosteroid|antibiotic|antifungal|antipsychotic|antidepressant|diuretic|anticoagulant|analgesic|antihistamine|antiviral|benzodiazepine|stimulant|macrolide|glucocorticoid))(?:[,.]| which | that )/i);
  return match ? cap(match[1]) : "";
}

// These are navigation targets, not inferred instructions. Show only words
// found in the product's own directions. Keep the full passage at the target.
export const dosageTopics = [
  ["Adults", /\badults?\b/i],
  ["Children", /\b(?:children|child|pediatric|infants?|adolescents?)\b/i],
  ["Weight", /\b(?:body weight|weighing|weight-based|mg\/kg|mcg\/kg)\b/i],
  ["Kidney function", /\b(?:renal impairment|renal function|kidney function|creatinine clearance|dialysis)\b/i],
  ["Liver function", /\b(?:hepatic impairment|liver function|hepatic function)\b/i],
  ["Meals", /\b(?:meals?|food|empty stomach)\b/i],
  ["Missed dose", /\b(?:missed (?:a )?dose|dose is missed|miss a dose)\b/i],
  ["Maximum dose", /\b(?:maximum (?:recommended |total |single |daily )*(?:dose|dosage)|do not (?:take more than|exceed))\b/i],
  ["Starting dose", /\b(?:initial|starting) (?:daily )?(?:dose|dosage)\b/i],
  ["Administration", /\b(?:administration instructions|preparation and administration|instructions for use)\b/i],
];

// A preview is local to one section. Use a complete, qualified statement or
// a short index of topics. Never clip the beginning of a dose or a warning.
export function regimen(value) {
  const candidates = value.split(/(?<=[.!?])\s+/).filter(s=>
    /^The recommended dosage (?:range )?(?:of|for)\b/i.test(s) && s.length<320 &&
    /\d\s*(?:mg|mcg|units?)\b/i.test(s) && /\b(?:daily|a day|doses|per day|every)\b/i.test(s) &&
    /\bfor \d+ (?:to \d+ )?(?:weeks?|days?|months?)\b/i.test(s) && s.endsWith("."));
  return candidates.length===1 ? candidates[0] : "";
}

function pediatric(value) {
  // The enrollment age of a trial is not a labeled age range.
  const established=value.match(/established in non-pregnant pediatric patients (\d+) years of age and older with multiple inflammatory nodules with a diameter of (\d+) mm or greater who are unresponsive to conventional therapy, including systemic antibiotics/i);
  const unknown=value.match(/safety and effectiveness of [^.]+ in pediatric patients less than (\d+) years of age have not been established/i);
  if(established && unknown && established[1]===unknown[1] && /severe recalcitrant nodular acne/i.test(value)) {
    return {headline:"Safety and effectiveness under age "+unknown[1]+" have not been established.",rows:[
      ["Age "+established[1]+"+", "Non-pregnant patients with severe nodular acne and multiple inflammatory nodules ≥"+established[2]+" mm after standard therapy, including systemic antibiotics, has failed."],
      ["Under "+unknown[1],"Safety and effectiveness have not been established."],
    ]};
  }
  const unstudied=value.match(/use of [^.]+ in pediatric patients less than (\d+) years of age has not been studied/i);
  const consider=value.match(/severe recalcitrant nodular acne in pediatric patients ages (\d+) to (\d+) years should be given careful consideration, especially [^.]*metabolic or structural bone disease/i);
  if(consider && unstudied) return {headline:`Use at ages ${consider[1]}–${consider[2]} needs careful consideration. Use under age ${unstudied[1]} has not been studied.`,rows:[
    ["Ages "+consider[1]+"–"+consider[2],"Use for severe, treatment-resistant nodular acne needs careful consideration, especially with metabolic or structural bone disease."],
    ["Under "+unstudied[1],"Use has not been studied."],
  ]};
}

// When several indications or patient groups share one label, topic names
// describe what the reader will find. They do not imply eligibility or risk.
const subjects = {
  contraindications: ["hypersensitivity","pregnancy","allergic reactions","renal impairment","hepatic impairment","concomitant use"],
  drug_interactions: ["warfarin","anticoagulants","alcohol","CYP3A4","CYP2D6","inhibitors","inducers","contraceptives","antacids","lithium","digoxin","NSAIDs"],
  adverse_reactions: ["adults","pediatric patients","monotherapy","combination therapy","clinical trials","postmarketing","hypersensitivity","nausea","headache","dizziness","rash","diarrhea"],
  warnings: ["psychiatric disorders","intracranial hypertension","serious skin reactions","hepatic injury","hypersensitivity","pancreatitis","renal impairment","infections","bleeding","liver function","pregnancy"],
  use_in_specific_populations: ["pregnancy","lactation","pediatric use","geriatric use","renal impairment","hepatic impairment"],
  pregnancy: ["risk summary","pregnancy exposure registry","clinical considerations","human data","animal data","fetal harm","birth defects"],
  pediatric_use: ["neonates","infants","children","adolescents","safety and effectiveness","clinical trials"],
  dosage_forms_and_strengths: ["capsules","tablets","oral solution","suspension","injection","infusion","single-dose vial","cream","ointment","patch"],
  laboratory_tests: ["pregnancy test","lipids","liver function tests","blood glucose","renal function","blood counts"],
};
function topics(key,value) {
  if(key==="dosage_and_administration" || key==="directions") {
    return dosageTopics.filter(([,pattern])=>pattern.test(value)).map(([name])=>name);
  }
  const terms=subjects[key==="warnings_and_cautions"?"warnings":key] || [];
  return terms.filter(t=>new RegExp("\\b"+t+"\\b","i").test(value)).map(cap);
}

export function sectionBrief(key,value) {
  const s=trim(value);
  if(key==="dosage_and_administration" || key==="directions") {
    const schedule=dosageGrid(regimen(s));
    if(schedule.length) {
      const adult=/Adult patients whose disease is very severe with scarring or (?:is )?primarily manifested on the trunk may require dos(?:e|age) adjustments/i.test(s);
      const note=/\bOnce daily dosing is not recommended\./i.test(s)?"Once-daily dosing is not recommended.":"";
      return {schedule,note,rows:adult ? [["Adults","The label describes dose adjustments for very severe disease with scarring or mainly on the trunk."]] : undefined};
    }
    if(/calculated maximum daily dose of acetaminophen is based on all routes of administration .+?and all products containing acetaminophen\./i.test(s)) {
      return {note:"The daily limit includes acetaminophen from all products and routes. See the dosing tables by age and weight."};
    }
    const ages=s.match(/adults and children (\d+) years and over .+?children (\d+) years to under \1 years .+?children under \2 years ask a doctor/i);
    if(ages) return {note:`Separate directions for ages ${ages[1]}+ and ages ${ages[2]} to under ${ages[1]}. Under ${ages[2]}, ask a doctor.`};
    const names=topics(key,s);
    return names.length ? {topics:names.slice(0,5)} : {};
  }
  if(key==="pediatric_use") {
    const ageInfo=pediatric(s);
    if(ageInfo) return ageInfo;
  }
  if(key==="indications_and_usage" || key==="uses") {
    const use=indication(s);
    if(use) return {note:[use.title,use.scope].filter(Boolean).join(" · ")};
  }
  if(key==="adverse_reactions") {
    const common=effects(s);
    if(common) return {note:"Common examples · "+common};
    if(/dryness of the skin and mucous membranes, e\.g\., of the lips, nasal passage, and eyes/i.test(s))
      return {note:"Reported effects include dryness of the skin, lips, nasal passages and eyes."};
  }
  if(key==="boxed_warning" || (key==="warnings" && /liver warning/i.test(s))) {
    if(/^BOXED WARNING \(see /i.test(s)) return {note:"The boxed warning refers to Warnings and precautions."};
    const line=warningLine(s.replace(/^(?:BOXED )?WARNINGS?\b[: ]*/i,""));
    if(line!=="Read the complete warning before use") return {note:line};
  }
  if(key==="contraindications") {
    const note=cautions(s);
    if(note && !/[:;,]$/.test(note)) return {note};
  }
  if(key==="drug_interactions" &&
    /(?:avoid concomitant use of [^.]+ with supplements containing vitamin A|advised against taking vitamin supplements containing vitamin A)/i.test(s) &&
    /(?:avoid concomitant use of [^.]+ with tetracyclines|concomitant treatment with [^.]+ and tetracyclines should be avoided)/i.test(s))
    return {note:"The label advises avoiding vitamin A supplements and tetracyclines."};
  if(key==="pregnancy" && /contraindicated during pregnancy because [^.]+ can cause fetal harm/i.test(s))
    return {note:"Contraindicated during pregnancy because of the risk of fetal harm."};
  if(key==="pregnancy" && /Category X\. See Boxed CONTRAINDICATIONS AND WARNINGS/i.test(s))
    return {note:"The pregnancy section refers to the boxed contraindications and warnings."};
  if(key==="keep_out_of_reach_of_children" && /in case of overdose, get medical help or contact a Poison Control Center/i.test(s))
    return {note:"Overdose warning · The label calls for immediate medical help or a call to Poison Control."};
  if(key==="use_in_specific_populations" && /lactation: breastfeeding not recommended/i.test(s) && /pregnancy testing is required prior to, during, and after/i.test(s))
    return {note:"Breastfeeding is not recommended. Pregnancy testing is required before, during and after treatment for patients who can get pregnant."};
  if(key==="mechanism_of_action" && /the exact mechanism of action [^.]+ is unknown\. [^.]+ is a retinoid, which inhibits sebaceous gland function and keratinization/i.test(s))
    return {note:"A retinoid that reduces oil gland activity. The exact mechanism in acne is unknown."};
  if(key==="dosage_forms_and_strengths") {
    const container=s.match(/\bEach \d+ mL (?:glass )?vial contains [^.;]{1,100}\./i);
    if(container) return {note:container[0]};
  }
  // Short source text can stand alone. Never split a list, numerical
  // reference, abbreviation, or a risk statement to make it fit.
  const lead=s.replace(/^(?:8\.1 Pregnancy |Drug Facts |Other information |Purpose )/i,"");
  if(lead.length<=154 && /[a-z]{3}/i.test(lead) && !/\[\s*see |\d+\.\s*\d+\s+[A-Z]|^\(?see\s|:\s*\d+$|^\d+\.\s/i.test(lead)) return {note:cap(lead)};
  if(["dosage_forms_and_strengths","mechanism_of_action","pediatric_use","ask_doctor_or_pharmacist","do_not_use"].includes(key)) {
    const sentence=lead.match(/^([^.;]{10,145}\.)(?:\s|$)/)?.[1];
    if(sentence && !/[:•\[\]]|\b(?:e\.g|i\.e|vs|No|Dr)\.$/i.test(sentence)) return {note:sentence};
  }
  const names=topics(key,s);
  return names.length ? {topics:names.slice(0,4)} : {};
}
