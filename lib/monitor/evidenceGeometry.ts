/** Pure geometry helpers for evidence images (client-safe). */

/** Bounding box grown by ~12% (at least 30 m) for context around a patch. */
export function paddedEventBbox(
  bbox: [number, number, number, number],
): [number, number, number, number] {
  const [west, south, east, north] = bbox;
  const midLat = ((south + north) / 2) * (Math.PI / 180);
  const padLon = Math.max((east - west) * 0.12, 30 / (111_320 * Math.cos(midLat)));
  const padLat = Math.max((north - south) * 0.12, 30 / 110_574);
  return [west - padLon, south - padLat, east + padLon, north + padLat];
}

export function bboxPolygon(bbox: [number, number, number, number]): GeoJSON.Polygon {
  const [west, south, east, north] = bbox;
  return {
    type: "Polygon",
    coordinates: [
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ],
  };
}

/** Projects a lon/lat ring into 0-100% of an evidence bbox (for the outline). */
export function ringToPercent(
  ring: number[][],
  bbox: [number, number, number, number],
): string {
  const [west, south, east, north] = bbox;
  const spanX = Math.max(east - west, 1e-9);
  const spanY = Math.max(north - south, 1e-9);
  return ring
    .map(([lng, lat]) => {
      const x = ((lng - west) / spanX) * 100;
      const y = ((north - lat) / spanY) * 100;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(" ");
}
