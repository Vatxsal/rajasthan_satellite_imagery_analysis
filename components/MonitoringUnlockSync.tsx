"use client";

import { useEffect } from "react";
import { useCompareStore } from "@/store/useCompareStore";
import { useCan, useSession } from "@/store/useSession";
import { useAppStore } from "@/store/useAppStore";

/** Unlocks Urban monitoring after a compare, in always mode, or from a digest link. */
export default function MonitoringUnlockSync() {
  const canView = useCan("monitor.view");
  const mode = useSession((s) => s.monitorUnlockMode);
  const result = useCompareStore((s) => s.result);
  const unlocked = useAppStore((s) => s.monitoringUnlocked);
  const setUnlocked = useAppStore((s) => s.setMonitoringUnlocked);

  useEffect(() => {
    if (!canView) return;
    if (mode === "always" && !unlocked) setUnlocked(true);
  }, [canView, mode, unlocked, setUnlocked]);

  useEffect(() => {
    if (!canView || !result || unlocked) return;
    setUnlocked(true);
  }, [canView, result, unlocked, setUnlocked]);

  useEffect(() => {
    if (!canView) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get("panel") !== "monitoring") return;
    setUnlocked(true);
    useAppStore.getState().setSidebarTab("monitoring");
    const eventId = params.get("event");
    if (eventId) useAppStore.getState().setMonitoringEventId(eventId);
  }, [canView, setUnlocked]);

  return null;
}
