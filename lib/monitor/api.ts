/** Shared auth/rate-limit/store bootstrap for /api/monitor routes. */

import { NextResponse } from "next/server";
import { authorize, forbiddenRoleResponse, type AuthzContext } from "@/lib/auth/guard";
import { can, type Capability } from "@/lib/auth/permissions";
import { rateLimitGuard, sameOriginGuard } from "@/lib/server/api";
import type { RateLimitKind } from "@/lib/rateLimit";
import { getServerEnv, type ServerEnv } from "@/lib/env";
import { monitorStoreFromEnv, MonitorStoreError, type MonitorStore } from "./store";

export interface MonitorAccess {
  auth: AuthzContext;
  store: MonitorStore;
  env: ServerEnv;
}

/** Returns an access bundle or the error Response to send. */
export async function requireMonitor(
  request: Request,
  capability: Capability,
  options: { mutating?: boolean; rateKind?: RateLimitKind } = {},
): Promise<MonitorAccess | NextResponse> {
  if (options.mutating) {
    const origin = sameOriginGuard(request);
    if (origin) return origin;
  }
  const limited = rateLimitGuard(request, options.rateKind ?? "api");
  if (limited) return limited;

  const auth = await authorize(request);
  if (auth instanceof NextResponse) return auth;
  if (!can(auth.role, capability)) return forbiddenRoleResponse(capability);

  let store: MonitorStore;
  try {
    store = monitorStoreFromEnv(getServerEnv());
  } catch (error) {
    if (error instanceof MonitorStoreError) {
      return NextResponse.json(
        { code: error.code, message: error.message },
        { status: error.status, headers: { "cache-control": "no-store" } },
      );
    }
    return NextResponse.json(
      { code: "MONITOR_NOT_CONFIGURED", message: "Monitoring is not configured." },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
  return { auth, store, env: getServerEnv() };
}

export function isMonitorError(value: unknown): value is NextResponse {
  return value instanceof NextResponse;
}
