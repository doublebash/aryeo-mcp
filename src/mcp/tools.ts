import { defineTools, type ToolMap } from "@bashco/mcp-toolkit";
import type { AryeoApiEnv } from "../env.js";
import { HANDLERS } from "./handlers.js";
import { toolSchemas, type ToolName } from "./schemas.js";

const TOOL_DESCRIPTIONS: Record<ToolName, string> = {
  list_listings:
    "List all real estate listings accessible to your Aryeo group. " +
    "Optionally filter by status (DRAFT, FOR_SALE, SOLD, etc.) or search by address/MLS number. " +
    "Use `include` to expand related resources — allowed values include: list_agent, customers, images, videos, floor_plans, files, orders, orders.items, orders.appointments, property_website. The address is already in the default response. " +
    "Returns paginated listings; pass page/per_page to navigate.",

  get_listing:
    "Retrieve full details for a single listing by its Aryeo UUID — media, stats, address, metadata. " +
    "Use `include` to expand related resources that aren't returned by default (e.g. list_agent, images). " +
    "Run `list_listings` first if you only have an address or MLS number.",

  list_orders:
    "List all orders for your Aryeo group. Filter by status (OPEN/DRAFT/CANCELED/CONFIRMED), " +
    "payment_status (PAID/UNPAID/PARTIALLY_PAID), fulfillment_status " +
    "(FULFILLED/UNFULFILLED/PARTIALLY_FULFILLED), or a specific listing UUID. " +
    "NOTE on status: Aryeo filters on the order's lifecycle, so most live orders are OPEN — " +
    "CONFIRMED matches almost nothing even though the response `status` field reads CONFIRMED. " +
    "Use OPEN for 'current orders' and CANCELED for cancelled ones. " +
    "listing_id has no server-side support and is applied client-side over a bounded fetch; " +
    "check `truncated` in the response meta before treating those results as complete. " +
    "Use `include` to expand related resources — allowed values: items, customer, listing, appointments, appointments.users, tags, " +
    "discounts, payments, taxes. The address is already in the default response; `address`, `agents` " +
    "and `group` are rejected. Ask for few records at a time: expanded orders are very large.",

  get_order:
    "Retrieve full details for a single order by its Aryeo UUID — line items, payment status, " +
    "fulfillment status, linked listing. " +
    "Use `include` to expand related resources that aren't returned by default " +
    "(items, customer, listing, appointments, payments).",

  list_customers:
    "List customers in your Aryeo group. Optionally search by name or email. " +
    "Use `include` to expand related resources — allowed values include: users, team_members, " +
    "customer_teams, billing_address. `orders`, `listings` and `group` are rejected; for a " +
    "customer's orders, use list_orders with include=customer and match on the customer.",

  get_customer:
    "Retrieve full details for a single customer by their Aryeo UUID. " +
    "Use `include` to expand related resources — allowed values include: users, team_members, " +
    "customer_teams, billing_address. " +
    "Run `list_customers` first if you only have a name or email.",

  create_customer:
    "Add a new customer (agent or agency group) to your Aryeo group. " +
    "Required: owner_first_name, owner_last_name, email. Optional: phone. " +
    "The customer's display `name` is auto-set by Aryeo to '<first> <last>' — " +
    "do not try to override it. Aryeo also auto-creates a customer_team and emails " +
    "the owner an invitation; their status stays 'inactive' until they accept. " +
    "Returns the created customer record including its new Aryeo UUID.",

  list_appointments:
    "List appointments (shoots) scheduled in your Aryeo group, optionally narrowed to a date " +
    "range, an order UUID, or a status (SCHEDULED/UNSCHEDULED/CANCELED). " +
    "FOR A DAILY SHOOT BRIEFING pass start_date and end_date set to the same day — without a " +
    "date filter this returns every appointment on the account, which is megabytes of JSON and " +
    "will be truncated before you can read it. " +
    "start_date/end_date are YYYY-MM-DD and INCLUSIVE; end_date defaults to start_date, so a " +
    "lone start_date means that single day. `timezone` is an IANA name defaulting to " +
    "Pacific/Auckland, and it matters: Aryeo returns start_at in UTC, so on a NZ account roughly " +
    "40% of appointments fall on a different calendar day locally than their UTC timestamp reads. " +
    "HOW FILTERING WORKS: Aryeo itself supports NO filtering on this endpoint — not by date, not " +
    "by status, not by order (verified 2026-07-27/28; it returns the full collection with a 200 " +
    "and ignores the params). This Worker therefore applies every filter itself, over a bounded " +
    "scan of at most 500 appointments. The response meta reports `records_scanned`, " +
    "`records_matched`, `scan_limit` and, when dates were used, the `date_filter` applied. " +
    "If meta.truncated is true the account holds more appointments than the scan covered — say " +
    "so, and do NOT present the results as the complete set. " +
    "page/per_page apply only to an unfiltered call; filtered calls walk Aryeo's pages internally. " +
    "`include` is NOT supported on this tool: Aryeo rejects customer/agents/listing/address with " +
    "a 400, and the default payload already nests the order, its listing and the street address.",

  get_available_timeslots:
    "Get available appointment timeslots for scheduling a shoot. " +
    "PREFERRED USAGE: pass `order_id` and the slot length is derived from that order's " +
    "products (e.g. a Small Essentials Listing Package = 75 min), so the times returned are " +
    "long enough for the actual job. Pass `duration` (minutes) instead to override, or when " +
    "there is no order yet. One of the two is required — Aryeo sizes slots by the requested " +
    "length and has no default. " +
    "start_date is YYYY-MM-DD; end_date is optional (defaults to start_date, max 14 days — " +
    "Aryeo returns one day per request). " +
    "`interval` is how far apart candidate start times are, defaulting to the group's " +
    "configured 15 minutes. `timezone` is an IANA name, defaulting to Pacific/Auckland. " +
    "Returns one entry per day, each with its slots, plus a meta block stating the duration used.",

  create_appointment:
    "Book an appointment on an EXISTING order. For a new job use book_shoot, which creates the " +
    "address, order and appointment together. " +
    "start_at is ISO 8601 with timezone offset (e.g. 2025-06-01T10:00:00+12:00). " +
    "LEAVE `duration` UNSET unless the user gave a length: it is added up from the times on the " +
    "order's lines. If no line has a time the tool refuses, so ask the user and pass `duration`. " +
    "By default it covers every service on the order not already on a scheduled appointment; pass " +
    "item_ids to choose. The photographer is assigned automatically when the account has only one; " +
    "otherwise pass company_team_member_ids. " +
    "The order must have an address. Read `warnings` in the response and tell the user about them. " +
    "notify_customer (default true) sends a confirmation email to the order's customer.",

  reschedule_appointment:
    "Move an existing appointment to a new start time. It keeps its current length unless you " +
    "pass `duration` in minutes. start_at is ISO 8601 with timezone offset. " +
    "notify_customer (default true) sends a notification to the customer about the change.",

  cancel_appointment:
    "Cancel an existing appointment. Optionally provide a cancellation reason (max 500 " +
    "chars); Aryeo does not document that field, so do not promise it was recorded. " +
    "notify_customer (default true) sends a cancellation email to the customer.",

  list_products:
    "List all products in your Aryeo group — services, packages, add-ons. " +
    "Each product is returned with `variants` (pricing, duration) and `categories` already expanded. " +
    "Filter by type (MAIN = top-level services, ADDON = add-ons) or search by title/description. " +
    "`active` has no server-side support and is applied client-side over a bounded fetch. " +
    "Each variant's `duration` is the shoot time Aryeo has configured for that product — this " +
    "is what create_appointment uses when you leave its duration unset. " +
    "Use `include` for further expansion — verified-allowed values: categories, categoriesCount, " +
    "categoriesExists, order_form_categories, order_form_categoriesCount, order_form_categoriesExists, " +
    "order_form_categories.order_form. (`variants` is NOT a valid include here — it's in the default response.) " +
    "There is no `get_product` tool because Aryeo's API has no GET /products/{id} endpoint; " +
    "use `list_products` with `search=` to locate a specific product.",

  list_product_categories:
    "List all product categories used to organise the Aryeo catalogue " +
    "(e.g. Photography, Video, Floor Plans). Optionally search by title.",

  list_order_items:
    "List the line items on a single order — useful for product-level revenue breakdown. " +
    "Aryeo has no global order-items list endpoint, so order_id is required. " +
    "Optionally pass product_id (UUID) to client-side filter to only items of a specific product.",

  get_order_item:
    "Retrieve full details for a single order line item by its Aryeo UUID — " +
    "pricing, quantity, fulfillment status, linked product. " +
    "Use `include` to expand the parent order or appointment.",

  create_address:
    "Create an address in Aryeo and return its id, for use as address_id in create_order. " +
    "Put the suburb in `suburb` and the city in `city` (e.g. Beach Haven, Auckland). `region` is " +
    "the wider region. country defaults to NZ. Pass latitude and longitude if known. " +
    "Not needed before book_shoot, which creates the address itself.",

  create_order:
    "Create an order for an existing customer, WITHOUT booking a time. To book a shoot, use " +
    "book_shoot instead. Aryeo's API cannot cancel or delete an order afterwards, so confirm the " +
    "customer, address and lines with the user first. " +
    "product_items take a `variant_id`: the id under a product's `variants` in list_products, not " +
    "the product's own id. custom_items take a title, a price and ideally duration_minutes. " +
    "PRICES ARE IN CENTS ($180.00 = 18000). Give an address_id (or listing_id), or no appointment " +
    "can be booked on it. notify (default false) emails the customer about the order.",

  add_order_item:
    "Add a line to an existing order: either a catalogue product by variant_id, or a custom line " +
    "with title and unit_price_cents. PRICES ARE IN CENTS ($180.00 = 18000). For custom lines set " +
    "duration_minutes, so the shoot length can be worked out. " +
    "Does not change the length of an appointment that is already booked.",

  update_order_item:
    "Change a line on an order: price, quantity, title, description or product. Only the fields " +
    "you pass change. PRICES ARE IN CENTS ($659.00 = 65900). duration_minutes applies to custom " +
    "lines only. Get order_item_id from list_order_items. " +
    "Does not change the length of an appointment that is already booked.",

  delete_order_item:
    "Permanently remove a line from an order. This cannot be undone, so confirm the exact line " +
    "with the user first. Get order_item_id from list_order_items.",

  book_shoot:
    "Book a new shoot in one go: creates the address, the order and the appointment. " +
    "FIRST call it with dry_run: true, which creates nothing and returns the plan (customer, " +
    "lines, price, length, end time, warnings). Show that to the user, and only call it again " +
    "without dry_run once they agree. Aryeo's API cannot cancel or delete an order afterwards. " +
    "Find customer_id with list_customers. Pass `address`, or address_id for one already in " +
    "Aryeo. product_items take a `variant_id`: the id under a product's `variants` in " +
    "list_products. custom_items take a title and price. PRICES ARE IN CENTS ($180.00 = 18000). " +
    "The shoot length is added up from the products' own times and quantities, so leave " +
    "`duration` unset unless the user gave a length. start_at is ISO 8601 with timezone offset. " +
    "It refuses, before creating anything, if the time is past, overlaps another scheduled shoot, " +
    "or an undelivered order exists at the same address; allow_conflict and allow_duplicate " +
    "override that, only when the user says so. It does not check working hours or travel time: " +
    "use get_available_timeslots for that. " +
    "notify_customer (default FALSE) sends the customer one confirmation email.",
};

const toolMap: ToolMap<AryeoApiEnv> = {};
for (const name of Object.keys(toolSchemas) as ToolName[]) {
  toolMap[name] = {
    schema: toolSchemas[name],
    description: TOOL_DESCRIPTIONS[name],
    handler: HANDLERS[name] as (env: AryeoApiEnv, args: unknown) => Promise<unknown>,
  };
}

const { toolDefinitions: definedToolDefinitions, dispatch } = defineTools<AryeoApiEnv>(toolMap);

export const toolDefinitions = definedToolDefinitions;
export const dispatchToolCall = dispatch;
