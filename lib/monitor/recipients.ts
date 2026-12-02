/**
 * Recipient semantics. The admin row is the server's EMAIL_FIXED_RECIPIENT
 * mailbox: read-only, auto-repaired, never deletable. Authority recipients
 * are managed by SSO users; the DB unique index is scoped by area + lower(email)
 * (role is not part of the key), so conflicts are explained explicitly.
 */

import type { AlertRecipient } from "./types";
import type { MonitorStore } from "./store";

export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  return `${local.slice(0, 3)}***@${domain}`;
}

export function isAdminRecipient(row: Pick<AlertRecipient, "role">): boolean {
  return row.role === "admin";
}

export type AdminRepairPlan =
  | { action: "none" }
  | { action: "activate"; id: string }
  | { action: "replace-email"; id: string }
  | { action: "insert" };

/**
 * What the server should do so the admin mailbox row exists and is active.
 * When a different admin row exists its email is corrected (name/role kept).
 */
export function adminRepairPlan(
  rows: readonly AlertRecipient[],
  fixedEmail: string | undefined,
): AdminRepairPlan {
  const email = fixedEmail?.trim().toLowerCase();
  if (!email) return { action: "none" };
  const withEmail = rows.find((row) => row.email.trim().toLowerCase() === email);
  if (withEmail && isAdminRecipient(withEmail)) {
    return withEmail.active ? { action: "none" } : { action: "activate", id: withEmail.id };
  }
  const admin = rows.find(isAdminRecipient);
  if (admin) return { action: "replace-email", id: admin.id };
  return { action: "insert" };
}

export interface RecipientConflict {
  message: string;
  role: string;
  active: boolean;
}

/**
 * Finds an existing recipient that would collide with `email` at the same area
 * scope (null = all areas), matching the DB unique index. Returns the message
 * requested for the UI, naming the existing role/state.
 */
export function recipientConflict(
  rows: readonly AlertRecipient[],
  email: string,
  areaId: string | null,
): RecipientConflict | null {
  const target = email.trim().toLowerCase();
  const scope = areaId ?? null;
  const match = rows.find(
    (row) => row.email.trim().toLowerCase() === target && (row.area_id ?? null) === scope,
  );
  if (!match) return null;
  return {
    role: match.role,
    active: match.active,
    message: `This email is already in the list (as ${match.role}, ${
      match.active ? "active" : "inactive"
    }). Edit it instead.`,
  };
}

/** True when the existing row is the fixed admin mailbox. */
export function isFixedAdmin(row: AlertRecipient, fixedEmail: string | undefined): boolean {
  const email = fixedEmail?.trim().toLowerCase();
  return Boolean(email) && row.email.trim().toLowerCase() === email;
}

/** Ensures the admin mailbox row exists and is active (best effort). */
export async function ensureAdminRecipient(
  store: MonitorStore,
  fixedEmail: string | undefined,
): Promise<void> {
  const email = fixedEmail?.trim();
  if (!email) return;
  const rows = await store.listRecipients();
  const plan = adminRepairPlan(rows, email);
  try {
    if (plan.action === "activate") {
      await store.updateRecipient(plan.id, { active: true });
    } else if (plan.action === "replace-email") {
      await store.updateRecipient(plan.id, { email: email.toLowerCase(), active: true });
    } else if (plan.action === "insert") {
      await store.addRecipient({
        email: email.toLowerCase(),
        role: "admin",
        name: "Admin digest mailbox",
        organisation: null,
        active: true,
        area_id: null,
      });
    }
  } catch {
    // Repair is best effort; a unique collision leaves the existing row.
    // Admin digests still target EMAIL_FIXED_RECIPIENT directly.
  }
}
