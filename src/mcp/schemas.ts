import { z } from "zod";
import {
  APPOINTMENT_DURATION_MAX,
  APPOINTMENT_DURATION_MIN,
  APPOINTMENT_STATUSES,
  CANCEL_REASON_MAX_CHARS,
  LISTING_STATUSES,
  ORDER_FULFILLMENT_STATUSES,
  ORDER_PAYMENT_STATUSES,
  ORDER_STATUSES,
  PAGE_PER_PAGE_MAX,
  PRODUCT_TYPES,
  SEARCH_MAX_CHARS,
} from "../constants.js";

// Aryeo IDs are UUIDs across every resource. Accepts any UUID layout (v1-v8);
// path-traversal protection comes from the toolkit's buildPath helper, which
// also encodeURIComponent-encodes interpolated values.
const UUID_REGEX =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const aryeoUuid = z.string().regex(UUID_REGEX, "Must be an Aryeo UUID");

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD");
const isoDatetime = z.string().datetime({ offset: true });

// `?include=` values: lowercase + underscore + dotted-path (e.g. "order.address"),
// max 64 chars per item, max 10 items.
const includeRelations = z
  .array(z.string().regex(/^[a-z_][a-z_.]{0,63}$/, "Invalid include name"))
  .max(10)
  .optional();

const pageNum = z.number().int().positive();
const perPageNum = z.number().int().min(1).max(PAGE_PER_PAGE_MAX);

const listingStatus = z.enum(LISTING_STATUSES);
const orderStatus = z.enum(ORDER_STATUSES);
const orderPaymentStatus = z.enum(ORDER_PAYMENT_STATUSES);
const orderFulfillmentStatus = z.enum(ORDER_FULFILLMENT_STATUSES);
const appointmentStatus = z.enum(APPOINTMENT_STATUSES);
const productType = z.enum(PRODUCT_TYPES);

const search = z.string().min(1).max(SEARCH_MAX_CHARS);

const shootMinutes = z.number().int().min(APPOINTMENT_DURATION_MIN).max(APPOINTMENT_DURATION_MAX);
const uuidList = z.array(aryeoUuid).min(1).max(50);

const itemTitle = z.string().min(1).max(255);
const itemText = z.string().min(1).max(5000);
const quantity = z.number().int().min(1).max(100);
const cents = z.number().int().min(0).max(10_000_000);
// 0 is a real value on a line: an edit-only service that needs no visit.
const lineMinutes = z.number().int().min(0).max(APPOINTMENT_DURATION_MAX);
const notes = z.string().min(1).max(5000);

const addressFields = {
  street_number: z.string().min(1).max(50),
  street_name: z.string().min(1).max(255),
  unit_number: z.string().min(1).max(50).optional(),
  suburb: z.string().min(1).max(255).optional(),
  city: z.string().min(1).max(255),
  region: z.string().min(1).max(255).optional(),
  postal_code: z.string().min(1).max(20).optional(),
  country: z.string().length(2).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
};

const productItems = z
  .array(z.object({ variant_id: aryeoUuid, quantity: quantity.optional().default(1) }))
  .max(50)
  .optional();
const customItems = z
  .array(
    z.object({
      title: itemTitle,
      description: itemText.optional(),
      unit_price_cents: cents,
      quantity: quantity.optional().default(1),
      duration_minutes: lineMinutes.optional(),
    }),
  )
  .max(50)
  .optional();

const hasLines = (v: {
  product_items?: unknown[] | undefined;
  custom_items?: unknown[] | undefined;
}): boolean =>
  (v.product_items?.length ?? 0) + (v.custom_items?.length ?? 0) > 0;
const LINES_REQUIRED = "Pass at least one of product_items or custom_items";

export const toolSchemas = {
  list_listings: z.object({
    status: listingStatus.optional(),
    search: search.optional(),
    page: pageNum.optional(),
    per_page: perPageNum.optional(),
    include: includeRelations,
  }),

  get_listing: z.object({
    listing_id: aryeoUuid,
    include: includeRelations,
  }),

  list_orders: z.object({
    status: orderStatus.optional(),
    payment_status: orderPaymentStatus.optional(),
    fulfillment_status: orderFulfillmentStatus.optional(),
    listing_id: aryeoUuid.optional(),
    page: pageNum.optional(),
    per_page: perPageNum.optional(),
    include: includeRelations,
  }),

  get_order: z.object({
    order_id: aryeoUuid,
    include: includeRelations,
  }),

  list_customers: z.object({
    search: search.optional(),
    page: pageNum.optional(),
    per_page: perPageNum.optional(),
    include: includeRelations,
  }),

  get_customer: z.object({
    customer_id: aryeoUuid,
    include: includeRelations,
  }),

  create_customer: z.object({
    owner_first_name: z.string().min(1).max(255),
    owner_last_name: z.string().min(1).max(255),
    email: z.string().email().max(255),
    phone: z.string().min(1).max(50).optional(),
  }),

  // No `include` here, deliberately. Aryeo 400s on the values agents reach for
  // (customer, agents, listing, address) — none are in its allowlist for
  // /appointments — and the default payload already nests the order, its
  // listing and that listing's street address, so expansion buys a shoot
  // briefing nothing. See the header comment in aryeo/appointments.ts.
  //
  // start_date/end_date/timezone are filtered inside this Worker, never sent
  // upstream: Aryeo ignores date params on this endpoint.
  list_appointments: z.object({
    order_id: aryeoUuid.optional(),
    status: appointmentStatus.optional(),
    start_date: isoDate.optional(),
    end_date: isoDate.optional(),
    timezone: z.string().min(1).max(64).optional(),
    page: pageNum.optional(),
    per_page: perPageNum.optional(),
  }),

  // `duration` is optional on both scheduling tools: supply an order_id and it
  // is derived from that order's products (see aryeo/duration.ts). Aryeo itself
  // never does this — it treats duration as a caller-owned input — so deriving
  // it here is what makes product timings actually reach the calendar.
  get_available_timeslots: z.object({
    start_date: isoDate,
    end_date: isoDate.optional(),
    order_id: aryeoUuid.optional(),
    duration: shootMinutes.optional(),
    interval: z.number().int().min(5).max(240).optional(),
    timezone: z.string().min(1).max(64).optional(),
  }),

  create_appointment: z.object({
    order_id: aryeoUuid,
    start_at: isoDatetime,
    duration: shootMinutes.optional(),
    item_ids: uuidList.optional(),
    company_team_member_ids: uuidList.optional(),
    notify_customer: z.boolean().optional().default(true),
  }),

  reschedule_appointment: z.object({
    appointment_id: aryeoUuid,
    start_at: isoDatetime,
    duration: shootMinutes.optional(),
    notify_customer: z.boolean().optional().default(true),
  }),

  cancel_appointment: z.object({
    appointment_id: aryeoUuid,
    reason: z.string().min(1).max(CANCEL_REASON_MAX_CHARS).optional(),
    notify_customer: z.boolean().optional().default(true),
  }),

  list_products: z.object({
    type: productType.optional(),
    active: z.boolean().optional(),
    search: search.optional(),
    page: pageNum.optional(),
    per_page: perPageNum.optional(),
    include: includeRelations,
  }),

  list_product_categories: z.object({
    search: search.optional(),
    page: pageNum.optional(),
    per_page: perPageNum.optional(),
  }),

  list_order_items: z.object({
    order_id: aryeoUuid,
    product_id: aryeoUuid.optional(),
    include: includeRelations,
  }),

  get_order_item: z.object({
    order_item_id: aryeoUuid,
    include: includeRelations,
  }),

  create_address: z.object(addressFields),

  create_order: z
    .object({
      customer_id: aryeoUuid,
      address_id: aryeoUuid.optional(),
      listing_id: aryeoUuid.optional(),
      product_items: productItems,
      custom_items: customItems,
      internal_notes: notes.optional(),
      notify: z.boolean().optional().default(false),
      lock_download_for_payment: z.boolean().optional(),
      allow_payments_before_fulfillment: z.boolean().optional(),
    })
    .refine(hasLines, LINES_REQUIRED),

  add_order_item: z
    .object({
      order_id: aryeoUuid,
      variant_id: aryeoUuid.optional(),
      title: itemTitle.optional(),
      subtitle: itemTitle.optional(),
      description: itemText.optional(),
      unit_price_cents: cents.optional(),
      quantity: quantity.optional().default(1),
      duration_minutes: lineMinutes.optional(),
    })
    .refine(
      (v) => v.variant_id !== undefined || (v.title !== undefined && v.unit_price_cents !== undefined),
      "Pass variant_id for a catalogue product, or title and unit_price_cents for a custom line",
    ),

  update_order_item: z
    .object({
      order_item_id: aryeoUuid,
      variant_id: aryeoUuid.optional(),
      title: itemTitle.optional(),
      subtitle: itemTitle.optional(),
      description: itemText.optional(),
      unit_price_cents: cents.optional(),
      quantity: quantity.optional(),
      duration_minutes: lineMinutes.optional(),
    })
    .refine(
      ({ order_item_id: _id, ...fields }) => Object.values(fields).some((f) => f !== undefined),
      "Pass at least one field to change",
    ),

  delete_order_item: z.object({ order_item_id: aryeoUuid }),

  book_shoot: z
    .object({
      customer_id: aryeoUuid,
      address: z.object(addressFields).optional(),
      address_id: aryeoUuid.optional(),
      product_items: productItems,
      custom_items: customItems,
      start_at: isoDatetime,
      duration: shootMinutes.optional(),
      internal_notes: notes.optional(),
      notify_customer: z.boolean().optional().default(false),
      lock_download_for_payment: z.boolean().optional(),
      company_team_member_ids: uuidList.optional(),
      allow_duplicate: z.boolean().optional().default(false),
      allow_conflict: z.boolean().optional().default(false),
      dry_run: z.boolean().optional().default(false),
    })
    .refine(hasLines, LINES_REQUIRED)
    .refine(
      (v) => (v.address !== undefined) !== (v.address_id !== undefined),
      "Pass exactly one of address or address_id",
    ),
} as const;

export type ToolName = keyof typeof toolSchemas;
export type ToolArgs<N extends ToolName> = z.infer<(typeof toolSchemas)[N]>;
