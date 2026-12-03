/** Shared monitoring timeout error (kept dependency-free to avoid cycles). */
export class MonitorTimeoutError extends Error {
  readonly code = "MONITOR_TIMEOUT";

  constructor(stage: string) {
    super(`Timed out at stage ${stage}`);
    Object.setPrototypeOf(this, MonitorTimeoutError.prototype);
    this.name = "MonitorTimeoutError";
  }
}
