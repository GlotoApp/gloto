import { supabase } from "./supabaseClient";

export const normalizePosCustomerPhone = (value) =>
  String(value ?? "").replace(/\D/g, "");

export const normalizePosCustomerSearch = (value) =>
  String(value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLocaleLowerCase("es-CO");

export const isPosConsumerFinal = (value) =>
  normalizePosCustomerSearch(value).trim() === "consumidor final";

export const searchPosOrderCustomers = async (businessId, customerName) => {
  const searchTerm = String(customerName ?? "").trim();
  if (!businessId || searchTerm.length < 2) return [];

  const { data, error } = await supabase
    .from("orders")
    .select(
      "id,customer_name,customer_phone,delivery_address,delivery_instructions,punto,metadata,created_at",
    )
    .eq("business_id", businessId)
    .ilike("customer_name", `%${searchTerm}%`)
    .order("created_at", { ascending: false })
    .limit(50);

  if (error) throw error;

  const suggestions = (data || [])
    .map((order) => {
      let metadata = order.metadata || {};
      if (typeof metadata === "string") {
        try {
          metadata = JSON.parse(metadata);
        } catch {
          metadata = {};
        }
      }

      const customer = metadata.cliente || {};
      const customerNameValue = order.customer_name || customer.nombre || "";
      if (!customerNameValue || isPosConsumerFinal(customerNameValue)) return null;

      const deliveryLocation =
        metadata.delivery_location || metadata.deliveryLocation || {};

      return {
        id: `order-${order.id}`,
        customer_name: customerNameValue,
        customer_phone: normalizePosCustomerPhone(
          order.customer_phone || customer.telefono,
        ),
        address: order.delivery_address || customer.direccion || "",
        reference_point:
          order.delivery_instructions ||
          customer.referencia ||
          metadata.referencia ||
          "",
        location_text: order.punto || customer.ubicacion || "",
        latitude: deliveryLocation.latitude ?? null,
        longitude: deliveryLocation.longitude ?? null,
      };
    })
    .filter(Boolean);

  const uniqueSuggestions = new Map();
  // La primera coincidencia conserva los datos de la orden más reciente.
  for (const customer of suggestions) {
    const key =
      normalizePosCustomerPhone(customer.customer_phone) ||
      `${normalizePosCustomerSearch(customer.customer_name)}|${normalizePosCustomerSearch(customer.address)}`;
    if (!uniqueSuggestions.has(key)) uniqueSuggestions.set(key, customer);
  }

  return Array.from(uniqueSuggestions.values()).slice(0, 8);
};
