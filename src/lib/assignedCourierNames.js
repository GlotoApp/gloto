import { supabase } from "./supabaseClient";

export const loadAssignedCourierNames = async (orders, businessId) => {
  const assignedOrders = (orders || []).filter(
    (order) => String(order.delivery_status || "").toLowerCase() === "assigned",
  );
  const courierIds = [
    ...new Set(
      assignedOrders
        .map((order) => order.public_courier_id || order.delivery_courier_id)
        .filter(Boolean),
    ),
  ];

  if (courierIds.length === 0) return new Map();

  let employeeResult;
  let profileResult;
  try {
    [employeeResult, profileResult] = await Promise.all([
      supabase
        .from("employees")
        .select("auth_user_id, name")
        .eq("business_id", businessId)
        .ilike("area", "%domiciliario%")
        .in("auth_user_id", courierIds),
      supabase.from("profiles").select("id, full_name").in("id", courierIds),
    ]);
  } catch (error) {
    console.error("No se pudieron consultar nombres de domiciliarios:", error);
    return new Map(assignedOrders.map((order) => [order.id, ""]));
  }

  if (employeeResult.error) {
    console.error(
      "No se pudieron cargar los nombres de domiciliarios de la tienda:",
      employeeResult.error,
    );
  }
  if (profileResult.error) {
    console.error(
      "No se pudieron cargar los nombres de perfiles domiciliarios:",
      profileResult.error,
    );
  }

  const courierNames = new Map();
  (employeeResult.data || []).forEach((employee) => {
    const name = String(employee.name || "").trim();
    if (employee.auth_user_id && name) {
      courierNames.set(employee.auth_user_id, name);
    }
  });
  (profileResult.data || []).forEach((profile) => {
    const name = String(profile.full_name || "").trim();
    if (profile.id && name) courierNames.set(profile.id, name);
  });

  return new Map(
    assignedOrders.map((order) => {
      const courierId =
        order.public_courier_id || order.delivery_courier_id;
      return [order.id, courierNames.get(courierId) || ""];
    }),
  );
};
