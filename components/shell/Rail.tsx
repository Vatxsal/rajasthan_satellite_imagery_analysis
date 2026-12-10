"use client";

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

function Badge({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span className="absolute -right-1 -top-1 grid min-w-4 place-items-center rounded-full bg-accent px-1 text-[9px] font-semibold leading-4 text-white">
      {count > 99 ? "99+" : count}
    </span>
  );
}

export default function Rail() {
  const activeTab = useAppStore((s) => s.sidebarTab);
  const setSidebarTab = useAppStore((s) => s.setSidebarTab);
  const unlocked = useAppStore((s) => s.monitoringUnlocked);
  const count = useAppStore((s) => s.monitoringNewEvents);
  const canStatus = useCan("system.status");
  const canMonitor = useCan("monitor.view");
  const items = ITEMS.filter((item) => !item.ssoOnly || canStatus);

  const monitor = (
    <Tooltip
      content={
        !canMonitor
          ? "Available with an SSO ID"
          : unlocked
            ? "Urban monitoring"
            : "Compare two dates to unlock urban monitoring"
      }
    >
      <button
        type="button"
        aria-label="Urban monitoring"
        aria-pressed={activeTab === "monitoring" && unlocked}
        aria-disabled={!unlocked}
        onClick={() => {
          if (!canMonitor || !unlocked) return;
          setSidebarTab("monitoring");
        }}
        className={cn(
          "relative grid h-9 w-9 place-items-center rounded transition-colors duration-150",
          activeTab === "monitoring" && unlocked
            ? "bg-accent-soft text-accent"
            : "text-muted hover:bg-surface-2 hover:text-text",
          !unlocked && "cursor-not-allowed opacity-45",
        )}
      >
        {canMonitor ? <Radar size={17} strokeWidth={1.8} /> : <Lock size={15} strokeWidth={1.8} />}
        {unlocked && <Badge count={count} />}
        {!unlocked && (
          <span className="absolute bottom-0.5 right-0.5" aria-hidden>
            <Lock size={8} />
          </span>
        )}
      </button>
    </Tooltip>
  );

  return (
    <nav
      aria-label="Tools"
      className="hidden w-14 shrink-0 flex-col items-center gap-1 border-r border-border bg-surface py-2 lg:flex"
    >
      {items.map(({ id, label, Icon }) => {
        const active = activeTab === id;
        return (
          <div key={id} className="contents">
            <Tooltip content={label}>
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
                {active && (
                  <span
                    aria-hidden
                    className="absolute -left-2.5 top-1/2 h-5 w-0.5 -translate-y-1/2 rounded-r bg-accent"
                  />
                )}
                <Icon size={17} strokeWidth={1.8} />
              </button>
            </Tooltip>
            {id === "layers" && <div className="contents">{monitor}</div>}
          </div>
        );
      })}
    </nav>
  );
}
