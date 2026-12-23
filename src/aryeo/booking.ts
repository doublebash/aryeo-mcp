import { ToolError } from "@bashco/mcp-toolkit";
import type { AryeoApiEnv } from "../env.js";
import {
  addressKey,
  createAddress,
  getAddress,
  type AddressInput,
  type AddressRecord,
} from "./addresses.js";
import { addMinutes, bookAppointment } from "./appointments.js";
import { listWithClientFilter } from "./client.js";
import { getCustomer } from "./customers.js";
import {
  requireDuration,
  sumItemDurations,
  untimedWarning,
  type OrderItem,
} from "./duration.js";
import { refuse } from "./errors.js";
import { createOrder, type CustomItemInput, type ProductItemInput } from "./orderWrites.js";
import { resolveTeam } from "./team.js";

/**
 * Address, order and appointment in one call.
 *
 * Aryeo has no transaction across the three, and its API has no way to cancel or
 * delete an order. So EVERY check runs before the first write, and if a later
 * write still fails, the error names what already exists and how to finish.
 */
export interface BookShootInput {
  customer_id: string;
  address?: AddressInput;
  address_id?: string;
  product_items?: ProductItemInput[];
  custom_items?: CustomItemInput[];
  start_at: string;
  duration?: number;
  internal_notes?: string;
  notify_customer: boolean;
  lock_download_for_payment?: boolean;
  company_team_member_ids?: string[];
  allow_duplicate: boolean;
  allow_conflict: boolean;
  dry_run: boolean;
}

interface CatalogueProduct {
  title?: string;
  active?: boolean;
  variants?: Array<{
    id?: string;
    title?: string | null;
    duration?: number;
    price_amount?: number;
  }>;
}

interface PlannedLine extends OrderItem {
  title: string;
  quantity: number;
  unit_price_cents: number;
}

export async function bookShoot(env: AryeoApiEnv, input: BookShootInput): Promise<unknown> {
  if (Date.parse(input.start_at) <= Date.now()) {
    throw refuse(`start_at is in the past: ${input.start_at}. Nothing was created.`);
  }

  const [customer, lines, address, team] = await Promise.all([
    getCustomer(env, input.customer_id) as Promise<{ data?: { name?: string; email?: string } }>,
    planLines(env, input),
    input.address_id !== undefined
      ? getAddress(env, input.address_id)
      : Promise.resolve(input.address as AddressRecord),
    resolveTeam(env, input.company_team_member_ids),
  ]);

  const summed = sumItemDurations(lines);
  const duration = input.duration ?? requireDuration(summed).duration;
  const endAt = addMinutes(input.start_at, duration);
  const warnings: string[] = [];
  if (input.duration === undefined) push(warnings, untimedWarning(summed.untimed));
  push(warnings, team.warning);
  if (input.address_id !== undefined && (address.latitude ?? null) === null) {
    warnings.push("The address has no map coordinates. Check the pin in Aryeo after booking.");
  }

  const [duplicates, conflicts] = await Promise.all([
    findOpenOrders(env, address),
    findConflicts(env, input.start_at, endAt),
  ]);
  report(duplicates, input.allow_duplicate, "allow_duplicate", warnings);
  report(conflicts, input.allow_conflict, "allow_conflict", warnings);

  const plan = {
    customer: { id: input.customer_id, name: customer?.data?.name, email: customer?.data?.email },
    address: input.address ?? address,
    lines: lines.map((line) => ({
      title: line.title,
      quantity: line.quantity,
      unit_price_cents: line.unit_price_cents,
      minutes_each: line.duration,
    })),
    subtotal_cents: lines.reduce((sum, l) => sum + l.unit_price_cents * l.quantity, 0),
    start_at: input.start_at,
    end_at: endAt,
    duration_minutes: duration,
    duration_source:
      input.duration === undefined ? "derived_from_order_products" : "explicit_caller_override",
    company_team_member_ids: team.ids,
    customer_will_be_emailed: input.notify_customer,
  };
  if (input.dry_run) return { dry_run: true, created: false, plan, warnings };

  const done: string[] = [];
  let addressId = input.address_id;
  if (addressId === undefined) {
    const created = await step("creating the address", done, () => createAddress(env, input.address!));
    addressId = requireId(created.data.id, "address", done);
    warnings.push(...created.warnings);
    done.push(`address ${addressId}`);
  }

  const order = await step("creating the order", done, () =>
    createOrder(env, {
      customer_id: input.customer_id,
      address_id: addressId,
      // The appointment sends the customer's email. Notifying here too would
      // send them a second one.
      notify: false,
      ...(input.product_items ? { product_items: input.product_items } : {}),
      ...(input.custom_items ? { custom_items: input.custom_items } : {}),
      ...(input.internal_notes !== undefined ? { internal_notes: input.internal_notes } : {}),
      ...(input.lock_download_for_payment !== undefined
        ? { lock_download_for_payment: input.lock_download_for_payment }
        : {}),
    }),
  );
  const orderId = requireId(order?.data?.id, "order", done);
  done.push(`order ${orderId}${order?.data?.number ? ` (#${order.data.number})` : ""}`);

  const booked = await step("booking the appointment", done, () =>
    bookAppointment(env, {
      order_id: orderId,
      start_at: input.start_at,
      // The length that was checked for clashes is the length that gets booked.
      duration,
      notify_customer: input.notify_customer,
      company_team_member_ids: team.ids,
    }),
  );

  return {
    created: true,
    address_id: addressId,
    order_id: orderId,
    order_number: order?.data?.number,
    order_total_cents: order?.data?.total_amount,
    appointment_id: (booked.appointment as { data?: { id?: string } } | undefined)?.data?.id,
    plan,
    // bookAppointment repeats the team warning when nobody could be assigned.
    warnings: Array.from(new Set([...warnings, ...booked.warnings])),
  };
}

async function planLines(env: AryeoApiEnv, input: BookShootInput): Promise<PlannedLine[]> {
  const custom: PlannedLine[] = (input.custom_items ?? []).map((item) => ({
    title: item.title,
    quantity: item.quantity,
    duration: item.duration_minutes ?? 0,
    purchasable_type: "CUSTOM",
    unit_price_cents: item.unit_price_cents,
  }));
  const wanted = input.product_items ?? [];
  if (wanted.length === 0) return custom;

  const catalogue = await listWithClientFilter<CatalogueProduct>(
    env,
    "/products",
    {},
    (product) => product.active !== false,
    "",
  );
  const products = wanted.map((item): PlannedLine => {
    for (const product of catalogue.data) {
      const variant = product.variants?.find((v) => v.id === item.variant_id);
      if (!variant) continue;
      return {
        title: [product.title, variant.title].filter(Boolean).join(" - "),
        quantity: item.quantity,
        ...(variant.duration !== undefined ? { duration: variant.duration } : {}),
        purchasable_type: "PRODUCT_VARIANT",
        unit_price_cents: variant.price_amount ?? 0,
      };
    }
    throw refuse(
      `variant_id ${item.variant_id} is not an active product. Use the id under a product's ` +
        "`variants` in list_products, not the product's own id. Nothing was created.",
    );
  });
  return [...products, ...custom];
}

interface OpenOrder {
  number?: number;
  order_status?: string;
  address?: AddressRecord | null;
}

/** Undelivered, uncancelled orders at the same street address. */
async function findOpenOrders(env: AryeoApiEnv, address: AddressRecord): Promise<Finding> {
  const key = addressKey(address);
  if (key === null) return { problems: [], truncated: false };
  const result = await listWithClientFilter<OpenOrder>(
    env,
    "/orders",
    { "filter[fulfillment_status]": "unfulfilled" },
    (order) => order.order_status !== "CANCELED" && addressKey(order.address) === key,
    "",
  );
  return {
    problems: result.data.map((o) => `order #${o.number ?? "?"} is already open at this address`),
    truncated: result.meta.truncated,
  };
}

interface CalendarAppointment {
  title?: string;
  status?: string;
  start_at?: string | null;
  end_at?: string | null;
}

const CONFLICT_LOOKBACK_MS = 24 * 60 * 60_000;

async function findConflicts(env: AryeoApiEnv, startAt: string, endAt: string): Promise<Finding> {
  const start = Date.parse(startAt);
  const end = Date.parse(endAt);
  const result = await listWithClientFilter<CalendarAppointment>(
    env,
    "/appointments",
    // VERIFIED 2026-12-23: unlike the date params tried earlier, these two are
    // honoured. The same two windows filtered here and by hand gave identical
    // records, and one took 0.8s against 14s (3.2 MB) for the whole feed. The
    // start reaches back so a long shoot already under way is still seen.
    {
      "filter[start_at_gte]": new Date(start - CONFLICT_LOOKBACK_MS).toISOString(),
      "filter[start_at_lte]": new Date(end).toISOString(),
    },
    (a) =>
      a.status === "SCHEDULED" &&
      Date.parse(a.start_at ?? "") < end &&
      Date.parse(a.end_at ?? "") > start,
    "",
  );
  return {
    problems: result.data.map(
      (a) => `it overlaps "${a.title ?? "another shoot"}" (${a.start_at} to ${a.end_at}, UTC)`,
    ),
    truncated: result.meta.truncated,
  };
}

interface Finding {
  problems: string[];
  truncated: boolean;
}

function report(found: Finding, allowed: boolean, flag: string, warnings: string[]): void {
  if (found.truncated) {
    warnings.push(`The ${flag} check covered only part of the account, so it may have missed one.`);
  }
  if (found.problems.length === 0) return;
  const text = found.problems.join("; ");
  if (!allowed) {
    throw refuse(
      `Not booked: ${text}. Nothing was created. Check with the user, and pass ${flag}: true ` +
        "only if they want to go ahead anyway.",
    );
  }
  warnings.push(`Went ahead although ${text}.`);
}

function push(list: string[], value: string | undefined): void {
  if (value !== undefined) list.push(value);
}

function requireId(id: string | undefined, kind: string, done: string[]): string {
  if (id) return id;
  throw partial(`Aryeo accepted the ${kind} but returned no id.`, done, true);
}

async function step<T>(label: string, done: string[], run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const status = err instanceof ToolError ? err.status : undefined;
    const reason = err instanceof ToolError ? err.userMessage : "unexpected error";
    // A 4xx is a refusal. Anything else may have been saved before it failed.
    const unknown = status === undefined || status >= 500;
    throw partial(`Failed while ${label}: ${reason}.`, done, unknown);
  }
}

function partial(message: string, done: string[], unknownOutcome: boolean): ToolError {
  return refuse(
    [
      message,
      done.length > 0 ? `Already created: ${done.join(", ")}.` : "Nothing before this was created.",
      unknownOutcome
        ? "The failed step may still have gone through, so check list_orders and list_appointments first."
        : "",
      done.length > 0
        ? "Do NOT call book_shoot again from the start: finish with create_order (using the " +
          "address id) or create_appointment (using the order id, with the same notify_customer choice)."
        : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
}
