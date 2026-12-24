export interface MapsPlace {
  lat: string;
  lng: string;
  title: string;
}

/**
 * The address that opens a place in the map app of this device, or null if there is no address
 * that surely works. The link on the page then keeps leading to a map on the web.
 *
 * Android gives a `geo:` link to the map app that the reader chose. Apple devices do not, so
 * they get the address that opens Apple Maps. On other systems a `geo:` link often does nothing.
 */
export function mapsUrl({ lat, lng, title }: MapsPlace, userAgent: string): string | null {
  const point = `${lat},${lng}`;
  if (/Android/.test(userAgent)) {
    // The label stands in parentheses, so it cannot hold any.
    const label = title.replace(/[()]/g, ' ').replace(/\s+/g, ' ').trim();
    return `geo:${point}?q=${point}(${encodeURIComponent(label)})`;
  }
  if (/Mac OS X/.test(userAgent))
    return `https://maps.apple.com/?ll=${point}&q=${encodeURIComponent(title)}`;
  return null;
}
