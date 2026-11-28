import { create } from "zustand";
import type {
  CompareSpeckle,
  Sensitivity,
  ThresholdField,
  ThresholdOverrides,
} from "@/lib/analysis/config";
import type {
  AnalyzeDetail,
  CompareStats,
  ConfidenceTier,
  SummaryData,
  SummaryLanguage,
} from "@/lib/analysis/types";
import { bboxFromGeometry } from "@/lib/cdse/geometry";
import { filterEvents } from "@/lib/compare/eventList";
import { analysisParamsFromMetadata, analysisParamsQuery } from "@/lib/compare/params";
import { normalizeComparePair } from "@/lib/compare/swipe";
import { streamAnalyze, type AnalyzeRequestBody } from "@/lib/compare/run";
import {
  detailErrorMessage,
  fetchDetailEstimate,
  runDetailComparison,
  type DetailEstimateResponse,
} from "@/lib/compare/detailClient";
import type { CompositeId } from "@/lib/data";
import { IN_FLIGHT, beginInFlight } from "@/lib/inFlight";
import { registerHomeResetHook } from "@/lib/homeReset";
import { selectActiveSelection, useAppStore } from "@/store/useAppStore";
import { usePreferencesStore } from "@/store/usePreferencesStore";
import { selectCan, useSession } from "@/store/useSession";

export type CompareTab = "swipe" | "change-map" | "statistics" | "hotspots" | "summary";
export type CompareStage =
  | "fetch-a"
  | "fetch-b"
  | "rescue"
  | "analyze"
  | "screen"
  | "block";
export type CompareSlot = "dateA" | "dateB";
export type CompareSummaryStatus = "idle" | "loading" | "done" | "error";
/** Which server step a loading summary is in (artifact recompute vs Gemini). */
export type CompareSummaryPhase = "ensure" | "write" | null;
/** Events list lifecycle: idle = never shown yet, ready = loaded (even if empty). */
export type CompareEventsStatus = "idle" | "loading" | "ready" | "error";
/** Engine v2 input mode — median composite vs the single date each. */
export type CompareInputMode = "single" | "composite";
/** Swipe-tab right-hand side: the second date or the Esri satellite basemap. */
export type CompareSwipeMode = "dates" | "basemap";
/** Phase 1 magnitude layer plane (overlay route `index=`). */
export type CompareMagnitudeIndex = "ndvi" | "mndwi" | "ndbi" | "combined";
/** Phase 3 detail mode: quick (default) | detailed (all native blocks) | smart
 *  (screening pass, then only the hot blocks). */
export type CompareDetail = "quick" | "detailed" | "smart";

/** One page of change events — client cursor growth step AND server page size. */
const EVENTS_PAGE_SIZE = 100;

/** Progress frames → human labels for the compare bar. */
export const COMPARE_STAGE_LABELS: Record<CompareStage, string> = {
  "fetch-a": "Fetching date A",
  "fetch-b": "Fetching date B",
  rescue: "Checking coverage",
  analyze: "Analyzing",
  screen: "Screening for hot blocks",
  block: "Classifying blocks",
};

/** Result of a completed analysis plus the grid bbox it was rendered for. */
export interface CompareResult {
  key: string;
  overlayUrl: string;
  aiEnabled: boolean;
  stats: CompareStats;
  /**
   * Inline change events (first ANALYZE_EVENTS_CAP from the analyze stream).
   * The Events list AND the map markers read these — no follow-up fetch, so
   * the tab works the instant a run finishes (and survives cold caches).
   */
  events: GeoJSON.Feature[];
  /** Analysis-grid bbox (geometry bbox, same as the server) for the image source. */
  bbox: [number, number, number, number];
  /** Phase 3: present on detailed/smart runs — the map uses the tile source. */
  detail?: AnalyzeDetail;
}

/** Side panel width bounds (desktop compare results panel). */
export const PANEL_WIDTH_MIN = 360;
export const PANEL_WIDTH_MAX = 600;

interface CompareState {
  /** Scene strip "Compare" toggle — A/B assignment only works while armed. */
  compareMode: boolean;
  dateA: string | null;
  dateB: string | null;
  running: boolean;
  stage: CompareStage | null;
  /** Phase 3: block-loop position while stage === "block". */
  blockProgress: { index: number; total: number } | null;
  error: { code: string; message: string } | null;
  result: CompareResult | null;
  tab: CompareTab;
  drawerOpen: boolean;
  /** Classified overlay opacity (map layer). */
  overlayOpacity: number;
  /** Class-code → visible. Recolour happens client-side on the overlay PNG. */
  classVisible: Record<number, boolean>;
  sensitivity: Sensitivity;
  minPatchHa: number;
  /** Engine v2 inputs: ±window composite or each scene's single day. */
  inputMode: CompareInputMode;
  /** Minimum confidence tier for the events list (null = all events).
   *  Default Medium+ for v2 results (Phase 5); v1 runs reset to null. */
  confidenceFilter: ConfidenceTier | null;
  /** Loaded change events, raw and unfiltered (inline from analyze + server pages).
   *  List rows and map markers both derive from this via lib/compare/eventList. */
  eventsItems: GeoJSON.Feature[];
  /** Total change events for the raw set (stats.eventsTotal / server page total). */
  eventsTotal: number;
  /** Exact total matching the active confidence filter (probe result; null = unknown). */
  eventsFilteredTotal: number | null;
  /** Client page cursor: how many visible events the list shows (and markers number). */
  eventsLimit: number;
  eventsStatus: CompareEventsStatus;
  eventsError: string | null;
  /** Swipe divider position, percent from the left edge (0-100). */
  divider: number;
  /** Swipe-tab raster composite shown for BOTH dates (raw imagery control). */
  swipeComposite: CompositeId;
  /** Right-hand side of the swipe: date B or the Esri satellite basemap. */
  swipeMode: CompareSwipeMode;
  /** Neutral grey outline of the analysed area on the swipe maps. */
  swipeOutline: boolean;
  /** Display-only dilation + outline so small changes stay visible (default on). */
  boostVisibility: boolean;
  /** Phase 1: tint "no change" pixels on the overlay (analysed vs masked vs outside). */
  showUnchanged: boolean;
  /** Phase 2: show boundary / masked-seam patches in the Events list. */
  showEdgeEvents: boolean;
  /** Phase 2 despeckle mode for the next run (gentle = magnitude-aware). */
  speckle: CompareSpeckle;
  /** Phase-thresholds: per-rule overrides for the NEXT run (null = the
   *  sensitivity preset's values; any value set = a Custom run). */
  thresholds: ThresholdOverrides | null;
  /** Phase-thresholds: the sensitivity position the sliders started from —
   *  recorded into the result metadata for transparency. */
  thresholdsPreset: Sensitivity;
  /** Phase 3 detail mode for the next run. */
  detail: CompareDetail;
  /** Phase 3: user explicitly picked a detail mode (auto-defaults stop). */
  detailTouched: boolean;
  /** Phase 3 estimate card: loading / data / dialog visibility. */
  detailEstimating: boolean;
  detailEstimate: DetailEstimateResponse | null;
  detailConfirmOpen: boolean;
  /** Detail run part-way: blocks that failed client-side (retryable). */
  detailFailed: { failed: number[]; total: number } | null;
  /** Phase 1 diagnostic map layers (each served by /api/compare/overlay). */
  coverageLayer: boolean;
  gapLayer: boolean;
  magnitudeLayer: boolean;
  /** Which Δ plane the magnitude layer shows. */
  magnitudeIndex: CompareMagnitudeIndex;
  /** Slim compare strip: scene cards hidden until expanded. */
  stripExpanded: boolean;
  /** Desktop results panel width in px. */
  panelWidth: number;
  /** Per-tehsil shading layer (district-level results only). */
  choropleth: boolean;
  /** Hotspot rank hovered in the list or on the map (1-based). */
  hoveredHotspot: number | null;
  /** Hotspot rank selected (popup open, fly-to done). */
  selectedHotspot: number | null;
  /** Tehsil highlighted because its stats row was clicked. */
  tehsilHighlight: { id: string; name: string } | null;
  /** Structured AI summary (server-side Gemini). */
  summaryLanguage: SummaryLanguage;
  summaryIncludeImages: boolean;
  summaryStatus: CompareSummaryStatus;
  /** Which phase the loading summary is in ("ensure" = artifact recompute). */
  summaryPhase: CompareSummaryPhase;
  summaryData: SummaryData | null;
  summaryError: string | null;
  /** Contract code of the last failed summary request (AI_* …). */
  summaryErrorCode: string | null;
  /** Last success fell back to statistics-only (the images were rejected). */
  summaryImagesFallback: boolean;
  /** Opened via an emailed report deep link (drawer shows a quiet banner). */
  shareOpened: boolean;

  toggleCompareMode: () => void;
  toggleSlot: (date: string, slot: CompareSlot) => void;
  clearPair: () => void;
  run: () => Promise<void>;
  /** Streaming path for QUICK runs (detail runs go through startDetailRun). */
  startRun: (confirm: boolean) => Promise<void>;
  /** Client-orchestrated Smart/Detailed run (blocks + streaming merge). */
  startDetailRun: (retry: boolean) => Promise<void>;
  /** Re-fetch only the failed blocks, then merge again (cached = free). */
  retryFailedBlocks: () => Promise<void>;
  /** Phase 3: (re)fetches the estimate card for the pending detail run. */
  refreshDetailEstimate: () => Promise<void>;
  /** Phase 3: user accepted the estimate — starts the confirmed run. */
  confirmDetailRun: () => void;
  /** Phase 3: dialog dismissed — no run starts. */
  cancelDetailRun: () => void;
  setDetail: (value: CompareDetail) => void;
  /** Phase 3 auto-default (district → smart) — does not mark the picker touched. */
  applyDetailDefault: (value: CompareDetail) => void;
  setTab: (tab: CompareTab) => void;
  setDrawerOpen: (value: boolean) => void;
  setOverlayOpacity: (value: number) => void;
  toggleClass: (code: number) => void;
  setSensitivity: (value: Sensitivity) => void;
  setMinPatchHa: (value: number) => void;
  setInputMode: (value: CompareInputMode) => void;
  setConfidenceFilter: (value: ConfidenceTier | null) => void;
  /** Advances the events view: grows the client cursor when rows are already
   *  loaded, else fetches the next raw server page (stateless recompute on a
   *  cold cache — params included). */
  loadMoreEvents: () => Promise<void>;
  /** Best-effort exact total for the active confidence filter (limit=1 probe). */
  probeEventsTotal: () => Promise<void>;
  setDivider: (value: number) => void;
  setSwipeComposite: (value: CompositeId) => void;
  setSwipeMode: (value: CompareSwipeMode) => void;
  setSwipeOutline: (value: boolean) => void;
  setBoostVisibility: (value: boolean) => void;
  setShowUnchanged: (value: boolean) => void;
  setShowEdgeEvents: (value: boolean) => void;
  setSpeckle: (value: CompareSpeckle) => void;
  /** Phase-thresholds: set one rule's override (any set = Custom run). */
  setThreshold: (field: ThresholdField, value: number) => void;
  /** Phase-thresholds: back to the sensitivity preset's values. */
  clearThresholds: () => void;
  /** Phase-thresholds: replace the whole override map (saved-query apply). */
  replaceThresholds: (value: ThresholdOverrides | null) => void;
  toggleCoverageLayer: () => void;
  toggleGapLayer: () => void;
  toggleMagnitudeLayer: () => void;
  setMagnitudeIndex: (value: CompareMagnitudeIndex) => void;
  setStripExpanded: (value: boolean) => void;
  setPanelWidth: (value: number) => void;
  toggleChoropleth: () => void;
  setHoveredHotspot: (rank: number | null) => void;
  setSelectedHotspot: (rank: number | null) => void;
  setTehsilHighlight: (value: { id: string; name: string } | null) => void;
  setSummaryLanguage: (value: SummaryLanguage) => void;
  setSummaryIncludeImages: (value: boolean) => void;
  fetchSummary: () => Promise<void>;
  /** Marks the current result as opened from an emailed report link. */
  markShareOpened: () => void;
}

/** Active run — kept out of the store state (AbortController is not reactive). */
let activeController: AbortController | null = null;
/** In-flight detail estimate (the smart screening render) — cancelled with the card. */
let estimateController: AbortController | null = null;
/** Last client-orchestrated detail run: the body + its succeeded blocks, so
 *  "Retry failed blocks" only fetches the failures. */
let lastDetailRun: { body: AnalyzeRequestBody; succeeded: number[] } | null = null;

/** Shared result commit patch (quick stream and detail orchestration). */
function resultPatch(result: CompareResult): Partial<CompareState> {
  return {
    running: false,
    stage: null,
    blockProgress: null,
    error: null,
    result,
    drawerOpen: true,
    tab: "change-map",
    choropleth: false,
    hoveredHotspot: null,
    selectedHotspot: null,
    tehsilHighlight: null,
    // v2 results open at Medium+ (Phase 5 default); v1 events carry no
    // confidence tiers, so a tier filter would hide every v1 row.
    confidenceFilter: result.stats.metadata.engine === "v2" ? "medium" : null,
    // Single source: the list + map markers start from the inline events —
    // no follow-up fetch, no "expired" on a cold server cache.
    eventsItems: result.events,
    eventsTotal: result.stats.eventsTotal ?? result.events.length,
    eventsFilteredTotal: null,
    eventsLimit: EVENTS_PAGE_SIZE,
    eventsStatus: "ready",
    eventsError: null,
    shareOpened: false,
    ...summaryIdle(),
  } as Partial<CompareState>;
}
/** Monotonic run id: results from an aborted/superseded run are discarded. */
let runSeq = 0;
/** Monotonic events id: pages superseded by a filter change are discarded. */
let eventsSeq = 0;

function toast(tone: "info" | "success" | "error", message: string): void {
  useAppStore.getState().pushToast({ tone, message, duration: 5000 });
}

function resetRunState() {
  runSeq += 1;
  activeController?.abort();
  activeController = null;
  estimateController?.abort();
  estimateController = null;
  return runSeq;
}

/** Result-bound display + summary state (kept consistent on every clear path). */
const RESULT_BOUND_RESET = {
  result: null as CompareResult | null,
  drawerOpen: false,
  summaryStatus: "idle" as CompareSummaryStatus,
  summaryData: null as SummaryData | null,
  summaryError: null as string | null,
  summaryErrorCode: null as string | null,
  summaryImagesFallback: false,
  choropleth: false,
  hoveredHotspot: null as number | null,
  selectedHotspot: null as number | null,
  tehsilHighlight: null as { id: string; name: string } | null,
  confidenceFilter: "medium" as ConfidenceTier | null,
  eventsItems: [] as GeoJSON.Feature[],
  eventsTotal: 0,
  eventsFilteredTotal: null as number | null,
  eventsLimit: EVENTS_PAGE_SIZE,
  eventsStatus: "idle" as CompareEventsStatus,
  eventsError: null as string | null,
  shareOpened: false,
};

function summaryIdle() {
  return {
    summaryStatus: "idle" as CompareSummaryStatus,
    summaryPhase: null as CompareSummaryPhase,
    summaryData: null as SummaryData | null,
    summaryError: null as string | null,
    summaryErrorCode: null as string | null,
    summaryImagesFallback: false,
  };
}

// Preferences apply at app start: map controls (overlay/boost) and the
// sensitivity / summary defaults saved on a previous visit.
const initialPrefs = usePreferencesStore.getState().values;

export const useCompareStore = create<CompareState>((set, get) => ({
  compareMode: false,
  dateA: null,
  dateB: null,
  running: false,
  stage: null,
  blockProgress: null,
  error: null,
  result: null,
  tab: "change-map",
  drawerOpen: false,
  overlayOpacity: initialPrefs.map.overlayOpacity,
  classVisible: { 1: true, 2: true, 3: true, 4: true, 5: true, 6: true },
  sensitivity: initialPrefs.change.sensitivity,
  minPatchHa: initialPrefs.change.minPatchHa,
  inputMode: "composite",
  confidenceFilter: "medium",
  eventsItems: [],
  eventsTotal: 0,
  eventsFilteredTotal: null,
  eventsLimit: EVENTS_PAGE_SIZE,
  eventsStatus: "idle",
  eventsError: null,
  divider: 50,
  swipeComposite: "true-color",
  swipeMode: "dates",
  swipeOutline: true,
  boostVisibility: initialPrefs.map.boostVisibility,
  showUnchanged: false,
  showEdgeEvents: false,
  speckle: "gentle" as CompareSpeckle,
  thresholds: null as ThresholdOverrides | null,
  thresholdsPreset: initialPrefs.change.sensitivity as Sensitivity,
  detail: "quick" as CompareDetail,
  detailTouched: false,
  detailEstimating: false,
  detailEstimate: null,
  detailConfirmOpen: false,
  detailFailed: null,
  coverageLayer: false,
  gapLayer: false,
  magnitudeLayer: false,
  magnitudeIndex: "combined" as CompareMagnitudeIndex,
  stripExpanded: false,
  panelWidth: 420,
  choropleth: false,
  hoveredHotspot: null,
  selectedHotspot: null,
  tehsilHighlight: null,
  summaryLanguage: initialPrefs.reports.language,
  summaryIncludeImages: initialPrefs.reports.includeImage,
  summaryStatus: "idle",
  summaryPhase: null,
  summaryData: null,
  summaryError: null,
  summaryErrorCode: null,
  summaryImagesFallback: false,
  shareOpened: false,

  toggleCompareMode: () => {
    const next = !get().compareMode;
    if (!next) {
      // Leaving compare mode drops the pair, the result and the drawer.
      resetRunState();
      set({
        compareMode: false,
        dateA: null,
        dateB: null,
        running: false,
        stage: null,
        blockProgress: null,
        detailConfirmOpen: false,
        detailEstimating: false,
        detailEstimate: null,
        detailFailed: null,
        error: null,
        ...RESULT_BOUND_RESET,
        stripExpanded: false,
        ...summaryIdle(),
      });
      return;
    }
    set({ compareMode: true, stripExpanded: false });
  },

  toggleSlot: (date, slot) => {
    const state = get();
    if (state.running) return;
    const current = slot === "dateA" ? state.dateA : state.dateB;
    const other = slot === "dateA" ? state.dateB : state.dateA;
    if (current === date) {
      // Clicking the active slot clears it.
      set(slot === "dateA" ? { dateA: null } : { dateB: null });
      return;
    }
    if (other === date) {
      toast("error", "Pick two different dates to compare.");
      return;
    }
    // A is always the earlier date — silently swap reversed picks.
    const pair = normalizeComparePair(
      slot === "dateA" ? date : state.dateA,
      slot === "dateB" ? date : state.dateB,
    );
    set(pair);
  },

  clearPair: () => {
    if (get().running) return;
    resetRunState();
    set({
      dateA: null,
      dateB: null,
      error: null,
      blockProgress: null,
      detailConfirmOpen: false,
      detailEstimating: false,
      detailEstimate: null,
      detailFailed: null,
      ...RESULT_BOUND_RESET,
      ...summaryIdle(),
    });
  },

  run: async () => {
    const state = get();
    const selection = selectActiveSelection(useAppStore.getState());
    if (state.running || !state.dateA || !state.dateB) return;
    if (!selection) {
      toast("error", "Select a district, tehsil or ILR first.");
      return;
    }
    // Guests may use a district only as a parent for tehsil / ILR navigation.
    if (selection.level === "district" && !selectCan(useSession.getState(), "compare.district")) {
      toast("error", "Pick a tehsil or ILR — district-level compare needs an SSO ID.");
      return;
    }
    // Phase 3: detail runs open the cost card first (the smart screening
    // estimate loads in the background); Confirm re-enters via confirmDetailRun.
    if (state.detail !== "quick") {
      if (!selectCan(useSession.getState(), "compare.detailed")) {
        toast("error", "Detailed comparisons need an SSO ID.");
        return;
      }
      set({ detailConfirmOpen: true, detailEstimate: null, detailEstimating: true });
      void get().refreshDetailEstimate();
      return;
    }
    await get().startRun(false);
  },

  startRun: async (confirm) => {
    const state = get();
    const selection = selectActiveSelection(useAppStore.getState());
    if (!selection) {
      toast("error", "Select a district, tehsil or ILR first.");
      return;
    }
    // Analyse in chronological order: A = earlier, B = later.
    if (!state.dateA || !state.dateB) return;
    const pair = normalizeComparePair(state.dateA, state.dateB);
    if (!pair.dateA || !pair.dateB) return;

    const detail = state.detail;
    const isDetail = detail !== "quick";
    if (isDetail && !selectCan(useSession.getState(), "compare.detailed")) {
      toast("error", "Detailed comparisons need an SSO ID.");
      return;
    }
    // Detail runs are CLIENT-orchestrated (short server requests per block) —
    // never the long single analyze stream.
    if (isDetail) {
      void confirm;
      await get().startDetailRun(false);
      return;
    }

    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const seq = ++runSeq;
    const bbox = bboxFromGeometry(selection.geometry);
    if (!bbox) {
      activeController = null;
      toast("error", "Could not read the selected area geometry.");
      return;
    }

    set({
      dateA: pair.dateA,
      dateB: pair.dateB,
      running: true,
      stage: "fetch-a",
      blockProgress: null,
      detailFailed: null,
      error: null,
      ...summaryIdle(),
    });

    try {
      const result = await streamAnalyze(
        {
          areaId: selection.id,
          level: selection.level,
          dateA: pair.dateA,
          dateB: pair.dateB,
          sensitivity: state.sensitivity,
          minPatchHa: state.minPatchHa,
          speckle: state.speckle,
          inputMode: state.inputMode,
          // Phase-thresholds: overrides ride every run; the server clamps.
          ...(state.thresholds ? { thresholds: state.thresholds } : {}),
        },
        {
          signal: controller.signal,
          onStage: (stage, block) => {
            if (seq !== runSeq) return;
            if (stage === "block") set({ stage, blockProgress: block ?? null });
            else set({ stage, blockProgress: null });
          },
        },
      );
      if (seq !== runSeq) return; // superseded or cancelled
      activeController = null;
      eventsSeq += 1; // discard events pages still in flight for the old result
      set({ ...resultPatch({ ...result, bbox }) });
      // Exact filtered total for the header (v2 opens with Medium+ active).
      if (get().confidenceFilter) void get().probeEventsTotal();
      // Free map space on desktop: results now live in the right-hand panel.
      useAppStore.getState().setSidebarCollapsed(true);
    } catch (error) {
      if (controller.signal.aborted || seq !== runSeq) {
        // Cancelled (area/scenes changed or mode toggled) — stay quiet.
        if (seq === runSeq) set({ running: false, stage: null, blockProgress: null });
        return;
      }
      activeController = null;
      const err = error as { code?: string; message?: string };
      const code = typeof err.code === "string" ? err.code : "ANALYZE_FAILED";
      const message =
        typeof err.message === "string" && err.message
          ? err.message
          : "Change detection failed. Try again shortly.";
      set({ running: false, stage: null, blockProgress: null, error: { code, message } });
      toast("error", message);
    }
  },

  /**
   * Phase-detail: client-orchestrated Smart/Detailed run — pure estimate →
   * begin (quota + screening) → blocks with concurrency 3 + retries →
   * streaming merge. Failed blocks leave a partial result and a retry path.
   */
  startDetailRun: async (retry) => {
    const state = get();
    const selection = selectActiveSelection(useAppStore.getState());
    if (!selection) {
      toast("error", "Select a district, tehsil or ILR first.");
      return;
    }
    if (!state.dateA || !state.dateB) return;
    if (state.detail === "quick") return;
    if (!selectCan(useSession.getState(), "compare.detailed")) {
      toast("error", "Detailed comparisons need an SSO ID.");
      return;
    }
    const detail = state.detail;
    const pair = normalizeComparePair(state.dateA, state.dateB);
    if (!pair.dateA || !pair.dateB) return;
    const bbox = bboxFromGeometry(selection.geometry);
    if (!bbox) {
      toast("error", "Could not read the selected area geometry.");
      return;
    }
    const body: AnalyzeRequestBody = {
      areaId: selection.id,
      level: selection.level,
      dateA: pair.dateA,
      dateB: pair.dateB,
      sensitivity: state.sensitivity,
      minPatchHa: state.minPatchHa,
      speckle: state.speckle,
      inputMode: state.inputMode,
      detail,
      ...(state.thresholds ? { thresholds: state.thresholds } : {}),
    };
    const reuse =
      retry && lastDetailRun && state.detailFailed
        ? { indexes: lastDetailRun.succeeded, failed: state.detailFailed.failed }
        : undefined;
    // A retry only makes sense for the SAME analysis — a changed area, pair
    // or tuning falls back to a fresh run (stale block keys must not merge).
    const sameRun =
      reuse !== undefined &&
      lastDetailRun !== null &&
      lastDetailRun.body.areaId === body.areaId &&
      lastDetailRun.body.level === body.level &&
      lastDetailRun.body.dateA === body.dateA &&
      lastDetailRun.body.dateB === body.dateB &&
      lastDetailRun.body.sensitivity === body.sensitivity &&
      lastDetailRun.body.minPatchHa === body.minPatchHa &&
      lastDetailRun.body.speckle === body.speckle &&
      lastDetailRun.body.detail === body.detail &&
      JSON.stringify(lastDetailRun.body.thresholds ?? null) ===
        JSON.stringify(body.thresholds ?? null);
    if (reuse && !sameRun) {
      void get().startDetailRun(false);
      return;
    }

    activeController?.abort();
    const controller = new AbortController();
    activeController = controller;
    const seq = ++runSeq;
    set({
      dateA: pair.dateA,
      dateB: pair.dateB,
      running: true,
      stage: detail === "smart" && !reuse ? "screen" : "block",
      blockProgress: reuse ? { index: 0, total: state.detailFailed?.failed.length ?? 0 } : null,
      detailFailed: reuse ? state.detailFailed : null,
      error: null,
      ...summaryIdle(),
    });
    try {
      const outcome = await runDetailComparison(body, {
        signal: controller.signal,
        reuse,
        onProgress: (progress) => {
          if (seq !== runSeq) return;
          if (progress.stage === "block") {
            set({
              stage: "block",
              blockProgress:
                progress.done !== undefined && progress.total !== undefined
                  ? { index: progress.done, total: progress.total }
                  : null,
            });
          } else if (progress.stage === "screen") {
            set({ stage: "screen", blockProgress: null });
          } else {
            set({ stage: "analyze", blockProgress: null });
          }
        },
      });
      if (seq !== runSeq) return;
      activeController = null;
      lastDetailRun = { body, succeeded: outcome.succeeded };
      eventsSeq += 1;
      set({
        ...resultPatch({
          key: outcome.result.key,
          overlayUrl: outcome.result.overlayUrl,
          aiEnabled: outcome.result.aiEnabled,
          stats: outcome.result.stats,
          events: outcome.result.events,
          bbox,
          detail: {
            mode: outcome.result.detail.mode,
            blocks: outcome.result.detail.blocks,
            blocksTotal: outcome.result.detail.blocksTotal,
            tiles: outcome.result.detail.tiles,
            ...(outcome.failed.length > 0 ? { failedBlocks: outcome.failed } : {}),
          },
        }),
        detailFailed:
          outcome.failed.length > 0
            ? { failed: outcome.failed, total: outcome.failed.length + outcome.succeeded.length }
            : null,
      });
      if (get().confidenceFilter) void get().probeEventsTotal();
      if (outcome.failed.length > 0) {
        const merged = outcome.succeeded.length;
        toast(
          "error",
          detailErrorMessage(
            "BLOCK_FAILED",
            `${outcome.failed.length} of ${merged + outcome.failed.length} blocks failed — the other ${merged} merged.`,
          ),
        );
      }
      useAppStore.getState().setSidebarCollapsed(true);
    } catch (error) {
      if (controller.signal.aborted || seq !== runSeq) {
        if (seq === runSeq) set({ running: false, stage: null, blockProgress: null });
        return;
      }
      activeController = null;
      const err = error as { code?: string; message?: string };
      const code = typeof err.code === "string" ? err.code : "ANALYZE_FAILED";
      const message =
        typeof err.message === "string" && err.message
          ? err.message
          : detailErrorMessage(code, "The detail run failed.");
      set({ running: false, stage: null, blockProgress: null, error: { code, message } });
      toast("error", message);
    }
  },

  retryFailedBlocks: async () => {
    if (get().running) return;
    if (!lastDetailRun || !get().detailFailed) return;
    await get().startDetailRun(true);
  },

  refreshDetailEstimate: async () => {
    const state = get();
    const selection = selectActiveSelection(useAppStore.getState());
    if (!selection || !state.dateA || !state.dateB || state.detail === "quick") return;
    const detail = state.detail;
    const pair = normalizeComparePair(state.dateA, state.dateB);
    if (!pair.dateA || !pair.dateB) return;
    // Cancelling the card aborts the estimate fetch (cheap, but still).
    estimateController?.abort();
    const controller = new AbortController();
    estimateController = controller;
    try {
      const estimate = await fetchDetailEstimate(
        {
          areaId: selection.id,
          level: selection.level,
          dateA: pair.dateA,
          dateB: pair.dateB,
          sensitivity: state.sensitivity,
          minPatchHa: state.minPatchHa,
          speckle: state.speckle,
          inputMode: state.inputMode,
          ...(state.thresholds ? { thresholds: state.thresholds } : {}),
          detail,
        },
        { signal: controller.signal },
      );
      // Ignore stale cards (the picker changed while the estimate ran).
      if (get().detail !== detail) return;
      set({ detailEstimate: estimate, detailEstimating: false });
    } catch (error) {
      if (controller.signal.aborted) return; // the card was cancelled — quiet
      if (get().detail !== detail) return;
      const err = error as { code?: string; message?: string };
      set({ detailEstimating: false, detailConfirmOpen: false, detailEstimate: null });
      toast(
        "error",
        detailErrorMessage(
          err.code ?? "ESTIMATE_FAILED",
          typeof err.message === "string" && err.message
            ? err.message
            : "Could not compute the cost estimate.",
        ),
      );
    } finally {
      if (estimateController === controller) estimateController = null;
    }
  },

  confirmDetailRun: () => {
    estimateController?.abort();
    estimateController = null;
    set({ detailConfirmOpen: false, detailEstimating: false, detailEstimate: null });
    void get().startDetailRun(false);
  },

  cancelDetailRun: () => {
    estimateController?.abort();
    estimateController = null;
    set({ detailConfirmOpen: false, detailEstimating: false, detailEstimate: null });
  },

  setDetail: (value) => set({ detail: value, detailTouched: true }),
  applyDetailDefault: (value) => set({ detail: value }),

  setTab: (tab) => set({ tab }),
  setDrawerOpen: (value) => set({ drawerOpen: value }),
  setOverlayOpacity: (value) => set({ overlayOpacity: Math.max(0, Math.min(1, value)) }),
  toggleClass: (code) =>
    set((s) => ({ classVisible: { ...s.classVisible, [code]: !s.classVisible[code] } })),
  setSensitivity: (value) => set({ sensitivity: value }),
  setMinPatchHa: (value) => set({ minPatchHa: Math.max(0.01, Math.min(100, value)) }),
  setInputMode: (value) => set({ inputMode: value }),
  setConfidenceFilter: (value) => {
    eventsSeq += 1; // in-flight pages/probes belong to the old filter
    // Items stay loaded: the filter is applied client-side (list + markers
    // update instantly from the same array), only the cursor resets.
    set({
      confidenceFilter: value,
      eventsLimit: EVENTS_PAGE_SIZE,
      eventsFilteredTotal: null,
      // A result exists → the list is served from its inline events, so the
      // view stays ready (empty only when nothing matches the filter).
      eventsStatus: get().result ? "ready" : "idle",
      eventsError: null,
    });
    if (value && get().result) void get().probeEventsTotal();
  },

  probeEventsTotal: async () => {
    const state = get();
    const result = state.result;
    const filter = state.confidenceFilter;
    if (!result || !filter) return;
    const includeEdge = state.showEdgeEvents;
    try {
      const query = analysisParamsQuery(result.stats.metadata);
      query.set("key", result.key);
      query.set("limit", "1");
      query.set("offset", "0");
      query.set("confidence", filter);
      query.set("edge", includeEdge ? "include" : "exclude");
      const response = await fetch(`/api/compare/events?${query}`);
      const body = (await response.json().catch(() => null)) as { total?: number } | null;
      if (!response.ok || typeof body?.total !== "number") return;
      const current = get();
      // Discard stale probes (filter/edge/result changed while it was in flight).
      if (
        current.result?.key !== result.key ||
        current.confidenceFilter !== filter ||
        current.showEdgeEvents !== includeEdge
      )
        return;
      set({ eventsFilteredTotal: body.total });
    } catch {
      // Best-effort: the header falls back to the loaded count.
    }
  },

  loadMoreEvents: async () => {
    const state = get();
    if (!state.result || state.eventsStatus === "loading") return;
    const result = state.result;
    const filter = state.confidenceFilter;

    // Rows already loaded but past the cursor → just advance it (no network).
    const loadedMatches = filterEvents(state.eventsItems, filter, state.showEdgeEvents);
    if (state.eventsLimit < loadedMatches.length) {
      set({ eventsLimit: state.eventsLimit + EVENTS_PAGE_SIZE });
      return;
    }
    // Every raw row is in — nothing left to fetch (cursor growth covered above).
    if (state.eventsItems.length >= state.eventsTotal) return;

    const seq = ++eventsSeq;
    set({ eventsStatus: "loading", eventsError: null });
    try {
      const query = analysisParamsQuery(result.stats.metadata);
      query.set("key", result.key);
      query.set("limit", String(EVENTS_PAGE_SIZE));
      query.set("offset", String(state.eventsItems.length));
      const response = await fetch(`/api/compare/events?${query}`);
      const body = (await response.json().catch(() => null)) as {
        total?: number;
        events?: GeoJSON.Feature[];
        message?: string;
      } | null;
      if (!response.ok || !body || !Array.isArray(body.events)) {
        throw new Error(body?.message ?? "Change events are unavailable. Run the analysis again.");
      }
      // Discard superseded responses (filter/result changed while in flight).
      if (seq !== eventsSeq || get().result?.key !== result.key) return;
      const current = get();
      const seen = new Set(
        current.eventsItems.map((feature) => String(feature.id ?? (feature.properties as { id?: unknown } | undefined)?.id ?? "")),
      );
      const additions = body.events.filter(
        (feature) => !seen.has(String(feature.id ?? (feature.properties as { id?: unknown } | undefined)?.id ?? "")),
      );
      set({
        eventsStatus: "ready",
        eventsTotal: typeof body.total === "number" ? body.total : current.eventsTotal,
        eventsItems: [...current.eventsItems, ...additions],
        eventsLimit: current.eventsLimit + EVENTS_PAGE_SIZE,
        eventsError: null,
      });
    } catch (error) {
      if (seq !== eventsSeq || get().result?.key !== result.key) return;
      set({
        eventsStatus: "error",
        eventsError:
          error instanceof Error && error.message ? error.message : "Change events failed to load.",
      });
    }
  },
  setDivider: (value) => set({ divider: Math.max(0, Math.min(100, value)) }),
  setSwipeComposite: (value) => set({ swipeComposite: value }),
  setSwipeMode: (value) => set({ swipeMode: value }),
  setSwipeOutline: (value) => set({ swipeOutline: value }),
    setBoostVisibility: (value) => set({ boostVisibility: value }),
    setShowUnchanged: (value) => set({ showUnchanged: value }),
    setShowEdgeEvents: (value) => {
      set({ showEdgeEvents: value });
      // The probe total depends on the edge set — refresh it while a
      // confidence filter is active (no filter → header is derived locally).
      if (get().confidenceFilter && get().result) void get().probeEventsTotal();
    },
    setSpeckle: (value) => set({ speckle: value }),
  setThreshold: (field, value) =>
    set((s) => ({
      thresholds: { ...(s.thresholds ?? {}), [field]: value },
      thresholdsPreset: s.sensitivity,
    })),
  clearThresholds: () => set({ thresholds: null }),
  replaceThresholds: (value) =>
    set((s) => ({ thresholds: value, thresholdsPreset: s.sensitivity })),
    toggleCoverageLayer: () => set((s) => ({ coverageLayer: !s.coverageLayer })),
    toggleGapLayer: () => set((s) => ({ gapLayer: !s.gapLayer })),
    toggleMagnitudeLayer: () => set((s) => ({ magnitudeLayer: !s.magnitudeLayer })),
    setMagnitudeIndex: (value) => set({ magnitudeIndex: value }),
  setStripExpanded: (value) => set({ stripExpanded: value }),
  setPanelWidth: (value) =>
    set({ panelWidth: Math.max(PANEL_WIDTH_MIN, Math.min(PANEL_WIDTH_MAX, Math.round(value))) }),
  toggleChoropleth: () => set((s) => ({ choropleth: !s.choropleth })),
  setHoveredHotspot: (rank) => set({ hoveredHotspot: rank }),
  setSelectedHotspot: (rank) => set({ selectedHotspot: rank }),
  setTehsilHighlight: (value) => set({ tehsilHighlight: value }),
  setSummaryLanguage: (value) => set({ summaryLanguage: value }),
  setSummaryIncludeImages: (value) => set({ summaryIncludeImages: value }),
  markShareOpened: () => set({ shareOpened: true }),

  fetchSummary: async () => {
    const { result, summaryStatus, summaryLanguage, summaryIncludeImages } = get();
    if (!result || summaryStatus === "loading") return;
    const metadata = result.stats.metadata;
    set({
      summaryStatus: "loading",
      summaryError: null,
      summaryErrorCode: null,
      summaryImagesFallback: false,
      summaryPhase: "ensure",
    });
    const controller = beginInFlight(IN_FLIGHT.summary);
    try {
      // Probe with analysis params: warms/verifies the artifact first so the
      // caption can say "re-running the analysis" instead of silently hanging
      // on a cold cache. The POST below recomputes too (in-flight deduped) —
      // a failed probe just falls through to it.
      try {
        const probe = analysisParamsQuery(metadata);
        probe.set("key", result.key);
        probe.set("limit", "1");
        probe.set("offset", "0");
        await fetch(`/api/compare/events?${probe}`, { signal: controller.signal });
      } catch {
        // Network hiccup — the POST below surfaces real failures.
      }
      // Aborted (home reset / superseded): the reset already restored idle
      // state — do not write "write" or any later state over it.
      if (controller.signal.aborted) return;
      set({ summaryPhase: "write" });
      const response = await fetch("/api/compare/summary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          analysisKey: result.key,
          language: summaryLanguage,
          includeImages: summaryIncludeImages,
          ...analysisParamsFromMetadata(metadata),
        }),
        signal: controller.signal,
      });
      const body = (await response.json().catch(() => null)) as {
        summary?: SummaryData;
        message?: string;
        code?: string;
        imagesFallback?: boolean;
      } | null;
      if (!response.ok || !body?.summary) {
        throw Object.assign(new Error(body?.message ?? "AI summary is unavailable right now."), {
          code: typeof body?.code === "string" ? body.code : null,
        });
      }
      if (controller.signal.aborted) return;
      set({
        summaryStatus: "done",
        summaryData: body.summary,
        summaryImagesFallback: Boolean(body.imagesFallback),
        summaryPhase: null,
      });
    } catch (error) {
      // Aborted by a home reset: idle state is already restored — swallow.
      if (controller.signal.aborted) return;
      set({
        summaryStatus: "error",
        summaryError: error instanceof Error && error.message ? error.message : "AI summary failed.",
        summaryErrorCode:
          typeof (error as { code?: unknown }).code === "string"
            ? ((error as { code: string }).code)
            : null,
        summaryPhase: null,
      });
    }
  },
}));

/**
 * A new search or a different area invalidates the pair: the analysed
 * polygons/dates belong to the old context. Wired once at module load —
 * zustand hands the listener (state, prevState).
 */
useAppStore.subscribe((prev, next) => {
  const prevSel = selectActiveSelection(prev);
  const nextSel = selectActiveSelection(next);
  const selectionChanged =
    (prevSel?.level ?? null) !== (nextSel?.level ?? null) || (prevSel?.id ?? null) !== (nextSel?.id ?? null);
  const scenesChanged = prev.scenes !== next.scenes;
  if (!selectionChanged && !scenesChanged) return;
  const compare = useCompareStore.getState();
  if (compare.running) {
    // Abort the in-flight run first, then drop the pair.
    resetRunState();
    useCompareStore.setState({ running: false, stage: null });
  }
  if (compare.dateA || compare.dateB || compare.result) {
    useCompareStore.setState({
      dateA: null,
      dateB: null,
      error: null,
      ...RESULT_BOUND_RESET,
      ...summaryIdle(),
    });
  }
});

/**
 * Home reset (wordmark link): abort the run, discard in-flight event pages
 * and restore the compare surface to "nothing selected", then re-apply the
 * user's overlay/visibility preferences. Registered at module load so the app
 * store never imports this store (it subscribes to app — direct calls would
 * cycle the import graph).
 */
registerHomeResetHook(() => {
  resetRunState();
  eventsSeq += 1;
  const prefs = usePreferencesStore.getState().values;
  useCompareStore.setState({
    compareMode: false,
    dateA: null,
    dateB: null,
    running: false,
    stage: null,
    error: null,
    stripExpanded: false,
    overlayOpacity: prefs.map.overlayOpacity,
    boostVisibility: prefs.map.boostVisibility,
    ...RESULT_BOUND_RESET,
    ...summaryIdle(),
  });
});
