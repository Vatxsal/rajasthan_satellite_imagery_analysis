import { redirect } from "next/navigation";

export const dynamic = "force-dynamic";

export default function MonitoringPage({ searchParams }: { searchParams?: { event?: string } }) {
  const event = typeof searchParams?.event === "string" ? searchParams.event : null;
  redirect(event ? `/urban?event=${encodeURIComponent(event)}` : "/urban");
}

