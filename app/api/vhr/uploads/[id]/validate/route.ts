import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";
import { readTiffMetadata, VhrValidationError } from "@/lib/vhr/validate";

export const runtime = "nodejs";
export const maxDuration = 60;
export const dynamic = "force-dynamic";

export async function POST(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireVhr(request, "vhr.upload", { mutating: true });
  if (isVhrError(access)) return access;
  try {
    const image = await access.store.getImage(params.id);
    if (!image) throw apiError(404, "IMAGE_NOT_FOUND", "Image not found.");
    const area = await access.store.getArea(image.area_id);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const buffer = await access.store.downloadObject(image.storage_path);
    try {
      const metadata = await readTiffMetadata(buffer, area.geometry as GeoJSON.Geometry);
      const previewPath = `${image.storage_path}.preview.png`;
      await access.store.uploadObject(previewPath, metadata.preview, "image/png");
      const updated = await access.store.updateImage(image.id, {
        status: "validated",
        error: null,
        crs: metadata.crs,
        min_lng: metadata.bbox[0],
        min_lat: metadata.bbox[1],
        max_lng: metadata.bbox[2],
        max_lat: metadata.bbox[3],
        width_px: metadata.width,
        height_px: metadata.height,
        resolution_m: metadata.resolutionM,
        band_order: metadata.bands === 1 ? "GRAY" : metadata.bands === 4 ? "RGBN" : "RGB",
        preview_path: previewPath,
      });
      return NextResponse.json({ image: updated, status: "validated" });
    } catch (error) {
      const message = error instanceof VhrValidationError ? error.message : "This image could not be validated.";
      const updated = await access.store.updateImage(image.id, { status: "failed", error: message });
      return NextResponse.json({ image: updated, status: "failed", message }, { status: 422 });
    }
  } catch (error) {
    return errorResponse(error);
  }
}
