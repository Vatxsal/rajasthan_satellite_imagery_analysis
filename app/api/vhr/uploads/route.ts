import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, errorResponse, rateLimitGuard } from "@/lib/server/api";
import { isVhrError, requireVhr } from "@/lib/vhr/api";
import {
  VHR_MAX_BYTES,
  VHR_MAX_IMAGES_PER_AREA,
  VHR_UPLOADS_PER_DAY,
} from "@/lib/vhr/constants";
import { sanitizeFileName } from "@/lib/vhr/validate";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const createSchema = z.object({
  areaId: z.string().uuid(),
  name: z.string().trim().min(1).max(160),
  acquisitionDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  sensor: z.string().trim().max(120).default(""),
  licenseNote: z.string().trim().max(500).default(""),
  bandOrder: z.enum(["RGB", "RGBN", "GRAY"]).optional(),
  bandCount: z.coerce.number().int().min(1).max(12).optional(),
  sizeBytes: z.coerce.number().int().positive().max(VHR_MAX_BYTES),
  filename: z.string().trim().min(1).max(200),
});

function dayStartIso(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

export async function GET(request: Request): Promise<Response> {
  const access = await requireVhr(request, "vhr.view");
  if (isVhrError(access)) return access;
  try {
    const url = new URL(request.url);
    const areaId = z.string().uuid().parse(url.searchParams.get("areaId"));
    const [images, comparisons] = await Promise.all([
      access.store.listImages(areaId),
      access.store.listComparisons(areaId),
    ]);
    return NextResponse.json({ images, comparisons });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  const guard = rateLimitGuard(request, "api");
  if (guard) return guard;
  const access = await requireVhr(request, "vhr.upload", { mutating: true });
  if (isVhrError(access)) return access;
  try {
    const input = createSchema.parse(await request.json());
    if (!/\.tiff?$/i.test(input.filename)) {
      throw apiError(400, "INVALID_FILE", "Only .tif/.tiff GeoTIFF files are accepted.");
    }
    const area = await access.store.getArea(input.areaId);
    if (!area) throw apiError(404, "AREA_NOT_FOUND", "Watch area not found.");
    const count = await access.store.countImages(input.areaId);
    if (count >= VHR_MAX_IMAGES_PER_AREA) {
      throw apiError(409, "IMAGE_LIMIT", `This area already has ${VHR_MAX_IMAGES_PER_AREA} images. Delete one first.`);
    }
    const uploads = await access.store.uploadsToday(dayStartIso());
    if (uploads >= VHR_UPLOADS_PER_DAY) {
      throw apiError(429, "UPLOAD_LIMIT", `Daily upload limit reached (${VHR_UPLOADS_PER_DAY}/day).`);
    }
    await access.store.ensureBucket();
    const safe = sanitizeFileName(input.filename);
    const path = `${input.areaId}/${crypto.randomUUID()}-${safe}`;
    const signed = await access.store.createSignedUpload(path);
    const image = await access.store.insertImage({
      area_id: input.areaId,
      name: input.name,
      sensor: input.sensor || null,
      acquired_at: `${input.acquisitionDate}T00:00:00.000Z`,
      band_order: input.bandOrder ?? "RGB",
      size_bytes: input.sizeBytes,
      storage_path: path,
      preview_path: null,
      status: "uploaded",
      error: null,
      license_note: input.licenseNote || null,
      uploaded_by: access.sub,
    });
    return NextResponse.json(
      { image, uploadUrl: signed.uploadUrl, token: signed.token },
      { status: 201 },
    );
  } catch (error) {
    return errorResponse(error);
  }
}
