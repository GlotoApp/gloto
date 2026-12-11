import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (
  status: number,
  body: Record<string, unknown>,
  extraHeaders: Record<string, string> = {},
) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      ...corsHeaders,
      "Content-Type": "application/json",
      ...extraHeaders,
    },
  });

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isSafePlaceName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 1 &&
  value.trim().length <= 80 &&
  !/\d|#/.test(value) &&
  !/\b(calle|carrera|cra|transversal|transv|diagonal|avenida|av|cll)\b/i.test(
    value,
  );

const getDeliveryPlace = (address: Record<string, unknown>) => {
  const neighborhood =
    address.neighbourhood || address.suburb || address.quarter;
  const city =
    address.city ||
    address.town ||
    address.village ||
    address.municipality;
  if (
    !isSafePlaceName(neighborhood) ||
    !isSafePlaceName(city) ||
    neighborhood.trim().toLowerCase() === city.trim().toLowerCase()
  ) {
    return null;
  }
  return {
    neighborhood: neighborhood.trim().replace(/\s+/g, " "),
    city: city.trim().replace(/\s+/g, " "),
  };
};

const getAddressLabel = (result: Record<string, unknown>) => {
  const address = isRecord(result.address) ? result.address : {};
  const street = [
    address.road || address.pedestrian || address.residential,
    address.house_number,
  ]
    .filter(
      (part): part is string => typeof part === "string" && Boolean(part),
    )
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
  ].filter(
    (part): part is string => typeof part === "string" && Boolean(part),
  );
  const labelParts: string[] = [];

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

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Método no permitido." });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(400, { error: "La solicitud no contiene JSON válido." });
  }
  if (!isRecord(body)) {
    return jsonResponse(400, { error: "Las coordenadas no son válidas." });
  }

  const latitude = body.latitude;
  const longitude = body.longitude;
  if (
    typeof latitude !== "number" ||
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    typeof longitude !== "number" ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    return jsonResponse(400, { error: "Las coordenadas no son válidas." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Faltan secretos de Supabase para geocodificar el punto.");
    return jsonResponse(500, { error: "El servicio de direcciones no está configurado." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const cacheLatitude = Number(latitude.toFixed(5));
  const cacheLongitude = Number(longitude.toFixed(5));
  const { data: cachedAddress, error: cacheReadError } = await adminClient
    .from("reverse_geocode_cache")
    .select("address_label, neighborhood, city")
    .eq("latitude", cacheLatitude)
    .eq("longitude", cacheLongitude)
    .gt("expires_at", new Date().toISOString())
    .maybeSingle();

  if (cacheReadError) {
    console.error("No se pudo consultar la caché de direcciones:", cacheReadError);
    return jsonResponse(500, { error: "No se pudo consultar la dirección." });
  }
  if (typeof cachedAddress?.address_label === "string") {
    return jsonResponse(200, {
      label: cachedAddress.address_label,
      deliveryPlace: getDeliveryPlace({
        neighbourhood: cachedAddress.neighborhood,
        city: cachedAddress.city,
      }),
      cached: true,
    });
  }

  const { data: hasRequestSlot, error: rateLimitError } = await adminClient.rpc(
    "reserve_nominatim_reverse_geocode_request",
  );
  if (rateLimitError) {
    console.error("No se pudo reservar el límite de Nominatim:", rateLimitError);
    return jsonResponse(500, { error: "No se pudo consultar la dirección." });
  }
  if (!hasRequestSlot) {
    return jsonResponse(
      429,
      { error: "Espera un momento antes de volver a buscar la dirección." },
      { "Retry-After": "1" },
    );
  }

  const url = new URL("https://nominatim.openstreetmap.org/reverse");
  url.searchParams.set("lat", String(cacheLatitude));
  url.searchParams.set("lon", String(cacheLongitude));
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("addressdetails", "1");
  url.searchParams.set("zoom", "18");
  url.searchParams.set("accept-language", "es");

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "Accept-Language": "es",
        "User-Agent": "Gloto/1.0 (https://github.com/GlotoApp/gloto)",
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    console.error("Nominatim no respondió a la consulta inversa.");
    return jsonResponse(502, {
      error: "No se pudo consultar la dirección de este punto.",
    });
  }

  if (!response.ok) {
    console.error("Nominatim respondió a la consulta inversa:", response.status);
    if (response.status === 429) {
      return jsonResponse(
        429,
        { error: "Espera un momento antes de volver a buscar la dirección." },
        { "Retry-After": "1" },
      );
    }
    return jsonResponse(502, {
      error: "No se pudo consultar la dirección de este punto.",
    });
  }

  let result: unknown;
  try {
    result = await response.json();
  } catch {
    console.error("Nominatim devolvió una respuesta inválida.");
    return jsonResponse(502, {
      error: "No se pudo interpretar la dirección del punto.",
    });
  }
  if (!isRecord(result)) {
    console.error("Nominatim devolvió una respuesta sin dirección válida.");
    return jsonResponse(502, {
      error: "No se pudo interpretar la dirección del punto.",
    });
  }

  const label = getAddressLabel(result);
  if (!label) {
    return jsonResponse(404, { error: "No se encontró una dirección." });
  }

  const deliveryPlace = getDeliveryPlace(
    isRecord(result.address) ? result.address : {},
  );
  const { error: cacheWriteError } = await adminClient
    .from("reverse_geocode_cache")
    .upsert({
      latitude: cacheLatitude,
      longitude: cacheLongitude,
      address_label: label,
      neighborhood: deliveryPlace?.neighborhood || null,
      city: deliveryPlace?.city || null,
      expires_at: new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString(),
    });
  if (cacheWriteError) {
    console.error("No se pudo guardar la caché inversa:", cacheWriteError);
  }

  return jsonResponse(200, {
    label,
    deliveryPlace,
    cached: false,
  });
});
