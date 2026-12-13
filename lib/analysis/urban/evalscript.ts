export const URBAN_EVALSCRIPT = `//VERSION=3
function setup() {
  return {
    input: ["B02", "B03", "B04", "B08", "B11", "B12", "SCL", "dataMask"],
    output: { bands: 8, sampleType: "FLOAT32" },
  };
}
function evaluatePixel(s) {
  const d = s.dataMask;
  return [s.B02 * d, s.B03 * d, s.B04 * d, s.B08 * d, s.B11 * d, s.B12 * d, s.SCL, d];
}`;
