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
    .select("address_label")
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

  return jsonResponse(200, {
    lookupOnClient: true,
    latitude: cacheLatitude,
    longitude: cacheLongitude,
  });
});
