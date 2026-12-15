import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Lightweight container health check: no upstream calls, no secrets. */
export function GET(): Response {
  return NextResponse.json(
    { ok: true, service: "rajasthan-imagery-explorer" },
    { headers: { "cache-control": "no-store" } },
  );
}
