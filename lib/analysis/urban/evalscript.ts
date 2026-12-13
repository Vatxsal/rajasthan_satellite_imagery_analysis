/** Urban Process evalscript: compact UINT16 (reflectance x10000) output. */
export function urbanEvalscript(sharpenSwir: boolean): string {
  const bands = sharpenSwir
    ? ["B02", "B03", "B04", "B08", "B11", "B12", "SCL", "dataMask"]
    : ["B02", "B03", "B04", "B08", "B11", "SCL", "dataMask"];
  const values = sharpenSwir
    ? "s.B02 * 10000, s.B03 * 10000, s.B04 * 10000, s.B08 * 10000, s.B11 * 10000, s.B12 * 10000, s.SCL, s.dataMask * 10000"
    : "s.B02 * 10000, s.B03 * 10000, s.B04 * 10000, s.B08 * 10000, s.B11 * 10000, s.SCL, s.dataMask * 10000";
  return `//VERSION=3
function setup() {
  return {
    input: ${JSON.stringify(bands)},
    output: { bands: ${bands.length}, sampleType: "UINT16" },
  };
}
function evaluatePixel(s) {
  return [${values}];
}`;
}

/** Backwards-compatible default (SWIR + UI). */
export const URBAN_EVALSCRIPT = urbanEvalscript(true);
