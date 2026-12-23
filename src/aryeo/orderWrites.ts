import type { AryeoApiEnv } from "../env.js";
import { aryeoFetch } from "./client.js";
import type { OrderItem } from "./duration.js";
import { buildPath } from "./path.js";

// Money is in CENTS on every write here, matching Aryeo's wire format. The
// field is named `unit_price_cents` so a dollar figure is not passed by mistake.

export interface ProductItemInput {
  variant_id: string;
  quantity: number;
}

export interface CustomItemInput {
  title: string;
  description?: string | undefined;
  unit_price_cents: number;
  quantity: number;
  duration_minutes?: number | undefined;
}

export interface CreateOrderInput {
  customer_id: string;
  address_id?: string;
  listing_id?: string;
  product_items?: ProductItemInput[];
  custom_items?: CustomItemInput[];
  internal_notes?: string;
  notify: boolean;
  lock_download_for_payment?: boolean;
  allow_payments_before_fulfillment?: boolean;
}

export interface OrderRecord {
  id?: string;
  number?: number;
  total_amount?: number;
  items?: OrderItem[];
}

export async function createOrder(
  env: AryeoApiEnv,
  input: CreateOrderInput,
): Promise<{ data?: OrderRecord }> {
  return aryeoFetch<{ data?: OrderRecord }>(env, {
    method: "POST",
    path: "/orders",
    body: {
      customer_id: input.customer_id,
      notify: input.notify,
      ...(input.address_id !== undefined ? { address_id: input.address_id } : {}),
      ...(input.listing_id !== undefined ? { listing_id: input.listing_id } : {}),
      ...(input.product_items?.length ? { product_items: input.product_items } : {}),
      ...(input.custom_items?.length
        ? {
            custom_items: input.custom_items.map((item) => ({
              title: item.title,
              amount: item.unit_price_cents,
              quantity: item.quantity,
              ...(item.description !== undefined ? { description: item.description } : {}),
              ...(item.duration_minutes !== undefined ? { duration: item.duration_minutes } : {}),
            })),
          }
        : {}),
      ...(input.internal_notes !== undefined ? { internal_notes: input.internal_notes } : {}),
      ...(input.lock_download_for_payment !== undefined
        ? { lock_download_for_payment: input.lock_download_for_payment }
        : {}),
      ...(input.allow_payments_before_fulfillment !== undefined
        ? { allow_payments_before_fulfillment: input.allow_payments_before_fulfillment }
        : {}),
    },
  });
}

export interface OrderItemFields {
  variant_id?: string;
  title?: string;
  subtitle?: string;
  description?: string;
  unit_price_cents?: number;
  quantity?: number;
  duration_minutes?: number;
}

function itemBody(fields: OrderItemFields): Record<string, unknown> {
  return {
    ...(fields.variant_id !== undefined ? { product_variant_id: fields.variant_id } : {}),
    ...(fields.title !== undefined ? { title: fields.title } : {}),
    ...(fields.subtitle !== undefined ? { subtitle: fields.subtitle } : {}),
    ...(fields.description !== undefined ? { description: fields.description } : {}),
    ...(fields.unit_price_cents !== undefined
      ? { unit_price_amount: fields.unit_price_cents }
      : {}),
    ...(fields.quantity !== undefined ? { quantity: fields.quantity } : {}),
    ...(fields.duration_minutes !== undefined ? { duration: fields.duration_minutes } : {}),
  };
}

// VERIFIED 2026-12-23 from a deliberately incomplete request: a custom line with
// only title + price is refused for its missing order_id and quantity, NOT for
// subtitle or description, although the docs call those two required.
export async function addOrderItem(
  env: AryeoApiEnv,
  orderId: string,
  fields: OrderItemFields & { quantity: number },
): Promise<unknown> {
  return aryeoFetch(env, {
    method: "POST",
    path: "/order-items",
    body: { order_id: orderId, ...itemBody(fields) },
  });
}

export async function updateOrderItem(
  env: AryeoApiEnv,
  orderItemId: string,
  fields: OrderItemFields,
): Promise<unknown> {
  return aryeoFetch(env, {
    method: "PUT",
    path: buildPath("/order-items/{orderItemId}", { orderItemId }),
    body: itemBody(fields),
  });
}

export async function deleteOrderItem(env: AryeoApiEnv, orderItemId: string): Promise<unknown> {
  await aryeoFetch(env, {
    method: "DELETE",
    path: buildPath("/order-items/{orderItemId}", { orderItemId }),
  });
  return { deleted: true, order_item_id: orderItemId };
}
