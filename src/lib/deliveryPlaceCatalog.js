const CACHE_DURATION_MS = 15 * 60 * 1000;
const MAX_CATALOG_ENTRIES = 1000;
const MAX_SUGGESTIONS = 5;

let cachedCatalog = null;
let catalogExpiresAt = 0;
let catalogRequest = null;

const normalizeText = (value) =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");

const isSafePlaceName = (value) =>
  typeof value === "string" &&
  value.trim().length > 1 &&
  value.trim().length <= 80 &&
  !/\d|#/.test(value) &&
  !/\b(calle|carrera|cra|cr|transversal|transv|diagonal|avenida|av|cll)\b/i.test(
    value,
  );

export const normalizeDeliveryPlace = (place = {}) => {
  const neighborhood = place.neighborhood;
  const city = place.city;
  if (!isSafePlaceName(neighborhood) || !isSafePlaceName(city)) return null;
  if (normalizeText(neighborhood) === normalizeText(city)) return null;

  return {
    neighborhood: neighborhood.trim().replace(/\s+/g, " "),
    city: city.trim().replace(/\s+/g, " "),
  };
};

export const getDeliveryPlaceFromFeature = (properties = {}) => {
  const placeTypes = ["neighbourhood", "suburb", "quarter"];
  if (
    properties.osm_key !== "place" ||
    !placeTypes.includes(properties.osm_value)
  ) {
    return null;
  }

  const neighborhood =
    properties.neighbourhood ||
    properties.suburb ||
    properties.quarter ||
    properties.name;
  const city =
    properties.city ||
    properties.town ||
    properties.village ||
    properties.municipality;

  return normalizeDeliveryPlace({ neighborhood, city });
};

export const loadDeliveryPlaceCatalog = async (supabase) => {
  if (cachedCatalog && Date.now() < catalogExpiresAt) return cachedCatalog;
  if (catalogRequest) return catalogRequest;

  catalogRequest = (async () => {
    const [addressResult, placeResult] = await Promise.all([
      supabase
        .from("shared_delivery_address_suggestions")
        .select("address_hint, neighborhood, city, usage_count")
        .order("usage_count", { ascending: false })
        .limit(MAX_CATALOG_ENTRIES),
      supabase
        .from("shared_delivery_place_suggestions")
        .select("neighborhood, city, usage_count")
        .order("usage_count", { ascending: false })
        .order("neighborhood", { ascending: true })
        .limit(MAX_CATALOG_ENTRIES),
    ]);

    if (addressResult.error) throw addressResult.error;
    if (placeResult.error) throw placeResult.error;

    cachedCatalog = [
      ...(addressResult.data || []),
      ...(placeResult.data || []).map((place) => ({
        ...place,
        address_hint: null,
      })),
    ];
    catalogExpiresAt = Date.now() + CACHE_DURATION_MS;
    return cachedCatalog;
  })();

  try {
    return await catalogRequest;
  } finally {
    catalogRequest = null;
  }
};

export const filterDeliveryPlaceCatalog = (catalog, query) => {
  const normalizedQuery = normalizeText(query);
  if (normalizedQuery.length < 2) return [];

  return (catalog || [])
    .map((place) => ({
      ...place,
      normalizedAddressHint: normalizeText(place.address_hint),
      normalizedNeighborhood: normalizeText(place.neighborhood),
      normalizedCity: normalizeText(place.city),
    }))
    .filter(
      (place) =>
        place.normalizedAddressHint.startsWith(normalizedQuery) ||
        place.normalizedAddressHint
          .split(" ")
          .some((word) => word.startsWith(normalizedQuery)) ||
        place.normalizedNeighborhood.startsWith(normalizedQuery) ||
        place.normalizedNeighborhood
          .split(" ")
          .some((word) => word.startsWith(normalizedQuery)),
    )
    .sort((first, second) => {
      const firstStartsWith = first.normalizedNeighborhood.startsWith(
        normalizedQuery,
      );
      const secondStartsWith = second.normalizedNeighborhood.startsWith(
        normalizedQuery,
      );
      return (
        Number(
          second.normalizedAddressHint.startsWith(normalizedQuery),
        ) -
          Number(first.normalizedAddressHint.startsWith(normalizedQuery)) ||
        Number(secondStartsWith) - Number(firstStartsWith) ||
        Number(second.usage_count || 0) - Number(first.usage_count || 0) ||
        first.normalizedAddressHint.localeCompare(
          second.normalizedAddressHint,
        ) ||
        first.normalizedNeighborhood.localeCompare(
          second.normalizedNeighborhood,
        )
      );
    })
    .slice(0, MAX_SUGGESTIONS)
    .map(({ address_hint, neighborhood, city, usage_count }) => ({
      addressHint: address_hint || "",
      neighborhood,
      city,
      usageCount: usage_count || 0,
      label: address_hint
        ? `${address_hint}, ${neighborhood}, ${city}`
        : `${neighborhood}, ${city}`,
    }));
};

export const addressContainsDeliveryPlace = (address, place) => {
  if (!place) return false;
  const normalizedAddress = normalizeText(address);
  return (
    normalizedAddress.includes(normalizeText(place.neighborhood)) &&
    normalizedAddress.includes(normalizeText(place.city))
  );
};

export const resolveDeliveryPlaceCoordinates = async (
  place,
  origin,
  signal,
) => {
  const params = new URLSearchParams({
    q: [
      place.addressHint || place.address_hint,
      place.neighborhood,
      place.city,
    ]
      .filter(Boolean)
      .join(", "),
    limit: "5",
    mode: "explicit",
  });
  if (origin) {
    params.set("lat", String(origin.latitude));
    params.set("lon", String(origin.longitude));
  }

  const response = await fetch(`/api/address-search?${params}`, { signal });
  if (!response.ok) {
    throw new Error(`La búsqueda de direcciones respondió ${response.status}.`);
  }

  const result = await response.json();
  const expectedNeighborhood = normalizeText(place.neighborhood);
  const expectedCity = normalizeText(place.city);
  const features = result.features || [];
  const matches = features.filter((feature) => {
    const suggestion = getDeliveryPlaceFromFeature(feature.properties);
    return (
      suggestion &&
      normalizeText(suggestion.neighborhood) === expectedNeighborhood &&
      normalizeText(suggestion.city) === expectedCity
    );
  });

  return matches[0] || null;
};
