import { UserError } from "./errors.ts";

export interface Rate {
  service: string;
  cents: number;
  days: number;
}

const CARRIER_URL = process.env.CARRIER_URL ?? "http://127.0.0.1:4100";

/** The carrier's prices for a parcel. */
export async function deliveryRates(postcode: string, grams: number): Promise<Rate[]> {
  const url = new URL("/rates", CARRIER_URL);
  url.searchParams.set("postcode", postcode);
  url.searchParams.set("grams", String(grams));
  let response: Response;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  } catch (error) {
    throw new UserError(502, `Delivery prices aren't available: the carrier didn't answer (${(error as Error).name}).`);
  }
  if (!response.ok) throw new UserError(502, `Delivery prices aren't available: the carrier answered ${response.status}.`);
  return (await response.json()) as Rate[];
}
