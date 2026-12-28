/** Use the device's current position, with a route preview if navigation is unavailable. */
export function directionsUrl(address: string) {
  const destination = encodeURIComponent(address.trim().replace(/\s*\n\s*/g, ', '));
  return `https://www.google.com/maps/dir/?api=1&destination=${destination}&travelmode=driving&dir_action=navigate`;
}
