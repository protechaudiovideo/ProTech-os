// GPS capture for the clock-in form and the Time Change dialog, in one place (audit A-TCK-27: the app had the
// same code twice). Unchanged behaviour (TCK-013): high accuracy, a 5-second fallback, "Open in new tab for
// GPS" inside frames, and the street address from the coordinates.
import { reverseGeocode } from "@/pages/timeclock-app/lib/geocoding";

export type GpsStatus = "idle" | "loading" | "success" | "error" | "denied";

export interface GpsHandlers {
  setGpsStatus: (status: GpsStatus) => void;
  setGpsError: (error: string | null) => void;
  setGpsCoords: (coords: { latitude: number; longitude: number }) => void;
  setAddressLoading: (loading: boolean) => void;
  onAddress: (address: string) => void;
}

export function requestGpsFix(h: GpsHandlers) {
  if (!navigator.geolocation) {
    h.setGpsStatus("error");
    h.setGpsError("GPS not supported");
    return;
  }

  // Check if we're in an iframe which blocks geolocation
  const isInIframe = window.self !== window.top;

  h.setGpsStatus("loading");
  h.setGpsError(null);

  // Track if we got a response to avoid setting state after component update
  let gotResponse = false;

  // Set a timeout in case geolocation silently fails in iframe
  const timeoutId = setTimeout(() => {
    if (!gotResponse) {
      gotResponse = true;
      h.setGpsStatus("error");
      h.setGpsError(isInIframe ? "Open in new tab for GPS" : "Location timeout");
    }
  }, 5000);

  navigator.geolocation.getCurrentPosition(
    (position) => {
      if (gotResponse) return;
      gotResponse = true;
      clearTimeout(timeoutId);
      const coords = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude,
      };
      h.setGpsCoords(coords);
      h.setGpsStatus("success");

      h.setAddressLoading(true);
      reverseGeocode(coords.latitude, coords.longitude)
        .then((result) => {
          if (result.address) h.onAddress(result.address);
        })
        .finally(() => {
          h.setAddressLoading(false);
        });
    },
    (error) => {
      if (gotResponse) return;
      gotResponse = true;
      clearTimeout(timeoutId);
      if (error.code === error.PERMISSION_DENIED) {
        h.setGpsStatus("denied");
        h.setGpsError(isInIframe ? "Open in new tab for GPS" : "Location access denied");
      } else if (error.code === error.POSITION_UNAVAILABLE) {
        h.setGpsStatus("error");
        h.setGpsError("Location unavailable");
      } else {
        h.setGpsStatus("error");
        h.setGpsError(isInIframe ? "Open in new tab for GPS" : "Could not get location");
      }
    },
    {
      enableHighAccuracy: true,
      timeout: 10000,
      maximumAge: 60000,
    }
  );
}
