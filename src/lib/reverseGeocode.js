import { supabase } from "./supabaseClient";
import { normalizeDeliveryPlace } from "./deliveryPlaceCatalog";

const addressCache = new Map();
const CACHE_DURATION_MS = 14 * 24 * 60 * 60 * 1000;

const isRecord = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const getAddressLabel = (result) => {
  const address = isRecord(result.address) ? result.address : {};
  const street = [
    address.road || address.pedestrian || address.residential,
    address.house_number,
  ]
    .filter((part) => typeof part === "string" && Boolean(part))
    .join(" ");
  const locality = [
    address.neighbourhood,
    address.suburb,
    address.quarter,
    address.city_district,
    address.city || address.town || address.village || address.municipality,
    address.state_district,
    address.state,
    address.country,
  ].filter((part) => typeof part === "string" && Boolean(part));
  const labelParts = [];

  for (const part of [street, ...locality]) {
    if (
      part &&
      !labelParts.some(
        (value) => value.toLocaleLowerCase() === part.toLocaleLowerCase(),
      )
    ) {
      labelParts.push(part);
    }
  }

  return (
    labelParts.join(", ") ||
    (typeof result.display_name === "string" ? result.display_name.trim() : "")
  );
};

const getDeliveryPlace = (result) => {
  const address = isRecord(result.address) ? result.address : {};
  return normalizeDeliveryPlace({
    neighborhood:
      address.neighbourhood || address.suburb || address.quarter || null,
    city:
      address.city ||
      address.town ||
      address.village ||
      address.municipality ||
      null,
  });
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

  const { data, error } = await supabase.functions.invoke("reverse-geocode", {
    body: { latitude: cacheLatitude, longitude: cacheLongitude },
    signal,
    timeout: 10_000,
  });
  if (error) throw error;

  const label = typeof data?.label === "string" ? data.label.trim() : "";
  if (label) {
    const deliveryPlace = normalizeDeliveryPlace(data?.deliveryPlace || {});
    addressCache.set(cacheKey, {
      label,
      deliveryPlace,
      expiresAt: Date.now() + CACHE_DURATION_MS,
    });
    return { label, deliveryPlace };
  }
  if (data?.lookupOnClient !== true) {
    throw new Error("No se encontró una dirección para este punto.");
  }

  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("lat", String(cacheLatitude));
  url.searchParams.set("lon", String(cacheLongitude));
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("zoom", "18");
  url.searchParams.set("accept-language", "es");

  const requestController = new AbortController();
  const abortRequest = () => requestController.abort();
  if (signal?.aborted) {
    abortRequest();
  } else {
    signal?.addEventListener("abort", abortRequest, { once: true });
  }
  const timeoutId = setTimeout(abortRequest, 8000);

  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "Accept-Language": "es",
      },
      signal: requestController.signal,
    });
  } finally {
    clearTimeout(timeoutId);
    signal?.removeEventListener("abort", abortRequest);
  }

  if (!response.ok) {
    throw new Error(`El servicio de direcciones respondió ${response.status}.`);
  }

  const result = await response.json();
  if (!isRecord(result)) {
    throw new Error("No se pudo interpretar la dirección del punto.");
  }

  const resolvedLabel = getAddressLabel(result);
  if (!resolvedLabel) {
    throw new Error("No se encontró una dirección para este punto.");
  }

  const deliveryPlace = getDeliveryPlace(result);
  addressCache.set(cacheKey, {
    label: resolvedLabel,
    deliveryPlace,
    expiresAt: Date.now() + CACHE_DURATION_MS,
  });
  return { label: resolvedLabel, deliveryPlace };
}

export async function reverseGeocodeCoordinates(point, signal) {
  const result = await reverseGeocodePlaceCoordinates(point, signal);
  return result.label;
}
