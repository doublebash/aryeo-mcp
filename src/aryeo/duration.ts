import type { AryeoApiEnv } from "../env.js";
import { aryeoFetch } from "./client.js";
import { refuse } from "./errors.js";
import { buildPath } from "./path.js";

/**
 * Work out a shoot's length, and which services it covers, from an order's lines.
 *
 * Aryeo does NOT compute appointment length: its scheduling endpoints store
 * whatever span they are given, so the caller owns the number.
 *
 * CHANGED 2026-12-23: every order line now carries its own `duration` (minutes
 * for ONE unit). Until then lines exposed no duration, so this module matched
 * line titles against the product catalogue, and one free-text line made the
 * whole order underivable. Measured on the latest 25 live orders (23 with active
 * lines): titles gave a time for 16, line durations for 19. The line duration
 * sum equalled the length actually booked on 17 of 18 orders that had both.
 *
 * A CUSTOM line typed without a time reports 0. That is ambiguous: it can be an
 * edit-only extra ("Virtual Twilight Images Bonus") or a real shoot ("Drone
 * Shoot"). So it is never guessed at: it is reported in `untimed`, and when
 * nothing on the order has a time we refuse and ask for an explicit duration.
 */

export interface OrderItem {
  id?: string;
  title?: string;
  quantity?: number | null;
  duration?: number | null;
  purchasable_type?: string;
  is_canceled?: boolean | null;
  is_serviceable?: boolean | null;
}

export interface BreakdownLine {
  title: string;
  quantity: number;
  minutes_each: number;
}

export interface DerivedDuration {
  duration: number;
  breakdown: BreakdownLine[];
  /** Custom lines with no time set. They add nothing to `duration`. */
  untimed: string[];
}

export function activeItems(items: OrderItem[] | undefined): OrderItem[] {
  return (items ?? []).filter((item) => item.is_canceled !== true);
}

/** Sum line durations. Returns `duration: 0` when nothing has a time. */
export function sumItemDurations(items: OrderItem[]): DerivedDuration {
  const breakdown: BreakdownLine[] = [];
  const untimed: string[] = [];
  let duration = 0;

  for (const item of items) {
    const title = (item.title ?? "").trim() || "(untitled item)";
    const quantity = item.quantity ?? 1;
    const minutes = item.duration;

    if (typeof minutes !== "number") {
      // Not the same as 0: Aryeo has not told us, so any total would be short.
      if (item.purchasable_type === "FEE") continue;
      throw refuse(
        `Cannot work out a shoot length: Aryeo returned no duration for "${title}". ` +
          "Confirm the shoot length with the user and pass an explicit `duration`.",
      );
    }
    if (minutes === 0 && item.purchasable_type === "CUSTOM") untimed.push(title);
    duration += minutes * quantity;
    breakdown.push({ title, quantity, minutes_each: minutes });
  }

  return { duration, breakdown, untimed };
}

export function requireDuration(derived: DerivedDuration): DerivedDuration {
  if (derived.duration > 0) return derived;
  if (derived.breakdown.length === 0) {
    throw refuse(
      "Cannot work out a shoot length: this order has no line items. " +
        "Add products to the order, or pass an explicit `duration`.",
    );
  }
  const titles = derived.breakdown.map((line) => `"${line.title}"`).join(", ");
  throw refuse(
    `Cannot work out a shoot length: every line is set to 0 minutes (${titles}). ` +
      "Custom lines have no time unless one is entered, and edit-only services need no visit. " +
      "Confirm the shoot length with the user and pass an explicit `duration`.",
  );
}

export function untimedWarning(untimed: string[]): string | undefined {
  if (untimed.length === 0) return undefined;
  return (
    `No time is set for custom line(s) ${untimed.map((t) => `"${t}"`).join(", ")}, so they add ` +
    "nothing to the shoot length. Check with the user if any needs time on site."
  );
}

export interface OrderAppointment {
  id?: string;
  status?: string;
  start_at?: string | null;
  items?: Array<{ id?: string }>;
}

export interface OrderForShoot {
  id?: string;
  address?: { id?: string } | null;
  items?: OrderItem[];
  appointments?: OrderAppointment[];
}

export async function fetchOrderForShoot(
  env: AryeoApiEnv,
  orderId: string,
): Promise<OrderForShoot> {
  const response = await aryeoFetch<{ data?: OrderForShoot }>(env, {
    method: "GET",
    path: buildPath("/orders/{orderId}", { orderId }),
    query: { include: "items,appointments" },
  });
  return response?.data ?? {};
}

export function scheduledAppointments(order: OrderForShoot): OrderAppointment[] {
  return (order.appointments ?? []).filter((a) => a.status === "SCHEDULED");
}

/** Lines not yet covered by a scheduled appointment on the order. */
export function unbookedItems(order: OrderForShoot): OrderItem[] {
  const booked = new Set(
    scheduledAppointments(order).flatMap((a) => (a.items ?? []).map((i) => i.id)),
  );
  return activeItems(order.items).filter((item) => !booked.has(item.id));
}

/** Slot length for an order: what is still to be booked, else the whole order. */
export async function deriveOrderDuration(
  env: AryeoApiEnv,
  orderId: string,
): Promise<DerivedDuration> {
  const order = await fetchOrderForShoot(env, orderId);
  const remaining = unbookedItems(order);
  return requireDuration(
    sumItemDurations(remaining.length > 0 ? remaining : activeItems(order.items)),
  );
}
