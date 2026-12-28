// Countable presentations follow SNOMED CT terminology. Measured and usage
// units follow HL7 medication terminology. These options never convert a dose.
export const doseUnits = {
  tablet: { label: "Tablet", plural: "tablets" },
  capsule: { label: "Capsule", plural: "capsules" },
  suppository: { label: "Suppository", plural: "suppositories" },
  mL: { label: "mL", plural: "mL" },
  drop: { label: "Drop", plural: "drops" },
  puff: { label: "Puff", plural: "puffs" },
  inhalation: { label: "Inhalation", plural: "inhalations" },
  application: { label: "Application", plural: "applications" },
  g: { label: "g", plural: "g" },
  sachet: { label: "Sachet", plural: "sachets" },
} as const;

export type DoseUnit = keyof typeof doseUnits;

export function unitsForForm(form: string): DoseUnit[] {
  const value = form.trim().toLowerCase();
  if (/\b(?:dpi|dry powder inhaler)\b/.test(value)) return ["inhalation"];
  if (/\b(?:mdi|metered[- ]dose inhaler)\b/.test(value)) return ["puff"];
  if (/\btablets?$/.test(value)) return ["tablet"];
  if (/\bcapsules?$/.test(value)) return ["capsule"];
  if (value === "suppository") return ["suppository"];
  if (/\bdrops?\b/.test(value)) return ["drop", "mL"];
  if (/\b(?:solution|suspension|syrup)\b/.test(value)) return ["mL"];
  if (/\b(?:cream|ointment|shampoo)\b/.test(value)) return ["application", "g"];
  if (value === "granules" || value === "powder") return ["sachet", "g"];
  return [];
}

export function quantityValue(input: string) {
  const text = input.trim();
  if (/^(?:\d+(?:[.,]\d+)?|[.,]\d+)$/.test(text)) return Number(text.replace(",", "."));
  const fraction = /^(?:(\d+) +)?(\d+)\/(\d+)$/.exec(text);
  if (!fraction || Number(fraction[3]) === 0) return NaN;
  return Number(fraction[1] ?? 0) + Number(fraction[2]) / Number(fraction[3]);
}

export function readSavedDose(text: string, allowed: DoseUnit[]) {
  const value = text.trim().toLowerCase();
  for (const unit of allowed) {
    for (const ending of new Set([unit.toLowerCase(), doseUnits[unit].plural.toLowerCase()])) {
      if (!value.endsWith(" " + ending)) continue;
      const quantity = text.trim().slice(0, -ending.length).trim();
      const count = quantityValue(quantity);
      if (Number.isFinite(count) && count > 0) return { quantity, unit };
    }
  }
  return null;
}

export function formatDose(quantity: string, unit: DoseUnit) {
  const count = quantityValue(quantity);
  const label = count <= 1 ? unit : doseUnits[unit].plural;
  return `${quantity.trim()} ${label}`;
}
