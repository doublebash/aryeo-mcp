import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addressKey } from "../../src/aryeo/addresses.js";
import { dispatchToolCall } from "../../src/mcp/tools.js";

// Runs whole tool calls against a fake Aryeo and asserts on what gets sent.
// It proves our side of the contract only, not that Aryeo accepts it.

const ENV = { ARYEO_API_KEY: "test-key" };
const id = (n: number) => `019de176-1c40-7347-b815-${String(n).padStart(12, "0")}`;
const CUSTOMER = id(1);
const ADDRESS = id(2);
const ORDER = id(3);
const APPT = id(4);
const MEMBER = id(5);
const PHOTOS = id(6);
const VIDEO = id(7);
const LINE_A = id(8);
const LINE_B = id(9);

type Reply = { status?: number; body: unknown };
let sent: Array<{ key: string; body: Record<string, unknown>; query: URLSearchParams }> = [];
let replies: Record<string, Reply>;

const writes = () => sent.filter((s) => !s.key.startsWith("GET "));
const bodyOf = (key: string) => sent.find((s) => s.key === key)!.body;

const line = (lineId: string, title: string, duration: number) => ({
  id: lineId,
  title,
  duration,
  quantity: 1,
  purchasable_type: "PRODUCT_VARIANT",
  is_serviceable: true,
});

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-23T00:00:00Z"), toFake: ["Date"] });
  sent = [];
  replies = {
    [`GET /customers/${CUSTOMER}`]: { body: { data: { name: "Test Agent", email: "t@example.com" } } },
    "GET /products": {
      body: {
        data: [
          { title: "Large Home Photos", active: true, variants: [{ id: PHOTOS, duration: 60, price_amount: 30000 }] },
          { title: "Large Property Video", active: true, variants: [{ id: VIDEO, duration: 45, price_amount: 35500 }] },
        ],
        meta: { last_page: 1 },
      },
    },
    "GET /company-team-members": { body: { data: [{ id: MEMBER, is_service_provider: true }] } },
    "GET /orders": { body: { data: [], meta: { last_page: 1 } } },
    "GET /appointments": { body: { data: [], meta: { last_page: 1 } } },
    "POST /addresses": {
      status: 201,
      body: { data: { id: ADDRESS, street_number: "12", street_name: "Example Rd" } },
    },
    "POST /orders": { status: 201, body: { data: { id: ORDER, number: 1200, total_amount: 65500 } } },
    [`GET /orders/${ORDER}`]: {
      body: {
        data: {
          id: ORDER,
          address: { id: ADDRESS },
          items: [line(LINE_A, "Large Home Photos", 60), line(LINE_B, "Large Property Video", 45)],
          appointments: [],
        },
      },
    },
    "POST /appointments/store": { body: { data: { id: APPT } } },
  };
  vi.stubGlobal(
    "fetch",
    vi.fn((input: string | URL, init?: RequestInit) => {
      const url = new URL(String(input));
      const key = `${init?.method ?? "GET"} ${url.pathname.replace("/v1", "")}`;
      sent.push({ key, body: init?.body ? JSON.parse(String(init.body)) : {}, query: url.searchParams });
      const reply = replies[key];
      if (!reply) throw new Error(`no fake reply for ${key}`);
      return Promise.resolve(
        new Response(JSON.stringify(reply.body), {
          status: reply.status ?? 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const ARGS = {
  customer_id: CUSTOMER,
  address: { street_number: "12", street_name: "Example Road", suburb: "Beach Haven", city: "Auckland" },
  product_items: [{ variant_id: PHOTOS }, { variant_id: VIDEO }],
  start_at: "2027-02-01T13:00:00+13:00",
};
const book = (extra: object = {}) => dispatchToolCall(ENV, "book_shoot", { ...ARGS, ...extra });

async function refusal(promise: Promise<unknown>): Promise<string> {
  return promise.then(
    () => {
      throw new Error("expected a refusal");
    },
    (err: { userMessage?: string }) => err.userMessage ?? "",
  );
}

describe("book_shoot", () => {
  it("creates address, order, then appointment, with the length taken from the products", async () => {
    const result = (await book()) as Record<string, unknown>;

    expect(writes().map((w) => w.key)).toEqual([
      "POST /addresses",
      "POST /orders",
      "POST /appointments/store",
    ]);
    expect(bodyOf("POST /addresses")).toMatchObject({
      city_region: "Beach Haven",
      city: "Auckland",
      country: "NZ",
      unparsed_address: "12 Example Road, Beach Haven, Auckland, NZ",
    });
    expect(bodyOf("POST /addresses")).not.toHaveProperty("latitude");
    expect(bodyOf("POST /orders")).toMatchObject({
      customer_id: CUSTOMER,
      address_id: ADDRESS,
      notify: false,
      product_items: [
        { variant_id: PHOTOS, quantity: 1 },
        { variant_id: VIDEO, quantity: 1 },
      ],
    });
    expect(bodyOf("POST /appointments/store")).toEqual({
      order_id: ORDER,
      start_at: "2027-02-01T13:00:00+13:00",
      end_at: "2027-02-01T14:45:00+13:00", // 60 + 45
      notify: false,
      notifyCustomer: false,
      item_ids: [LINE_A, LINE_B],
      company_team_member_ids: [MEMBER],
    });
    expect(result).toMatchObject({ created: true, order_id: ORDER, order_number: 1200, appointment_id: APPT });
  });

  it("dry_run returns the plan and writes nothing", async () => {
    const result = await book({ dry_run: true });
    expect(writes()).toEqual([]);
    expect(result).toMatchObject({
      created: false,
      plan: { duration_minutes: 105, subtotal_cents: 65500, end_at: "2027-02-01T14:45:00+13:00" },
    });
  });

  it("emails the customer once, from the appointment only", async () => {
    await book({ notify_customer: true });
    expect(bodyOf("POST /orders").notify).toBe(false);
    expect(bodyOf("POST /appointments/store").notifyCustomer).toBe(true);
    expect(bodyOf("POST /appointments/store")).not.toHaveProperty("notify");
  });

  it("sends custom lines with their own price and time", async () => {
    await book({
      product_items: undefined,
      custom_items: [{ title: "Drone", unit_price_cents: 18000, duration_minutes: 30 }],
    });
    expect(bodyOf("POST /orders").custom_items).toEqual([
      { title: "Drone", amount: 18000, quantity: 1, duration: 30 },
    ]);
    expect(bodyOf("POST /appointments/store").end_at).toBe("2027-02-01T13:30:00+13:00");
  });

  it.each([
    ["a past start", { start_at: "2026-12-22T13:00:00+13:00" }, /in the past/],
    ["an unknown variant", { product_items: [{ variant_id: id(99) }] }, /not an active product/],
    [
      "no time on any line",
      { product_items: undefined, custom_items: [{ title: "Drone", unit_price_cents: 1 }] },
      /explicit `duration`/,
    ],
  ])("refuses %s before writing anything", async (_name, extra, pattern) => {
    expect(await refusal(book(extra))).toMatch(pattern);
    expect(writes()).toEqual([]);
  });

  it("refuses a clash with another shoot, but allows back-to-back and an override", async () => {
    const at = (start_at: string, end_at: string, status = "SCHEDULED") => {
      replies["GET /appointments"] = {
        body: { data: [{ title: "Other job", status, start_at, end_at }], meta: { last_page: 1 } },
      };
    };
    at("2027-02-01T01:30:00Z", "2027-02-01T02:30:00Z"); // 14:30 NZDT, ours ends 14:45
    expect(await refusal(book())).toMatch(/overlaps "Other job"/);
    expect(writes()).toEqual([]);
    expect(JSON.stringify(await book({ allow_conflict: true, dry_run: true }))).toMatch(/Went ahead/);

    at("2027-02-01T01:45:00Z", "2027-02-01T02:30:00Z");
    await expect(book({ dry_run: true })).resolves.toBeDefined();
    at("2027-02-01T01:30:00Z", "2027-02-01T02:30:00Z", "CANCELED");
    await expect(book({ dry_run: true })).resolves.toBeDefined();
  });

  it("asks Aryeo only for appointments around the shoot, not the whole feed", async () => {
    await book({ dry_run: true });
    const { query } = sent.find((s) => s.key === "GET /appointments")!;
    expect(query.get("filter[start_at_gte]")).toBe("2027-01-31T00:00:00.000Z");
    expect(query.get("filter[start_at_lte]")).toBe("2027-02-01T01:45:00.000Z");
  });

  it("refuses when an open order exists at the address, but not a cancelled one", async () => {
    const existing = (order_status: string) => {
      replies["GET /orders"] = {
        body: {
          data: [{ number: 1110, order_status, address: { street_number: "12", street_name: "Example Rd," } }],
          meta: { last_page: 1 },
        },
      };
    };
    existing("OPEN");
    expect(await refusal(book())).toMatch(/#1110 is already open/);
    expect(writes()).toEqual([]);
    existing("CANCELED");
    await expect(book({ dry_run: true })).resolves.toBeDefined();
  });

  it("names what already exists when a later step fails", async () => {
    replies["POST /appointments/store"] = { status: 422, body: { data: { start_at: ["Bad time."] } } };
    const message = await refusal(book());
    expect(message).toMatch(/Bad time/);
    expect(message).toContain(`address ${ADDRESS}`);
    expect(message).toContain(`order ${ORDER} (#1200)`);
    expect(message).toMatch(/Do NOT call book_shoot again/);
    expect(message).not.toMatch(/may still have gone through/);
  });

  it("does not resend an order when the outcome is unknown, and says so", async () => {
    replies["POST /orders"] = { status: 500, body: {} };
    expect(await refusal(book())).toMatch(/may still have gone through/);
    expect(writes().filter((w) => w.key === "POST /orders")).toHaveLength(1);
  });

  it("does not pick between several photographers", async () => {
    replies["GET /company-team-members"] = {
      body: { data: [MEMBER, id(50)].map((m) => ({ id: m, is_service_provider: true })) },
    };
    expect(JSON.stringify(await book())).toMatch(/No photographer is assigned/);
    expect(bodyOf("POST /appointments/store")).not.toHaveProperty("company_team_member_ids");
  });
});

describe("create_appointment", () => {
  const call = (extra: object = {}) =>
    dispatchToolCall(ENV, "create_appointment", { order_id: ORDER, start_at: ARGS.start_at, ...extra });
  const order = () => (replies[`GET /orders/${ORDER}`]!.body as { data: Record<string, unknown> }).data;

  it("refuses an order without an address", async () => {
    order().address = null;
    expect(await refusal(call())).toMatch(/no address/);
    expect(writes()).toEqual([]);
  });

  it("refuses to book the same services twice, but allows a chosen return visit", async () => {
    order().appointments = [{ status: "SCHEDULED", items: [{ id: LINE_A }, { id: LINE_B }] }];
    expect(await refusal(call())).toMatch(/already on a scheduled appointment/);
    await call({ item_ids: [LINE_B] });
    expect(bodyOf("POST /appointments/store")).toMatchObject({
      item_ids: [LINE_B],
      end_at: "2027-02-01T13:45:00+13:00",
    });
  });

  it("refuses item_ids that are not on the order", async () => {
    expect(await refusal(call({ item_ids: [id(77)] }))).toMatch(/not active lines/);
  });
});

describe("reschedule and cancel", () => {
  const path = `/appointments/${APPT}`;
  beforeEach(() => {
    replies[`GET ${path}`] = {
      body: { data: { start_at: "2027-01-05T00:00:00Z", end_at: "2027-01-05T01:15:00Z" } },
    };
    replies[`PUT ${path}/reschedule`] = { body: { data: {} } };
    replies[`PUT ${path}/cancel`] = { body: { data: {} } };
  });
  const move = (extra: object = {}) =>
    dispatchToolCall(ENV, "reschedule_appointment", {
      appointment_id: APPT,
      start_at: "2027-02-02T09:00:00+13:00",
      notify_customer: false,
      ...extra,
    });

  it("sends end_at, keeping the current length, and the documented notify field", async () => {
    await move();
    expect(bodyOf(`PUT ${path}/reschedule`)).toEqual({
      start_at: "2027-02-02T09:00:00+13:00",
      end_at: "2027-02-02T10:15:00+13:00",
      notify: false,
    });
  });

  it("uses an explicit length, and refuses a zero-length appointment without one", async () => {
    replies[`GET ${path}`] = {
      body: { data: { start_at: "2027-01-05T00:00:00Z", end_at: "2027-01-05T00:00:00Z" } },
    };
    expect(await refusal(move())).toMatch(/no usable length/);
    await move({ duration: 30 });
    expect(bodyOf(`PUT ${path}/reschedule`).end_at).toBe("2027-02-02T09:30:00+13:00");
  });

  it("cancels with notify, not notify_customer", async () => {
    await dispatchToolCall(ENV, "cancel_appointment", { appointment_id: APPT, notify_customer: false });
    expect(bodyOf(`PUT ${path}/cancel`)).toEqual({ notify: false });
  });
});

describe("order lines", () => {
  it("adds, updates and deletes with Aryeo's field names", async () => {
    replies["POST /order-items"] = { status: 201, body: { data: {} } };
    replies[`PUT /order-items/${LINE_A}`] = { body: { data: {} } };
    replies[`DELETE /order-items/${LINE_A}`] = { body: {} };

    await dispatchToolCall(ENV, "add_order_item", { order_id: ORDER, variant_id: PHOTOS });
    expect(bodyOf("POST /order-items")).toEqual({ order_id: ORDER, product_variant_id: PHOTOS, quantity: 1 });

    await dispatchToolCall(ENV, "update_order_item", { order_item_id: LINE_A, unit_price_cents: 65900 });
    expect(bodyOf(`PUT /order-items/${LINE_A}`)).toEqual({ unit_price_amount: 65900 });

    expect(await dispatchToolCall(ENV, "delete_order_item", { order_item_id: LINE_A })).toEqual({
      deleted: true,
      order_item_id: LINE_A,
    });
  });

  it("warns when an order is created without an address", async () => {
    const result = await dispatchToolCall(ENV, "create_order", {
      customer_id: CUSTOMER,
      product_items: [{ variant_id: PHOTOS }],
    });
    expect(JSON.stringify(result)).toMatch(/has no address/);
  });
});

describe("create_address", () => {
  it("saves the address again with coordinates when the map lookup drops the street", async () => {
    const lost = { id: id(60), street_number: null, street_name: null, latitude: -36.7, longitude: 174.6, postal_code: "0626" };
    const saved = { id: ADDRESS, street_number: "12", street_name: "Example Road" };
    const respond = (second: object) => {
      sent = [];
      let calls = 0;
      replies["POST /addresses"] = {
        status: 201,
        get body() {
          calls += 1;
          return { data: calls === 1 ? lost : second };
        },
      };
    };

    respond(saved);
    const result = await dispatchToolCall(ENV, "create_address", ARGS.address);
    expect(writes()).toHaveLength(2);
    expect(writes()[1]!.body).toEqual({
      street_number: "12",
      street_name: "Example Road",
      city: "Auckland",
      city_region: "Beach Haven",
      country: "NZ",
      latitude: -36.7,
      longitude: 174.6,
      postal_code: "0626",
    });
    expect(result).toMatchObject({ data: { id: ADDRESS } });
    expect(JSON.stringify(result)).toMatch(/pin is approximate/);

    respond(lost);
    expect(await refusal(book())).toMatch(/could not be saved as typed/);
    expect(writes().some((w) => w.key === "POST /orders")).toBe(false);
  });

  it("sends coordinates instead of the one-line address when both are known", async () => {
    await dispatchToolCall(ENV, "create_address", { ...ARGS.address, latitude: -36.8, longitude: 174.7 });
    expect(bodyOf("POST /addresses")).toMatchObject({ latitude: -36.8, longitude: 174.7 });
    expect(bodyOf("POST /addresses")).not.toHaveProperty("unparsed_address");
  });
});

describe("addressKey", () => {
  it("treats the ways one address is written as the same", () => {
    const a = addressKey({ street_number: "12", street_name: "Fairway Road" });
    expect(addressKey({ street_number: "12", street_name: "fairway Rd," })).toBe(a);
    expect(addressKey({ street_number: "12", street_name: "Fairway Rd", unit_number: "Unit 8 /" })).not.toBe(a);
    expect(addressKey({ street_number: null, street_name: "Fairway Rd" })).toBeNull();
  });
});
