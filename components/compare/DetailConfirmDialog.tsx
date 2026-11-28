"use client";

import { Loader2, TriangleAlert } from "lucide-react";
import Button from "@/components/ui/Button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/Dialog";
import { useCompareStore } from "@/store/useCompareStore";

/**
 * Phase 3 estimate/confirm card. A detailed/smart run starts only after the
 * user accepts the block count and the PU cost — smart estimates run the
 * coarse screening pass first (cached for the run itself), so the card can
 * spend up to one quick-analysis time loading.
 */
export default function DetailConfirmDialog() {
  const open = useCompareStore((s) => s.detailConfirmOpen);
  const estimating = useCompareStore((s) => s.detailEstimating);
  const estimate = useCompareStore((s) => s.detailEstimate);
  const detail = useCompareStore((s) => s.detail);
  const confirmDetailRun = useCompareStore((s) => s.confirmDetailRun);
  const cancelDetailRun = useCompareStore((s) => s.cancelDetailRun);

  const smart = detail === "smart";
  const puText = smart
    ? `${Math.round(estimate?.estimatedPuMin ?? 0)}–${Math.round(estimate?.estimatedPuMax ?? 0)} PU`
    : `${Math.round(estimate?.estimatedPuMax ?? 0)} PU`;
  const timeText = estimate
    ? `${formatDuration(estimate.estimatedSecondsMin)}–${formatDuration(estimate.estimatedSecondsMax)}`
    : "";

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) cancelDetailRun();
      }}
    >
      <DialogContent>
        <DialogTitle>{smart ? "Confirm smart detail run" : "Confirm detailed run"}</DialogTitle>
        <DialogDescription>
          {smart
            ? "A coarse screening pass finds the changed blocks, then only those are classified at native 10 m."
            : "The whole area is classified in native 10 m blocks — detailed runs cost the most."}
        </DialogDescription>
        {estimating || !estimate ? (
          <div className="flex items-center gap-2 py-4 text-sm text-muted">
            <Loader2 size={14} className="animate-spin" aria-hidden />
            {smart ? "Screening the area for hot blocks…" : "Estimating block count…"}
          </div>
        ) : (
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
              <dt className="text-muted">Blocks</dt>
              <dd className="mono-nums">
                {estimate.blocksSelected} of {estimate.blocksTotal} intersect the area
              </dd>
              <dt className="text-muted">Per block</dt>
              <dd className="mono-nums">{Math.round(estimate.perBlockPu)} PU</dd>
              {smart && (
                <>
                  <dt className="text-muted">Screening pass</dt>
                  <dd className="mono-nums">
                    {estimate.screeningMeters ? `~${estimate.screeningMeters} m · ` : ""}
                    {Math.round(estimate.screeningPu)} PU
                  </dd>
                </>
              )}
              <dt className="text-muted">Estimated cost</dt>
              <dd className="mono-nums font-semibold">{puText}</dd>
              <dt className="text-muted">Estimated time</dt>
              <dd className="mono-nums">{timeText}</dd>
              <dt className="text-muted">Today&apos;s budget</dt>
              <dd className="mono-nums">
                {estimate.budgetLimitRenders <= 0
                  ? "unlimited"
                  : `${estimate.budgetRemainingRenders ?? 0} of ${estimate.budgetLimitRenders} renders left`}
              </dd>
            </dl>
            {!estimate.fitsBudget && (
              <p className="flex items-start gap-2 rounded border border-danger/40 bg-danger/10 px-2.5 py-2 text-xs text-text">
                <TriangleAlert size={14} className="mt-0.5 shrink-0 text-danger" aria-hidden />
                This run needs about {estimate.rendersNeeded} renders but today&apos;s budget cannot host
                it. Next step: use Quick mode, pick a smaller tehsil, or try again after 00:00 UTC.
              </p>
            )}
            {estimate.fitsBudget && estimate.overQuickLimit && (
              <p className="flex items-start gap-2 rounded border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-text">
                <TriangleAlert size={14} className="mt-0.5 shrink-0 text-warning" aria-hidden />
                This costs more than a standard analysis. Blocks run three at a time and you can stop
                any time; failed blocks can be retried without paying again.
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <Button variant="ghost" onClick={cancelDetailRun}>
                Cancel
              </Button>
              <Button variant="primary" disabled={!estimate.fitsBudget} onClick={confirmDetailRun}>
                Run · {estimate.fitsBudget ? puText : "budget too low"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** "45 s" / "4 min" — rough wall-clock labels for the estimate card. */
function formatDuration(seconds: number): string {
  if (seconds < 90) return `${Math.max(5, Math.round(seconds / 5) * 5)} s`;
  return `${Math.round(seconds / 60)} min`;
}
