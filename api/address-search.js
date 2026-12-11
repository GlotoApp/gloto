const MIN_QUERY_LENGTH = 3;
const MAX_QUERY_LENGTH = 120;
const MAX_RESULTS = 10;
const PHOTON_REVERSE_URL = "https://photon.komoot.io/reverse";

const sendJson = (res, statusCode, body) => {
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  return res.status(statusCode).json(body);
};

const readCoordinate = (value, minimum, maximum) => {
  if (typeof value !== "string" || !value.trim()) return null;
  const coordinate = Number(value);
  if (
    !Number.isFinite(coordinate) ||
    coordinate < minimum ||
    coordinate > maximum
  ) {
    return undefined;
  }
  return coordinate;
};

const reverseAddressSearch = async (req, res) => {
  const latitudeValue = req.query?.lat;
  const longitudeValue = req.query?.lon;
  if (
    typeof latitudeValue !== "string" ||
    typeof longitudeValue !== "string"
  ) {
    return sendJson(res, 400, {
      error: "Debes enviar ambas coordenadas para buscar el lugar.",
    });
  }

  const latitude = readCoordinate(latitudeValue, -90, 90);
  const longitude = readCoordinate(longitudeValue, -180, 180);
  if (
    latitude === null ||
    longitude === null ||
    latitude === undefined ||
    longitude === undefined
  ) {
    return sendJson(res, 400, { error: "Las coordenadas no son válidas." });
  }

  const url = new URL(PHOTON_REVERSE_URL);
  url.searchParams.set("lat", String(latitude));
  url.searchParams.set("lon", String(longitude));
  url.searchParams.set("limit", "5");

  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "Gloto/1.0 (address suggestions)",
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    console.error("Photon no respondió a la consulta inversa:", error);
    return sendJson(res, 502, {
      error: "No se pudo buscar un lugar cercano a este punto.",
    });
  }

  if (!response.ok) {
    console.error("Photon respondió a la consulta inversa:", response.status);
    return sendJson(res, 502, {
      error: "No se pudo buscar un lugar cercano a este punto.",
    });
  }

  let result;
  try {
    result = await response.json();
  } catch (error) {
    console.error("Photon devolvió una respuesta inversa inválida:", error);
    return sendJson(res, 502, {
      error: "No se pudo interpretar el lugar de este punto.",
    });
  }

  if (!result || !Array.isArray(result.features)) {
    console.error("Photon devolvió resultados inversos inválidos.");
    return sendJson(res, 502, {
      error: "No se pudo interpretar el lugar de este punto.",
    });
  }

  res.setHeader(
    "Cache-Control",
    "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
  );
  return sendJson(res, 200, result);
};

export default async function addressSearchHandler(req, res) {
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return sendJson(res, 405, { error: "Método no permitido." });
  }

  if (req.query?.mode === "reverse") {
    return reverseAddressSearch(req, res);
  }
  const query = typeof req.query?.q === "string" ? req.query.q.trim() : "";
  if (req.query?.mode !== "explicit") {
    return sendJson(res, 400, {
      error: "La búsqueda debe solicitarse explícitamente.",
    });
  }
  if (query.length < MIN_QUERY_LENGTH || query.length > MAX_QUERY_LENGTH) {
    return sendJson(res, 400, {
      error: `La búsqueda debe tener entre ${MIN_QUERY_LENGTH} y ${MAX_QUERY_LENGTH} caracteres.`,
    });
  }

  const limitValue = req.query?.limit;
  const limit =
    limitValue === undefined || limitValue === ""
      ? MAX_RESULTS
      : Number(limitValue);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_RESULTS) {
    return sendJson(res, 400, {
      error: `La cantidad de resultados debe estar entre 1 y ${MAX_RESULTS}.`,
    });
  }

  const latitudeValue = req.query?.lat;
  const longitudeValue = req.query?.lon;
  if ((latitudeValue === undefined) !== (longitudeValue === undefined)) {
    return sendJson(res, 400, {
      error: "Debes enviar ambas coordenadas para priorizar resultados.",
    });
  }

  const latitude =
    latitudeValue === undefined
      ? null
      : readCoordinate(latitudeValue, -90, 90);
  const longitude =
    longitudeValue === undefined
      ? null
      : readCoordinate(longitudeValue, -180, 180);
  if (latitude === undefined || longitude === undefined) {
    return sendJson(res, 400, { error: "Las coordenadas no son válidas." });
  }

  const url = new URL("https://photon.komoot.io/api/");
  url.searchParams.set("q", query);
  url.searchParams.set("limit", String(limit));
  if (latitude !== null && longitude !== null) {
    url.searchParams.set("lat", String(latitude));
    url.searchParams.set("lon", String(longitude));
  }

  let response;
  try {
    response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "Accept-Language": "es",
        "User-Agent": "Gloto/1.0 (address suggestions)",
      },
      signal: AbortSignal.timeout(8000),
    });
  } catch (error) {
    console.error("Photon no respondió a la búsqueda de direcciones:", error);
    return sendJson(res, 502, {
      error: "La búsqueda de direcciones no está disponible.",
    });
  }

  if (!response.ok) {
    console.error("Photon respondió", response.status);
    return sendJson(res, 502, {
      error: "La búsqueda de direcciones no está disponible.",
    });
  }

  let result;
  try {
    result = await response.json();
  } catch (error) {
    console.error("Photon devolvió una respuesta inválida:", error);
    return sendJson(res, 502, {
      error: "No se pudo interpretar la búsqueda de direcciones.",
    });
  }

  if (!result || !Array.isArray(result.features)) {
    console.error("Photon devolvió una respuesta sin resultados válidos.");
    return sendJson(res, 502, {
      error: "No se pudo interpretar la búsqueda de direcciones.",
    });
  }

  res.setHeader(
    "Cache-Control",
    "public, max-age=60, s-maxage=60, stale-while-revalidate=300",
  );
  return sendJson(res, 200, result);
}
