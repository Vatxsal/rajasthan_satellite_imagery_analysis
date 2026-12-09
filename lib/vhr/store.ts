/**
 * Server-only persistence for VHR uploads/comparisons. Service-role REST and
 * Storage only; the private bucket is never exposed directly.
 */
import { getServerEnv, type ServerEnv } from "@/lib/env";
import { supabaseConnection, supabaseConfigured } from "@/lib/server/supabase";
import type { SupabaseConnection } from "@/lib/queries/repository";
import { VHR_BUCKET, VHR_MAX_BYTES } from "./constants";
import type { VhrComparisonRow, VhrEventRow, VhrImageRow } from "./types";

export class VhrStoreError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(code: string, message: string, status = 502) {
    super(message);
    Object.setPrototypeOf(this, VhrStoreError.prototype);
    this.code = code;
    this.status = status;
  }
}

function encodeId(value: string): string {
  return encodeURIComponent(value);
}

export interface VhrStore {
  ensureBucket(): Promise<void>;
  createSignedUpload(path: string): Promise<{ uploadUrl: string; token: string }>;
  uploadObject(path: string, body: Buffer, contentType: string): Promise<void>;
  downloadObject(path: string): Promise<Buffer>;
  deleteObject(path: string): Promise<void>;
  listImages(areaId: string): Promise<VhrImageRow[]>;
  getImage(id: string): Promise<VhrImageRow | null>;
  insertImage(row: Record<string, unknown>): Promise<VhrImageRow>;
  updateImage(id: string, patch: Record<string, unknown>): Promise<VhrImageRow>;
  deleteImage(id: string): Promise<void>;
  countImages(areaId: string): Promise<number>;
  uploadsToday(dayStart: string): Promise<number>;
  getArea(id: string): Promise<Record<string, unknown> | null>;
  listComparisons(areaId: string): Promise<VhrComparisonRow[]>;
  getComparison(id: string): Promise<VhrComparisonRow | null>;
  insertComparison(row: Record<string, unknown>): Promise<VhrComparisonRow>;
  updateComparison(id: string, patch: Record<string, unknown>): Promise<VhrComparisonRow>;
  comparisonsToday(dayStart: string): Promise<number>;
  runningComparison(areaId: string, freshSince: string): Promise<VhrComparisonRow | null>;
  listComparisonEvents(comparisonId: string): Promise<VhrEventRow[]>;
  listSentinelEvents(areaId: string): Promise<VhrEventRow[]>;
  insertEvents(rows: Record<string, unknown>[]): Promise<VhrEventRow[]>;
  patchEvent(id: string, patch: Record<string, unknown>): Promise<void>;
}

export function createVhrStore(
  connection: SupabaseConnection,
  fetchImpl: typeof fetch = fetch,
): VhrStore {
  const root = connection.url.replace(/\/+$/, "");
  const restBase = `${root}/rest/v1`;
  const storageBase = `${root}/storage/v1`;
  const baseHeaders: Record<string, string> = {
    apikey: connection.serviceRoleKey,
    Authorization: `Bearer ${connection.serviceRoleKey}`,
    "Content-Type": "application/json",
    Prefer: "return=representation",
  };

  async function request(url: string, init: RequestInit = {}): Promise<{ response: Response; body: unknown }> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        ...init,
        headers: { ...baseHeaders, ...(init.headers ?? {}) },
        cache: "no-store",
      });
    } catch {
      throw new VhrStoreError("VHR_STORAGE_UNREACHABLE", "High-resolution storage is unreachable.", 503);
    }
    const text = await response.text();
    let body: unknown = null;
    if (text) {
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
    }
    if (response.status === 401 || response.status === 403) {
      throw new VhrStoreError("VHR_FORBIDDEN", "High-resolution storage rejected the server credentials.", 503);
    }
    return { response, body };
  }

  async function rest<T>(path: string, init: RequestInit = {}): Promise<T> {
    const { response, body } = await request(`${restBase}${path}`, init);
    if (!response.ok) {
      const message =
        typeof body === "object" && body && "message" in body
          ? String((body as { message: unknown }).message)
          : "High-resolution database request failed.";
      throw new VhrStoreError("VHR_STORAGE_ERROR", message, response.status === 404 ? 404 : 502);
    }
    return body as T;
  }

  async function one<T>(path: string): Promise<T | null> {
    const rows = await rest<T[]>(path);
    return Array.isArray(rows) && rows.length ? rows[0] : null;
  }

  async function count(table: string, query: string): Promise<number> {
    const { response } = await request(`${restBase}/${table}?${query}&select=id`, {
      method: "HEAD",
      headers: { Prefer: "count=exact" },
    });
    if (!response.ok) return 0;
    const total = response.headers.get("content-range")?.split("/")[1];
    return total ? Number(total) : 0;
  }

  async function ensureBucket(): Promise<void> {
    const { response } = await request(`${storageBase}/bucket`, {
      method: "POST",
      body: JSON.stringify({
        id: VHR_BUCKET,
        name: VHR_BUCKET,
        public: false,
        file_size_limit: VHR_MAX_BYTES,
        allowed_mime_types: ["image/tiff", "image/png"],
      }),
    });
    if (response.ok || response.status === 400 || response.status === 409) return;
    throw new VhrStoreError("VHR_BUCKET_ERROR", "Could not prepare the high-resolution upload bucket.", 503);
  }

  return {
    ensureBucket,

    async createSignedUpload(path) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const { response, body } = await request(
        `${storageBase}/object/upload/sign/${VHR_BUCKET}/${encoded}`,
        { method: "POST", body: "{}" },
      );
      const data = body as { url?: string; signedURL?: string; token?: string } | null;
      const signedPath = data?.signedURL ?? data?.url;
      if (!response.ok || !signedPath || !data?.token) {
        throw new VhrStoreError("VHR_SIGN_FAILED", "Could not create a direct upload URL.", 502);
      }
      return { uploadUrl: `${storageBase}${signedPath}`, token: data.token };
    },

    async uploadObject(path, body, contentType) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const { response } = await request(`${storageBase}/object/${VHR_BUCKET}/${encoded}`, {
        method: "POST",
        headers: { "Content-Type": contentType, "x-upsert": "true" },
        body: new Uint8Array(body),
      });
      if (!response.ok) throw new VhrStoreError("VHR_UPLOAD_FAILED", "Could not save the derived file.");
    },

    async downloadObject(path) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      let response: Response;
      try {
        response = await fetchImpl(`${storageBase}/object/${VHR_BUCKET}/${encoded}`, {
          method: "GET",
          headers: {
            apikey: connection.serviceRoleKey,
            Authorization: `Bearer ${connection.serviceRoleKey}`,
          },
          cache: "no-store",
        });
      } catch {
        throw new VhrStoreError("VHR_STORAGE_UNREACHABLE", "High-resolution storage is unreachable.", 503);
      }
      if (response.status === 401 || response.status === 403) {
        throw new VhrStoreError("VHR_FORBIDDEN", "High-resolution storage rejected the server credentials.", 503);
      }
      if (!response.ok) throw new VhrStoreError("VHR_NOT_FOUND", "High-resolution image not found.", 404);
      return Buffer.from(await response.arrayBuffer());
    },

    async deleteObject(path) {
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      await request(`${storageBase}/object/${VHR_BUCKET}/${encoded}`, { method: "DELETE" });
    },

    async listImages(areaId) {
      return rest(`/vhr_images?area_id=eq.${encodeId(areaId)}&select=*&order=acquired_at.desc`);
    },

    async getImage(id) {
      return one(`/vhr_images?id=eq.${encodeId(id)}&select=*&limit=1`);
    },

    async insertImage(row) {
      const rows = await rest<VhrImageRow[]>("/vhr_images", {
        method: "POST",
        body: JSON.stringify(row),
      });
      if (!rows[0]) throw new VhrStoreError("VHR_STORAGE_ERROR", "Could not save the upload record.");
      return rows[0];
    },

    async updateImage(id, patch) {
      const rows = await rest<VhrImageRow[]>(`/vhr_images?id=eq.${encodeId(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (!rows[0]) throw new VhrStoreError("VHR_NOT_FOUND", "High-resolution image not found.", 404);
      return rows[0];
    },

    async deleteImage(id) {
      await rest(`/vhr_images?id=eq.${encodeId(id)}`, { method: "DELETE" });
    },

    async countImages(areaId) {
      return count("vhr_images", `area_id=eq.${encodeId(areaId)}`);
    },

    async uploadsToday(dayStart) {
      return count("vhr_images", `created_at=gte.${encodeURIComponent(dayStart)}`);
    },

    async getArea(id) {
      return one(`/watch_areas?id=eq.${encodeId(id)}&select=*&limit=1`);
    },

    async listComparisons(areaId) {
      return rest(`/vhr_comparisons?area_id=eq.${encodeId(areaId)}&select=*&order=created_at.desc&limit=30`);
    },

    async getComparison(id) {
      return one(`/vhr_comparisons?id=eq.${encodeId(id)}&select=*&limit=1`);
    },

    async insertComparison(row) {
      const rows = await rest<VhrComparisonRow[]>("/vhr_comparisons", {
        method: "POST",
        body: JSON.stringify(row),
      });
      if (!rows[0]) throw new VhrStoreError("VHR_STORAGE_ERROR", "Could not start the comparison.");
      return rows[0];
    },

    async updateComparison(id, patch) {
      const rows = await rest<VhrComparisonRow[]>(`/vhr_comparisons?id=eq.${encodeId(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
      });
      if (!rows[0]) throw new VhrStoreError("VHR_NOT_FOUND", "Comparison not found.", 404);
      return rows[0];
    },

    async comparisonsToday(dayStart) {
      return count("vhr_comparisons", `created_at=gte.${encodeURIComponent(dayStart)}`);
    },

    async runningComparison(areaId, freshSince) {
      return one(
        `/vhr_comparisons?area_id=eq.${encodeId(areaId)}&status=eq.running&created_at=gte.${encodeURIComponent(freshSince)}&select=*&limit=1`,
      );
    },

    async listComparisonEvents(comparisonId) {
      return rest(
        `/change_events?comparison_id=eq.${encodeId(comparisonId)}&source=eq.vhr&select=*&order=created_at.asc`,
      );
    },

    async listSentinelEvents(areaId) {
      return rest(
        `/change_events?area_id=eq.${encodeId(areaId)}&source=eq.sentinel2&select=*&limit=500`,
      );
    },

    async insertEvents(rows) {
      if (!rows.length) return [];
      return rest("/change_events", { method: "POST", body: JSON.stringify(rows) });
    },

    async patchEvent(id, patch) {
      await rest(`/change_events?id=eq.${encodeId(id)}`, {
        method: "PATCH",
        body: JSON.stringify(patch),
        headers: { Prefer: "return=minimal" },
      });
    },
  };
}

export function vhrStoreFromEnv(env: ServerEnv = getServerEnv()): VhrStore {
  if (!supabaseConfigured(env)) {
    throw new VhrStoreError("VHR_NOT_CONFIGURED", "High-resolution uploads need Supabase configuration.", 503);
  }
  return createVhrStore(supabaseConnection(env));
}
