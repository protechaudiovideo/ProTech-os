export interface Coordinates {
  latitude: number;
  longitude: number;
}

export interface GooglePlaceSuggestion {
  placePrediction?: {
    placeId?: string;
    text?: { text?: string };
  };
}

export function parseCoordinates(
  latitude: unknown,
  longitude: unknown,
): Coordinates | undefined {
  if (typeof latitude !== "string" || typeof longitude !== "string") return undefined;

  const parsedLatitude = Number(latitude);
  const parsedLongitude = Number(longitude);
  if (
    !Number.isFinite(parsedLatitude) ||
    !Number.isFinite(parsedLongitude) ||
    parsedLatitude < -90 ||
    parsedLatitude > 90 ||
    parsedLongitude < -180 ||
    parsedLongitude > 180
  ) {
    return undefined;
  }

  return { latitude: parsedLatitude, longitude: parsedLongitude };
}

export function buildPlacesAutocompleteRequest(input: string, coords?: Coordinates) {
  return {
    input,
    includedPrimaryTypes: ["street_address", "premise", "subpremise"],
    includedRegionCodes: ["us"],
    ...(coords ? {
      locationBias: {
        circle: {
          center: coords,
          radius: 50000,
        },
      },
    } : {}),
  };
}

export function normalizePlaceSuggestions(data: unknown) {
  if (!data || typeof data !== "object") return [];
  const suggestions = (data as { suggestions?: unknown }).suggestions;
  if (!Array.isArray(suggestions)) return [];

  return (suggestions as GooglePlaceSuggestion[])
    .map(({ placePrediction }) => {
      const address = placePrediction?.text?.text?.trim();
      if (!address) return null;
      return {
        displayName: address,
        formattedAddress: address,
        placeId: placePrediction?.placeId || "",
        latitude: 0,
        longitude: 0,
      };
    })
    .filter((result): result is NonNullable<typeof result> => result !== null)
    .slice(0, 5);
}