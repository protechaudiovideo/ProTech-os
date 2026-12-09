import assert from "node:assert/strict";
import { test } from "vitest";
import {
  buildPlacesAutocompleteRequest,
  normalizePlaceSuggestions,
  parseCoordinates,
} from "../../../server/timeclock/address-geocoding";

test("address autocomplete adds valid GPS location bias", () => {
  const coords = parseCoordinates("40.7128", "-74.006");
  assert.deepEqual(coords, { latitude: 40.7128, longitude: -74.006 });
  assert.deepEqual(buildPlacesAutocompleteRequest("123 Main", coords).locationBias, {
    circle: {
      center: coords,
      radius: 50000,
    },
  });
});

test("address autocomplete rejects malformed and out-of-range coordinates", () => {
  assert.equal(parseCoordinates("NaN", "-74"), undefined);
  assert.equal(parseCoordinates("91", "-74"), undefined);
  assert.equal(parseCoordinates("40", "-181"), undefined);
  assert.equal(parseCoordinates("40", undefined), undefined);
});

test("address autocomplete safely normalizes provider suggestions", () => {
  assert.deepEqual(normalizePlaceSuggestions({
    suggestions: [
      { placePrediction: { placeId: "one", text: { text: " 123 Main St " } } },
      { queryPrediction: { text: { text: "ignored" } } },
    ],
  }), [{
    displayName: "123 Main St",
    formattedAddress: "123 Main St",
    placeId: "one",
    latitude: 0,
    longitude: 0,
  }]);
  assert.deepEqual(normalizePlaceSuggestions({ unexpected: true }), []);
});