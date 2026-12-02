import { render } from "@react-email/render";
import { MonitoringDigestEmail, type MonitoringDigestData } from "./MonitoringDigestEmail";
import { assertHtmlBudget } from "./data";

export * from "./MonitoringDigestEmail";

export interface RenderedMonitoringEmail {
  subject: string;
  html: string;
  text: string;
}

/** Safe single-line subject (no CR/LF, bounded length). */
export function monitoringSubject(data: MonitoringDigestData): string {
  const label = data.kind === "authority" ? "Confirmed change alert" : "Monitoring digest";
  return `${label} — ${data.areaName} — ${data.dateB} (auto-generated)`
    .replace(/[\r\n]+/g, " ")
    .slice(0, 140);
}

/** Renders the digest as HTML + plain text and enforces the 100 KB budget. */
export async function renderMonitoringEmail(
  data: MonitoringDigestData,
): Promise<RenderedMonitoringEmail> {
  const html = await render(MonitoringDigestEmail(data));
  const text = await render(MonitoringDigestEmail(data), {
    plainText: true,
    htmlToTextOptions: {
      selectors: [
        { selector: "img", format: "skip" },
        { selector: "table", format: "dataTable" },
        {
          selector: "a",
          options: { linkBrackets: false, hideLinkHrefIfSameAsText: true },
        },
      ],
    },
  });
  assertHtmlBudget(html);
  if (text.trim().length === 0) {
    throw new Error("EMAIL_TEXT_EMPTY: plain-text alternative rendered empty");
  }
  return { subject: monitoringSubject(data), html, text };
}
