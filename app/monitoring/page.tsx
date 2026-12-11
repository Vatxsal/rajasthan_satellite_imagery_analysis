import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

/** Legacy full-page monitoring URL → sidebar panel on the main map. */
export default function MonitoringPage({
  searchParams,
}: {
  searchParams?: { event?: string };
}) {
  const event = typeof searchParams?.event === "string" ? searchParams.event : null;
  redirect(event ? `/?panel=monitoring&event=${encodeURIComponent(event)}` : "/?panel=monitoring");
}
