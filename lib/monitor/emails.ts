/**
 * Phase 3 — monitoring digests. Reuses the email provider layer and template
 * tooling (React Email, 100 KB budget, inline images, plain-text parity).
 */

import { getEmailProvider, siteUrl } from "@/lib/email";
import { emailHash } from "@/lib/email/address";
import { formatEmailDate, formatHa } from "@/lib/email/template/data";
import { renderMonitoringEmail } from "@/lib/email/template/monitoring";
import type { MonitoringDigestData, MonitoringDigestEvent } from "@/lib/email/template/monitoring";
import type { ServerEnv } from "@/lib/env";
import type { ServerEnv as Env } from "@/lib/env";
import { plainClassKey } from "./plan";
import type { MonitorStore } from "./store";
import type { ChangeEventRow, MonitorRun, MonitorSettings, WatchArea } from "./types";

export const MONITOR_DISCLAIMER =
  "Satellite-derived change candidates. They require field verification and are not a legal determination.";
export const MONITOR_NOTICE =
  "This digest is generated automatically by the Rajasthan Imagery Explorer monitoring cron. Do not reply.";

export function dayStartIso(now: Date): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

export interface DigestResult {
  sent: boolean;
  notified: number;
  recipients: number;
  reason?: string;
}

function dashboardUrl(env: Env, eventId?: string): string {
  const origin = siteUrl(env as ServerEnv) ?? "https://example.invalid";
  return eventId
    ? `${origin}/?panel=monitoring&event=${encodeURIComponent(eventId)}`
    : `${origin}/?panel=monitoring`;
}

function eventRows(events: readonly ChangeEventRow[], env: Env): MonitoringDigestEvent[] {
  return events.map((event, index) => ({
    rank: index + 1,
    id: event.id,
    plainClass: plainClassKey(event.class),
    subLabel: event.sub_label,
    areaHa: event.area_ha ?? 0,
    tier: event.tier ?? "low",
    centroid: [event.centroid_lng, event.centroid_lat],
    link: dashboardUrl(env, event.id),
  }));
}

function buildDigestData(
  env: Env,
  area: WatchArea,
  run: MonitorRun,
  events: readonly ChangeEventRow[],
  kind: "admin" | "authority",
  thumbs: MonitoringDigestData["thumbs"],
): MonitoringDigestData {
  return {
    kind,
    areaName: area.name,
    dateA: run.date_a ?? "—",
    dateB: run.date_b ?? "—",
    analysedPct: run.analysed_pct,
    events: eventRows(events, env),
    thumbs,
    dashboardUrl: dashboardUrl(env),
    notice: MONITOR_NOTICE,
    disclaimer: MONITOR_DISCLAIMER,
  };
}

async function loadThumbs(
  store: MonitorStore,
  events: readonly ChangeEventRow[],
): Promise<{
  thumbs: MonitoringDigestData["thumbs"];
  images: Array<{ cid: string; content: Buffer; filename: string }>;
}> {
  const thumbs: MonitoringDigestData["thumbs"] = [];
  const images: Array<{ cid: string; content: Buffer; filename: string }> = [];
  for (const event of events) {
    if (thumbs.length >= 3 || !event.after_path) continue;
    try {
      const content = await store.downloadObject("monitor-evidence", event.after_path);
      const cid = `mon-${event.id.slice(0, 8)}`;
      thumbs.push({
        cid,
        label: `${plainClassKey(event.class)} · ${formatHa(event.area_ha ?? 0)} · ${formatEmailDate(
          event.last_date ?? event.first_date ?? "—",
        )}`,
      });
      images.push({ cid, content, filename: `${cid}.jpg` });
    } catch {
      // Missing evidence never blocks the digest.
    }
  }
  return { thumbs, images };
}

function eventIds(events: readonly ChangeEventRow[]): string[] {
  return events.map((event) => event.id);
}

/** Sends the admin digest; returns how many events were marked notified. */
export async function sendAdminDigest(args: {
  env: Env;
  store: MonitorStore;
  settings: MonitorSettings;
  area: WatchArea;
  run: MonitorRun;
  events: readonly ChangeEventRow[];
  now: Date;
}): Promise<DigestResult> {
  const { env, store, settings, area, run, events, now } = args;
  if (!settings.admin_digest_enabled) {
    return { sent: false, notified: 0, recipients: 0, reason: "DISABLED" };
  }
  if (events.length === 0) return { sent: false, notified: 0, recipients: 0, reason: "NO_EVENTS" };
  const recipient = env.EMAIL_FIXED_RECIPIENT;
  if (!recipient) return { sent: false, notified: 0, recipients: 0, reason: "NO_RECIPIENT" };

  const sentToday = await store.alertsToday("admin", dayStartIso(now));
  if (env.MONITOR_EMAIL_DAILY_CAP <= 0 || sentToday >= env.MONITOR_EMAIL_DAILY_CAP) {
    return { sent: false, notified: 0, recipients: 0, reason: "CAP" };
  }

  try {
    const { thumbs, images } = await loadThumbs(store, events);
    const data = buildDigestData(env, area, run, events, "admin", thumbs);
    const rendered = await renderMonitoringEmail(data);
    const provider = getEmailProvider(env as ServerEnv);
    await provider.send({
      to: recipient,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      inlineImages: images.map((image) => ({
        cid: image.cid,
        filename: image.filename,
        content: image.content,
        contentType: "image/jpeg",
      })),
    });

    const sentAt = new Date().toISOString();
    for (const event of events) {
      await store.updateEvent(event.id, { admin_notified_at: sentAt });
    }
    await store.logAlert({
      area_id: area.id,
      run_id: run.id,
      kind: "admin",
      recipient_hash: emailHash(recipient),
      event_ids: eventIds(events),
      status: "sent",
    });
    return { sent: true, notified: events.length, recipients: 1 };
  } catch {
    await store.logAlert({
      area_id: area.id,
      run_id: run.id,
      kind: "admin",
      recipient_hash: emailHash(recipient),
      event_ids: eventIds(events),
      status: "failed",
    });
    return { sent: false, notified: 0, recipients: 0, reason: "SEND_FAILED" };
  }
}

/** Confirmed, user-approved events only; requires authority alerts enabled. */
export async function sendAuthorityDigest(args: {
  env: Env;
  store: MonitorStore;
  settings: MonitorSettings;
  area: WatchArea;
  run: MonitorRun;
  events: readonly ChangeEventRow[];
}): Promise<DigestResult> {
  const { env, store, settings, area, run } = args;
  if (!settings.authority_alerts_enabled) {
    return { sent: false, notified: 0, recipients: 0, reason: "DISABLED" };
  }
  const eligible = args.events.filter(
    (event) =>
      event.status === "confirmed" &&
      event.evidence?.authority_requested === true &&
      !event.authority_notified_at,
  );
  if (eligible.length === 0) {
    return { sent: false, notified: 0, recipients: 0, reason: "NO_EVENTS" };
  }

  const recipients = await store.listRecipients("authority", true);
  if (recipients.length === 0) {
    return { sent: false, notified: 0, recipients: 0, reason: "NO_RECIPIENT" };
  }

  const { thumbs, images } = await loadThumbs(store, eligible);
  const data = buildDigestData(env, area, run, eligible, "authority", thumbs);
  const rendered = await renderMonitoringEmail(data);
  const provider = getEmailProvider(env as ServerEnv);
  let sent = 0;
  for (const recipient of recipients) {
    try {
      await provider.send({
        to: recipient.email,
        subject: rendered.subject,
        html: rendered.html,
        text: rendered.text,
        inlineImages: images.map((image) => ({
          cid: image.cid,
          filename: image.filename,
          content: image.content,
          contentType: "image/jpeg",
        })),
      });
      sent += 1;
      await store.logAlert({
        area_id: area.id,
        run_id: run.id,
        kind: "authority",
        recipient_hash: emailHash(recipient.email),
        event_ids: eventIds(eligible),
        status: "sent",
      });
    } catch {
      await store.logAlert({
        area_id: area.id,
        run_id: run.id,
        kind: "authority",
        recipient_hash: emailHash(recipient.email),
        event_ids: eventIds(eligible),
        status: "failed",
      });
    }
  }
  if (sent > 0) {
    const sentAt = new Date().toISOString();
    for (const event of eligible) {
      await store.updateEvent(event.id, { authority_notified_at: sentAt }).catch(() => undefined);
    }
  }
  return { sent: sent > 0, notified: 0, recipients: sent };
}

/** One admin failure notice per area (only after the 5th failure). */
export async function sendFailureNotice(args: {
  env: Env;
  store: MonitorStore;
  area: WatchArea;
  message: string;
  now: Date;
}): Promise<boolean> {
  const { env, store, area, message, now } = args;
  const recipient = env.EMAIL_FIXED_RECIPIENT;
  if (!recipient) return false;
  const origin = siteUrl(env as ServerEnv) ?? "https://example.invalid";
  const subject = `Monitoring disabled — ${area.name}`;
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;color:#0f172a;line-height:1.5;">
<p><strong>Urban monitoring for ${escapeText(area.name)} was disabled after 5 consecutive failures.</strong></p>
<p>Last error: ${escapeText(message)}</p>
<p><a href="${origin}/?panel=monitoring">Open Urban monitoring</a> to review and re-enable the area.</p>
<p style="color:#475569;font-size:12px;">${MONITOR_DISCLAIMER}</p>
</div>`;
  const text = `Monitoring disabled - ${area.name}\n\nAfter 5 consecutive failures.\nLast error: ${message}\n\n${origin}/?panel=monitoring\n\n${MONITOR_DISCLAIMER}\n`;
  try {
    const provider = getEmailProvider(env as ServerEnv);
    await provider.send({ to: recipient, subject, html, text });
    await store.logAlert({
      area_id: area.id,
      run_id: null,
      kind: "failure",
      recipient_hash: emailHash(recipient),
      event_ids: [],
      status: "sent",
    });
    void now;
    return true;
  } catch {
    return false;
  }
}

function escapeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
