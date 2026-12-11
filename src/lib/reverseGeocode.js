import { getDeliveryPlaceFromFeature } from "./deliveryPlaceCatalog";

const addressCache = new Map();
const CACHE_DURATION_MS = 14 * 24 * 60 * 60 * 1000;

const getPhotonAddressLabel = (properties = {}) => {
  const deliveryPlace = getDeliveryPlaceFromFeature(properties);
  const street = [properties.street, properties.housenumber]
    .filter((part) => typeof part === "string" && part.trim())
    .join(" ");
  const parts = [
    deliveryPlace?.neighborhood,
    deliveryPlace?.city,
    street,
    properties.name,
    properties.neighbourhood,
    properties.district,
    properties.suburb,
    properties.quarter,
    properties.city,
    properties.state,
    properties.country,
  ].filter((part) => typeof part === "string" && part.trim());

  return parts
    .filter(
      (part, index, values) =>
        values.findIndex(
          (value) => value.toLowerCase() === part.toLowerCase(),
        ) === index,
    )
    .join(", ");
};

export async function reverseGeocodePlaceCoordinates(
  { latitude, longitude },
  signal,
) {
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    throw new TypeError("Las coordenadas no son válidas.");
  }

  const cacheLatitude = Number(latitude.toFixed(5));
  const cacheLongitude = Number(longitude.toFixed(5));
  const cacheKey = `${cacheLatitude},${cacheLongitude}`;
  const cachedAddress = addressCache.get(cacheKey);
  if (cachedAddress && cachedAddress.expiresAt > Date.now()) {
    return {
      label: cachedAddress.label,
      deliveryPlace: cachedAddress.deliveryPlace,
    };
  }
  if (cachedAddress) addressCache.delete(cacheKey);

  const params = new URLSearchParams({
    mode: "reverse",
    lat: String(cacheLatitude),
    lon: String(cacheLongitude),
  });
  const response = await fetch(`/api/address-search?${params}`, { signal });
  if (!response.ok) {
    throw new Error(`La búsqueda inversa respondió ${response.status}.`);
  }

  const result = await response.json();
  const features = Array.isArray(result?.features) ? result.features : [];
  const feature =
    features.find((item) => getDeliveryPlaceFromFeature(item.properties)) ||
    features[0];
  if (!feature) {
    throw new Error("No se encontró un lugar para estas coordenadas.");
  }

  const label = getPhotonAddressLabel(feature.properties);
  if (!label) {
    throw new Error("No se encontró una dirección para este punto.");
  }

  const deliveryPlace = getDeliveryPlaceFromFeature(feature.properties);
  addressCache.set(cacheKey, {
    label,
    deliveryPlace,
    expiresAt: Date.now() + CACHE_DURATION_MS,
  });
  return { label, deliveryPlace };
}

export async function reverseGeocodeCoordinates(point, signal) {
  const result = await reverseGeocodePlaceCoordinates(point, signal);
  return result.label;
}
