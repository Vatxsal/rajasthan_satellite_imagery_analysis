/** Pure SVG chart geometry for the event "Area over time" panel. */

export interface ChartPoint {
  date: string;
  value: number;
}

export interface ChartGeometry {
  width: number;
  height: number;
  points: Array<{ x: number; y: number; date: string; value: number }>;
  linePath: string | null;
  areaPath: string | null;
  yTicks: Array<{ y: number; value: number; label: string }>;
  xLabels: Array<{ x: number; date: string }>;
  minValue: number;
  maxValue: number;
}

const PAD = { left: 34, right: 10, top: 8, bottom: 20 };

export function chartGeometry(
  input: readonly ChartPoint[],
  width = 320,
  height = 96,
): ChartGeometry {
  const points = input
    .filter((point) => Number.isFinite(point.value))
    .map((point) => ({ ...point }));
  const innerW = Math.max(1, width - PAD.left - PAD.right);
  const innerH = Math.max(1, height - PAD.top - PAD.bottom);
  const values = points.map((point) => point.value);
  const maxValue = Math.max(0.01, ...values);
  const minValue = Math.min(0, ...values);
  const span = Math.max(maxValue - minValue, 0.01);

  const placed = points.map((point, index) => ({
    x: PAD.left + (points.length <= 1 ? innerW / 2 : (index / (points.length - 1)) * innerW),
    y: PAD.top + innerH - ((point.value - minValue) / span) * innerH,
    date: point.date,
    value: point.value,
  }));

  const linePath =
    placed.length >= 2
      ? placed.map((point, index) => `${index === 0 ? "M" : "L"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ")
      : null;
  const areaPath =
    placed.length >= 2
      ? `${linePath} L${placed[placed.length - 1].x.toFixed(1)},${(PAD.top + innerH).toFixed(1)} L${placed[0].x.toFixed(1)},${(PAD.top + innerH).toFixed(1)} Z`
      : null;

  const yTicks = [0, 0.5, 1].map((fraction) => {
    const value = minValue + span * fraction;
    return {
      y: PAD.top + innerH - fraction * innerH,
      value,
      label: value >= 10 ? value.toFixed(0) : value.toFixed(1),
    };
  });
  const xLabels =
    placed.length <= 5
      ? placed.map((point) => ({ x: point.x, date: point.date }))
      : [placed[0], placed[placed.length - 1]].map((point) => ({ x: point.x, date: point.date }));

  return {
    width,
    height,
    points: placed,
    linePath,
    areaPath,
    yTicks,
    xLabels,
    minValue,
    maxValue,
  };
}
