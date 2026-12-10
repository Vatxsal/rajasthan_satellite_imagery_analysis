import { VHR_MAX_BYTES } from "./constants";

export class VhrValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VhrValidationError";
  }
}

export function sanitizeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "image";
  return (
    base
      .normalize("NFKD")
      .replace(/[^\w.\- ]+/g, "")
      .replace(/\s+/g, "_")
      .slice(0, 120)
      .replace(/^\.+/, "") || "image"
  );
}

export function hasTiffMagic(buffer: Buffer): boolean {
  return (
    buffer.length >= 4 &&
    ((buffer[0] === 0x49 && buffer[1] === 0x49 && buffer[2] === 0x2a && buffer[3] === 0x00) ||
      (buffer[0] === 0x4d && buffer[1] === 0x4d && buffer[2] === 0x00 && buffer[3] === 0x2a))
  );
}

export function validateUploadFile(name: string, sizeBytes: number, head: Buffer): void {
  if (!/\.tiff?$/i.test(name)) throw new VhrValidationError("Only .tif/.tiff GeoTIFF files are accepted.");
  if (sizeBytes <= 0) throw new VhrValidationError("The file is empty.");
  if (sizeBytes > VHR_MAX_BYTES) throw new VhrValidationError("Too large: maximum 50 MB per image.");
  if (!hasTiffMagic(head)) throw new VhrValidationError("This is not a TIFF file.");
}
