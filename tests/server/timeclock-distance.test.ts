import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { osmAddress } from "../../server/lib/osm-address";
import { checkProjectDistance, PROJECT_RADIUS_MILES } from "../../server/timeclock/project-distance";

vi.mock("../../server/timeclock/db", () => ({ db: {} }));
vi.mock("../../server/lib/osm-address", () => ({ osmAddress: vi.fn() }));

const geocode = vi.fn<typeof fetch>();
const reverse = vi.mocked(osmAddress);
const point = { latitude: 40.02, longitude: -75.31 };
const logged = "17 Elm Road, Bryn Mawr, PA";
const entry = (house: number) => ({
  ...point, address: logged, project: { address: house + " Oak Street, Bryn Mawr, PA 19010" },
});
const match = (house: number) => ({
  matchedAddress: house + " OAK ST, BRYN MAWR, PA, 19010",
  coordinates: { x: point.longitude, y: point.latitude },
});
const lookup = (...items: unknown[]) => Response.json({ result: { addressMatches: items } });

beforeEach(() => {
  geocode.mockReset();
  reverse.mockReset();
  vi.stubGlobal("fetch", geocode);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("Timeclock project distance", () => {
  it("uses a quarter mile inclusive, deduplicates searches and never sends a worker's location to Census", async () => {
    expect(PROJECT_RADIUS_MILES).toBe(0.25);
    const row = entry(12);
    const north = (miles: number) => point.latitude + (miles * 1609.344 / 6371008.8) * 180 / Math.PI;
    geocode.mockResolvedValueOnce(lookup(match(12)));
    const result = await Promise.all([0, 0.20, 0.25, 0.25001].map(distance =>
      checkProjectDistance({ ...row, latitude: north(distance) })));
    expect(result.map(r => r.status)).toEqual(["near", "near", "near", "outside"]);
    expect(result[0].distanceMiles).toBe(0);
    expect(result[2].distanceMiles).toBeCloseTo(0.25, 10);
    expect(result[3].distanceMiles).toBeCloseTo(0.25001, 10);
    expect(result[2].address).toBe(row.project.address);
    expect(result.map(r => r.detectedAddress)).toEqual([logged, logged, logged, logged]);
    expect(result[3].address).toBe(logged);
    expect((await checkProjectDistance({ ...row, longitude: -75.32 })).status).toBe("outside");
    expect(geocode).toHaveBeenCalledTimes(1);
    const [url, options] = geocode.mock.calls[0];
    const request = new URL(String(url));
    expect(request.origin + request.pathname).toBe("https://geocoding.geo.census.gov/geocoder/locations/onelineaddress");
    expect(Object.fromEntries(request.searchParams)).toEqual({
      address: row.project.address, benchmark: "Public_AR_Current", format: "json",
    });
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    expect(options?.body).toBeUndefined();
    expect(reverse).not.toHaveBeenCalled();
  });

  it("replaces a copied project address with the actual location outside the radius", async () => {
    const row = { ...entry(15), address: "15 Oak St., Bryn Mawr, PA", longitude: -75.33 };
    geocode.mockResolvedValueOnce(lookup(match(15)));
    reverse.mockResolvedValueOnce({ house_number: "31", road: "Elm Rd", town: "Bryn Mawr", state: "PA", postcode: "19010" });
    const street = "31 Elm Rd, Bryn Mawr, PA 19010";
    expect(await checkProjectDistance(row)).toEqual({
      status: "outside", address: street, detectedAddress: street, distanceMiles: expect.any(Number),
    });
    expect(reverse).toHaveBeenCalledWith({}, row.latitude, row.longitude);
  });

  it("retains distance and outside status without a street if a reverse lookup fails or repeats the project", async () => {
    const row = { ...entry(16), address: null, longitude: -75.33 };
    geocode.mockResolvedValueOnce(lookup(match(16)));
    reverse.mockRejectedValueOnce(new Error("Rate limited")).mockResolvedValueOnce({ house_number: "16", road: "Oak St" });
    const expected = { status: "outside", distanceMiles: expect.any(Number), address: null, detectedAddress: null };
    expect(await checkProjectDistance(row)).toEqual(expected);
    expect(await checkProjectDistance(row)).toEqual(expected);
  });

  it("does not reverse geocode near check-ins or pass off a copied project street as detected", async () => {
    const row = entry(17);
    geocode.mockResolvedValueOnce(lookup(match(17)));
    for (const address of [null, row.project.address, "17 Oak St Bryn Mawr PA", "40.020000, -75.310000"]) {
      expect(await checkProjectDistance({ ...row, address })).toEqual({
        status: "near", address: row.project.address, detectedAddress: null, distanceMiles: 0,
      });
    }
    expect(reverse).not.toHaveBeenCalled();
  });

  it("never displays coordinate strings and recovers a missing street outside the radius", async () => {
    const row = { ...entry(18), longitude: -75.33, address: "40.020000, -75.330000" };
    geocode.mockResolvedValueOnce(lookup(match(18)));
    reverse.mockResolvedValueOnce({ road: "Elm Rd" }).mockResolvedValueOnce({ road: row.address });
    expect(await checkProjectDistance(row)).toEqual({
      status: "outside", address: "Elm Rd", detectedAddress: "Elm Rd", distanceMiles: expect.any(Number),
    });
    expect(await checkProjectDistance({ ...row, address: "GPS: " + row.address })).toEqual({
      status: "outside", address: null, detectedAddress: null, distanceMiles: expect.any(Number),
    });
    for (const address of [row.address, "GPS: 40,-75", "40°N, 75°W", "lat=40 lon=-75"]) {
      expect(await checkProjectDistance({ ...row, address, project: { address } })).toEqual({
        status: "unknown", address: null, detectedAddress: null, distanceMiles: null,
      });
    }
    expect(geocode).toHaveBeenCalledTimes(1);
    expect(reverse).toHaveBeenCalledTimes(2);
  });

  it("does not infer GPS for manual, incomplete or invalid entries", async () => {
    const row = entry(13);
    for (const patch of [{ isManual: true }, { project: null }, { project: { address: "Bryn Mawr, PA" } },
      { latitude: null }, { longitude: 181 }, { latitude: NaN }, { latitude: 0, longitude: 0 }]) {
      expect(await checkProjectDistance({ ...row, ...patch })).toEqual({
        status: "unknown", address: logged, distanceMiles: null, detectedAddress: "project" in patch ? logged : null,
      });
    }
    expect(geocode).not.toHaveBeenCalled();
    expect(reverse).not.toHaveBeenCalled();
  });

  it("rejects incomplete results, wrong street, ZIP, town, unit, city centroids and ambiguous matches", async () => {
    const candidates = [
      [], [match(99)], [{ ...match(22), matchedAddress: "22 Oak Ave, Bryn Mawr, PA, 19010" }],
      [{ ...match(23), matchedAddress: "23 Oak St, Bryn Mawr, PA, 19011" }],
      [{ ...match(24), matchedAddress: "24 Oak St, Rosemont, PA, 19010" }],
      [{ ...match(25), matchedAddress: "25 Oak St, Unit 4, Bryn Mawr, PA, 19010" }],
      [{ ...match(26), matchedAddress: "Bryn Mawr, PA, 19010" }], [match(27), match(27)],
      [{ ...match(28), coordinates: { y: 200, x: -75 } }],
    ];
    for (const [i, items] of candidates.entries()) {
      geocode.mockResolvedValueOnce(lookup(...items));
      expect(await checkProjectDistance(entry(20 + i))).toEqual({
        status: "unknown", address: logged, detectedAddress: logged, distanceMiles: null,
      });
    }
    expect(reverse).not.toHaveBeenCalled();
  });

  it("accepts a numbered street with a matching ZIP alone and rejects conflicting state codes", async () => {
    geocode.mockResolvedValueOnce(lookup(match(31))).mockResolvedValueOnce(lookup(match(32)));
    const row = { ...entry(31), project: { address: "31 Oak Street, 19010-3456" } };
    expect(await checkProjectDistance(row)).toEqual({
      status: "near", address: row.project.address, detectedAddress: logged, distanceMiles: 0,
    });
    const bad = { ...entry(32), project: { address: "32 Oak St, Bryn Mawr, DE 19010" } };
    expect((await checkProjectDistance(bad)).status).toBe("unknown");
  });

  it("fails closed on provider failure, retries after a short cache and accepts a matching project without ZIP", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const row = { ...entry(14), project: { address: "14 Oak Street, Bryn Mawr, Pennsylvania" } };
    geocode.mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(lookup(match(14)));
    expect((await checkProjectDistance(row)).status).toBe("unknown");
    expect((await checkProjectDistance(row)).status).toBe("unknown");
    vi.advanceTimersByTime(31_000);
    expect(await checkProjectDistance(row)).toEqual({
      status: "near", address: row.project.address, detectedAddress: logged, distanceMiles: 0,
    });
    expect(geocode).toHaveBeenCalledTimes(2);
  });
});
