import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const jsonResponse = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

const isSafePlaceName = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 1 &&
  value.trim().length <= 80 &&
  !/\d|#/.test(value) &&
  !/\b(calle|carrera|cra|transversal|transv|diagonal|avenida|av|cll)\b/i.test(
    value,
  );

const wait = (milliseconds: number) =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasServiceRole = (authorization: string | null) => {
  const token = authorization?.match(/^Bearer ([^\s]+)$/)?.[1];
  const payload = token?.split(".")[1];
  if (!payload) return false;

  try {
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(
      atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")),
    );
    return claims?.role === "service_role";
  } catch {
    return false;
  }
};

Deno.serve(async (request: Request) => {
  if (request.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }
  if (request.method !== "POST") {
    return jsonResponse(405, { error: "Método no permitido." });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceRoleKey) {
    console.error("Faltan secretos de Supabase para el backfill de barrios.");
    return jsonResponse(500, { error: "El servicio de sugerencias no está configurado." });
  }
  // Supabase's gateway verifies the JWT because verify_jwt is enabled for this function.
  if (!hasServiceRole(request.headers.get("authorization"))) {
    return jsonResponse(401, { error: "No autorizado." });
  }

  const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: state, error: stateError } = await adminClient
    .from("shared_delivery_address_backfill_state")
    .select("last_order_id, is_complete")
    .eq("id", true)
    .single();

  if (stateError) {
    console.error("No se pudo leer el estado del backfill:", stateError);
    return jsonResponse(500, { error: "No se pudo leer el progreso." });
  }
  if (state.is_complete) {
    return jsonResponse(200, {
      processed: 0,
      catalogued: 0,
      complete: true,
    });
  }

  const { data: orders, error: batchError } = await adminClient.rpc(
    "get_shared_delivery_address_backfill_batch",
    {
      p_after_order_id: state.last_order_id,
      p_limit: 10,
    },
  );
  if (batchError) {
    console.error("No se pudo leer el lote de órdenes:", batchError);
    return jsonResponse(500, { error: "No se pudo leer el lote de órdenes." });
  }
  if (!orders?.length) {
    const { error: completeError } = await adminClient
      .from("shared_delivery_place_backfill_state")
      .update({ is_complete: true, updated_at: new Date().toISOString() })
      .eq("id", true);
    if (completeError) {
      console.error("No se pudo cerrar el backfill:", completeError);
      return jsonResponse(500, { error: "No se pudo guardar el progreso." });
    }
    return jsonResponse(200, { processed: 0, catalogued: 0, complete: true });
  }

  let processed = 0;
  let catalogued = 0;
  for (const order of orders) {
    let hasRequestSlot = false;
    while (!hasRequestSlot) {
      const { data, error } = await adminClient.rpc(
        "reserve_nominatim_reverse_geocode_request",
      );
      if (error) {
        console.error("No se pudo reservar el límite de Nominatim:", error);
        return jsonResponse(500, { error: "No se pudo reservar la consulta." });
      }
      hasRequestSlot = Boolean(data);
      if (!hasRequestSlot) await wait(1100);
    }

    let response: Response;
    try {
      const url = new URL("https://nominatim.openstreetmap.org/reverse");
      url.searchParams.set("format", "jsonv2");
      url.searchParams.set("addressdetails", "1");
      url.searchParams.set("zoom", "18");
      url.searchParams.set("lat", String(order.latitude));
      url.searchParams.set("lon", String(order.longitude));
      response = await fetch(url, {
        headers: {
          Accept: "application/json",
          "Accept-Language": "es",
          "User-Agent": "Gloto/1.0 (https://github.com/GlotoApp/gloto)",
        },
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      console.error("Nominatim no respondió durante el backfill:", error);
      return jsonResponse(502, {
        error: "No se pudo consultar Nominatim; el progreso se conserva.",
        processed,
        catalogued,
        complete: false,
      });
    }

    if (!response.ok) {
      console.error("Nominatim respondió durante el backfill:", response.status);
      if (response.status === 429) {
        return jsonResponse(429, {
          error: "Nominatim pidió reducir el ritmo; inténtalo más tarde.",
          processed,
          catalogued,
          complete: false,
        });
      }
    } else {
      let result: unknown;
      try {
        result = await response.json();
      } catch (error) {
        console.error("Nominatim devolvió una respuesta inválida:", error);
      }

      const address = isRecord(result) ? result.address : null;
      const addressFields = isRecord(address) ? address : {};
      const neighborhood =
        addressFields.neighbourhood ||
        addressFields.suburb ||
        addressFields.quarter ||
        null;
      const city =
        addressFields.city ||
        addressFields.town ||
        addressFields.village ||
        addressFields.municipality ||
        null;

      if (
        isSafePlaceName(neighborhood) &&
        isSafePlaceName(city) &&
        neighborhood.trim().toLowerCase() !== city.trim().toLowerCase()
      ) {
        const { error: placeError } = await adminClient.rpc(
          "record_shared_delivery_place",
          { p_neighborhood: neighborhood, p_city: city },
        );
        if (placeError) {
          console.error("No se pudo guardar el barrio del backfill:", placeError);
          return jsonResponse(500, {
            error: "No se pudo guardar una sugerencia; el progreso se conserva.",
            processed,
            catalogued,
            complete: false,
          });
        }
        const { data: addressRecorded, error: addressError } =
          await adminClient.rpc(
            "record_shared_delivery_address_suggestion",
            {
              p_address: order.delivery_address,
              p_neighborhood: neighborhood,
              p_city: city,
            },
          );
        if (addressError) {
          console.error(
            "No se pudo guardar la dirección sugerida del backfill:",
            addressError,
          );
          return jsonResponse(500, {
            error: "No se pudo guardar la sugerencia; el progreso se conserva.",
            processed,
            catalogued,
            complete: false,
          });
        }
        if (addressRecorded) catalogued += 1;
      }
    }

    const { error: progressError } = await adminClient
      .from("shared_delivery_address_backfill_state")
      .update({
        last_order_id: order.order_id,
        updated_at: new Date().toISOString(),
      })
      .eq("id", true);
    if (progressError) {
      console.error("No se pudo guardar el progreso del backfill:", progressError);
      return jsonResponse(500, {
        error: "No se pudo guardar el progreso.",
        processed,
        catalogued,
        complete: false,
      });
    }
    processed += 1;
  }

  return jsonResponse(200, {
    processed,
    catalogued,
    complete: false,
  });
});
