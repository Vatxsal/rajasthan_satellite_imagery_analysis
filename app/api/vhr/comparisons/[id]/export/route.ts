import { apiError, errorResponse } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";
import { polygonShapefile, zipStore, shapefileBaseName } from "@/lib/server/shapefile";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replace(/"/g, '""')}"`;
}

export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireVhr(request, "vhr.view");
  if (isVhrError(access)) return access;
  try {
    const comparison = await access.store.getComparison(params.id);
    if (!comparison) throw apiError(404, "COMPARISON_NOT_FOUND", "Comparison not found.");
    const events = await access.store.listComparisonEvents(comparison.id);
    const format = new URL(request.url).searchParams.get("format") ?? "geojson";
    const features = events.map((event) => ({
      type: "Feature" as const,
      geometry: event.geometry,
      properties: {
        id: event.id,
        source: "vhr",
        class: event.class,
        sub_label: event.sub_label,
        confidence: event.confidence,
        tier: event.tier,
        area_ha: event.area_ha,
        date_a: (event.evidence?.date_a as string | undefined) ?? null,
        date_b: (event.evidence?.date_b as string | undefined) ?? null,
        comparison_id: event.comparison_id,
      },
    }));
    if (format === "geojson") {
      return new Response(
        JSON.stringify({ type: "FeatureCollection", features }, null, 2),
        {
          headers: {
            "Content-Type": "application/geo+json",
            "Content-Disposition": `attachment; filename="vhr-change-${params.id}.geojson"`,
          },
        },
      );
    }
    if (format === "csv") {
      const header = [
        "source",
        "class",
        "sub_label",
        "date_a",
        "date_b",
        "confidence",
        "tier",
        "area_ha",
        "centroid_lng",
        "centroid_lat",
      ];
      const lines = [header.join(",")];
      for (const event of events) {
        lines.push(
          [
            "vhr",
            event.class,
            event.sub_label,
            (event.evidence?.date_a as string | undefined) ?? "",
            (event.evidence?.date_b as string | undefined) ?? "",
            event.confidence,
            event.tier,
            event.area_ha,
            event.centroid_lng,
            event.centroid_lat,
          ]
            .map(csvCell)
            .join(","),
        );
      }
      return new Response(lines.join("\n"), {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="vhr-change-${params.id}.csv"`,
        },
      });
    }
    if (format === "shapefile") {
      const baseName = shapefileBaseName(`vhr-change-${comparison.created_at.slice(0, 10)}`);
      const entries: { name: string; data: Buffer }[] = [];
      events.forEach((event, index) => {
        if (event.geometry.type !== "Polygon") return;
        const parts = polygonShapefile(event.geometry, {
          name: `${event.class}-${index + 1}`,
          ha: event.area_ha ?? 0,
        });
        const suffix = String(index + 1).padStart(2, "0");
        entries.push(
          { name: `${baseName}-${suffix}.shp`, data: parts.shp },
          { name: `${baseName}-${suffix}.dbf`, data: parts.dbf },
          { name: `${baseName}-${suffix}.prj`, data: parts.prj },
        );
      });
      return new Response(new Uint8Array(zipStore(entries)), {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${baseName}.zip"`,
        },
      });
    }
    throw apiError(400, "INVALID_FORMAT", "Format must be geojson, csv or shapefile.");
  } catch (error) {
    return errorResponse(error);
  }
}
