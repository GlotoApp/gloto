import React, { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence, LayoutGroup } from "framer-motion";
import {
  Clock,
  Flame,
  CheckCircle2,
  ArrowLeft,
  ChevronRight,
  Monitor,
  Hash,
  Printer,
  FileText,
  Volume2,
  X,
  MoreVertical,
  ExternalLink,
} from "lucide-react";
import { useNavigate } from "react-router-dom";
import { supabase } from "../../src/lib/supabaseClient";
import { useAuth } from "../../src/components/AuthContext";
import { getEnabledDeliveryMethods } from "../../src/lib/deliveryMethods";
import SubLoading from "./SubLoading";
import {
  getKitchenOptionExtraPrice,
  getKitchenOptionLabel,
  groupKitchenOptions,
  printKitchenComanda,
  printKitchenComandas,
} from "./KitchenComanda";
import { printOrderInvoice } from "./OrderInvoice";

const normalizeDeliveryType = (order) => {
  const metadataMethod = order.metadata?.metodoEntrega;
  const type = String(
    metadataMethod || order.order_type || "pickup",
  ).toLowerCase();

  if (["delivery", "domicilio"].includes(type)) return "delivery";
  if (["pickup", "recoger"].includes(type)) return "pickup";
  if (["table", "mesa"].includes(type)) return "table";
  if (["point", "punto", "en_punto", "in_point"].includes(type)) return "point";
  return "table";
};

const normalizeKitchenStatus = (status) => {
  if (
    ["pending", "confirmed", "nuevos", "pendiente", "confirmado"].includes(
      status,
    )
  ) {
    return "nuevos";
  }
  if (["preparing", "preparando"].includes(status)) return "preparando";
  if (["ready", "complete", "completado", "listo"].includes(status)) {
    return "listo";
  }
  return null;
};

const getOrderMetadata = (order) => {
  if (order.metadata && typeof order.metadata === "object") {
    return order.metadata;
  }
  if (typeof order.metadata !== "string") return {};

  try {
    const metadata = JSON.parse(order.metadata);
    return metadata && typeof metadata === "object" ? metadata : {};
  } catch (error) {
    console.error(`Error leyendo los datos de la orden ${order.id}:`, error);
    return {};
  }
};

const mapOrderToInvoice = (order) => {
  const metadata = getOrderMetadata(order);
  const createdAt = order.created_at ? new Date(order.created_at) : null;

  return {
    id: order.id,
    numeroFactura:
      order.order_number || `ORD-${String(order.id).slice(0, 8).toUpperCase()}`,
    metodoEntrega: normalizeDeliveryType(order),
    horaIngreso: createdAt
      ? createdAt.toLocaleString("es-CO", {
          year: "numeric",
          month: "2-digit",
          day: "2-digit",
          hour: "2-digit",
          minute: "2-digit",
        })
      : "",
    cliente: order.customer_name || "Consumidor final",
    telefono: order.customer_phone || "",
    deliveryAddress: order.delivery_address || "",
    deliveryInstructions:
      order.delivery_instructions ||
      order.delivery_reference ||
      order.reference ||
      metadata.referencia ||
      metadata.reference ||
      "",
    deliveryMapLink: order.linkmaps || metadata.linkmaps || "",
    deliveryLocation: metadata.delivery_location || null,
    deliveryFee: Number(order.delivery_fee || 0),
    tipAmount: Number(order.tip_amount || 0),
    tipPercent: Number(metadata.tip_percent || 0),
    paymentMethods: Array.isArray(metadata.payment_methods)
      ? metadata.payment_methods
      : [],
    metodoPago: order.payment_method || "",
    mesa: order.mesa || "",
    punto: order.punto || "",
    observaciones: order.notes || "",
    items: (order.order_items || []).map((item) => ({
      ...item,
      quantity: Number(item.quantity || 0),
      unit_price: Number(item.unit_price || 0),
      init_price: item.init_price == null ? null : Number(item.init_price),
      options: Array.isArray(item.options) ? item.options : [],
      notes: item.notes || "",
    })),
  };
};

const mapOrderToKitchen = (
  order,
  optionPricesByProduct = {},
  unitsByProduct = {},
) => ({
  id: order.order_number || order.id,
  databaseId: order.id,
  cliente: order.customer_name || "Consumidor Final",
  hora: new Date(order.created_at).toLocaleTimeString("es-CO", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }),
  mesa: order.mesa || order.punto || order.metadata?.puntoRetiro || "-",
  minutos: Math.max(
    0,
    Math.floor((Date.now() - new Date(order.created_at).getTime()) / 60000),
  ),
  estado: normalizeKitchenStatus(
    String(order.status || "pending").toLowerCase(),
  ),
  tipoEntrega: normalizeDeliveryType(order),
  invoiceData: mapOrderToInvoice(order),
  prioridad: "normal",
  notasGenerales: order.notes || "",
  items: (order.order_items || []).map((item) => ({
    databaseId: item.id,
    batchId: item.order_batch_id || "legacy",
    batchSequence: Number(item.order_batches?.sequence_number || 0),
    qty: Number(item.quantity) || 0,
    unit:
      item.unit_name && String(item.unit_name).trim().toUpperCase() !== "UNIDAD"
        ? item.unit_name
        : unitsByProduct[item.product_id] || item.unit_name || "UNIDAD",
    delivered: Boolean(item.kitchen_dispatched),
    name: item.product_name || item.name || "Producto",
    cat: item.category || "",
    nota: item.notes || "",
    opciones: Array.isArray(item.options) ? item.options : [],
    initPrice: Number(item.init_price ?? item.price ?? item.unit_price ?? 0),
    price: Number(item.unit_price ?? item.price ?? item.init_price ?? 0),
  })),
});

export default function KitchenPanel() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState(0);
  const [timeUpdate, setTimeUpdate] = useState(0);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(false);
  const [businessLogoUrl, setBusinessLogoUrl] = useState("");
  const [invoiceBusiness, setInvoiceBusiness] = useState({
    name: "",
    logoUrl: "",
    address: "",
    phone: "",
  });
  const [enabledDeliveryMethods, setEnabledDeliveryMethods] = useState(
    getEnabledDeliveryMethods(),
  );
  const [soundModalOpen, setSoundModalOpen] = useState(false);
  const soundEnabledRef = useRef(false);
  const businessIdRef = useRef(null);
  const despachandoIds = useRef(new Set());
  const audioContextRef = useRef(null);
  const knownOrderIdsRef = useRef(new Set());
  const initializedOrdersRef = useRef(false);
  const recargaRealtimeRef = useRef(null);
  const ordenesLoadVersionRef = useRef(0);
  const optimisticStatusByOrderRef = useRef(new Map());

  const deliveryLabels = {
    table: { label: "Mesa", icon: "table_bar", color: "emerald" },
    pickup: { label: "Recoger", icon: "takeout_dining", color: "amber" },
    delivery: { label: "Domicilio", icon: "local_shipping", color: "fuchsia" },
    point: { label: "En Punto", icon: "location_on", color: "blue" },
  };

  const colorMap = {
    emerald: {
      bg: "bg-emerald-500/10",
      border: "border-emerald-500/30",
      text: "text-emerald-400",
      dot: "bg-emerald-400",
    },
    amber: {
      bg: "bg-amber-500/10",
      border: "border-amber-500/25",
      text: "text-amber-400",
      dot: "bg-amber-400",
    },
    fuchsia: {
      bg: "bg-fuchsia-500/10",
      border: "border-fuchsia-500/25",
      text: "text-fuchsia-400",
      dot: "bg-fuchsia-400",
    },
    blue: {
      bg: "bg-blue-500/10",
      border: "border-blue-500/30",
      text: "text-blue-400",
      dot: "bg-blue-400",
    },
    violet: {
      bg: "bg-violet-500/10",
      border: "border-violet-500/30",
      text: "text-violet-400",
      dot: "bg-violet-400",
    },
  };

  const [filtros, setFiltros] = useState({
    pickup: true,
    point: true,
    table: true,
    delivery: true,
  });

  const [ordenes, setOrdenes] = useState([]);
  const [pendingActionByOrder, setPendingActionByOrder] = useState({});
  const [selectionColumn, setSelectionColumn] = useState(null);
  const [selectedOrderIds, setSelectedOrderIds] = useState(() => new Set());
  const [openColumnMenu, setOpenColumnMenu] = useState(null);
  const [movingSelectedOrders, setMovingSelectedOrders] = useState(false);
  const [selectionError, setSelectionError] = useState("");

  const reproducirAlerta = () => {
    if (typeof window === "undefined") return;

    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;

    const audioContext = audioContextRef.current || new AudioContext();
    audioContextRef.current = audioContext;

    if (audioContext.state === "suspended") {
      audioContext.resume();
    }

    const ahora = audioContext.currentTime;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(660, ahora);
    gain.gain.setValueAtTime(0.0001, ahora);
    gain.gain.exponentialRampToValueAtTime(1, ahora + 0.03);
    gain.gain.setValueAtTime(1, ahora + 0.15);
    gain.gain.exponentialRampToValueAtTime(0.0001, ahora + 0.22);
    oscillator.frequency.setValueAtTime(784, ahora + 0.3);
    gain.gain.setValueAtTime(0.0001, ahora + 0.3);
    gain.gain.exponentialRampToValueAtTime(1, ahora + 0.33);
    gain.gain.setValueAtTime(1, ahora + 0.45);
    gain.gain.exponentialRampToValueAtTime(0.0001, ahora + 0.52);
    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start(ahora);
    oscillator.stop(ahora + 0.53);
  };

  const probarSonido = () => {
    reproducirAlerta();
  };

  const cambiarSonido = () => {
    const nextValue = !soundEnabledRef.current;
    soundEnabledRef.current = nextValue;
    setSoundEnabled(nextValue);

    guardarPreferenciaSonido(nextValue);
  };

  const guardarPreferenciaSonido = async (enabled) => {
    if (!businessIdRef.current) return;

    const { error } = await supabase
      .from("businesses")
      .update({ sound_enabled: enabled })
      .eq("id", businessIdRef.current);

    if (error) {
      console.error("Error guardando preferencia de sonido:", error);
    }
  };

  const cargarOrdenes = async () => {
    const loadVersion = ++ordenesLoadVersionRef.current;
    if (!user?.id) {
      optimisticStatusByOrderRef.current.clear();
      setOrdenes([]);
      setBusinessLogoUrl("");
      setInvoiceBusiness({ name: "", logoUrl: "", address: "", phone: "" });
      setLoadingOrders(false);
      return;
    }

    try {
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("business_id")
        .eq("id", user.id)
        .maybeSingle();

      if (loadVersion !== ordenesLoadVersionRef.current) return;
      if (profileError || !profile?.business_id) {
        optimisticStatusByOrderRef.current.clear();
        setOrdenes([]);
        setBusinessLogoUrl("");
        setInvoiceBusiness({ name: "", logoUrl: "", address: "", phone: "" });
        return;
      }
      businessIdRef.current = profile.business_id;

      const { data: businessInfo, error: businessInfoError } = await supabase
        .from("business_info")
        .select("delivery_methods, address, whatsapp_phone")
        .eq("business_id", profile.business_id)
        .maybeSingle();
      if (businessInfoError) throw businessInfoError;
      setEnabledDeliveryMethods(
        getEnabledDeliveryMethods(businessInfo?.delivery_methods),
      );

      const { data: business, error: businessError } = await supabase
        .from("businesses")
        .select("name, sound_enabled, logo_url")
        .eq("id", profile.business_id)
        .maybeSingle();

      if (businessError) {
        console.error("Error cargando preferencia de sonido:", businessError);
      } else {
        setBusinessLogoUrl(business?.logo_url || "");
        if (typeof business?.sound_enabled === "boolean") {
          soundEnabledRef.current = business.sound_enabled;
          setSoundEnabled(business.sound_enabled);
        }
      }
      setInvoiceBusiness({
        name: business?.name || "",
        logoUrl: business?.logo_url || "",
        address: businessInfo?.address || "",
        phone: businessInfo?.whatsapp_phone || "",
      });

      const { data, error } = await supabase
        .from("orders")
        .select(
          "*, order_items(*, order_batches(id, sequence_number, created_at))",
        )
        .eq("business_id", profile.business_id)
        .eq("is_reservation", false)
        .in("status", ["pending", "confirmed", "preparing", "complete"])
        .order("created_at", { ascending: true });

      if (error) throw error;
      if (loadVersion !== ordenesLoadVersionRef.current) return;
      const kitchenOrders = (data || []).filter((order) => {
        if (order.order_type !== "table") return true;
        if (order.table_status === null || order.table_status === undefined) {
          return true;
        }
        const tableStatus = String(order.table_status).trim().toLowerCase();
        return (
          tableStatus !== "" &&
          tableStatus !== "clean" &&
          tableStatus !== "limpia" &&
          tableStatus !== "cerrada"
        );
      });
      const productIds = [
        ...new Set(
          kitchenOrders.flatMap((order) =>
            (order.order_items || [])
              .map((item) => item.product_id)
              .filter(Boolean),
          ),
        ),
      ];
      const optionPricesByProduct = {};
      const unitsByProduct = {};
      if (productIds.length > 0) {
        const [
          { data: optionItems, error: optionItemsError },
          { data: products, error: productsError },
        ] = await Promise.all([
          supabase
            .from("products_items")
            .select("*")
            .in("product_id", productIds),
          supabase
            .from("products")
            .select("id, unit:units(name)")
            .in("id", productIds),
        ]);

        if (optionItemsError) {
          console.error(
            "Error cargando precios de variables:",
            optionItemsError,
          );
        }
        if (productsError) {
          console.error(
            "Error cargando unidades de productos para cocina:",
            productsError,
          );
          throw productsError;
        }

        (products || []).forEach((product) => {
          if (product.id && product.unit?.name) {
            unitsByProduct[product.id] = product.unit.name;
          }
        });

        (optionItems || []).forEach((option) => {
          const productId = option.product_id;
          const name = String(
            option.name || option.nombre || option.option_name || "",
          )
            .trim()
            .toLowerCase();
          if (!productId || !name) return;
          optionPricesByProduct[productId] ||= {};
          optionPricesByProduct[productId][name] = Number(
            option.precio_extra ??
              option.price_extra ??
              option.extra_price ??
              option.price ??
              0,
          );
        });
      }
      if (loadVersion !== ordenesLoadVersionRef.current) return;
      const nuevosPedidos = kitchenOrders.filter((order) => {
        const status = String(order.status || "").toLowerCase();
        return (
          ["pending", "confirmed"].includes(status) &&
          !knownOrderIdsRef.current.has(order.id)
        );
      });
      const orderIds = new Set(kitchenOrders.map((order) => order.id));
      knownOrderIdsRef.current = orderIds;
      if (
        initializedOrdersRef.current &&
        nuevosPedidos.length > 0 &&
        soundEnabledRef.current
      ) {
        reproducirAlerta();
      }
      initializedOrdersRef.current = true;
      const mappedOrders = kitchenOrders.map((order) =>
        mapOrderToKitchen(order, optionPricesByProduct, unitsByProduct),
      );
      setOrdenes(
        mappedOrders
          .map((order) => {
            const optimisticStatus = optimisticStatusByOrderRef.current.get(
              order.databaseId,
            );
            if (!optimisticStatus) return order;

            if (order.estado === optimisticStatus.estado) {
              if (!optimisticStatus.pending) {
                optimisticStatusByOrderRef.current.delete(order.databaseId);
              }
              return order;
            }

            if (
              optimisticStatus.pending ||
              loadVersion <= optimisticStatus.settledAfterVersion
            ) {
              return { ...order, estado: optimisticStatus.estado };
            }

            optimisticStatusByOrderRef.current.delete(order.databaseId);
            return order;
          })
          .filter(
            (order) =>
              order.estado && !despachandoIds.current.has(order.databaseId),
          ),
      );
    } catch (error) {
      if (loadVersion === ordenesLoadVersionRef.current) {
        console.error("Error cargando órdenes de cocina:", error);
        setOrdenes([]);
      }
    } finally {
      if (loadVersion === ordenesLoadVersionRef.current) {
        setLoadingOrders(false);
      }
    }
  };

  useEffect(() => {
    cargarOrdenes();
    return undefined;
  }, [user]);

  useEffect(() => {
    if (!user?.id) return undefined;

    let canalPedidos;
    let cancelado = false;

    const suscribirPedidos = async () => {
      const { data: profile, error } = await supabase
        .from("profiles")
        .select("business_id")
        .eq("id", user.id)
        .maybeSingle();

      if (error || !profile?.business_id || cancelado) return;

      canalPedidos = supabase
        .channel(`cocina-pedidos-${profile.business_id}`)
        .on(
          "postgres_changes",
          {
            event: "*",
            schema: "public",
            table: "orders",
            filter: `business_id=eq.${profile.business_id}`,
          },
          () => {
            if (recargaRealtimeRef.current) {
              clearTimeout(recargaRealtimeRef.current);
            }

            recargaRealtimeRef.current = setTimeout(() => {
              recargaRealtimeRef.current = null;
              cargarOrdenes();
            }, 300);
          },
        )
        .subscribe((status) => {
          if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
            console.error("Realtime de cocina no disponible:", status);
          }
        });
    };

    suscribirPedidos();

    return () => {
      cancelado = true;
      if (recargaRealtimeRef.current) {
        clearTimeout(recargaRealtimeRef.current);
        recargaRealtimeRef.current = null;
      }
      if (canalPedidos) supabase.removeChannel(canalPedidos);
    };
  }, [user]);

  useEffect(() => {
    const interval = setInterval(() => {
      setTimeUpdate((t) => t + 1);
      setOrdenes((prevOrdenes) =>
        prevOrdenes.map((o) => ({
          ...o,
          minutos: o.minutos + 1,
        })),
      );
    }, 60000);
    return () => clearInterval(interval);
  }, []);

  const moverEstado = async (id, nuevoEstado) => {
    const order = ordenes.find((item) => item.id === id);
    if (
      !order ||
      pendingActionByOrder[id] ||
      optimisticStatusByOrderRef.current.get(order.databaseId)?.pending
    ) {
      return;
    }

    const databaseStatusByKitchenStatus = {
      nuevos: "pending",
      preparando: "preparing",
      listo: "complete",
    };
    const databaseStatus = databaseStatusByKitchenStatus[nuevoEstado];
    const ordenEstados = ["nuevos", "preparando", "listo"];
    const direction =
      ordenEstados.indexOf(nuevoEstado) > ordenEstados.indexOf(order?.estado)
        ? "forward"
        : "backward";

    if (!databaseStatus) return;

    setPendingActionByOrder((prev) => ({
      ...prev,
      [id]: direction,
    }));
    optimisticStatusByOrderRef.current.set(order.databaseId, {
      estado: nuevoEstado,
      pending: true,
    });
    setOrdenes((current) =>
      current.map((item) =>
        item.databaseId === order.databaseId
          ? { ...item, estado: nuevoEstado }
          : item,
      ),
    );

    let updatedOrders = null;
    let updateError = null;
    try {
      const { data, error } = await supabase
        .from("orders")
        .update({
          status: databaseStatus,
          updated_at: new Date().toISOString(),
        })
        .eq("id", order.databaseId)
        .select("id");
      updatedOrders = data;
      updateError = error;
    } catch (error) {
      updateError = error;
    }

    if (
      !updateError &&
      !updatedOrders?.some(
        (updatedOrder) => updatedOrder.id === order.databaseId,
      )
    ) {
      updateError = new Error(
        "No se confirmó la actualización del estado de la orden.",
      );
    }

    if (updateError) {
      console.error("Error actualizando estado de cocina:", updateError);
      optimisticStatusByOrderRef.current.delete(order.databaseId);
      setOrdenes((current) =>
        current.map((item) =>
          item.databaseId === order.databaseId
            ? { ...item, estado: order.estado }
            : item,
        ),
      );
      setPendingActionByOrder((prev) => {
        const siguiente = { ...prev };
        delete siguiente[id];
        return siguiente;
      });
      await cargarOrdenes();
      return;
    }

    optimisticStatusByOrderRef.current.set(order.databaseId, {
      estado: nuevoEstado,
      pending: false,
      settledAfterVersion: ordenesLoadVersionRef.current,
    });
    setPendingActionByOrder((prev) => {
      const siguiente = { ...prev };
      delete siguiente[id];
      return siguiente;
    });
  };

  const iniciarSeleccion = (columnId) => {
    setSelectionColumn(columnId);
    setSelectedOrderIds(new Set());
    setSelectionError("");
    setOpenColumnMenu(null);
  };

  const cancelarSeleccion = () => {
    setSelectionColumn(null);
    setSelectedOrderIds(new Set());
    setSelectionError("");
    setOpenColumnMenu(null);
  };

  const alternarSeleccionOrden = (databaseId) => {
    setSelectedOrderIds((current) => {
      const next = new Set(current);
      if (next.has(databaseId)) {
        next.delete(databaseId);
      } else {
        next.add(databaseId);
      }
      return next;
    });
    setSelectionError("");
  };

  const imprimirSeleccionadas = async () => {
    if (!selectionColumn || selectedOrderIds.size === 0) {
      setSelectionError("Selecciona al menos una orden para imprimir.");
      return;
    }

    const selectedOrders = ordenes.filter(
      (order) =>
        order.estado === selectionColumn &&
        selectedOrderIds.has(order.databaseId),
    );
    if (selectedOrders.length !== selectedOrderIds.size) {
      setSelectionError(
        "Algunas órdenes cambiaron. Revisa la selección e intenta de nuevo.",
      );
      await cargarOrdenes();
      return;
    }
    if (selectedOrders.some((order) => pendingActionByOrder[order.id])) {
      setSelectionError("Espera a que terminen las acciones pendientes.");
      return;
    }

    try {
      printKitchenComandas(
        selectedOrders.map((order) => ({
          orden: order,
          labelData: deliveryLabels[order.tipoEntrega],
        })),
        businessLogoUrl,
      );
    } catch (error) {
      console.error(
        "Error preparando la impresión de órdenes seleccionadas:",
        error,
      );
      setSelectionError("No se pudieron preparar las órdenes para imprimir.");
      return;
    }

    setOpenColumnMenu(null);
    setSelectionError("");
  };

  const moverSeleccionadasA = async (targetColumnId) => {
    const databaseStatusByColumn = {
      nuevos: "pending",
      preparando: "preparing",
      listo: "complete",
    };
    const targetStatus = databaseStatusByColumn[targetColumnId];
    if (
      !selectionColumn ||
      !targetStatus ||
      targetColumnId === selectionColumn ||
      movingSelectedOrders
    ) {
      return;
    }

    const selectedOrders = ordenes.filter(
      (order) =>
        order.estado === selectionColumn &&
        selectedOrderIds.has(order.databaseId),
    );
    if (selectedOrders.length !== selectedOrderIds.size) {
      setSelectionError(
        "Algunas órdenes cambiaron. Revisa la selección e intenta de nuevo.",
      );
      await cargarOrdenes();
      return;
    }
    if (selectedOrders.some((order) => pendingActionByOrder[order.id])) {
      setSelectionError("Espera a que terminen las acciones pendientes.");
      return;
    }
    if (selectedOrders.length === 0) {
      setSelectionError("Selecciona al menos una orden para mover.");
      return;
    }

    setMovingSelectedOrders(true);
    setSelectionError("");
    const selectedIds = new Set(
      selectedOrders.map((order) => order.databaseId),
    );
    selectedOrders.forEach((order) => {
      optimisticStatusByOrderRef.current.set(order.databaseId, {
        estado: targetColumnId,
        pending: true,
      });
    });
    setOrdenes((current) =>
      current.map((order) =>
        selectedIds.has(order.databaseId)
          ? { ...order, estado: targetColumnId }
          : order,
      ),
    );

    try {
      const { data, error } = await supabase
        .from("orders")
        .update({
          status: targetStatus,
          updated_at: new Date().toISOString(),
        })
        .in(
          "id",
          selectedOrders.map((order) => order.databaseId),
        )
        .select("id");

      if (error) throw error;

      const updatedIds = new Set((data || []).map((order) => order.id));
      const failedOrders = selectedOrders.filter(
        (order) => !updatedIds.has(order.databaseId),
      );
      selectedOrders.forEach((order) => {
        if (updatedIds.has(order.databaseId)) {
          optimisticStatusByOrderRef.current.set(order.databaseId, {
            estado: targetColumnId,
            pending: false,
            settledAfterVersion: ordenesLoadVersionRef.current,
          });
        } else {
          optimisticStatusByOrderRef.current.delete(order.databaseId);
        }
      });
      if (failedOrders.length > 0) {
        console.error(
          "No se pudieron mover todas las órdenes seleccionadas:",
          failedOrders.map((order) => order.databaseId),
        );
        const failedIds = new Set(
          failedOrders.map((order) => order.databaseId),
        );
        setOrdenes((current) =>
          current.map((order) => {
            const failedOrder = failedOrders.find(
              (selectedOrder) => selectedOrder.databaseId === order.databaseId,
            );
            return failedIds.has(order.databaseId)
              ? { ...order, estado: failedOrder.estado }
              : order;
          }),
        );
        setSelectedOrderIds(failedIds);
        setSelectionError(
          "No se pudieron mover todas las órdenes. Revisa las pendientes e intenta de nuevo.",
        );
        await cargarOrdenes();
        return;
      }

      cancelarSeleccion();
    } catch (error) {
      console.error("Error moviendo órdenes seleccionadas:", error);
      selectedOrders.forEach((order) => {
        optimisticStatusByOrderRef.current.delete(order.databaseId);
      });
      setOrdenes((current) =>
        current.map((order) => {
          const previousOrder = selectedOrders.find(
            (selectedOrder) => selectedOrder.databaseId === order.databaseId,
          );
          return previousOrder
            ? { ...order, estado: previousOrder.estado }
            : order;
        }),
      );
      setSelectionError("No se pudieron mover las órdenes. Intenta de nuevo.");
    } finally {
      setMovingSelectedOrders(false);
    }
  };

  const despacharOrden = async (id) => {
    const order = ordenes.find((item) => item.id === id);
    if (!order?.databaseId || despachandoIds.current.has(order.databaseId))
      return;

    const pendingItems = order.items.filter((item) => !item.delivered);
    if (pendingItems.length === 0) return;

    despachandoIds.current.add(order.databaseId);
    setOrdenes((prev) => prev.filter((item) => item.id !== id));

    const { data: updatedItems, error: itemError } = await supabase
      .from("order_items")
      .update({ kitchen_dispatched: true })
      .eq("order_id", order.databaseId)
      .eq("kitchen_dispatched", false)
      .select("id, kitchen_dispatched");

    if (
      itemError ||
      !updatedItems ||
      updatedItems.length !== pendingItems.length ||
      updatedItems.some((item) => item.kitchen_dispatched !== true)
    ) {
      console.error(
        "Error verificando despacho de items de cocina:",
        itemError || updatedItems,
      );
      despachandoIds.current.delete(order.databaseId);
      await cargarOrdenes();
      return;
    }

    const batchIds = [
      ...new Set(
        pendingItems
          .map((item) => item.batchId)
          .filter((batchId) => batchId && batchId !== "legacy"),
      ),
    ];
    let batchError = null;
    if (batchIds.length > 0) {
      const result = await supabase
        .from("order_batches")
        .update({ dispatched_at: new Date().toISOString() })
        .in("id", batchIds);
      batchError = result.error;
    }

    if (batchError) {
      console.error("Error cerrando comandas de cocina:", batchError);
      despachandoIds.current.delete(order.databaseId);
      await cargarOrdenes();
      return;
    }

    const { error: orderError } = await supabase
      .from("orders")
      .update({
        status: "dispatched",
        updated_at: new Date().toISOString(),
      })
      .eq("id", order?.databaseId);

    if (orderError) {
      console.error("Error despachando orden de cocina:", orderError);
      despachandoIds.current.delete(order.databaseId);
      await cargarOrdenes();
    } else {
      despachandoIds.current.delete(order.databaseId);
    }
  };

  const toggleFiltro = (tipo) => {
    setFiltros((prev) => ({
      ...prev,
      [tipo]: !prev[tipo],
    }));
  };

  const ordenesFiltradasPorTipo = ordenes.filter((o) => {
    return filtros[o.tipoEntrega] || false;
  });

  const columnas = [
    {
      id: "nuevos",
      label: "Nuevos",
      icon: Clock,
      color: "from-blue-600 to-blue-500",
      bgBase: "bg-blue-500/5",
    },
    {
      id: "preparando",
      label: "En Proceso",
      icon: Flame,
      color: "from-orange-600 to-orange-500",
      bgBase: "bg-orange-500/5",
    },
    {
      id: "listo",
      label: "Completado",
      icon: CheckCircle2,
      color: "from-emerald-600 to-emerald-500",
      bgBase: "bg-emerald-500/5",
    },
  ];

  const cantidadPorEstado = (estado) =>
    ordenesFiltradasPorTipo.filter((orden) => orden.estado === estado).length;

  const seleccionarTodasEnColumna = (columnId) => {
    const columnOrderIds = ordenesFiltradasPorTipo
      .filter((order) => order.estado === columnId)
      .map((order) => order.databaseId);
    const allSelected =
      columnOrderIds.length > 0 &&
      columnOrderIds.every((id) => selectedOrderIds.has(id));

    setSelectedOrderIds(allSelected ? new Set() : new Set(columnOrderIds));
    setSelectionError("");
  };

  const todasEnColumnaSeleccionadas = (columnId) => {
    const columnOrderIds = ordenesFiltradasPorTipo
      .filter((order) => order.estado === columnId)
      .map((order) => order.databaseId);
    return (
      columnOrderIds.length > 0 &&
      columnOrderIds.every((id) => selectedOrderIds.has(id))
    );
  };

  return (
    <div className="h-screen bg-background text-slate-100 flex flex-col overflow-hidden font-sans">
      <header className="p-3 md:p-4 bg-background relative z-10">
        <div className="max-w-[1800px] mx-auto flex items-center justify-between gap-3">
          <div className="flex min-w-0 flex-1 items-center justify-start gap-1 overflow-x-auto no-scrollbar py-0.5">
            {Object.entries(deliveryLabels)
              .filter(([key]) => enabledDeliveryMethods.includes(key))
              .map(([key, data]) => {
                const c = colorMap[data.color];
                const active = filtros[key];
                return (
                  <button
                    key={key}
                    onClick={() => toggleFiltro(key)}
                    className={`flex shrink-0 items-center justify-center gap-0 md:gap-1 p-1.5 md:px-2.5 md:py-1.5 rounded-2xl border font-black text-[9px] uppercase tracking-wide transition-all duration-200 whitespace-nowrap ${
                      active
                        ? `${c.bg} ${c.border} ${c.text}`
                        : "bg-white/[0.02] border-white/[0.06] text-white/20"
                    }`}
                  >
                    <span className="material-symbols-outlined text-base md:text-lg leading-none">
                      {data.icon}
                    </span>
                    <span className="hidden md:inline">{data.label}</span>
                  </button>
                );
              })}
          </div>
          <button
            type="button"
            onClick={() => setSoundModalOpen(true)}
            title="Configurar alertas de sonido"
            aria-label={`Configurar sonido, actualmente ${soundEnabled ? "activado" : "desactivado"}`}
            className={`group flex shrink-0 items-center gap-2 rounded-xl border px-1.5 py-1 md:px-2.5 md:py-1.5 transition-all duration-200 ${
              soundEnabled
                ? "border-emerald-400/25 bg-emerald-500/10 text-emerald-200 shadow-[0_0_18px_rgba(16,185,129,0.08)] hover:border-emerald-300/40 hover:bg-emerald-500/15"
                : "border-white/10 bg-white/[0.03] text-slate-400 hover:border-white/20 hover:bg-white/[0.07] hover:text-white"
            }`}
          >
            <span
              className={`relative flex h-7 w-7 items-center justify-center rounded-lg ${
                soundEnabled ? "bg-emerald-400/15" : "bg-white/[0.06]"
              }`}
            >
              <Volume2 size={16} />
              <span
                aria-hidden="true"
                className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-background ${
                  soundEnabled ? "bg-emerald-400" : "bg-slate-500"
                }`}
              />
            </span>
            <span className="hidden flex-col items-start gap-0.5 md:flex">
              <span className="text-[9px] font-bold uppercase leading-3 tracking-[0.12em] text-white/40">
                Alertas
              </span>
              <span className="text-[10px] font-black leading-3">
                {soundEnabled ? "Activas" : "Silenciadas"}
              </span>
            </span>
          </button>
        </div>
      </header>

      {soundModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
          onClick={() => setSoundModalOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="sound-modal-title"
            className="w-full max-w-sm overflow-hidden rounded-2xl border border-white/10 bg-[#141414] shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-white/10 px-5 py-4">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-sky-500/15 text-sky-300">
                  <Volume2 size={19} />
                </div>
                <div>
                  <h2
                    id="sound-modal-title"
                    className="text-lg font-black text-white"
                  >
                    Sonido de Cocina
                  </h2>
                  <p className="mt-1 text-xs text-white/45">
                    Configura las alertas de nuevos pedidos.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSoundModalOpen(false)}
                aria-label="Cerrar configuración de sonido"
                className="flex items-center justify-center rounded-xl p-2 text-white/50 hover:bg-white/10 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>

            <div className="space-y-3 px-5 py-5">
              <p className="text-[10px] font-black uppercase tracking-[0.16em] text-white/35">
                Preferencia del negocio
              </p>
              <div className="flex items-center justify-between gap-4 rounded-xl border border-white/10 bg-white/[0.03] p-4">
                <div>
                  <p className="text-sm font-bold text-white">
                    Alertas automáticas
                  </p>
                  <p className="mt-1 text-xs text-white/45">
                    {soundEnabled
                      ? "Sonará cuando llegue un pedido nuevo"
                      : "No se reproducirán alertas automáticas"}
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={soundEnabled}
                  onClick={cambiarSonido}
                  className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${
                    soundEnabled ? "bg-sky-500" : "bg-white/15"
                  }`}
                >
                  <span
                    className={`absolute left-1 top-1 h-5 w-5 rounded-full bg-white shadow transition-transform ${
                      soundEnabled ? "translate-x-5" : "translate-x-0"
                    }`}
                  />
                </button>
              </div>

              <div className="border-t border-white/10 pt-4">
                <p className="mb-2 text-[10px] font-black uppercase tracking-[0.16em] text-white/35">
                  Comprobación
                </p>
                <button
                  type="button"
                  onClick={probarSonido}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-sky-400/30 bg-sky-500/10 px-4 py-3 text-sm font-black text-sky-300 transition-colors hover:bg-sky-500/20"
                >
                  <Volume2 size={17} />
                  Probar sonido
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <main className="relative flex-1 overflow-hidden">
        {loadingOrders && (
          <div className="absolute inset-0 z-10 bg-background">
            <SubLoading
              label="Cargando pedidos"
              fullHeight
              dotClassName="bg-violet-400"
            />
          </div>
        )}
        <LayoutGroup id="kitchen-order-columns">
          <div
            className={`flex h-full transition-all duration-700 ease-[cubic-bezier(0.23,1,0.32,1)] md:grid md:grid-cols-3 md:gap-px md:bg-white/5 ${
              activeTab === 0
                ? "translate-x-0"
                : activeTab === 1
                  ? "-translate-x-full md:translate-x-0"
                  : "-translate-x-[200%] md:translate-x-0"
            }`}
          >
            {columnas.map((col, idx) => (
              <section
                key={col.id}
                className={`flex flex-col bg-[#080808] ${col.bgBase} w-full min-w-full md:min-w-0 min-h-0 overflow-hidden`}
              >
                <div className="relative z-20 border-b border-white/5 px-2 py-1">
                  <div
                    className={`absolute bottom-0 left-0 h-0.5 w-full bg-gradient-to-r ${col.color}`}
                  ></div>
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <div className="rounded-lg p-1 text-white/70">
                        <col.icon size={16} />
                      </div>
                      <div className="flex min-w-0 items-baseline gap-1.5">
                        <h2 className="truncate text-sm font-black uppercase leading-none">
                          {col.label}
                        </h2>
                        <span className="text-xs font-bold tabular-nums text-white/45">
                          / {cantidadPorEstado(col.id)}
                        </span>
                      </div>
                    </div>
                    <div className="relative">
                      <button
                        type="button"
                        aria-label={`Opciones de ${col.label}`}
                        aria-haspopup="menu"
                        aria-expanded={openColumnMenu === col.id}
                        onClick={() =>
                          setOpenColumnMenu((open) =>
                            open === col.id ? null : col.id,
                          )
                        }
                        className="rounded-lg p-1.5 text-white/45 transition-colors hover:bg-white/10 hover:text-white"
                      >
                        <MoreVertical size={16} />
                      </button>
                      {openColumnMenu === col.id && (
                        <div
                          role="menu"
                          aria-label={`Acciones para ${col.label}`}
                          className="absolute right-0 top-full z-30 mt-1 w-56 rounded-xl border border-white/10 bg-[#141414] p-1.5 shadow-2xl"
                        >
                          {!selectionColumn ? (
                            <button
                              type="button"
                              role="menuitem"
                              onClick={() => iniciarSeleccion(col.id)}
                              className="w-full rounded-lg px-3 py-2 text-left text-xs font-bold text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                            >
                              Seleccionar órdenes
                            </button>
                          ) : selectionColumn === col.id ? (
                            <>
                              <p
                                role="status"
                                className="px-3 py-2 text-[11px] font-bold text-white/55"
                              >
                                {selectedOrderIds.size} seleccionadas
                              </p>
                              <button
                                type="button"
                                role="menuitem"
                                disabled={
                                  cantidadPorEstado(col.id) === 0 ||
                                  movingSelectedOrders
                                }
                                onClick={() =>
                                  seleccionarTodasEnColumna(col.id)
                                }
                                className="w-full rounded-lg px-3 py-2 text-left text-xs font-bold text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                {todasEnColumnaSeleccionadas(col.id)
                                  ? "Deseleccionar todas"
                                  : "Seleccionar todas"}
                              </button>
                              <button
                                type="button"
                                role="menuitem"
                                disabled={
                                  selectedOrderIds.size === 0 ||
                                  movingSelectedOrders
                                }
                                onClick={imprimirSeleccionadas}
                                className="w-full rounded-lg px-3 py-2 text-left text-xs font-bold text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                Imprimir seleccionadas
                              </button>
                              {columnas
                                .filter((target) => target.id !== col.id)
                                .map((target) => (
                                  <button
                                    key={target.id}
                                    type="button"
                                    role="menuitem"
                                    disabled={
                                      selectedOrderIds.size === 0 ||
                                      movingSelectedOrders
                                    }
                                    onClick={() =>
                                      moverSeleccionadasA(target.id)
                                    }
                                    className="w-full rounded-lg px-3 py-2 text-left text-xs font-bold text-white/80 transition-colors hover:bg-white/10 hover:text-white disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    Mover a {target.label}
                                  </button>
                                ))}
                              {movingSelectedOrders && (
                                <p className="px-3 py-2 text-[11px] text-white/45">
                                  Moviendo órdenes…
                                </p>
                              )}
                              {selectionError && (
                                <p
                                  role="alert"
                                  className="px-3 py-2 text-[11px] text-rose-300"
                                >
                                  {selectionError}
                                </p>
                              )}
                              <button
                                type="button"
                                role="menuitem"
                                disabled={movingSelectedOrders}
                                onClick={cancelarSeleccion}
                                className="mt-1 w-full rounded-lg px-3 py-2 text-left text-xs font-bold text-red-400 transition-colors hover:bg-red-500/10 hover:text-red-300 disabled:cursor-not-allowed disabled:opacity-40"
                              >
                                Cancelar selección
                              </button>
                            </>
                          ) : (
                            <>
                              <p className="px-3 py-2 text-[11px] text-white/55">
                                Selección activa en{" "}
                                {columnas.find(
                                  (source) => source.id === selectionColumn,
                                )?.label || "otra columna"}
                              </p>
                              <button
                                type="button"
                                role="menuitem"
                                onClick={cancelarSeleccion}
                                className="w-full rounded-lg px-3 py-2 text-left text-xs font-bold text-white/60 transition-colors hover:bg-white/10 hover:text-white"
                              >
                                Cancelar selección
                              </button>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex-1 overflow-y-auto p-4 space-y-4 pb-32 md:pb-8 cocina-scrollbar">
                  <AnimatePresence initial={false} mode="sync">
                    {ordenesFiltradasPorTipo
                      .filter((o) => o.estado === col.id)
                      .sort((a, b) => b.minutos - a.minutos)
                      .map((o) => (
                        <TicketCard
                          key={o.databaseId}
                          orden={o}
                          invoiceData={o.invoiceData}
                          invoiceBusiness={invoiceBusiness}
                          labelData={deliveryLabels[o.tipoEntrega]}
                          businessLogoUrl={businessLogoUrl}
                          colorData={
                            colorMap[deliveryLabels[o.tipoEntrega]?.color]
                          }
                          pendingDirection={pendingActionByOrder[o.id] || null}
                          selectionMode={selectionColumn === col.id}
                          selected={selectedOrderIds.has(o.databaseId)}
                          onToggleSelection={() =>
                            alternarSeleccionOrden(o.databaseId)
                          }
                          selectionDisabled={
                            movingSelectedOrders ||
                            Boolean(pendingActionByOrder[o.id])
                          }
                          actionsDisabled={
                            Boolean(selectionColumn) ||
                            movingSelectedOrders ||
                            Boolean(pendingActionByOrder[o.id])
                          }
                          onNext={() => {
                            const nextState =
                              col.id === "nuevos"
                                ? "preparando"
                                : col.id === "preparando"
                                  ? "listo"
                                  : null;
                            if (nextState && !pendingActionByOrder[o.id]) {
                              moverEstado(o.id, nextState);
                            } else if (
                              !nextState &&
                              !pendingActionByOrder[o.id]
                            ) {
                              despacharOrden(o.id);
                            }
                          }}
                          onPrev={() => {
                            const prevState =
                              col.id === "preparando" ? "nuevos" : "preparando";
                            if (!pendingActionByOrder[o.id]) {
                              moverEstado(o.id, prevState);
                            }
                          }}
                          type={col.id}
                        />
                      ))}
                    {cantidadPorEstado(col.id) === 0 && (
                      <p className="relative z-50 pointer-events-none pt-16 text-center text-xl font-semibold text-white/15 upercase tracking-wide">
                        vacío
                      </p>
                    )}
                  </AnimatePresence>
                </div>
              </section>
            ))}
          </div>
        </LayoutGroup>

        {/* Tab bar flotante en móvil - Centrado en el área de contenido */}
        <div className="fixed left-20 right-0 bottom-0 z-20 md:hidden flex items-end justify-center p-4 pb-6 pointer-events-none">
          <div className="flex items-center gap-4 bg-[#111]/95 backdrop-blur-lg  rounded-4xl px-2 py-2 shadow-2xl pointer-events-auto">
            {columnas.map((col, idx) => (
              <button
                key={col.id}
                onClick={() => setActiveTab(idx)}
                className={`relative p-2.5 rounded-3xl transition-all duration-200 ${
                  activeTab === idx
                    ? "bg-primary-container/20 text-primary-container"
                    : "text-slate-600 hover:text-slate-400"
                }`}
              >
                {cantidadPorEstado(col.id) > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 rounded-full bg-red-600 text-[10px] font-black leading-5 text-white text-center shadow-lg shadow-red-950/50">
                    {cantidadPorEstado(col.id)}
                  </span>
                )}
                <col.icon
                  size={20}
                  strokeWidth={activeTab === idx ? 2.5 : 1.8}
                />
              </button>
            ))}
          </div>
        </div>
      </main>

      {/* Gradiente de transición opcional */}
      <div className="fixed left-20 right-0 bottom-0 h-32 bg-gradient-to-t from-background/80 to-transparent pointer-events-none md:hidden z-10"></div>
    </div>
  );
}

const TicketCard = ({
  orden,
  invoiceData,
  invoiceBusiness,
  labelData,
  businessLogoUrl,
  colorData,
  selectionMode = false,
  selected = false,
  onToggleSelection,
  selectionDisabled = false,
  actionsDisabled = false,
  onNext,
  onPrev,
  type,
  pendingDirection = null,
}) => {
  const navigate = useNavigate();
  const [orderMenuOpen, setOrderMenuOpen] = useState(false);
  const orderMenuRef = useRef(null);
  const isForwardLoading = pendingDirection === "forward";
  const isBackwardLoading = pendingDirection === "backward";
  const handlePrint = () =>
    printKitchenComanda(orden, labelData, businessLogoUrl);
  const handlePrintOrder = () => {
    try {
      printOrderInvoice(invoiceData, invoiceBusiness);
      setOrderMenuOpen(false);
    } catch (error) {
      console.error("Error preparando la impresión de la orden:", error);
      window.alert("No se pudo preparar la orden para imprimir.");
    }
  };

  useEffect(() => {
    if (!orderMenuOpen) return;

    const closeOnOutsideClick = (event) => {
      if (!orderMenuRef.current?.contains(event.target)) {
        setOrderMenuOpen(false);
      }
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setOrderMenuOpen(false);
    };

    document.addEventListener("pointerdown", closeOnOutsideClick);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeOnOutsideClick);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [orderMenuOpen]);

  const abrirEnOrdenes = () => {
    setOrderMenuOpen(false);
    navigate("/pos/ordenes", {
      state: { openOrderId: orden.databaseId },
    });
  };

  return (
    <motion.div
      layout="position"
      layoutId={`kitchen-order-${orden.databaseId}`}
      transition={{
        layout: { type: "spring", stiffness: 500, damping: 40 },
      }}
      className={`relative pt-6 ${orderMenuOpen ? "z-40" : ""}`}
    >
      <span
        className={`absolute left-4 top-0 z-10 inline-flex max-w-[65%] items-center truncate rounded-t-lg border border-b-0 px-3 py-1 text-[10px] font-bold uppercase tracking-wide ${
          colorData?.bg || "bg-white/5"
        } ${colorData?.border || "border-white/10"} ${
          colorData?.text || "text-slate-500"
        }`}
      >
        {labelData?.label || "Mesa"}
        {orden.tipoEntrega === "table" && orden.mesa !== "-" && (
          <span className="ml-1 shrink-0">{orden.mesa}</span>
        )}
      </span>
      <div className="overflow-visible rounded-2xl border border-white/10 bg-[#0F0F0F] shadow-2xl transition-all duration-300">
        <div className="p-4">
          {/* Encabezado del Ticket */}
          <div className="mb-2 flex items-center justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <h3 className="truncate text-sm font-bold leading-tight text-white/90">
                {orden.cliente}
              </h3>
              <p className="truncate text-[10px] font-mono font-medium text-white/45">
                #{orden.id}
              </p>
            </div>

            <div className="flex shrink-0 items-center gap-1.5 self-center">
              <button
                type="button"
                onClick={handlePrint}
                aria-label="Imprimir comanda"
                title="Imprimir comanda"
                className="flex items-center justify-center rounded-lg  p-2 text-slate-500 transition-colors hover:bg-white/10 hover:text-slate-300"
              >
                <Printer size={12} />
              </button>
              <div ref={orderMenuRef} className="relative z-10">
                <button
                  type="button"
                  aria-label={`Más opciones para la orden ${orden.id}`}
                  aria-haspopup="menu"
                  aria-expanded={orderMenuOpen}
                  onClick={() => setOrderMenuOpen((open) => !open)}
                  className="flex items-center justify-center rounded-lg p-2 text-slate-500 transition-colors hover:bg-white/10 hover:text-slate-300"
                >
                  <MoreVertical size={14} />
                </button>
                {orderMenuOpen && (
                  <div
                    role="menu"
                    aria-label={`Acciones para la orden ${orden.id}`}
                    className="absolute right-0 top-full z-50 mt-1 w-48 rounded-xl border border-white/10 bg-[#141414] p-1.5 shadow-2xl"
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={abrirEnOrdenes}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-bold text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <ExternalLink size={14} />
                      Ver en Órdenes
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={handlePrintOrder}
                      className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-bold text-white/80 transition-colors hover:bg-white/10 hover:text-white"
                    >
                      <Printer size={14} />
                      Imprimir orden
                    </button>
                  </div>
                )}
              </div>
              {selectionMode && (
                <label
                  className={`flex h-8 w-8 items-center justify-center ${
                    selectionDisabled
                      ? "cursor-not-allowed opacity-50"
                      : "cursor-pointer"
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={onToggleSelection}
                    disabled={selectionDisabled}
                    aria-label={`Seleccionar orden ${orden.id}`}
                    className="h-4 w-4 cursor-pointer accent-sky-500 disabled:cursor-not-allowed"
                  />
                </label>
              )}
            </div>
          </div>

          {/* NOTAS GENERALES DE LA ORDEN (Si existen) */}
          {orden.notasGenerales && (
            <div className="mb-3 p-2 bg-amber-500/5 border border-amber-500/20 rounded-xl flex items-start gap-2">
              <FileText
                size={12}
                className="text-amber-400 mt-0.5 flex-shrink-0"
              />
              <p className="text-[10px] text-amber-300/90 font-medium leading-normal">
                <span className="font-bold uppercase text-[10px] tracking-wider text-amber-400 block mb-0.5">
                  {orden.notasGenerales}
                </span>
              </p>
            </div>
          )}

          {/* Listado de Productos */}
          <div className="space-y-2.5 mb-5 border-t border-b border-white/5 py-3">
            {(() => {
              const renderItem = (item, quantity, key, delivered = false) => {
                const initialPrice = Number(item.initPrice ?? item.price ?? 0);

                return (
                  <div
                    key={key}
                    className={`w-full text-left flex items-start gap-3 rounded-xl px-2.5 py-2 ${
                      delivered
                        ? "bg-white/[0.03] opacity-60"
                        : "bg-sky-500/[0.08] border border-sky-400/20"
                    }`}
                  >
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="flex flex-col items-center leading-none">
                            <span
                              className={`text-3xl font-black font-mono ${
                                delivered
                                  ? "text-white/55 line-through"
                                  : "text-white"
                              }`}
                            >
                              {quantity}
                            </span>
                            <span
                              className={`mt-0.5 text-[9px] font-bold uppercase tracking-wide ${
                                delivered ? "text-white/40" : "text-slate-400"
                              }`}
                            >
                              {item.unit || "UNIDAD"}
                            </span>
                          </span>
                          <p
                            className={`text-sm font-bold uppercase truncate ${
                              delivered
                                ? "text-white/55 line-through decoration-white/80 decoration-2"
                                : "text-white"
                            }`}
                          >
                            {item.name}
                          </p>
                        </div>

                        {initialPrice !== undefined && (
                          <span
                            className={`text-base font-black font-mono tracking-tight px-1.5 py-0.5 flex-shrink-0 ${
                              delivered
                                ? "text-white/45 line-through"
                                : "text-sky-200"
                            }`}
                          >
                            {new Intl.NumberFormat("es-CO", {
                              maximumFractionDigits: 0,
                            }).format(initialPrice)}
                          </span>
                        )}
                      </div>

                      {item.opciones?.length > 0 && (
                        <div className="mt-0.5 pl-5 space-y-px">
                          {groupKitchenOptions(item.opciones).map(
                            (optionGroup, optionIndex) => (
                              <p
                                key={`${key}-opcion-${optionIndex}`}
                                className={`text-[14px] leading-5 font-mono ${
                                  delivered
                                    ? "text-sky-300/45 line-through"
                                    : "text-sky-300/90"
                                }`}
                              >
                                <span aria-hidden="true">• </span>
                                {optionGroup.groupName && (
                                  <strong>{optionGroup.groupName}: </strong>
                                )}
                                {optionGroup.options.map(
                                  (option, optionValueIndex) => {
                                    const extraPrice =
                                      getKitchenOptionExtraPrice(option);
                                    return (
                                      <React.Fragment
                                        key={`${key}-opcion-${optionIndex}-${optionValueIndex}`}
                                      >
                                        {optionValueIndex > 0 && " / "}
                                        <span>
                                          {getKitchenOptionLabel(option)}
                                        </span>
                                        {extraPrice > 0 && (
                                          <span>
                                            {" "}
                                            (+$
                                            {new Intl.NumberFormat("es-CO", {
                                              maximumFractionDigits: 0,
                                            }).format(extraPrice)}
                                            )
                                          </span>
                                        )}
                                      </React.Fragment>
                                    );
                                  },
                                )}
                              </p>
                            ),
                          )}
                        </div>
                      )}

                      {item.nota && (
                        <p
                          className={`text-[16px] font-mono mt-0.5 pl-5 ${
                            delivered
                              ? "text-yellow-300/45 line-through"
                              : "text-yellow-300/90"
                          }`}
                        >
                          *{item.nota}*
                        </p>
                      )}
                    </div>
                  </div>
                );
              };

              const batches = Object.values(
                orden.items.reduce((groups, item) => {
                  const key = item.batchId || "legacy";
                  if (!groups[key]) {
                    groups[key] = {
                      sequence: item.batchSequence || Number.MAX_SAFE_INTEGER,
                      items: [],
                    };
                  }
                  groups[key].items.push(item);
                  return groups;
                }, {}),
              ).sort((a, b) => b.sequence - a.sequence);

              return (
                <>
                  {batches.map((batch, batchIndex) => {
                    const deliveredItems = batch.items.filter(
                      (item) => item.delivered,
                    );
                    const pendingItems = batch.items.filter(
                      (item) => !item.delivered,
                    );
                    return (
                      <div
                        key={`batch-${batchIndex}`}
                        className={`space-y-2 ${batchIndex > 0 ? "border-t border-sky-400/25 pt-3 mt-4" : ""}`}
                      >
                        {pendingItems.map((item, index) =>
                          renderItem(
                            item,
                            item.qty,
                            `pending-${batchIndex}-${index}`,
                          ),
                        )}
                        {deliveredItems.map((item, index) =>
                          renderItem(
                            item,
                            item.qty,
                            `delivered-${batchIndex}-${index}`,
                            true,
                          ),
                        )}
                      </div>
                    );
                  })}
                </>
              );
            })()}
          </div>

          {/* Acciones de Flujo */}
          <div className="flex gap-2">
            {type !== "nuevos" && (
              <button
                onClick={onPrev}
                disabled={isBackwardLoading || actionsDisabled}
                className={`p-3 rounded-xl  transition-colors ${
                  isBackwardLoading || actionsDisabled
                    ? "text-slate-500 cursor-not-allowed"
                    : "hover:bg-white/10 text-slate-500 border-white/5"
                }`}
              >
                <span
                  className={`inline-flex ${
                    isBackwardLoading
                      ? "animate-[spin_0.8s_linear_infinite_reverse]"
                      : ""
                  }`}
                >
                  <ArrowLeft size={16} />
                </span>
              </button>
            )}
            <button
              onClick={onNext}
              disabled={isForwardLoading || actionsDisabled}
              className={`flex-1 py-3.5 rounded-xl font-black uppercase text-[10px] tracking-[0.1em] flex items-center justify-center gap-2 transition-all ${
                isForwardLoading || actionsDisabled
                  ? "bg-white/[0.08] text-white/45 cursor-not-allowed"
                  : type === "nuevos"
                    ? "bg-blue-600 hover:bg-blue-500 shadow-lg shadow-blue-500/10"
                    : type === "preparando"
                      ? "bg-orange-600 hover:bg-orange-500"
                      : "bg-emerald-600 hover:bg-emerald-500"
              }`}
            >
              {isForwardLoading ? (
                <span className="inline-flex h-4 w-4 animate-spin rounded-full border-2 border-white/20 border-t-white" />
              ) : (
                <>
                  <span>
                    {type === "nuevos"
                      ? "INICIAR"
                      : type === "preparando"
                        ? "LISTO"
                        : "DESPACHAR"}
                  </span>
                  <ChevronRight size={14} strokeWidth={3} />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </motion.div>
  );
};
