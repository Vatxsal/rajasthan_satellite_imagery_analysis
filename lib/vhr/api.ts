import { NextResponse } from "next/server";
import { authorize, forbiddenRoleResponse } from "@/lib/auth/guard";
import { can, type Capability } from "@/lib/auth/permissions";
import { vhrStoreFromEnv, VhrStoreError, type VhrStore } from "./store";

export interface VhrAccess {
  sub: string;
  store: VhrStore;
}

export async function requireVhr(
  request: Request,
  capability: Capability,
  options: { mutating?: boolean } = {},
): Promise<VhrAccess | NextResponse> {
  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;
  if (!can(auth.role, capability)) return forbiddenRoleResponse(capability);
  if (options.mutating) {
    const origin = request.headers.get("origin");
    if (origin && origin !== "null") {
      try {
        if (new URL(origin).host !== new URL(request.url).host) {
          return NextResponse.json({ code: "CROSS_ORIGIN", message: "Cross-origin requests are not allowed." }, { status: 403 });
        }
      } catch {
        return NextResponse.json({ code: "CROSS_ORIGIN", message: "Cross-origin requests are not allowed." }, { status: 403 });
      }
    }
  }
  try {
    return { sub: auth.sub, store: vhrStoreFromEnv() };
  } catch (error) {
    if (error instanceof VhrStoreError) {
      return NextResponse.json({ code: error.code, message: error.message }, { status: error.status });
    }
    throw error;
  }
}

export function isVhrError(value: unknown): value is NextResponse {
  return value instanceof NextResponse;
}
