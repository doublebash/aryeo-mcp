import type { AryeoApiEnv } from "../env.js";
import { DEFAULT_COUNTRY } from "../constants.js";
import { aryeoFetch } from "./client.js";
import { refuse } from "./errors.js";
import { buildPath } from "./path.js";

export interface AddressInput {
  street_number: string;
  street_name: string;
  unit_number?: string | undefined;
  suburb?: string | undefined;
  city: string;
  region?: string | undefined;
  postal_code?: string | undefined;
  country?: string | undefined;
  latitude?: number | undefined;
  longitude?: number | undefined;
}

export interface AddressRecord {
  id?: string;
  street_number?: string | null | undefined;
  street_name?: string | null | undefined;
  unit_number?: string | null | undefined;
  latitude?: number | null | undefined;
  longitude?: number | null | undefined;
  postal_code?: string | null | undefined;
}

export interface CreatedAddress {
  data: AddressRecord;
  warnings: string[];
}

// VERIFIED 2026-12-23: the docs call latitude and longitude "required, nullable",
// but nulls get a 422. Aryeo wants BOTH coordinates or `unparsed_address`, a
// field the docs list only in responses.
//
// Given only text, Aryeo looks it up on a map and stores what the MAP says. A
// street it does not know (a new subdivision, say) came back with coordinates
// for the suburb and NO street number or name, still as a 201. So the result is
// compared with what was asked for, and put right if it differs.
export async function createAddress(
  env: AryeoApiEnv,
  input: AddressInput,
): Promise<CreatedAddress> {
  const typed = {
    street_number: input.street_number,
    street_name: input.street_name,
    city: input.city,
    country: input.country ?? DEFAULT_COUNTRY,
    ...(input.unit_number !== undefined ? { unit_number: input.unit_number } : {}),
    ...(input.suburb !== undefined ? { city_region: input.suburb } : {}),
    ...(input.region !== undefined ? { state_or_province: input.region } : {}),
    ...(input.postal_code !== undefined ? { postal_code: input.postal_code } : {}),
  };
  const created = await aryeoFetch<{ data?: AddressRecord }>(env, {
    method: "POST",
    path: "/addresses",
    body: {
      ...(input.latitude !== undefined && input.longitude !== undefined
        ? { latitude: input.latitude, longitude: input.longitude }
        : { unparsed_address: oneLine(input) }),
      ...typed,
    },
  });

  const record = created?.data ?? {};
  if (!record.id || addressKey(record) === addressKey(input)) return { data: record, warnings: [] };

  // PATCHing it here is refused (403, verified 2026-12-23): an address can only be
  // edited once an order uses it. So save it again with the coordinates Aryeo
  // found, which skips the lookup. The first record is left unused.
  const latitude = input.latitude ?? record.latitude;
  const longitude = input.longitude ?? record.longitude;
  if (latitude != null && longitude != null) {
    const second = await aryeoFetch<{ data?: AddressRecord }>(env, {
      method: "POST",
      path: "/addresses",
      body: {
        latitude,
        longitude,
        ...(record.postal_code ? { postal_code: record.postal_code } : {}),
        ...typed,
      },
    });
    if (second?.data?.id && addressKey(second.data) === addressKey(input)) {
      return {
        data: second.data,
        warnings: [
          "Aryeo's map did not recognise this exact address. It is saved as typed, but the map " +
            "pin is approximate, so check it in Aryeo.",
        ],
      };
    }
  }
  throw refuse(
    "Aryeo's map lookup changed this address and it could not be saved as typed. Check the " +
      "address with the user, or pass its latitude and longitude",
  );
}

function oneLine(input: AddressInput): string {
  const unit = input.unit_number ? `${input.unit_number}, ` : "";
  return [
    `${unit}${input.street_number} ${input.street_name}`,
    input.suburb,
    [input.city, input.postal_code].filter(Boolean).join(" "),
    input.country ?? DEFAULT_COUNTRY,
  ]
    .filter(Boolean)
    .join(", ");
}

export async function getAddress(env: AryeoApiEnv, addressId: string): Promise<AddressRecord> {
  const response = await aryeoFetch<{ data?: AddressRecord }>(env, {
    method: "GET",
    path: buildPath("/addresses/{addressId}", { addressId }),
  });
  return response?.data ?? {};
}

const STREET_TYPES: Record<string, string> = {
  road: "rd",
  street: "st",
  avenue: "ave",
  drive: "dr",
  place: "pl",
  terrace: "tce",
  crescent: "cres",
  lane: "ln",
  court: "ct",
  parade: "pde",
  highway: "hwy",
};

/**
 * A comparable form of a street address, or null when there is too little to
 * compare. The suburb is left out on purpose: live orders store it
 * inconsistently (sometimes as city, sometimes as city_region, sometimes blank).
 */
export function addressKey(address: AddressRecord | null | undefined): string | null {
  const clean = (value: string | null | undefined): string =>
    (value ?? "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const street = clean(address?.street_name)
    .split(" ")
    .map((word) => STREET_TYPES[word] ?? word)
    .join(" ");
  const number = clean(address?.street_number);
  if (!street || !number) return null;
  const unit = clean(address?.unit_number).replace(/^(unit|apartment|apt|flat)\s*/, "");
  return [unit, number, street].join("|");
}
