"use client";

import { Columns2, Images, Layers, Radar, SlidersHorizontal } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { openSheet, toggleSheet } from "@/lib/sheets";
import { useAppStore, type SheetKey } from "@/store/useAppStore";
import { useCompareStore } from "@/store/useCompareStore";
import { useCan } from "@/store/useSession";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";

interface TabDef {
  key: SheetKey;
  label: string;
  Icon: LucideIcon;
}

const TABS: TabDef[] = [
  { key: "panel", label: "Filters", Icon: SlidersHorizontal },
  { key: "panel", label: "Layers", Icon: Layers }, // same sheet, different tab
  { key: "panel", label: "Monitoring", Icon: Radar },
  { key: "results", label: "Results", Icon: Images },
  { key: "compare", label: "Compare", Icon: Columns2 },
];

/**
 * Phone (<768px) bottom navigation: Filters / Layers / Results / Compare.
 * Each item opens its sheet (second tap on the active one closes it);
 * Layers opens the panel sheet with the Layers tab selected. Sits above the
 * map at all times; sheets render over it (z-50) but the bar stays clickable
 * through sheet backdrops (DOM order), so switching tabs never needs a close.
 */
export default function BottomTabBar() {
  const sidebarOpen = useAppStore((s) => s.sidebarOpen);
  const sidebarTab = useAppStore((s) => s.sidebarTab);
  const resultsOpen = useAppStore((s) => s.resultsOpen);
  const compareOpen = useCompareStore((s) => s.drawerOpen);
  const compareReady = useCompareStore((s) => s.result !== null);
  const canMonitor = useCan("monitor.view");
  const pathname = usePathname();
  const urban = Boolean(pathname?.startsWith("/urban"));
  const monitorUnlocked = useAppStore((s) => s.monitoringUnlocked);
  const newEvents = useAppStore((s) => s.monitoringNewEvents);
  const pushToast = useAppStore((s) => s.pushToast);

  const isActive = (tab: TabDef): boolean => {
    if (tab.key === "panel") {
      if (!sidebarOpen) return false;
      if (tab.label === "Layers") return sidebarTab === "layers";
      if (tab.label === "Monitoring") return sidebarTab === "monitoring";
      return sidebarTab !== "layers" && sidebarTab !== "monitoring";
    }
    if (tab.key === "results") return resultsOpen;
    return compareOpen;
  };

  const onSelect = (tab: TabDef): void => {
    if (tab.key === "panel") {
      const wantTab =
        tab.label === "Layers" ? "layers" : tab.label === "Monitoring" ? "monitoring" : "filters";
      if (tab.label === "Monitoring" && (!canMonitor || !monitorUnlocked)) {
        pushToast({
          tone: "info",
          message: canMonitor
            ? "Compare two dates to unlock urban monitoring."
            : "Urban monitoring is available with an SSO ID.",
          duration: 5000,
        });
        return;
      }
      if (sidebarOpen && sidebarTab === wantTab) {
        toggleSheet("panel");
        return;
      }
      useAppStore.getState().setSidebarTab(wantTab);
      openSheet("panel");
      return;
    }
    toggleSheet(tab.key);
  };

  return (
    <nav
      aria-label="Sections"
      className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-surface pb-[env(safe-area-inset-bottom)] md:hidden"
    >
      <div className="grid h-14 grid-cols-5">
        {TABS.filter((tab) => urban || tab.label !== "Monitoring").map((tab) => {
          const active = isActive(tab);
          const disabled = (tab.key === "compare" && !compareReady) || (tab.label === "Monitoring" && (!canMonitor || !monitorUnlocked));
          const Icon = tab.Icon;
          return (
            <button
              key={`${tab.key}-${tab.label}`}
              type="button"
              aria-current={active ? "page" : undefined}
              aria-disabled={disabled || undefined}
              title={
                tab.label === "Monitoring" && disabled
                  ? canMonitor
                    ? "Compare two dates to unlock urban monitoring"
                    : "Available with an SSO ID"
                  : undefined
              }
              onClick={() => {
                if (disabled) return;
                onSelect(tab);
              }}
              className={cn(
                "flex flex-col items-center justify-center gap-0.5 px-1 text-[11px] transition-colors duration-150",
                active ? "font-medium text-accent" : "text-muted",
                disabled && "cursor-not-allowed opacity-40",
              )}
            >
              <Icon size={18} strokeWidth={1.8} aria-hidden />
              <span className="truncate">{tab.label}</span>
              {tab.label === "Monitoring" && monitorUnlocked && newEvents > 0 && (
                <span className="absolute right-3 top-1.5 min-w-3.5 rounded-full bg-accent px-0.5 text-[9px] leading-3.5 text-white">
                  {newEvents > 99 ? "99+" : newEvents}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </nav>
  );
}
