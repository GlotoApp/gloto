export const KITCHEN_DELIVERY_FILTERS_STORAGE_KEY =
  "gloto:cocina:filtros-entrega:v1";

export const DEFAULT_KITCHEN_DELIVERY_FILTERS = {
  pickup: true,
  point: true,
  table: true,
  delivery: true,
};

export const loadKitchenDeliveryFilters = () => {
  if (typeof window === "undefined") {
    return { ...DEFAULT_KITCHEN_DELIVERY_FILTERS };
  }

  try {
    const savedFilters = window.localStorage.getItem(
      KITCHEN_DELIVERY_FILTERS_STORAGE_KEY,
    );
    if (!savedFilters) return { ...DEFAULT_KITCHEN_DELIVERY_FILTERS };

    const parsedFilters = JSON.parse(savedFilters);
    if (!parsedFilters || typeof parsedFilters !== "object") {
      return { ...DEFAULT_KITCHEN_DELIVERY_FILTERS };
    }

    return Object.fromEntries(
      Object.keys(DEFAULT_KITCHEN_DELIVERY_FILTERS).map((key) => [
        key,
        typeof parsedFilters[key] === "boolean"
          ? parsedFilters[key]
          : DEFAULT_KITCHEN_DELIVERY_FILTERS[key],
      ]),
    );
  } catch (error) {
    console.error("Error cargando filtros locales de cocina:", error);
    return { ...DEFAULT_KITCHEN_DELIVERY_FILTERS };
  }
};

export const normalizeKitchenDeliveryType = (order) => {
  const metadataMethod = order.metadata?.metodoEntrega;
  const type = String(
    metadataMethod || order.order_type || "pickup",
  ).toLowerCase();

  if (["delivery", "domicilio"].includes(type)) return "delivery";
  if (["pickup", "recoger"].includes(type)) return "pickup";
  if (["table", "mesa"].includes(type)) return "table";
  if (["point", "punto", "en_punto", "in_point"].includes(type)) {
    return "point";
  }
  return "table";
};
