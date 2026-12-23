import { ToolError } from "@bashco/mcp-toolkit";
import { DEFAULT_SLOT_INTERVAL_MINUTES, DEFAULT_TIMEZONE } from "../constants.js";
import type { AryeoApiEnv } from "../env.js";
import { deriveOrderDuration } from "../aryeo/duration.js";
import {
  bookAppointment,
  cancelAppointment,
  getAvailableTimeslots,
  listAppointments,
  rescheduleAppointment,
} from "../aryeo/appointments.js";
import { createAddress } from "../aryeo/addresses.js";
import { bookShoot } from "../aryeo/booking.js";
import { createCustomer, getCustomer, listCustomers } from "../aryeo/customers.js";
import { getListing, listListings } from "../aryeo/listings.js";
import {
  getOrder,
  getOrderItem,
  listOrderItems,
  listOrders,
} from "../aryeo/orders.js";
import {
  addOrderItem,
  createOrder,
  deleteOrderItem,
  updateOrderItem,
} from "../aryeo/orderWrites.js";
import { listProductCategories, listProducts } from "../aryeo/products.js";
import type { ToolArgs, ToolName } from "./schemas.js";

type Handler<N extends ToolName> = (env: AryeoApiEnv, args: ToolArgs<N>) => Promise<unknown>;

type Defined<T> = { [K in keyof T]: Exclude<T[K], undefined> };

/** Drop keys whose value is undefined, so optional fields are absent, not undefined. */
function defined<T extends object>(args: T): Defined<T> {
  return Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined)) as Defined<T>;
}

/**
 * Resolve a slot length for get_available_timeslots: explicit value wins,
 * otherwise derive it from the order's products. Aryeo requires a duration and
 * will not infer one, so we refuse to invent a number when given neither.
 */
async function resolveDuration(
  env: AryeoApiEnv,
  explicit: number | undefined,
  orderId: string | undefined,
): Promise<number> {
  if (explicit !== undefined) return explicit;
  if (orderId !== undefined) return (await deriveOrderDuration(env, orderId)).duration;
  throw new ToolError({
    userMessage:
      "Pass either `duration` (minutes) or `order_id`. Aryeo sizes availability slots by the " +
      "requested appointment length and has no default, so asking for slots without one would " +
      "return times that may not fit the shoot.",
    internalMessage: "get_available_timeslots: neither duration nor order_id supplied",
    status: 422,
    upstreamName: "Aryeo",
  });
}

export const HANDLERS: { [N in ToolName]: Handler<N> } = {
  list_listings: (env, args) =>
    listListings(env, {
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.search !== undefined ? { search: args.search } : {}),
      ...(args.page !== undefined ? { page: args.page } : {}),
      ...(args.per_page !== undefined ? { per_page: args.per_page } : {}),
      ...(args.include !== undefined ? { include: args.include } : {}),
    }),

  get_listing: (env, { listing_id, include }) => getListing(env, listing_id, include),

  list_orders: (env, args) =>
    listOrders(env, {
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.payment_status !== undefined ? { payment_status: args.payment_status } : {}),
      ...(args.fulfillment_status !== undefined
        ? { fulfillment_status: args.fulfillment_status }
        : {}),
      ...(args.listing_id !== undefined ? { listing_id: args.listing_id } : {}),
      ...(args.page !== undefined ? { page: args.page } : {}),
      ...(args.per_page !== undefined ? { per_page: args.per_page } : {}),
      ...(args.include !== undefined ? { include: args.include } : {}),
    }),

  get_order: (env, { order_id, include }) => getOrder(env, order_id, include),

  list_customers: (env, args) =>
    listCustomers(env, {
      ...(args.search !== undefined ? { search: args.search } : {}),
      ...(args.page !== undefined ? { page: args.page } : {}),
      ...(args.per_page !== undefined ? { per_page: args.per_page } : {}),
      ...(args.include !== undefined ? { include: args.include } : {}),
    }),

  get_customer: (env, { customer_id, include }) => getCustomer(env, customer_id, include),

  create_customer: (env, args) =>
    createCustomer(env, {
      owner_first_name: args.owner_first_name,
      owner_last_name: args.owner_last_name,
      email: args.email,
      ...(args.phone !== undefined ? { phone: args.phone } : {}),
    }),

  list_appointments: (env, args) =>
    listAppointments(env, {
      ...(args.order_id !== undefined ? { order_id: args.order_id } : {}),
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.start_date !== undefined ? { start_date: args.start_date } : {}),
      ...(args.end_date !== undefined ? { end_date: args.end_date } : {}),
      ...(args.timezone !== undefined ? { timezone: args.timezone } : {}),
      ...(args.page !== undefined ? { page: args.page } : {}),
      ...(args.per_page !== undefined ? { per_page: args.per_page } : {}),
    }),

  get_available_timeslots: async (env, args) => {
    const duration = await resolveDuration(env, args.duration, args.order_id);
    return getAvailableTimeslots(env, {
      start_date: args.start_date,
      ...(args.end_date !== undefined ? { end_date: args.end_date } : {}),
      duration,
      interval: args.interval ?? DEFAULT_SLOT_INTERVAL_MINUTES,
      timezone: args.timezone ?? DEFAULT_TIMEZONE,
    });
  },

  create_appointment: (env, args) => bookAppointment(env, defined(args)),

  reschedule_appointment: (env, args) => rescheduleAppointment(env, defined(args)),

  cancel_appointment: (env, args) =>
    cancelAppointment(env, {
      appointment_id: args.appointment_id,
      notify_customer: args.notify_customer,
      ...(args.reason !== undefined ? { reason: args.reason } : {}),
    }),

  list_products: (env, args) =>
    listProducts(env, {
      ...(args.type !== undefined ? { type: args.type } : {}),
      ...(args.active !== undefined ? { active: args.active } : {}),
      ...(args.search !== undefined ? { search: args.search } : {}),
      ...(args.page !== undefined ? { page: args.page } : {}),
      ...(args.per_page !== undefined ? { per_page: args.per_page } : {}),
      ...(args.include !== undefined ? { include: args.include } : {}),
    }),

  list_product_categories: (env, args) =>
    listProductCategories(env, {
      ...(args.search !== undefined ? { search: args.search } : {}),
      ...(args.page !== undefined ? { page: args.page } : {}),
      ...(args.per_page !== undefined ? { per_page: args.per_page } : {}),
    }),

  list_order_items: (env, { order_id, product_id, include }) =>
    listOrderItems(env, order_id, {
      ...(product_id !== undefined ? { product_id } : {}),
      ...(include !== undefined ? { include } : {}),
    }),

  get_order_item: (env, { order_item_id, include }) =>
    getOrderItem(env, order_item_id, include),

  create_address: (env, args) => createAddress(env, defined(args)),

  create_order: async (env, args) => {
    const order = await createOrder(env, defined(args));
    const hasPlace = args.address_id !== undefined || args.listing_id !== undefined;
    return {
      order,
      warnings: hasPlace
        ? []
        : [
            "This order has no address, so create_appointment will refuse to book it until one " +
              "is added in Aryeo.",
          ],
    };
  },

  add_order_item: (env, { order_id, ...fields }) => addOrderItem(env, order_id, defined(fields)),

  update_order_item: (env, { order_item_id, ...fields }) =>
    updateOrderItem(env, order_item_id, defined(fields)),

  delete_order_item: (env, { order_item_id }) => deleteOrderItem(env, order_item_id),

  book_shoot: (env, args) => bookShoot(env, defined(args)),
};
