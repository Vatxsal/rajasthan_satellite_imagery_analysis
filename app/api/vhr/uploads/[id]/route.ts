import { NextResponse } from "next/server";
import { apiError, errorResponse } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function DELETE(
  request: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const access = await requireVhr(request, "vhr.upload", { mutating: true });
  if (isVhrError(access)) return access;
  try {
    const image = await access.store.getImage(params.id);
    if (!image) throw apiError(404, "IMAGE_NOT_FOUND", "Image not found.");
    await access.store.deleteObject(image.storage_path).catch(() => undefined);
    if (image.preview_path) await access.store.deleteObject(image.preview_path).catch(() => undefined);
    await access.store.deleteImage(image.id);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return errorResponse(error);
  }
}
