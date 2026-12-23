import { describe, expect, it } from "vitest";
import { toolSchemas, type ToolName } from "../../src/mcp/schemas.js";
import { toolDefinitions } from "../../src/mcp/tools.js";

const expectedTools: ToolName[] = [
  "list_listings",
  "get_listing",
  "list_orders",
  "get_order",
  "list_customers",
  "get_customer",
  "create_customer",
  "list_appointments",
  "get_available_timeslots",
  "create_appointment",
  "reschedule_appointment",
  "cancel_appointment",
  "list_products",
  "list_product_categories",
  "list_order_items",
  "get_order_item",
  "create_address",
  "create_order",
  "add_order_item",
  "update_order_item",
  "delete_order_item",
  "book_shoot",
];

const VALID_UUID = "019de176-1c40-7347-b815-eb92c249b9f6";

describe("tool catalogue", () => {
  it("declares the expected 22 tools", () => {
    expect(toolDefinitions.length).toBe(expectedTools.length);
    const names = toolDefinitions.map((t) => t.name);
    for (const name of expectedTools) {
      expect(names).toContain(name);
    }
  });

  it("every tool has a non-empty description and an inputSchema with type object", () => {
    for (const t of toolDefinitions) {
      expect(t.description.length).toBeGreaterThan(20);
      const s = t.inputSchema as { type?: string; properties?: unknown };
      expect(s.type).toBe("object");
      expect(s.properties).toBeDefined();
    }
  });
});

describe("argument validation — listings", () => {
  it("rejects a lowercase status (live API uses uppercase)", () => {
    const result = toolSchemas.list_listings.safeParse({ status: "draft" });
    expect(result.success).toBe(false);
  });

  it("accepts an uppercase listing status from the verified set", () => {
    const result = toolSchemas.list_listings.safeParse({ status: "FOR_SALE" });
    expect(result.success).toBe(true);
  });

  it("rejects a path-traversal listing_id on get_listing", () => {
    const result = toolSchemas.get_listing.safeParse({ listing_id: "../orders" });
    expect(result.success).toBe(false);
  });

  it("accepts a valid Aryeo UUID on get_listing", () => {
    const result = toolSchemas.get_listing.safeParse({ listing_id: VALID_UUID });
    expect(result.success).toBe(true);
  });
});

describe("argument validation — orders", () => {
  it("exposes three separate status fields on list_orders", () => {
    const result = toolSchemas.list_orders.safeParse({
      status: "CONFIRMED",
      payment_status: "PAID",
      fulfillment_status: "FULFILLED",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a bad payment_status enum value", () => {
    const result = toolSchemas.list_orders.safeParse({ payment_status: "paid" });
    expect(result.success).toBe(false);
  });
});

describe("argument validation — customers", () => {
  it("rejects create_customer missing all required fields", () => {
    const result = toolSchemas.create_customer.safeParse({});
    expect(result.success).toBe(false);
  });

  it("rejects create_customer with an invalid email", () => {
    const result = toolSchemas.create_customer.safeParse({
      owner_first_name: "Test",
      owner_last_name: "User",
      email: "not-an-email",
    });
    expect(result.success).toBe(false);
  });

  it("accepts create_customer with the three required fields only", () => {
    const result = toolSchemas.create_customer.safeParse({
      owner_first_name: "Test",
      owner_last_name: "User",
      email: "test@example.com",
    });
    expect(result.success).toBe(true);
  });

  it("accepts create_customer with optional phone", () => {
    const result = toolSchemas.create_customer.safeParse({
      owner_first_name: "Test",
      owner_last_name: "User",
      email: "test@example.com",
      phone: "+64 21 000 0000",
    });
    expect(result.success).toBe(true);
  });

  it("does not expose write-rejected fields (name, internal_notes) on create_customer", () => {
    // Aryeo silently overrides `name` (sets it to "<first> <last>") and silently
    // drops `internal_notes` on POST /customers — verified live 2026-06-09. The
    // schema is strict, so attempting to pass them must fail validation.
    const props = Object.keys(toolSchemas.create_customer.shape);
    expect(props).not.toContain("name");
    expect(props).not.toContain("internal_notes");
  });
});

describe("argument validation — appointments", () => {
  it("rejects a lowercase appointment status (live API uses uppercase, American spelling)", () => {
    const result = toolSchemas.list_appointments.safeParse({ status: "scheduled" });
    expect(result.success).toBe(false);
  });

  it("rejects the British spelling CANCELLED", () => {
    const result = toolSchemas.list_appointments.safeParse({ status: "CANCELLED" });
    expect(result.success).toBe(false);
  });

  it("accepts the American spelling CANCELED", () => {
    const result = toolSchemas.list_appointments.safeParse({ status: "CANCELED" });
    expect(result.success).toBe(true);
  });

  it("exposes start_date/end_date/timezone on list_appointments", () => {
    // These are NOT forwarded to Aryeo — it ignores date params on this
    // endpoint. They drive the Worker-side filter, which is what makes a daily
    // shoot briefing possible without pulling the whole appointment feed.
    const result = toolSchemas.list_appointments.safeParse({
      start_date: "2026-07-28",
      end_date: "2026-07-28",
      timezone: "Pacific/Auckland",
      status: "SCHEDULED",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a malformed start_date or end_date", () => {
    expect(toolSchemas.list_appointments.safeParse({ start_date: "28/07/2026" }).success).toBe(
      false,
    );
    expect(toolSchemas.list_appointments.safeParse({ end_date: "2026-7-8" }).success).toBe(false);
    expect(
      toolSchemas.list_appointments.safeParse({ start_date: "2026-07-28T00:00:00Z" }).success,
    ).toBe(false);
  });

  it("rejects an empty or over-long timezone", () => {
    expect(toolSchemas.list_appointments.safeParse({ timezone: "" }).success).toBe(false);
    expect(toolSchemas.list_appointments.safeParse({ timezone: "x".repeat(65) }).success).toBe(
      false,
    );
  });

  it("does not accept `include` on list_appointments", () => {
    // The production break: the briefing sent include=customer,listing,address,
    // agents and Aryeo answered 400 "Requested include(s) ... are not allowed".
    // The field is gone from the schema, so Zod strips it and it can never
    // reach the wire. (Aryeo's allowlist here is order/order.address/
    // order.customer/order.listing/items/owner/... — verified live 2026-07-28.)
    const props = Object.keys(toolSchemas.list_appointments.shape);
    expect(props).not.toContain("include");

    const result = toolSchemas.list_appointments.safeParse({
      start_date: "2026-07-28",
      include: ["customer", "listing", "address", "agents"],
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).not.toHaveProperty("include");
  });

  it("rejects out-of-range duration on create_appointment", () => {
    const result = toolSchemas.create_appointment.safeParse({
      order_id: VALID_UUID,
      start_at: "2026-06-01T10:00:00+12:00",
      duration: 9999,
    });
    expect(result.success).toBe(false);
  });

  it("defaults notify_customer to true on cancel_appointment", () => {
    const result = toolSchemas.cancel_appointment.safeParse({ appointment_id: VALID_UUID });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.notify_customer).toBe(true);
  });
});

describe("argument validation — products", () => {
  it("rejects a bad product type", () => {
    const result = toolSchemas.list_products.safeParse({ type: "main" });
    expect(result.success).toBe(false);
  });

  it("accepts MAIN and ADDON", () => {
    expect(toolSchemas.list_products.safeParse({ type: "MAIN" }).success).toBe(true);
    expect(toolSchemas.list_products.safeParse({ type: "ADDON" }).success).toBe(true);
  });
});

describe("argument validation — includes", () => {
  it("rejects an include with uppercase characters", () => {
    const result = toolSchemas.get_order.safeParse({
      order_id: VALID_UUID,
      include: ["Customer"],
    });
    expect(result.success).toBe(false);
  });

  it("accepts dotted include paths like 'order.address'", () => {
    const result = toolSchemas.get_order_item.safeParse({
      order_item_id: VALID_UUID,
      include: ["order.address", "appointment"],
    });
    expect(result.success).toBe(true);
  });

  it("rejects more than 10 includes", () => {
    const result = toolSchemas.list_orders.safeParse({
      include: Array.from({ length: 11 }, (_, i) => `relation_${i}`),
    });
    expect(result.success).toBe(false);
  });
});

describe("argument validation — booking and orders", () => {
  const line = { product_items: [{ variant_id: VALID_UUID }] };
  const base = { customer_id: VALID_UUID, start_at: "2027-02-01T10:00:00+13:00", ...line };
  const address = { street_number: "1", street_name: "Test Rd", city: "Auckland" };

  it("never emails the customer or skips a check unless asked", () => {
    const parsed = toolSchemas.book_shoot.parse({ ...base, address });
    expect(parsed).toMatchObject({
      notify_customer: false,
      allow_duplicate: false,
      allow_conflict: false,
      dry_run: false,
    });
    expect(parsed.product_items).toEqual([{ variant_id: VALID_UUID, quantity: 1 }]);
    expect(toolSchemas.create_order.parse({ customer_id: VALID_UUID, ...line }).notify).toBe(false);
  });

  it("wants exactly one of address and address_id", () => {
    expect(toolSchemas.book_shoot.safeParse(base).success).toBe(false);
    expect(
      toolSchemas.book_shoot.safeParse({ ...base, address, address_id: VALID_UUID }).success,
    ).toBe(false);
    expect(toolSchemas.book_shoot.safeParse({ ...base, address_id: VALID_UUID }).success).toBe(true);
  });

  it("wants at least one line", () => {
    expect(
      toolSchemas.create_order.safeParse({ customer_id: VALID_UUID, product_items: [] }).success,
    ).toBe(false);
  });

  it("rejects dollar decimals where cents are expected", () => {
    expect(
      toolSchemas.update_order_item.safeParse({ order_item_id: VALID_UUID, unit_price_cents: 6.59 })
        .success,
    ).toBe(false);
  });

  it("rejects an item update with nothing to change, and a custom line with no price", () => {
    expect(toolSchemas.update_order_item.safeParse({ order_item_id: VALID_UUID }).success).toBe(
      false,
    );
    expect(
      toolSchemas.add_order_item.safeParse({ order_id: VALID_UUID, title: "Drone" }).success,
    ).toBe(false);
  });
});
