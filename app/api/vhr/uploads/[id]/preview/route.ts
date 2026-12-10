import { apiError, binaryStreamResponse, errorResponse } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Authenticated preview PNG for an uploaded high-resolution image. */
export async function GET(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireVhr(request, "vhr.view");
  if (isVhrError(access)) return access;
  try {
    const image = await access.store.getImage(params.id);
    if (!image) throw apiError(404, "IMAGE_NOT_FOUND", "Image not found.");
    const path = image.preview_path ?? image.storage_path;
    if (!path) throw apiError(404, "PREVIEW_MISSING", "No preview is available for this image.");
    const buffer = await access.store.downloadObject(path);
    return binaryStreamResponse(buffer, {
      "Content-Type": path.endsWith(".png") ? "image/png" : "image/tiff",
      "Cache-Control": "private, max-age=3600",
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
    });
  } catch (error) {
    return errorResponse(error);
  }
}
