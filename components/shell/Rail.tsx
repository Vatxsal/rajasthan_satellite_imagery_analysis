"use client";

import { usePathname } from "next/navigation";
import { Activity, Bookmark, Layers, Lock, PenTool, Radar, Ruler, SlidersHorizontal, Sprout } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { useCan } from "@/store/useSession";
import { useAppStore, type SidebarTabId } from "@/store/useAppStore";
import Tooltip from "@/components/ui/Tooltip";
import { cn } from "@/components/ui/cn";

const ITEMS: { id: SidebarTabId; label: string; Icon: LucideIcon; ssoOnly?: boolean }[] = [
  { id: "filters", label: "Search & filters", Icon: SlidersHorizontal },
  { id: "layers", label: "Layers", Icon: Layers },
  { id: "fields", label: "Fields & crops", Icon: Sprout },
  { id: "distance", label: "Measure", Icon: Ruler },
  { id: "draw", label: "Draw & analyze", Icon: PenTool },
  { id: "queries", label: "Saved queries", Icon: Bookmark },
  { id: "status", label: "System status", Icon: Activity, ssoOnly: true },
];

export default function Rail() {
  const pathname = usePathname();
  const urban = pathname?.startsWith("/urban");
  const activeTab = useAppStore((s) => s.sidebarTab);
  const setSidebarTab = useAppStore((s) => s.setSidebarTab);
  const canStatus = useCan("system.status");
  const canMonitor = useCan("monitor.view");

  const items = (urban
    ? [
        { id: "filters" as const, label: "Area & imagery", Icon: SlidersHorizontal },
        { id: "layers" as const, label: "Layers", Icon: Layers },
        { id: "draw" as const, label: "Draw", Icon: PenTool },
      ]
    : ITEMS.filter((item) => !item.ssoOnly || canStatus));

  return (
    <nav
      aria-label="Tools"
      className="hidden w-14 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2 lg:flex"
    >
      {items.map(({ id, label, Icon }) => {
        const active = activeTab === id;
        return (
          <Tooltip key={id} content={label}>
            <button
              type="button"
              aria-label={label}
              aria-pressed={active}
              onClick={() => setSidebarTab(id)}
              className={cn(
                "relative grid h-9 w-9 place-items-center rounded transition-colors duration-150",
                active ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              <Icon size={17} strokeWidth={1.8} />
            </button>
          </Tooltip>
        );
      })}
      {urban ? (
        <>
          <Tooltip content="Results">
            <button
              type="button"
              aria-label="Urban results"
              aria-pressed={activeTab === "monitoring"}
              onClick={() => setSidebarTab("monitoring")}
              className={cn(
                "grid h-9 w-9 place-items-center rounded transition-colors duration-150",
                activeTab === "monitoring" ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-2 hover:text-text",
              )}
            >
              <Radar size={17} strokeWidth={1.8} />
            </button>
          </Tooltip>
          <a
            href="/"
            className="mt-auto rounded px-1 py-2 text-center text-[9px] leading-tight text-muted hover:text-text"
            title="Back to main map"
          >
            Back to main map
          </a>
        </>
      ) : (
        <div className="mt-auto">
          <Tooltip content="Urban monitoring">
            <a
              href="/urban"
              aria-label="Urban monitoring"
              className={cn(
                "relative grid h-9 w-9 place-items-center rounded transition-colors duration-150",
                canMonitor ? "text-muted hover:bg-surface-2 hover:text-text" : "cursor-not-allowed text-muted opacity-45",
              )}
              onClick={(event) => {
                if (!canMonitor) {
                  event.preventDefault();
                  useAppStore.getState().pushToast({
                    tone: "info",
                    message: "Urban monitoring is available with an SSO ID.",
                    duration: 5000,
                  });
                }
              }}
            >
              {canMonitor ? <Radar size={17} strokeWidth={1.8} /> : <Lock size={15} strokeWidth={1.8} />}
            </a>
          </Tooltip>
        </div>
      )}
    </nav>
  );
}
