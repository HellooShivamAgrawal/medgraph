// Read measurements as written. These values never become phenotype filters.
const numeric = "\\d{1,3}(?:[.,]\\d{1,2})?";
const separator = "\\.?\\s*(?:(?:was|is|of|at)\\s+|[:=]\\s*)?";
const ageUnits = String.raw`years?|yrs?|months?|mos?|weeks?|wks?|days?`;
const relatives = /^(?:\s*[,;]?)\s*(?:mother|father|brother|sister|parent|spouse|partner|grandparent|grandmother|grandfather|son|daughter)\b/i;
const agePatterns = [
  new RegExp(String.raw`\bage(?:d)?\s*[:=]?\s*(\d{1,3})\b(?![.,]\d)(?:[ ‐‑–—-]*(${ageUnits})\b)?`, "gi"),
  new RegExp(String.raw`(?<![.,])\b(\d{1,3})[ ‐‑–—-]*(?:(${ageUnits})[ ‐‑–—-]*old|y\/?o)\b`, "gi"),
  /^(?:(?:[Aa]|[Pp]atient)\s+)?(\d{1,3})[FM]\b/gm,
];
const measurements = [
  ["blood-pressure", "Blood pressure", /blood\s+pressure|b\s*\/\s*p|bp/i.source, String.raw`\d{2,3}\s*(?:\/|over)\s*\d{2,3}`, String.raw`mm\s*hg`],
  ["pulse", "Heart rate", /heart\s+rate|hr|pulse/i.source, String.raw`\d{1,3}`, String.raw`bpm|beats?\s*(?:\/|per\s+)\s*(?:min(?:ute)?|m)\b|\/min\b`],
  ["respiratory-rate", "Respiratory rate", /respiratory\s+rate|resp\.?\s*rate|respirations?|rr/i.source, String.raw`\d{1,3}`, String.raw`(?:breaths?\s*)?(?:\/|per\s+)\s*(?:min(?:ute)?|m)\b|brpm\b`],
  ["temperature", "Temperature", /temperature|temp|t(?=\s*[:=]|\s+\d)/i.source, numeric, String.raw`°\s*[cf]\b|degrees?\s*[cf]\b|[cf]\b`],
  ["oxygen", "Oxygen saturation", /oxygen\s+(?:saturation|sat)|spo[2₂]|o[2₂]\s*(?:sats?|saturation)|sao[2₂]/i.source, numeric, "%"],
  ["weight", "Weight", /weight|wt/i.source, numeric, String.raw`(?:kg|lb|lbs|pounds?|kilograms?)\b`],
];

function notPatient(text, match) {
  const context = text.slice(Math.max(0, match.index - 44), match.index);
  return /\b(?:target|goal|threshold|normal\s+range|aim\s+for)\s*(?:[:=]\s*)?$/i.test(context)
    || /\b(?:mother|father|husband|wife|sister|brother|spouse|partner)(?:['’]s|\s+had|\s+has)\s*$/i.test(context);
}

export function readCaseAge(text) {
  for (const pattern of agePatterns) {
    for (const match of text.matchAll(pattern)) {
      if (notPatient(text, match) || relatives.test(text.slice(match.index + match[0].length))) continue;
      const age = Number(match[1]);
      const unit = (match[2] || "years").toLowerCase();
      const ageUnit = unit.startsWith("mo") ? "months" : /^(?:week|wk)/.test(unit) ? "weeks" : unit.startsWith("day") ? "days" : "years";
      const maximum = { years: 125, months: 1500, weeks: 6500, days: 45656 }[ageUnit];
      if (age <= maximum) return { age, ageUnit, ageExcerpt: match[0] };
    }
  }
  return { age: null, ageUnit: null };
}

export function completedYears(age, unit) {
  if (age === null) return null;
  return Math.floor(age / ({ months: 12, weeks: 365.25 / 7, days: 365.25 }[unit] ?? 1));
}

export function readCaseVitals(text) {
  return measurements.flatMap(([id, label, aliases, amount, unit]) => {
    const matches = [];
    const pattern = new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${aliases})(?![\p{L}\p{N}])${separator}(${amount})(?:\s*(${unit}))?(?![\d.,]\d|\d|\s*[-+–—]\s*\d)`, "giu");
    for (const match of text.matchAll(pattern)) {
      if (notPatient(text, match)) continue;
      if (id === "temperature" && /^t\b/i.test(match[0]) && !match[2]) continue;
      const value = match[1].replace(/\s*(?:\/|over)\s*/gi, "/");
      const writtenUnit = match[2] || "";
      if (matches.some((reading) => reading.value === value && reading.unit === writtenUnit)) continue;
      matches.push({ value, unit: writtenUnit, excerpt: match[0] });
      if (matches.length === 5) break;
    }
    return matches.length ? [{ id, label, readings: matches }] : [];
  });
}
