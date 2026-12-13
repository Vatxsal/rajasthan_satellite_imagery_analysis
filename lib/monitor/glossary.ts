/** Plain-language monitoring glossary (single source for help popovers). */

export interface GlossaryEntry {
  term: string;
  short: string;
  detail?: string;
}

export const GLOSSARY: Record<string, GlossaryEntry> = {
  watchArea: {
    term: "Watch area",
    short: "A place the system checks again and again.",
    detail:
      "It is usually a city or tehsil (or a shape you draw). Each check compares two satellite images of this exact area.",
  },
  checkEvery: {
    term: "Check every",
    short: "How often the system looks for new changes.",
    detail:
      "Every 14 days is a good balance for most districts. More often costs more satellite processing units.",
  },
  compareWith: {
    term: "Compare with",
    short: "Which earlier image the latest one is compared with.",
    detail:
      "Recent (45 days) catches new construction quickly. Same season last year (365 days) avoids mistaking normal crop cycles for change.",
  },
  sensitivity: {
    term: "Sensitivity",
    short: "How easily a difference counts as a change.",
    detail:
      "Medium is the recommended default. High finds more small changes but also more false alarms; low only shows strong changes.",
  },
  minimumPatch: {
    term: "Minimum patch",
    short: "The smallest change worth reporting.",
    detail:
      "0.25 ha is recommended. Smaller values report tiny plots but also more noise from fields and shadows.",
  },
  classes: {
    term: "Classes",
    short: "Which kinds of change to look for.",
    detail:
      "Most users watch Possible new construction and Vegetation loss. Adding more classes can create noise in farmland.",
  },
  confidence: {
    term: "Confidence",
    short: "How strongly the evidence supports a change candidate.",
    detail:
      "High means the satellite evidence is strong and repeated — it does NOT mean the change is legally confirmed. Every result still needs field verification.",
  },
  timesSeen: {
    term: "Times seen",
    short: "How many separate checks found this same change.",
    detail:
      "A change seen in 2 or more checks is more likely to be real than one seen only once.",
  },
  analysed: {
    term: "Analysed %",
    short: "Share of the area with usable (cloud-free) imagery.",
    detail: "Low values usually mean clouds. The system retries on the next check.",
  },
  statusNew: {
    term: "New",
    short: "Detected but not reviewed yet.",
    detail: "Review it, then mark it Confirmed, Needs field check, False positive or Resolved.",
  },
  statusConfirmed: {
    term: "Confirmed",
    short: "You checked it and believe the change is real.",
    detail: "A confirmed change can be approved for the authority digest.",
  },
  statusField: {
    term: "Needs field check",
    short: "Probably real, but someone should visit or call.",
    detail: "Use this when the image is convincing but you need local confirmation.",
  },
  statusFalse: {
    term: "False positive",
    short: "Not a real change.",
    detail: "It stays in the history but is excluded from alerts and reviews.",
  },
  statusResolved: {
    term: "Resolved",
    short: "The change has been handled or is no longer relevant.",
    detail: "Keeps the audit trail without asking for more review.",
  },
  authorityAlerts: {
    term: "Authority alerts",
    short: "Emails sent to an authority you have chosen.",
    detail:
      "Off by default. Only Confirmed changes that an SSO user explicitly approved are included, and only to active recipients who agreed to receive them.",
  },
  health: {
    term: "Area health",
    short: "Whether the latest check worked.",
    detail:
      "Green = succeeded, amber = skipped (for example no clear image or budget), red = failed. Open History for the reason.",
  },
  preset: {
    term: "Sensitivity",
    short: "How easily a difference counts as a change.",
  },
  ndbi: {
    term: "NDBI",
    short: "Built-up / bare index",
    detail: "Short-wave infrared vs near-infrared. It rises on roofs, concrete and bare soil.",
  },
  ndvi: {
    term: "NDVI",
    short: "Vegetation index",
    detail: "Near-infrared vs red. It falls when vegetation is removed.",
  },
  brightness: {
    term: "Brightness",
    short: "Average visible reflectance",
    detail: "Roofs and concrete are usually brighter than fields or vegetation.",
  },
  radar: {
    term: "Radar change",
    short: "Sentinel-1 backscatter change",
    detail: "Structures often raise radar backscatter by 2 dB or more, but radar alone never creates an event.",
  },
  worldcover: {
    term: "WorldCover class",
    short: "Land cover before the change",
    detail: "Cropland plus a harvest month is treated as seasonal change, not construction.",
  },
  roadCandidate: {
    term: "Possible new road",
    short: "A thin corridor of new bare ground or vegetation loss",
    detail: "At 10 m only wide new roads are visible. Tracks, canals, field boundaries, power-line corridors and shadows can look similar; verify in the field.",
  },
  vhr: {
    term: "High-resolution comparison",
    short: "Two uploaded GeoTIFFs compared pixel by pixel",
    detail: "Images are aligned, brightness-normalised and screened for new roofs, vegetation loss or vegetation gain. Results are candidates, not legal findings.",
  },
  vhrAlignment: {
    term: "Image alignment",
    short: "How far the two images had to move",
    detail: "A shift above 3 working pixels is rejected; use orthorectified products so roofs do not appear shifted.",
  },
  vhrThreshold: {
    term: "Change threshold",
    short: "How large a feature change must be",
    detail: "Automatic threshold = max(floor, 3 x 1.4826 x MAD), scaled by Low 1.5, Medium 1 or High 0.7.",
  },
  shape: {
    term: "Shape",
    short: "Compactness and size of the patch",
    detail: "Compact patches at least 0.1 ha score higher than thin field-edge strips.",
  },
};

export function glossary(term: keyof typeof GLOSSARY): GlossaryEntry {
  return GLOSSARY[term];
}
