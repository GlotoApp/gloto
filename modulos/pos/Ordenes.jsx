import React, { useState, useMemo, memo, useEffect, useRef } from "react";
import {
  Search,
  ChevronDown,
  Globe,
  MessageSquare,
  Smartphone,
  Monitor,
  Trash2,
  FileText,
  Printer,
  Save,
  Calendar as CalendarIcon,
  Filter,
  X,
  Clipboard,
  Copy,
  Check,
  Edit3,
  ArrowUpDown,
  RefreshCcw,
  LoaderCircle,
  Eye,
  Share2,
} from "lucide-react";
import { motion, AnimatePresence } from "framer-motion";
import { supabase } from "../../src/lib/supabaseClient";
import { useAuth } from "../../src/components/AuthContext";
import { useLocation, useNavigate } from "react-router-dom";
import SubLoading from "./SubLoading";
import OrderInvoice, { printOrderInvoice } from "./OrderInvoice";
import {
  downloadOrderInvoicePdf,
  shareOrderInvoicePdf,
} from "./OrderInvoicePdf";

// --- CONFIGURACIÓN DE CONSTANTES ---
const ORIGEN_CONFIG = {
  web: { icon: Globe, label: "WEB", color: "text-blue-400 bg-blue-400/10" },
  ai: {
    icon: MessageSquare,
    label: "AI_WA",
    color: "text-green-400 bg-green-400/10",
  },
  app: {
    icon: Smartphone,
    label: "APP",
    color: "text-orange-400 bg-orange-400/10",
  },
  pos: {
    icon: Monitor,
    label: "POS",
    color: "text-neutral-400 bg-neutral-400/10",
  },
};

const METODOS_ENTREGA = [
  { id: "recoger", label: "Recoger" },
  { id: "mesa", label: "En Mesa" },
  { id: "domicilio", label: "Domicilio" },
  { id: "punto", label: "En Punto" },
];

const METODO_ENTREGA_ESTILOS = {
  mesa: "bg-emerald-500/10 text-emerald-400",
  recoger: "bg-amber-500/10 text-amber-400",
  domicilio: "bg-fuchsia-500/10 text-fuchsia-400",
  punto: "bg-blue-500/10 text-blue-400",
};

const DELIVERY_STATUS_LABELS = {
  available: "Disponible",
  assigned: "Asignado",
  picked_up: "En camino",
  delivered: "Entregado",
};

const isDeliveryLockedInPos = (orden) =>
  orden.metodoEntrega === "domicilio" &&
  ["assigned", "picked_up", "delivered"].includes(orden.deliveryStatus);

const DELIVERY_STATUS_STYLES = {
  available: "bg-neutral-500/20 text-neutral-300",
  assigned: "bg-violet-500/20 text-violet-300",
  picked_up: "bg-sky-500/20 text-sky-300",
  delivered: "bg-emerald-500/20 text-emerald-300",
};

const ORDER_STATUS_OPTIONS = [
  { value: "pending", label: "Pendiente" },
  { value: "confirmed", label: "Confirmado" },
  { value: "preparing", label: "Preparando" },
  { value: "ready", label: "Listo" },
  { value: "dispatched", label: "Despachado" },
  { value: "delivered", label: "Entregado" },
  { value: "cancelled", label: "Cancelado" },
];

const DELIVERY_STATUS_OPTIONS = Object.entries(DELIVERY_STATUS_LABELS).map(
  ([value, label]) => ({
    value: `delivery_${value}`,
    databaseValue: value,
    label,
  }),
);

const PERIODOS_FECHA = [
  { id: "hoy", label: "Hoy" },
  { id: "ayer", label: "Ayer" },
  { id: "esta_semana", label: "Esta Semana" },
  { id: "ultimos_7", label: "Últimos 7 Días" },
  { id: "ultimos_30", label: "Últimos 30 Días" },
  { id: "este_mes", label: "Este Mes" },
  { id: "mes_anterior", label: "Mes Anterior" },
  { id: "personalizado", label: "Personalizado" },
];

const NOMBRES_MESES = [
  "Enero",
  "Febrero",
  "Marzo",
  "Abril",
  "Mayo",
  "Junio",
  "Julio",
  "Agosto",
  "Septiembre",
  "Octubre",
  "Noviembre",
  "Diciembre",
];

// --- COMPONENTE SELECT PERSONALIZADO ---
const TerminalSelect = ({
  label,
  value,
  options,
  onChange,
  onClear,
  icon: Icon,
}) => (
  <div className="flex min-w-[200px] flex-1 flex-col gap-1.5">
    <label className="ml-1 text-[9px] font-black uppercase tracking-widest text-neutral-400">
      {label}
    </label>
    <div className="relative group">
      <div className="absolute left-3 top-1/2 -translate-y-1/2 text-violet-400/70 transition-colors group-hover:text-violet-300">
        <Icon size={12} />
      </div>
      <select
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-10 w-full cursor-pointer appearance-none rounded-xl bg-neutral-900 py-2.5 pl-9 pr-10 text-[11px] font-mono uppercase text-neutral-200 outline-none transition-shadow focus:ring-2 focus:ring-violet-500/40"
      >
        <option value="">TODOS_LOS_REGISTROS</option>
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label.toUpperCase()}
          </option>
        ))}
      </select>
      <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center gap-2">
        {value && (
          <button
            type="button"
            onClick={onClear}
            aria-label={`Limpiar filtro ${label}`}
            className="rounded p-1 text-neutral-400 transition-colors hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60"
          >
            <X size={12} />
          </button>
        )}
        <ChevronDown
          size={12}
          className="text-neutral-600 pointer-events-none"
        />
      </div>
    </div>
  </div>
);

// --- HELPER: Filtrar por fechas ---
const getDateRange = (period) => {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  switch (period) {
    case "hoy":
      return { start: today, end: tomorrow };
    case "ayer": {
      const yesterday = new Date(today);
      yesterday.setDate(yesterday.getDate() - 1);
      return { start: yesterday, end: today };
    }
    case "esta_semana": {
      const weekStart = new Date(today);
      weekStart.setDate(today.getDate() - today.getDay());
      return { start: weekStart, end: tomorrow };
    }
    case "ultimos_7": {
      const sevenDaysAgo = new Date(today);
      sevenDaysAgo.setDate(today.getDate() - 7);
      return { start: sevenDaysAgo, end: tomorrow };
    }
    case "ultimos_30": {
      const thirtyDaysAgo = new Date(today);
      thirtyDaysAgo.setDate(today.getDate() - 30);
      return { start: thirtyDaysAgo, end: tomorrow };
    }
    case "este_mes": {
      const monthStart = new Date(today.getFullYear(), today.getMonth(), 1);
      return { start: monthStart, end: tomorrow };
    }
    case "mes_anterior": {
      const prevMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
      const thisMonthStart = new Date(today.getFullYear(), today.getMonth(), 1);
      return { start: prevMonth, end: thisMonthStart };
    }
    default:
      return { start: null, end: null };
  }
};

// --- COMPONENTE DE BOTÓN REUTILIZABLE ---
const ActionButton = ({
  icon: Icon,
  label,
  loadingLabel,
  color,
  onClick,
  loading = false,
}) => (
  <button
    type="button"
    onClick={onClick}
    disabled={loading}
    className={`flex min-h-10 flex-1 items-center justify-center gap-2 rounded-lg px-4 py-2 text-[10px] font-black uppercase transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60 disabled:cursor-wait disabled:opacity-70 lg:flex-none ${color}`}
  >
    {loading ? (
      <LoaderCircle className="animate-spin" size={14} />
    ) : (
      <Icon size={14} />
    )}
    {loading ? loadingLabel || "Cargando..." : label}
  </button>
);

// --- COMPONENTE DE TARJETA ---
const getLocalDateKey = (date) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const formatMoney = (value) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    maximumFractionDigits: 0,
  }).format(Number(value || 0));

const formatQuantity = (value) =>
  new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(
    Number(value) || 0,
  );

const getSpecificUnitName = (value) => {
  const unitName = String(value || "").trim();
  return unitName && unitName.toUpperCase() !== "UNIDAD" ? unitName : "";
};

const hydrateOrderItemUnits = async (orders) => {
  const productIds = [
    ...new Set(
      (orders || []).flatMap((order) =>
        (order.order_items || [])
          .filter((item) => !getSpecificUnitName(item.unit_name))
          .map((item) => item.product_id)
          .filter(Boolean),
      ),
    ),
  ];

  if (productIds.length === 0) return orders || [];

  const { data: products, error } = await supabase
    .from("products")
    .select("id, unit:units(name)")
    .in("id", productIds);

  if (error) {
    console.error("Error cargando unidades para las órdenes:", error);
    throw error;
  }

  const unitsByProduct = new Map(
    (products || []).map((product) => [product.id, product.unit?.name]),
  );

  return (orders || []).map((order) => ({
    ...order,
    order_items: (order.order_items || []).map((item) => ({
      ...item,
      unit_name:
        getSpecificUnitName(item.unit_name) ||
        unitsByProduct.get(item.product_id) ||
        item.unit_name ||
        "UNIDAD",
    })),
  }));
};

const formatDateTime = (value) => {
  if (!value) return "Sin fecha";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("es-CO", {
    dateStyle: "short",
    timeStyle: "short",
  });
};

const OrderStatusSelect = memo(
  ({
    orden,
    publicCourierEnabled,
    showDeliveryStatus,
    statusClass,
    onStatusChange,
    onStatusBlocked,
  }) => {
    const [updating, setUpdating] = useState(false);
    const useDeliveryValue =
      orden.metodoEntrega === "domicilio" &&
      publicCourierEnabled &&
      orden.status === "despachado" &&
      Boolean(orden.deliveryStatus);
    const rawValue = useDeliveryValue
      ? orden.deliveryStatus
      : orden.databaseStatus || orden.status;
    const normalizedOrderValue =
      {
        listo: "ready",
        complete: "ready",
        completed: "ready",
        despachado: "dispatched",
        preparado: "preparing",
        preparando: "preparing",
        pendiente: "pending",
        confirmado: "confirmed",
        entregado: "delivered",
        cancelado: "cancelled",
      }[String(rawValue || "").toLowerCase()] ||
      String(rawValue || "").toLowerCase();
    const value = useDeliveryValue
      ? `delivery_${rawValue}`
      : normalizedOrderValue;
    const isDeliveryOrder = orden.metodoEntrega === "domicilio";
    const showDeliveryOptions = isDeliveryOrder && publicCourierEnabled;
    const options = showDeliveryOptions
      ? [...ORDER_STATUS_OPTIONS, ...DELIVERY_STATUS_OPTIONS]
      : ORDER_STATUS_OPTIONS;

    const handleChange = async (event) => {
      const nextValue = event.target.value;
      if (!nextValue || nextValue === value) return;
      if (isDeliveryLockedInPos(orden)) {
        onStatusBlocked(orden);
        return;
      }

      setUpdating(true);
      try {
        const deliveryOption = DELIVERY_STATUS_OPTIONS.find(
          (option) => option.value === nextValue,
        );
        await onStatusChange(
          orden,
          deliveryOption ? "delivery" : "order",
          deliveryOption ? deliveryOption.databaseValue : nextValue,
        );
      } catch (error) {
        console.error("Error cambiando el estado de la orden:", error);
        alert(error?.message || "No se pudo cambiar el estado de la orden.");
      } finally {
        setUpdating(false);
      }
    };

    return (
      <div className="relative shrink-0">
        <select
          value={
            options.some((option) => option.value === value)
              ? value
              : options[0].value
          }
          disabled={updating}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onKeyDown={(event) => event.stopPropagation()}
          onChange={handleChange}
          aria-label={
            showDeliveryStatus ? "Estado de la entrega" : "Estado de la orden"
          }
          className={`h-[21px] w-[100px] cursor-pointer appearance-none rounded-full border border-white/10 py-0 pl-2 pr-5 text-[10px] font-black uppercase shadow-sm outline-none transition-colors hover:border-white/20 focus:border-violet-400/60 focus:ring-2 focus:ring-violet-400/20 disabled:cursor-wait disabled:opacity-60 ${statusClass}`}
        >
          <optgroup label="Estado de la orden">
            {ORDER_STATUS_OPTIONS.map((option) => (
              <option
                key={option.value}
                value={option.value}
                disabled={isDeliveryOrder && option.value === "delivered"}
                className="bg-neutral-900 text-white"
              >
                {option.label}
              </option>
            ))}
          </optgroup>
          {showDeliveryOptions && (
            <optgroup label="Estado de domicilio">
              {DELIVERY_STATUS_OPTIONS.map((option) => (
                <option
                  key={option.value}
                  value={option.value}
                  disabled={["picked_up", "delivered"].includes(
                    option.databaseValue,
                  )}
                  className="bg-neutral-900 text-white"
                >
                  {option.label}
                </option>
              ))}
            </optgroup>
          )}
        </select>
        <ChevronDown
          aria-hidden="true"
          size={11}
          className="pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 opacity-70"
        />
      </div>
    );
  },
);

const OrderCard = memo(
  ({
    orden,
    onDelete,
    onInvoice,
    onPrint,
    onSavePdf,
    onShare,
    onOpenTracking,
    onShareTracking,
    onEdit,
    onOpenMap,
    onStatusChange,
    onStatusBlocked,
    canDelete,
    publicCourierEnabled,
    autoOpen = false,
  }) => {
    const [isOpen, setIsOpen] = useState(autoOpen);
    const [loadingAction, setLoadingAction] = useState("");
    const [pickupCode, setPickupCode] = useState("");
    const [pickupCodeLoading, setPickupCodeLoading] = useState(false);
    const [pickupCodeError, setPickupCodeError] = useState("");
    const [pickupCodeCopied, setPickupCodeCopied] = useState(false);
    const [pickupCodeCopyError, setPickupCodeCopyError] = useState("");
    const cardRef = useRef(null);
    useEffect(() => {
      if (!autoOpen) return;
      setIsOpen(true);
      window.requestAnimationFrame(() => {
        cardRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
      });
    }, [autoOpen]);

    useEffect(() => {
      if (
        orden.metodoEntrega !== "domicilio" ||
        orden.deliveryStatus !== "assigned" ||
        !orden.id
      ) {
        setPickupCode("");
        setPickupCodeError("");
        return undefined;
      }

      let active = true;
      setPickupCode("");
      setPickupCodeError("");
      setPickupCodeCopied(false);
      setPickupCodeCopyError("");
      setPickupCodeLoading(true);
      supabase
        .rpc("get_store_order_pickup_code", { p_order_id: orden.id })
        .then(({ data, error }) => {
          if (!active) return;
          if (error) throw error;
          if (typeof data !== "string" || !/^\d{4}$/.test(data)) {
            throw new Error("El código de recogida no está disponible.");
          }
          setPickupCode(data);
        })
        .catch((error) => {
          if (!active) return;
          console.error("No se pudo consultar el código de recogida:", error);
          setPickupCodeError(
            error.message || "No se pudo consultar el código de recogida.",
          );
        })
        .finally(() => {
          if (active) setPickupCodeLoading(false);
        });

      return () => {
        active = false;
      };
    }, [orden.deliveryStatus, orden.id, orden.metodoEntrega]);

    const handleCopyPickupCode = async (event) => {
      event.stopPropagation();
      setPickupCodeCopyError("");
      if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
        setPickupCodeCopyError("No se pudo copiar el código.");
        return;
      }

      try {
        await navigator.clipboard.writeText(pickupCode);
        setPickupCodeCopied(true);
      } catch (error) {
        console.error("No se pudo copiar el código de recogida:", error);
        setPickupCodeCopyError("No se pudo copiar el código.");
      }
    };

    const runAction = async (action, callback) => {
      if (loadingAction) return;
      setLoadingAction(action);
      try {
        await callback();
      } finally {
        setLoadingAction("");
      }
    };
    const config = ORIGEN_CONFIG[orden.origen || "pos"];
    const Icon = config.icon;
    const showDeliveryStatus =
      publicCourierEnabled &&
      orden.metodoEntrega === "domicilio" &&
      orden.status === "despachado" &&
      Boolean(orden.deliveryStatus);
    const statusLabel = showDeliveryStatus
      ? DELIVERY_STATUS_LABELS[orden.deliveryStatus] || orden.deliveryStatus
      : orden.status;
    const formattedStatusLabel = statusLabel
      ? `${statusLabel.charAt(0).toLocaleUpperCase("es-CO")}${statusLabel.slice(1)}`
      : statusLabel;
    const statusClass = showDeliveryStatus
      ? DELIVERY_STATUS_STYLES[orden.deliveryStatus] ||
        "bg-neutral-500/20 text-neutral-300"
      : orden.status === "listo"
        ? "bg-emerald-500/20 text-emerald-400"
        : orden.status === "preparando"
          ? "bg-amber-500/20 text-amber-400"
          : "bg-neutral-500/20 text-neutral-400";
    const showPickupCode =
      orden.metodoEntrega === "domicilio" &&
      orden.deliveryStatus === "assigned";

    return (
      <motion.div
        ref={cardRef}
        layout
        className={`rounded-2xl transition-all duration-300 ${
          isOpen
            ? "bg-neutral-900/80 shadow-[0_0_30px_rgba(139,92,246,0.05)]"
            : "bg-neutral-900/40 hover:bg-neutral-900/70"
        }`}
      >
        <div
          role="button"
          tabIndex={0}
          onClick={() => setIsOpen(!isOpen)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              setIsOpen((current) => !current);
            }
          }}
          className="w-full cursor-pointer rounded-2xl p-4 text-left transition-colors hover:bg-white/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
        >
          {/* 📱 MOBILE */}
          <div className="flex flex-col gap-1 lg:hidden">
            <div className="flex justify-between items-start gap-3">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white truncate">
                  {orden.cliente}
                </p>
                <p className="text-xs text-neutral-500 font-mono truncate">
                  {orden.numeroFactura}
                </p>
              </div>
              <p className="text-lg font-bold text-emerald-400 whitespace-nowrap">
                {formatMoney(orden.totalWithoutTip)}
              </p>
            </div>
            <div className="flex justify-between items-center text-xs text-neutral-400 ">
              <span
                className={`inline-flex max-w-full items-center rounded-full px-2.5 py-1 text-[10px] font-black uppercase ${getDeliveryBadgeClass(orden.metodoEntrega)}`}
              >
                {getOrderDeliveryBadgeLabel(orden)}
              </span>
              <OrderStatusSelect
                orden={orden}
                publicCourierEnabled={publicCourierEnabled}
                showDeliveryStatus={showDeliveryStatus}
                statusClass={statusClass}
                onStatusChange={onStatusChange}
                onStatusBlocked={onStatusBlocked}
              />
            </div>
          </div>

          {/* 💻 DESKTOP */}
          <div className="hidden lg:grid grid-cols-12 items-center gap-4">
            <div className="col-span-4 min-w-0">
              <p className="text-sm font-semibold text-white truncate">
                {orden.cliente}
              </p>
              <p className="text-xs text-neutral-500 font-mono truncate">
                {orden.numeroFactura}
              </p>
            </div>
            <div className="col-span-2">
              <p className="text-xs text-neutral-500">Entrega</p>
              <p
                className={`inline-flex max-w-full truncate rounded-full px-2.5 py-1 text-xs font-bold ${getDeliveryBadgeClass(orden.metodoEntrega)}`}
              >
                {getOrderDeliveryBadgeLabel(orden)}
              </p>
            </div>
            <div className="col-span-2">
              <p className="text-xs text-neutral-500">Hora</p>
              <p className="text-sm text-neutral-300 truncate">
                {orden.horaIngreso}
              </p>
            </div>
            <div className="col-span-2 text-right">
              <p className="text-xs text-neutral-500">Total</p>
              <p className="text-lg font-bold text-emerald-400">
                {formatMoney(orden.totalWithoutTip)}
              </p>
            </div>
            <div className="col-span-2 flex justify-end items-center gap-2">
              <OrderStatusSelect
                orden={orden}
                publicCourierEnabled={publicCourierEnabled}
                showDeliveryStatus={showDeliveryStatus}
                statusClass={statusClass}
                onStatusChange={onStatusChange}
                onStatusBlocked={onStatusBlocked}
              />
            </div>
          </div>
          {showPickupCode && (
            <div
              aria-live="polite"
              className="mt-1 inline-flex min-h-8 max-w-full items-center gap-2 rounded-lg border border-amber-300/15 bg-amber-300/[0.04] px-2.5 py-1"
            >
              <span className="text-[9px] font-semibold uppercase tracking-wide text-amber-100/80">
                Código de recogida
              </span>
              <span
                aria-hidden="true"
                className="h-4 w-px shrink-0 bg-amber-200/20"
              />
              {pickupCodeLoading ? (
                <LoaderCircle
                  size={14}
                  className="animate-spin text-amber-100"
                  aria-label="Cargando código de recogida"
                />
              ) : pickupCode ? (
                <>
                  <span className="font-mono text-sm font-bold tracking-[0.2em] text-white">
                    {pickupCode}
                  </span>
                  <button
                    type="button"
                    onClick={handleCopyPickupCode}
                    onKeyDown={(event) => event.stopPropagation()}
                    aria-label={
                      pickupCodeCopied
                        ? "Código copiado"
                        : "Copiar código de recogida"
                    }
                    title={
                      pickupCodeCopied
                        ? "Código copiado"
                        : "Copiar código"
                    }
                    className="ml-1 inline-flex h-6 items-center gap-1 rounded-md border border-white/10 bg-white/[0.04] px-2 text-[10px] font-semibold text-neutral-300 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
                  >
                    {pickupCodeCopied ? <Check size={12} /> : <Copy size={12} />}
                    {pickupCodeCopied ? "Copiado" : "Copiar"}
                  </button>
                </>
              ) : (
                <span role="alert" className="text-[10px] text-rose-200">
                  {pickupCodeError || "Código no disponible"}
                </span>
              )}
            </div>
          )}
          {showPickupCode && pickupCodeCopyError && (
            <p role="alert" className="mt-1 text-[10px] text-rose-200">
              {pickupCodeCopyError}
            </p>
          )}
        </div>

        {/* EXPAND */}
        <AnimatePresence>
          {isOpen && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              className="overflow-hidden bg-black/20"
            >
              <div className="p-4 sm:p-6 space-y-5">
                <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
                  <DetailBox label="Factura" value={orden.numeroFactura} />
                  <DetailBox label="Hora" value={orden.horaIngreso} />
                  <DetailBox label="Pago" value={orden.metodoPago} />
                  <DetailBox
                    label="Método de entrega"
                    value={
                      orden.metodoEntrega === "punto"
                        ? "En punto"
                        : orden.metodoEntrega === "recoger"
                          ? "Recoger"
                          : orden.metodoEntrega === "domicilio"
                            ? "Domicilio"
                            : orden.metodoEntrega === "mesa"
                              ? "En mesa"
                              : orden.metodoEntrega || "Sin información"
                    }
                  />
                </div>

                {orden.metodoEntrega === "domicilio" &&
                  orden.deliveryStatus === "assigned" && (
                    <section
                      aria-live="polite"
                      className="rounded-xl border border-amber-300/20 bg-amber-300/[0.06] p-4"
                    >
                      <p className="text-[10px] font-black uppercase tracking-widest text-amber-200">
                        Código de recogida para el domiciliario
                      </p>
                      {pickupCodeLoading ? (
                        <p className="mt-2 text-sm text-neutral-300">
                          Cargando código...
                        </p>
                      ) : pickupCode ? (
                        <p className="mt-2 font-mono text-3xl font-black tracking-[0.3em] text-white">
                          {pickupCode}
                        </p>
                      ) : (
                        <p role="alert" className="mt-2 text-sm text-rose-200">
                          {pickupCodeError ||
                            "El código de recogida no está disponible."}
                        </p>
                      )}
                      <p className="mt-2 text-xs text-neutral-400">
                        Entrégalo al domiciliario cuando le des el pedido.
                      </p>
                    </section>
                  )}

                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <DetailBox label="Cliente" value={orden.cliente} />
                  <DetailBox label="Teléfono" value={orden.telefono} />
                  {orden.metodoEntrega === "domicilio" &&
                    orden.deliveryStatus && (
                      <DetailBox
                        label="Estado del domicilio"
                        value={
                          {
                            available: "Disponible",
                            assigned: "Asignado",
                            picked_up: "Recogido",
                            delivered: "Entregado",
                          }[orden.deliveryStatus] || orden.deliveryStatus
                        }
                      />
                    )}
                  {orden.deliveryDetails && orden.deliveryDetails.length > 0 ? (
                    <>
                      {orden.deliveryDetails.map((detail, index) => (
                        <DetailBox
                          key={`${detail.label}-${index}`}
                          label={detail.label}
                          value={detail.value}
                        />
                      ))}
                    </>
                  ) : null}
                  <DetailBox
                    label="Total a pagar"
                    value={formatMoney(orden.totalWithoutTip)}
                  />
                  {orden.tipAmount > 0 && (
                    <DetailBox
                      label={
                        orden.tipPercent > 0
                          ? `Propina opcional (${orden.tipPercent}%)`
                          : "Propina opcional"
                      }
                      value={formatMoney(orden.tipAmount)}
                      color="text-emerald-300"
                    />
                  )}
                </div>

                {orden.metodoEntrega === "domicilio" && (
                  <div className="flex justify-end">
                    <ActionButton
                      icon={Globe}
                      label="Ver en mapa"
                      color="bg-sky-500/10 text-sky-300 hover:bg-sky-500 hover:text-white"
                      onClick={() => onOpenMap(orden)}
                    />
                  </div>
                )}

                {orden.items?.length > 0 && (
                  <div className="">
                    <p className="mb-3 text-[10px] font-black uppercase tracking-widest text-violet-300">
                      Productos
                    </p>
                    <div className="space-y-3">
                      {orden.items.map((item) => (
                        <div
                          key={
                            item.id || `${item.product_name}-${item.quantity}`
                          }
                          className="rounded-xl bg-neutral-900/70 p-3"
                        >
                          <div className="flex justify-between gap-3 mb-1">
                            <div className="flex items-center gap-2 min-w-0">
                              <p className="text-sm font-semibold text-white truncate">
                                {item.product_name}
                              </p>
                              <span className="text-sm text-neutral-400 font-medium">
                                x{formatQuantity(item.quantity)}
                                {getSpecificUnitName(item.unit_name) &&
                                  ` ${getSpecificUnitName(item.unit_name)}`}
                              </span>
                            </div>
                            <p className="text-sm font-bold text-emerald-400">
                              {formatMoney(
                                getInvoiceItemPricing(item).subtotal,
                              )}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-neutral-400">
                            <span>
                              {getSpecificUnitName(item.unit_name)
                                ? `Precio / ${getSpecificUnitName(item.unit_name)}`
                                : "Precio c/u"}
                              :{" "}
                              {formatMoney(
                                Number(item.init_price ?? item.unit_price) || 0,
                              )}
                            </span>
                          </div>
                          {item.options?.length > 0 && (
                            <div className="text-xs text-neutral-400">
                              Opciones:{" "}
                              {item.options
                                .map(getOptionLabelWithPrice)
                                .join(", ")}
                            </div>
                          )}
                          {item.notes && (
                            <div className="text-xs text-neutral-400">
                              Observaciones: {item.notes}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {orden.observaciones && (
                  <div className="rounded-xl  bg-neutral-950/40 p-3">
                    <p className="mb-2 text-[9px] font-black uppercase tracking-widest text-neutral-400">
                      Observaciones
                    </p>
                    <p className="text-sm text-neutral-300">
                      {orden.observaciones}
                    </p>
                  </div>
                )}

                <div className="flex gap-2 flex-wrap">
                  {canDelete && (
                    <ActionButton
                      icon={Trash2}
                      label="Eliminar"
                      color="bg-red-500/10 text-red-300 hover:bg-red-500 hover:text-white"
                      onClick={() => runAction("delete", () => onDelete(orden))}
                      loading={loadingAction === "delete"}
                      loadingLabel="Eliminando..."
                    />
                  )}
                  <ActionButton
                    icon={FileText}
                    label="Factura"
                    color="bg-white/5 text-neutral-300 hover:bg-white/10"
                    onClick={() => runAction("invoice", () => onInvoice(orden))}
                    loading={loadingAction === "invoice"}
                    loadingLabel="Abriendo..."
                  />

                  {orden.trackingToken ? (
                    <>
                      <ActionButton
                        icon={Eye}
                        label="Ver seguimiento"
                        color="bg-violet-500/10 text-violet-300 hover:bg-violet-500 hover:text-white"
                        onClick={() =>
                          runAction("tracking", () => onOpenTracking(orden))
                        }
                        loading={loadingAction === "tracking"}
                        loadingLabel="Abriendo..."
                      />
                      <ActionButton
                        icon={Share2}
                        label="Compartir rastreo"
                        color="bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500 hover:text-white"
                        onClick={() =>
                          runAction("share-tracking", () =>
                            onShareTracking(orden),
                          )
                        }
                        loading={loadingAction === "share-tracking"}
                        loadingLabel="Compartiendo..."
                      />
                    </>
                  ) : (
                    <span className="flex min-h-10 items-center rounded-lg bg-white/5 px-3 py-2 text-[10px] font-bold uppercase text-neutral-400">
                      Sin enlace de rastreo
                    </span>
                  )}
                  <ActionButton
                    icon={Clipboard}
                    label="Compartir factura PDF"
                    color="bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500 hover:text-white"
                    onClick={() => runAction("share-pdf", () => onShare(orden))}
                    loading={loadingAction === "share-pdf"}
                    loadingLabel="Preparando PDF..."
                  />
                  <ActionButton
                    icon={Save}
                    label="Guardar PDF"
                    color="bg-amber-500/10 text-amber-300 hover:bg-amber-500 hover:text-white"
                    onClick={() => runAction("save-pdf", () => onSavePdf(orden))}
                    loading={loadingAction === "save-pdf"}
                    loadingLabel="Guardando PDF..."
                  />
                  <ActionButton
                    icon={Printer}
                    label="Imprimir"
                    color="bg-violet-600/15 text-violet-300 hover:bg-violet-600 hover:text-white"
                    onClick={() => runAction("print", () => onPrint(orden))}
                    loading={loadingAction === "print"}
                    loadingLabel="Preparando..."
                  />
                  <ActionButton
                    icon={Edit3}
                    label="Editar"
                    color="bg-sky-500/10 text-sky-300 hover:bg-sky-500 hover:text-white"
                    onClick={() => runAction("edit", () => onEdit(orden))}
                    loading={loadingAction === "edit"}
                    loadingLabel="Abriendo..."
                  />
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </motion.div>
    );
  },
);

const DetailBox = ({ label, value, color = "text-neutral-300" }) => (
  <div className="space-y-1">
    <p className="text-[9px] font-black uppercase tracking-widest text-neutral-400">
      {label}
    </p>
    <p className={`break-words text-sm font-semibold ${color}`}>{value}</p>
  </div>
);

const InvoicePreview = ({ order, business, onClose, onPrint }) => {
  if (!order) return null;
  const itemsSubtotal = getInvoiceItemsSubtotal(order);
  const paymentDetails = getInvoicePaymentDetails(order);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-2xl bg-neutral-900 shadow-2xl">
        <div className="flex items-center justify-between border-b border-white/10 px-5 py-4">
          <div>
            <h2 className="text-sm font-black uppercase tracking-widest text-white">
              Factura
            </h2>
            <p className="mt-1 text-[10px] text-neutral-500">
              Orden {order.numeroFactura}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-3 py-2 text-xs font-bold text-neutral-400 hover:bg-white/10 hover:text-white"
          >
            Cerrar
          </button>
        </div>

        <div className="overflow-y-auto bg-white p-5 text-black sm:p-8">
          <div className="border-b border-dashed border-black pb-4 text-center">
            {business.logoUrl && (
              <img
                src={business.logoUrl}
                alt={`Logo de ${business.name || "la tienda"}`}
                className="mx-auto mb-3 max-h-20 max-w-36 object-contain grayscale contrast-125"
              />
            )}
            {business.name && (
              <h1 className="text-xl font-black uppercase tracking-tight">
                {business.name}
              </h1>
            )}
            {business.address && (
              <p className="mt-1 text-[11px]">{business.address}</p>
            )}
            {business.phone && (
              <p className="text-[11px]">Tel. {business.phone}</p>
            )}
            <h2 className="mt-3 text-lg font-black uppercase tracking-tight">
              Factura
            </h2>
            <p className="mt-1 text-xs font-bold">N.º {order.numeroFactura}</p>
            <p className="text-[11px]">
              {order.horaIngreso} · Canal: {order.canal || "POS"}
            </p>
          </div>

          <div className="border-b border-dashed border-black py-4 text-[11px] leading-5">
            <p>
              <strong>Cliente:</strong> {order.cliente}
            </p>
            <p>
              <strong>Teléfono:</strong> {order.telefono}
            </p>
            <p>
              <strong>Entrega:</strong> {displayOrderType(order.metodoEntrega)}
            </p>
            {order.mesa && (
              <p>
                <strong>Mesa:</strong> {order.mesa}
              </p>
            )}
            {order.deliveryAddress && (
              <p>
                <strong>Dirección:</strong> {order.deliveryAddress}
              </p>
            )}
            {order.deliveryInstructions && (
              <p>
                <strong>Referencia:</strong> {order.deliveryInstructions}
              </p>
            )}
            {order.punto && (
              <p>
                <strong>Punto:</strong> {order.punto}
              </p>
            )}
            {order.deliveryMapLink && (
              <p>
                <strong>Ubicación:</strong> {order.deliveryMapLink}
              </p>
            )}
            <p>
              <strong>Estado:</strong> {order.status}
            </p>
          </div>

          <table className="w-full border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-dashed border-black text-left uppercase">
                <th className="py-2">Producto</th>
                <th className="py-2 text-center">Cant.</th>
                <th className="py-2 text-right">Precio</th>
                <th className="py-2 text-right">Total</th>
              </tr>
            </thead>
            <tbody>
              {order.items.map((item) => (
                <tr
                  key={item.id}
                  className="border-b border-dotted border-black/40 align-top"
                >
                  <td className="py-2 pr-2">
                    <div className="font-bold">{item.product_name}</div>
                    {item.options?.length > 0 && (
                      <div className="text-[10px]">
                        {item.options.map(getOptionLabelWithPrice).join(" · ")}
                      </div>
                    )}
                    {item.notes && (
                      <div className="text-[10px]">Nota: {item.notes}</div>
                    )}
                  </td>
                  <td className="py-2 text-center">{item.quantity}</td>
                  <td className="py-2 text-right">
                    {formatMoney(getInvoiceItemPricing(item).basePrice)}
                  </td>
                  <td className="py-2 text-right font-bold">
                    {formatMoney(getInvoiceItemPricing(item).subtotal)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="space-y-1 border-t border-black pt-4 text-right text-xs">
            <p>
              Subtotal: <strong>{formatMoney(itemsSubtotal)}</strong>
            </p>
            {order.deliveryFee > 0 && (
              <p>
                Domicilio: <strong>{formatMoney(order.deliveryFee)}</strong>
              </p>
            )}
            <p className="text-base font-black">
              TOTAL A PAGAR: {formatMoney(order.totalWithoutTip ?? order.total)}
            </p>
          </div>
          <div className="mt-4 border-t border-dashed border-black pt-3 text-[11px]">
            <p className="mb-1">
              <strong>Método(s) de pago:</strong>
            </p>
            {paymentDetails.map((payment, index) => (
              <p key={`${payment.method}-${index}`}>
                {payment.method}
                {payment.amount !== null
                  ? `: ${formatMoney(payment.amount)}`
                  : ""}
              </p>
            ))}
            {order.observaciones && (
              <p className="mt-2">
                <strong>Observaciones:</strong> {order.observaciones}
              </p>
            )}
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-white/10 px-5 py-4">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-white/10 px-4 py-2 text-xs font-bold text-neutral-300 hover:bg-white/10"
          >
            Cerrar
          </button>
          <button
            type="button"
            onClick={() => onPrint(order)}
            className="rounded-lg bg-violet-600 px-4 py-2 text-xs font-black uppercase text-white hover:bg-violet-500"
          >
            Imprimir factura
          </button>
        </div>
      </div>
    </div>
  );
};

const normalizeStatus = (status) => {
  const key = String(status || "").toLowerCase();
  if (["listo", "ready", "complete"].includes(key)) {
    return "listo";
  }
  if (["dispatched", "despachado"].includes(key)) {
    return "despachado";
  }
  if (["delivered", "completado"].includes(key)) {
    return "entregado";
  }
  if (["preparando", "preparing"].includes(key)) {
    return "preparando";
  }
  if (["pending", "pendiente"].includes(key)) {
    return "pendiente";
  }
  if (["confirmed", "confirmado"].includes(key)) {
    return "confirmado";
  }
  if (["cancelled", "cancelado"].includes(key)) {
    return "cancelado";
  }
  return key || "pendiente";
};

const normalizeOrderType = (orderType) => {
  const key = String(orderType || "").toLowerCase();
  if (["delivery", "domicilio"].includes(key)) return "domicilio";
  if (["pickup", "recoger"].includes(key)) return "recoger";
  if (["table", "mesa"].includes(key)) return "mesa";
  if (["point", "punto", "dine_in", "en_punto", "in_point"].includes(key)) {
    return "punto";
  }
  return key || "punto";
};

const displayOrderType = (orderType) => {
  const normalized = normalizeOrderType(orderType);
  const map = {
    punto: "Punto",
    domicilio: "Domicilio",
    mesa: "Mesa",
    recoger: "Recoger",
  };

  return (
    map[normalized] || normalized.charAt(0).toUpperCase() + normalized.slice(1)
  );
};

const getOrderDeliveryBadgeLabel = (order) =>
  normalizeOrderType(order?.metodoEntrega) === "mesa" && order?.mesa
    ? `Mesa ${order.mesa}`
    : displayOrderType(order?.metodoEntrega);

const getDeliveryBadgeClass = (orderType) =>
  METODO_ENTREGA_ESTILOS[normalizeOrderType(orderType)] ||
  "bg-neutral-500/10 text-neutral-300";

const getDeliveryDetails = (order = {}) => {
  const method = normalizeOrderType(order.order_type);

  if (method === "recoger") {
    return [];
  }

  if (method === "punto") {
    const puntoValue =
      order.punto ||
      order.point ||
      order.location_name ||
      order.pickup_point_name;
    if (!puntoValue) return [];

    return [{ label: "Punto", value: puntoValue }];
  }

  if (method === "domicilio") {
    const details = [];

    if (order.delivery_address) {
      details.push({ label: "Dirección", value: order.delivery_address });
    }

    if (
      order.delivery_instructions ||
      order.delivery_reference ||
      order.reference
    ) {
      details.push({
        label: "Referencia",
        value:
          order.delivery_instructions ||
          order.delivery_reference ||
          order.reference,
      });
    }

    if (
      order.delivery_fee !== null &&
      order.delivery_fee !== undefined &&
      order.delivery_fee !== ""
    ) {
      details.push({
        label: "Costo de domicilio",
        value: formatMoney(order.delivery_fee),
      });
    } else {
      details.push({
        label: "Costo de domicilio",
        value: "Sin definir",
      });
    }

    return details;
  }

  if (method === "mesa") {
    const details = [];

    const mesaValue = order.table_number || order.mesa;
    if (mesaValue) {
      details.push({ label: "Mesa", value: `Mesa ${mesaValue}` });
    }

    const zonaValue = order.table_zone || order.zone || order.area;
    if (zonaValue) {
      details.push({ label: "Zona", value: zonaValue });
    }

    const instruccionesValue =
      order.table_instructions || order.delivery_instructions;
    if (instruccionesValue) {
      details.push({ label: "Instrucciones", value: instruccionesValue });
    }

    return details;
  }

  return [];
};

const normalizePaymentMethod = (paymentMethod) => {
  const key = String(paymentMethod || "").toLowerCase();
  if (["cash", "efectivo"].includes(key)) return "Efectivo";
  if (["card", "tarjeta"].includes(key)) return "Tarjeta";
  if (["transfer", "transferencia"].includes(key)) return "Transferencia";
  if (["split", "dividir", "dividido"].includes(key)) return "Dividido";
  if (["variado", "por_definir"].includes(key)) return "Variado";
  return paymentMethod || "Sin pago";
};

const getOptionLabel = (option) => {
  if (typeof option === "string") return option;
  if (!option || typeof option !== "object") return "Opción";
  return (
    option.name ||
    option.nombre ||
    option.label ||
    option.option_name ||
    option.title ||
    option.text ||
    option.value ||
    "Opción"
  );
};

const getOptionExtraPrice = (option) =>
  typeof option === "object" && option
    ? Number(
        option.precio_extra ??
          option.precioExtra ??
          option.price ??
          option.price_extra ??
          option.extra_price ??
          option.extraPrice ??
          0,
      ) || 0
    : 0;

const getOptionLabelWithPrice = (option) => {
  const label = getOptionLabel(option);
  const extraPrice = getOptionExtraPrice(option);
  return extraPrice > 0 ? `${label} (+${formatMoney(extraPrice)})` : label;
};

const ORDER_DELETE_REASONS = [
  { value: "cancelled_by_customer", label: "Pedido cancelado por el cliente" },
  { value: "duplicate_order", label: "Orden duplicada" },
  { value: "entered_in_error", label: "Orden ingresada por error" },
  { value: "items_unavailable", label: "Productos no disponibles" },
  { value: "payment_issue", label: "Problema con el pago" },
  { value: "other", label: "Otro motivo" },
];

const escapeInvoiceHtml = (value) =>
  String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");

const getInvoiceItemPricing = (item) => {
  const extraTotal = (item.options || []).reduce(
    (sum, option) => sum + getOptionExtraPrice(option),
    0,
  );
  const unitPrice = Number(item.unit_price || 0);
  const initialPrice = item.init_price ?? item.initPrice;
  const basePrice =
    initialPrice != null
      ? Number(initialPrice)
      : Math.max(0, unitPrice - extraTotal);
  const totalUnitPrice = Math.max(unitPrice, basePrice + extraTotal);
  const quantity = Number(item.quantity || 0);

  return {
    basePrice,
    unitPrice: totalUnitPrice,
    subtotal: totalUnitPrice * quantity,
  };
};

const getInvoiceItemsSubtotal = (order) =>
  (order.items || []).reduce(
    (sum, item) => sum + getInvoiceItemPricing(item).subtotal,
    0,
  );

const getInvoicePaymentDetails = (order) =>
  order.paymentMethods?.length
    ? order.paymentMethods.map((payment) => ({
        method: normalizePaymentMethod(payment.metodo || payment.method),
        amount: Number(payment.monto ?? payment.amount ?? 0),
      }))
    : [{ method: order.metodoPago || "Sin pago", amount: null }];

const buildInvoicePrintHtml = (order, business = {}) => {
  const items = (order.items || [])
    .map((item) => {
      const options = (item.options || [])
        .map(getOptionLabelWithPrice)
        .filter(Boolean)
        .join(" · ");
      const unit = getSpecificUnitName(item.unit_name);
      const quantity = `${formatQuantity(item.quantity)}${unit ? ` ${unit}` : ""}`;
      const { basePrice, subtotal } = getInvoiceItemPricing(item);
      return `<tr>
        <td><strong>${escapeInvoiceHtml(item.product_name)}</strong>${options ? `<small>${escapeInvoiceHtml(options)}</small>` : ""}${item.notes ? `<small>Nota: ${escapeInvoiceHtml(item.notes)}</small>` : ""}</td>
        <td class="center">${escapeInvoiceHtml(quantity)}</td>
        <td class="right">${formatMoney(basePrice)}</td>
        <td class="right">${formatMoney(subtotal)}</td>
      </tr>`;
    })
    .join("");
  const subtotal = getInvoiceItemsSubtotal(order);
  const deliveryFee = Number(order.deliveryFee || 0);
  const logoUrl = /^https?:\/\//i.test(String(business.logoUrl || ""))
    ? `<img class="logo" src="${escapeInvoiceHtml(business.logoUrl)}" alt="${escapeInvoiceHtml(business.name || "Logo de la tienda")}">`
    : "";
  const paymentDetails = getInvoicePaymentDetails(order)
    .map(
      (payment) =>
        `<p><strong>${escapeInvoiceHtml(payment.method)}:</strong> ${payment.amount === null ? "Sin detalle de pago" : formatMoney(payment.amount)}</p>`,
    )
    .join("");
  const deliveryDetails = [
    order.deliveryAddress &&
      `<p><strong>Dirección:</strong> ${escapeInvoiceHtml(order.deliveryAddress)}</p>`,
    order.deliveryInstructions &&
      `<p><strong>Referencia:</strong> ${escapeInvoiceHtml(order.deliveryInstructions)}</p>`,
    order.mesa &&
      `<p><strong>Mesa:</strong> ${escapeInvoiceHtml(order.mesa)}</p>`,
    order.punto &&
      `<p><strong>Punto:</strong> ${escapeInvoiceHtml(order.punto)}</p>`,
  ]
    .filter(Boolean)
    .join("");
  const mapsLink = /^https?:\/\//i.test(String(order.deliveryMapLink || ""))
    ? `<p><strong>Ubicación:</strong> <a href="${escapeInvoiceHtml(order.deliveryMapLink)}">Ver en Google Maps</a></p>`
    : "";

  return `<!doctype html>
    <html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <title>Factura ${escapeInvoiceHtml(order.numeroFactura)}</title>
    <style>
      *{box-sizing:border-box}body{font:12px Arial,sans-serif;color:#111;margin:0;padding:24px}
      .invoice{max-width:760px;margin:0 auto}.header{text-align:center;border-bottom:1px dashed #555;padding-bottom:16px}
      .logo{display:block;max-width:150px;max-height:90px;object-fit:contain;margin:0 auto 10px;filter:grayscale(1) contrast(1.15)}
      h1{font-size:20px;margin:8px 0 4px}.muted,small{color:#444}.muted{margin:3px 0}
      .columns{display:grid;grid-template-columns:1fr 1fr;gap:20px;padding:14px 0;border-bottom:1px dashed #555}
      h2{font-size:11px;text-transform:uppercase;margin:0 0 7px}p{margin:4px 0;line-height:1.4}
      table{width:100%;border-collapse:collapse;margin-top:12px}th,td{padding:8px 5px;border-bottom:1px solid #bbb;text-align:left;vertical-align:top}
      th{border-top:1px solid #333;border-bottom:1px solid #333;text-transform:uppercase;font-size:10px}
      td small{display:block;margin-top:3px}.right{text-align:right}.center{text-align:center;white-space:nowrap}
      .totals{width:min(100%,320px);margin:14px 0 0 auto}.totals p{display:flex;justify-content:space-between}
      .grand{border-top:1px solid #111;padding-top:8px;font-size:16px;font-weight:bold}
      .notes{border-top:1px dashed #555;margin-top:16px;padding-top:12px}.footer{text-align:center;margin-top:22px;font-size:10px}
      @media print{body{padding:0}.invoice{max-width:none}.logo{filter:grayscale(1) contrast(1.3);print-color-adjust:exact;-webkit-print-color-adjust:exact}a{color:#111;text-decoration:none}}
    </style></head><body><main class="invoice">
      <header class="header">${logoUrl}${business.name ? `<h1>${escapeInvoiceHtml(business.name)}</h1>` : "<h1>Factura</h1>"}${business.address ? `<p class="muted">${escapeInvoiceHtml(business.address)}</p>` : ""}${business.phone ? `<p class="muted">Tel. ${escapeInvoiceHtml(business.phone)}</p>` : ""}
      <p><strong>Factura N.º ${escapeInvoiceHtml(order.numeroFactura)}</strong></p><p class="muted">${escapeInvoiceHtml(order.horaIngreso)} · ${escapeInvoiceHtml(displayOrderType(order.metodoEntrega))}</p></header>
      <section class="columns"><div><h2>Cliente</h2><p><strong>${escapeInvoiceHtml(order.cliente)}</strong></p><p>${escapeInvoiceHtml(order.telefono)}</p>${deliveryDetails}${mapsLink}</div>
      <div><h2>Orden y pago</h2><p><strong>Estado:</strong> ${escapeInvoiceHtml(order.status || "pendiente")}</p><p><strong>Canal:</strong> ${escapeInvoiceHtml(order.canal || "POS")}</p>${paymentDetails}</div></section>
      <table><thead><tr><th>Producto</th><th class="center">Cantidad</th><th class="right">Precio</th><th class="right">Total</th></tr></thead><tbody>${items || '<tr><td colspan="4">Sin productos</td></tr>'}</tbody></table>
      <section class="totals"><p><span>Subtotal</span><strong>${formatMoney(subtotal)}</strong></p>${deliveryFee > 0 ? `<p><span>Domicilio</span><strong>${formatMoney(deliveryFee)}</strong></p>` : ""}<p class="grand"><span>Total a pagar</span><span>${formatMoney(order.totalWithoutTip ?? order.total)}</span></p></section>
      ${order.observaciones ? `<section class="notes"><h2>Observaciones</h2><p>${escapeInvoiceHtml(order.observaciones)}</p></section>` : ""}
      <footer class="footer">Gracias por tu compra</footer>
    </main></body></html>`;
};

const mapDatabaseOrderToUi = (order) => {
  const createdAt = order.created_at ? new Date(order.created_at) : new Date();
  const items = Array.isArray(order.order_items) ? order.order_items : [];
  const metodoEntrega = normalizeOrderType(order.order_type);
  let metadata = order.metadata || {};
  if (typeof metadata === "string") {
    try {
      metadata = JSON.parse(metadata);
    } catch {
      metadata = {};
    }
  }
  const canal = metadata.canal || "POS";
  const total = Number(order.total || 0);
  const deliveryFee = Number(order.delivery_fee || 0);
  const tipAmount = Number(order.tip_amount || 0);
  const isMarketplaceOrder =
    String(canal).toLowerCase() === "marketplace" ||
    Boolean(metadata.tracking_token || metadata.createdFrom === "web_app");
  const itemsSubtotal = items.reduce((sum, item) => {
    if (isMarketplaceOrder) {
      return sum + getInvoiceItemPricing(item).subtotal;
    }

    const subtotal = Number(item.subtotal);
    if (Number.isFinite(subtotal) && subtotal > 0) return sum + subtotal;

    return sum + (Number(item.unit_price) || 0) * (Number(item.quantity) || 0);
  }, 0);
  const marketplaceItemsSubtotal =
    itemsSubtotal > 0 ? itemsSubtotal : Math.max(0, total);
  const totalWithoutTip = isMarketplaceOrder
    ? marketplaceItemsSubtotal + deliveryFee
    : Math.max(0, total - tipAmount);

  return {
    id: order.id,
    numeroFactura:
      order.order_number || `ORD-${String(order.id).slice(0, 8).toUpperCase()}`,
    tipoEntrega: metodoEntrega,
    metodoEntrega: metodoEntrega,
    detalleEntrega:
      order.delivery_address ||
      order.delivery_instructions ||
      (order.mesa ? `Mesa ${order.mesa}` : "Sin detalle"),
    deliveryDetails: getDeliveryDetails(order),
    total,
    totalWithoutTip,
    deliveryFee,
    tipAmount,
    tipPercent: Number(metadata.tip_percent || 0),
    status: normalizeStatus(order.status),
    databaseStatus: String(order.status || "pending").toLowerCase(),
    deliveryStatus: String(order.delivery_status || "").toLowerCase(),
    origen: "pos",
    cliente: order.customer_name || "Cliente",
    telefono: order.customer_phone || "Sin teléfono",
    mesa: order.mesa || "",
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
    canal,
    punto: order.punto || "",
    paymentMethods: Array.isArray(metadata.payment_methods)
      ? metadata.payment_methods
      : [],
    trackingToken: metadata.tracking_token || "",
    pago: normalizePaymentMethod(order.payment_method),
    metodoPago: normalizePaymentMethod(order.payment_method),
    horaIngreso: formatDateTime(order.created_at),
    fecha: createdAt.toISOString().slice(0, 10),
    fechaLocal: getLocalDateKey(createdAt),
    observaciones: order.notes || "",
    items: items.map((item) => ({
      id: item.id,
      product_id: item.product_id,
      product_name: item.product_name || "Producto",
      quantity: Number(item.quantity || 0),
      unit_name: item.unit_name || "UNIDAD",
      init_price: item.init_price == null ? null : Number(item.init_price),
      unit_price: Number(item.unit_price || 0),
      subtotal: isMarketplaceOrder
        ? (Number(item.unit_price) || 0) * (Number(item.quantity) || 0)
        : Number(item.subtotal || 0),
      options: Array.isArray(item.options) ? item.options : [],
      notes: item.notes || "",
    })),
  };
};

// --- COMPONENTE PRINCIPAL ---
const Ordenes = () => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const [notificationOrderId, setNotificationOrderId] = useState(
    location.state?.openOrderId ||
      new URLSearchParams(location.search).get("openOrderId") ||
      null,
  );
  const [orders, setOrders] = useState([]);
  const [ordersBusinessId, setOrdersBusinessId] = useState(null);
  const [loadingOrders, setLoadingOrders] = useState(true);
  const [ordersError, setOrdersError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdated, setLastUpdated] = useState(null);
  const [canDelete, setCanDelete] = useState(false);
  const [searchTerm, setSearchTerm] = useState("");
  const [deliveryFilter, setDeliveryFilter] = useState("");
  const [dateFilter, setDateFilter] = useState("");
  const [customDateRange, setCustomDateRange] = useState({
    start: "",
    end: "",
  });
  const [sortBy, setSortBy] = useState("");
  const [ordersPage, setOrdersPage] = useState(0);
  const [hasMoreOrders, setHasMoreOrders] = useState(true);
  const [loadingMoreOrders, setLoadingMoreOrders] = useState(false);
  const [invoiceOrder, setInvoiceOrder] = useState(null);
  const [trackingOrder, setTrackingOrder] = useState(null);
  const [blockedEditOrder, setBlockedEditOrder] = useState(null);
  const [orderPendingDeletion, setOrderPendingDeletion] = useState(null);
  const [deleteConfirmationNumber, setDeleteConfirmationNumber] = useState("");
  const [deleteReasonCode, setDeleteReasonCode] = useState("");
  const [deleteReasonDetails, setDeleteReasonDetails] = useState("");
  const [isDeletingOrder, setIsDeletingOrder] = useState(false);
  const [deleteOrderError, setDeleteOrderError] = useState("");
  const [invoiceBusiness, setInvoiceBusiness] = useState({
    name: "",
    logoUrl: "",
    address: "",
    phone: "",
  });
  const [publicCourierEnabled, setPublicCourierEnabled] = useState(true);
  const businessIdRef = useRef(null);

  useEffect(() => {
    const requestedOrderId =
      location.state?.openOrderId ||
      new URLSearchParams(location.search).get("openOrderId");
    if (requestedOrderId) {
      setNotificationOrderId(requestedOrderId);
    }
  }, [location.search, location.state]);

  const loadBusinessOrders = async () => {
    if (!user?.id) {
      setOrders([]);
      setOrdersBusinessId(null);
      setInvoiceBusiness({ name: "", logoUrl: "", address: "", phone: "" });
      setOrdersError("");
      setLoadingOrders(false);
      return;
    }

    if (refreshing) return;

    setRefreshing(true);
    setLoadingOrders(true);
    setOrdersError("");

    try {
      const { data: profile, error: profileError } = await supabase
        .from("profiles")
        .select("business_id, role")
        .eq("id", user.id)
        .maybeSingle();

      if (profileError || !profile?.business_id) {
        setOrders([]);
        setOrdersBusinessId(null);
        setCanDelete(false);
        setOrdersError(
          profileError?.message ||
            "No se pudo identificar el negocio para cargar las órdenes.",
        );
        setLoadingOrders(false);
        return;
      }

      const isAdminRole = [
        "admin",
        "owner",
        "super_admin",
        "dueño",
        "dueno",
      ].includes(String(profile.role || "").toLowerCase());
      setCanDelete(isAdminRole);

      const [ordersResult, businessResult, businessInfoResult] =
        await Promise.all([
          supabase
            .from("orders")
            .select("*, order_items(*)")
            .eq("business_id", profile.business_id)
            .eq("is_reservation", false)
            .order("created_at", { ascending: false })
            .range(0, 29),
          supabase
            .from("businesses")
            .select("name,logo_url")
            .eq("id", profile.business_id)
            .maybeSingle(),
          supabase
            .from("business_info")
            .select("address,whatsapp_phone,public_courier_enabled")
            .eq("business_id", profile.business_id)
            .maybeSingle(),
        ]);
      const { data, error } = ordersResult;

      if (error) {
        console.error("Error cargando órdenes por negocio:", error);
        setOrders([]);
        setOrdersBusinessId(null);
        setOrdersError(error.message || "No se pudieron cargar las órdenes.");
        return;
      }

      if (businessResult.error) {
        console.error(
          "Error cargando datos de la tienda para la factura:",
          businessResult.error,
        );
      }
      if (businessInfoResult.error) {
        console.error(
          "Error cargando contacto de la tienda para la factura:",
          businessInfoResult.error,
        );
      }
      setInvoiceBusiness({
        name: businessResult.data?.name || "",
        logoUrl: businessResult.data?.logo_url || "",
        address: businessInfoResult.data?.address || "",
        phone: businessInfoResult.data?.whatsapp_phone || "",
      });
      setPublicCourierEnabled(
        businessInfoResult.data?.public_courier_enabled !== false,
      );

      businessIdRef.current = profile.business_id;
      const ordersWithUnits = await hydrateOrderItemUnits(data || []);
      setOrders(ordersWithUnits.map(mapDatabaseOrderToUi));
      setOrdersBusinessId(profile.business_id);
      setOrdersPage(0);
      setHasMoreOrders((data || []).length === 30);
      setLastUpdated(new Date());
    } catch (error) {
      console.error("Error al cargar órdenes:", error);
      setOrders([]);
      setOrdersBusinessId(null);
      setOrdersError(
        error?.message ||
          "No se pudo conectar con Supabase. Revisa tu conexión a internet.",
      );
    } finally {
      setLoadingOrders(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadBusinessOrders();
  }, [user]);

  useEffect(() => {
    if (!ordersBusinessId) return undefined;

    const subscription = supabase
      .channel(`pos-orders-status-${ordersBusinessId}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "orders",
          filter: `business_id=eq.${ordersBusinessId}`,
        },
        ({ new: updatedOrder }) => {
          setLastUpdated(new Date());
          const databaseStatus = String(
            updatedOrder.status || "pending",
          ).toLowerCase();
          setOrders((current) =>
            current.map((order) =>
              String(order.id) === String(updatedOrder.id)
                ? {
                    ...order,
                    status: normalizeStatus(databaseStatus),
                    databaseStatus,
                    deliveryStatus: String(
                      updatedOrder.delivery_status || "",
                    ).toLowerCase(),
                  }
                : order,
            ),
          );
        },
      )
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error("Realtime de órdenes no disponible:", status);
        }
      });

    return () => {
      void supabase.removeChannel(subscription);
    };
  }, [ordersBusinessId]);

  const loadMoreOrders = async () => {
    if (
      !businessIdRef.current ||
      !hasMoreOrders ||
      loadingMoreOrders ||
      refreshing
    ) {
      return;
    }

    setLoadingMoreOrders(true);
    const nextPage = ordersPage + 1;
    const from = nextPage * 30;
    const { data, error } = await supabase
      .from("orders")
      .select("*, order_items(*)")
      .eq("business_id", businessIdRef.current)
      .eq("is_reservation", false)
      .order("created_at", { ascending: false })
      .range(from, from + 29);

    if (error) {
      console.error("Error cargando más órdenes:", error);
    } else {
      let ordersWithUnits;
      try {
        ordersWithUnits = await hydrateOrderItemUnits(data || []);
      } catch (unitError) {
        console.error(
          "No se pudieron completar las unidades de las órdenes:",
          unitError,
        );
        setLoadingMoreOrders(false);
        return;
      }
      setOrders((current) => [
        ...current,
        ...ordersWithUnits.map(mapDatabaseOrderToUi),
      ]);
      setOrdersPage(nextPage);
      setHasMoreOrders((data || []).length === 30);
    }
    setLoadingMoreOrders(false);
  };

  // Estado dinámico: se abre automáticamente el año-mes actual (ej: "2026-05")
  const [openMonths, setOpenMonths] = useState(() => {
    const d = new Date();
    const currentMonthKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    return { [currentMonthKey]: true };
  });

  useEffect(() => {
    if (!notificationOrderId) return;
    const targetOrder = orders.find(
      (order) => String(order.id) === String(notificationOrderId),
    );
    if (!targetOrder) return;

    setSearchTerm("");
    setDeliveryFilter("");
    setDateFilter("");
    setCustomDateRange({ start: "", end: "" });
    const [year, month] = (targetOrder.fechaLocal || targetOrder.fecha || "")
      .split("-")
      .slice(0, 2);
    if (year && month) {
      setOpenMonths((current) => ({
        ...current,
        [`${year}-${month}`]: true,
      }));
    }
    if (
      location.state?.openOrderId ||
      new URLSearchParams(location.search).has("openOrderId")
    ) {
      navigate(location.pathname, { replace: true, state: null });
    }
  }, [
    location.pathname,
    location.search,
    location.state,
    navigate,
    notificationOrderId,
    orders,
  ]);

  // 1. Filtrado, búsqueda y ordenamiento de registros totales
  const filteredOrdenes = useMemo(() => {
    let result = [...orders];

    if (searchTerm) {
      const term = searchTerm.toLowerCase();
      result = result.filter((o) => {
        const numeroPedido = String(o.numeroFactura || "").toLowerCase();
        const idOrden = String(o.id || "").toLowerCase();
        const cliente = String(o.cliente || "").toLowerCase();
        const detalle = String(o.detalleEntrega || "").toLowerCase();

        return (
          idOrden.includes(term) ||
          numeroPedido.includes(term) ||
          cliente.includes(term) ||
          detalle.includes(term)
        );
      });
    }

    if (deliveryFilter) {
      result = result.filter((o) => o.tipoEntrega === deliveryFilter);
    }

    if (
      dateFilter === "personalizado" &&
      customDateRange.start &&
      customDateRange.end
    ) {
      const start = new Date(customDateRange.start);
      const end = new Date(customDateRange.end);
      end.setHours(23, 59, 59, 999);
      result = result.filter((o) => {
        const orderDate = new Date(o.fecha);
        return orderDate >= start && orderDate <= end;
      });
    } else if (dateFilter && dateFilter !== "personalizado") {
      const { start, end } = getDateRange(dateFilter);
      result = result.filter((o) => {
        const orderDate = new Date(o.fecha);
        return orderDate >= start && orderDate < end;
      });
    }

    result.sort((a, b) => {
      switch (sortBy) {
        case "reciente":
          return new Date(b.fecha) - new Date(a.fecha);
        case "antiguo":
          return new Date(a.fecha) - new Date(b.fecha);
        case "mayor_precio":
          return b.total - a.total;
        case "menor_precio":
          return a.total - b.total;
        case "cliente":
          return a.cliente.localeCompare(b.cliente);
        default:
          return 0;
      }
    });

    return result;
  }, [orders, searchTerm, deliveryFilter, dateFilter, customDateRange, sortBy]);

  // Agrupación jerárquica: año > mes, con lo más reciente primero.
  const groupedOrdersByYear = useMemo(() => {
    const groups = {};
    filteredOrdenes.forEach((orden) => {
      if (!orden.fecha) return;
      const [year, month] = (orden.fechaLocal || orden.fecha).split("-");
      const yearKey = year;
      const monthKey = `${year}-${month}`;
      if (!groups[yearKey]) groups[yearKey] = {};
      if (!groups[yearKey][monthKey]) groups[yearKey][monthKey] = [];
      groups[yearKey][monthKey].push(orden);
    });
    return groups;
  }, [filteredOrdenes]);

  const toggleMonthAccordion = (monthKey) => {
    setOpenMonths((prev) => ({
      ...prev,
      [monthKey]: !prev[monthKey],
    }));
  };

  const formatMonthSpan = (monthKey) => {
    const [year, month] = monthKey.split("-");
    const monthIndex = parseInt(month, 10) - 1;
    return `${NOMBRES_MESES[monthIndex]} ${year}`.toUpperCase();
  };

  const today = new Date();
  const todayKey = getLocalDateKey(today);
  const yesterday = new Date(today);
  yesterday.setDate(yesterday.getDate() - 1);
  const yesterdayKey = getLocalDateKey(yesterday);

  const handleStatusChange = async (orden, type, value) => {
    if (isDeliveryLockedInPos(orden)) {
      setBlockedEditOrder(orden);
      return;
    }

    const updates =
      type === "delivery"
        ? {
            status: "dispatched",
            delivery_status: value,
            updated_at: new Date().toISOString(),
          }
        : { status: value, updated_at: new Date().toISOString() };
    const { data, error } = await supabase
      .from("orders")
      .update(updates)
      .eq("id", orden.id)
      .select("id")
      .single();

    if (error) throw error;
    if (!data) throw new Error("No se pudo actualizar la orden.");

    setOrders((current) =>
      current.map((currentOrder) => {
        if (currentOrder.id !== orden.id) return currentOrder;
        if (type === "delivery") {
          return { ...currentOrder, status: "despachado", databaseStatus: "dispatched", deliveryStatus: value };
        }
        return {
          ...currentOrder,
          status: normalizeStatus(value),
          databaseStatus: value,
        };
      }),
    );
  };

  const handleDelete = async (orden) => {
    if (!canDelete) {
      alert("Solo el administrador puede eliminar órdenes.");
      return;
    }

    setOrderPendingDeletion(orden);
    setDeleteConfirmationNumber("");
    setDeleteReasonCode("");
    setDeleteReasonDetails("");
    setDeleteOrderError("");
  };

  const confirmDeleteOrder = async (event) => {
    event.preventDefault();
    if (
      !orderPendingDeletion ||
      deleteConfirmationNumber !==
        String(orderPendingDeletion.numeroFactura || orderPendingDeletion.id) ||
      !deleteReasonCode ||
      (deleteReasonCode === "other" && !deleteReasonDetails.trim())
    ) {
      return;
    }

    setIsDeletingOrder(true);
    setDeleteOrderError("");
    try {
      const { error } = await supabase.rpc("archive_and_delete_order", {
        p_order_id: orderPendingDeletion.id,
        p_reason_code: deleteReasonCode,
        p_reason_details: deleteReasonDetails.trim() || null,
      });
      if (error) throw error;

      setOrders((current) =>
        current.filter(
          (currentOrder) => currentOrder.id !== orderPendingDeletion.id,
        ),
      );
      setOrderPendingDeletion(null);
      setDeleteConfirmationNumber("");
      setDeleteReasonCode("");
      setDeleteReasonDetails("");
    } catch (error) {
      console.error("Error eliminando orden:", error);
      setDeleteOrderError(
        error?.message
          ? `No se pudo eliminar la orden: ${error.message}`
          : "No se pudo eliminar la orden. Inténtalo de nuevo.",
      );
    } finally {
      setIsDeletingOrder(false);
    }
  };

  const handlePrint = (orden) => {
    printOrderInvoice(orden, invoiceBusiness);
  };

  const handleInvoice = (orden) => setInvoiceOrder(orden);

  const handleShare = async (orden) => {
    try {
      const result = await shareOrderInvoicePdf(orden, invoiceBusiness);
      if (result === "downloaded") {
        alert("El PDF quedó descargado y listo para compartir.");
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
      console.error("Error al compartir:", error);
      alert("No se pudo generar o compartir el PDF de la factura.");
    }
  };

  const getTrackingUrl = (orden) => {
    if (!orden.trackingToken || !orden.numeroFactura) return null;
    const url = new URL("/marketplace/seguimiento", window.location.origin);
    url.searchParams.set("order", orden.numeroFactura);
    url.searchParams.set("token", orden.trackingToken);
    return url.toString();
  };

  const handleOpenTracking = (orden) => {
    const trackingUrl = getTrackingUrl(orden);
    if (!trackingUrl) {
      alert("Esta orden no tiene un enlace de seguimiento disponible.");
      return;
    }
    setTrackingOrder({ ...orden, trackingUrl });
  };

  const handleShareTracking = async (orden) => {
    const trackingUrl = getTrackingUrl(orden);
    if (!trackingUrl) {
      alert("Esta orden no tiene un enlace de seguimiento disponible.");
      return;
    }

    const title = `Seguimiento del pedido ${orden.numeroFactura}`;
    const text = `Consulta el estado de tu pedido ${orden.numeroFactura}: ${trackingUrl}`;

    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title, text, url: trackingUrl });
        return;
      }

      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(trackingUrl);
        alert(
          "Enlace de seguimiento copiado. Ya puedes compartirlo con el cliente.",
        );
        return;
      }

      window.prompt(
        "Copia este enlace de seguimiento para compartirlo:",
        trackingUrl,
      );
    } catch (error) {
      if (error?.name === "AbortError") return;
      console.error("Error compartiendo el enlace de seguimiento:", error);
      alert("No se pudo compartir el enlace de seguimiento.");
    }
  };

  const handleSavePdf = async (orden) => {
    try {
      await downloadOrderInvoicePdf(orden, invoiceBusiness);
    } catch (error) {
      console.error("Error guardando el PDF de la factura:", error);
      alert("No se pudo guardar el PDF de la factura.");
    }
  };

  const handleEdit = (orden) => {
    if (isDeliveryLockedInPos(orden)) {
      setBlockedEditOrder(orden);
      return;
    }

    const deliveryMethodMap = {
      mesa: "table",
      recoger: "pickup",
      domicilio: "delivery",
      punto: "point",
    };

    navigate("/pos", {
      state: {
        mesaEdit: {
          orderId: orden.id,
          orderNumber: orden.numeroFactura,
          trackingToken: orden.trackingToken,
          orderStatus: orden.databaseStatus,
          orderType: orden.metodoEntrega,
          mesa: orden.mesa,
          numero: orden.mesa,
          deliveryMethod: deliveryMethodMap[orden.metodoEntrega],
          customerName: orden.cliente,
          customerPhone: orden.telefono,
          paymentMethod: orden.metodoPago,
          paymentMethods: orden.paymentMethods,
          total: orden.total,
          deliveryFee: orden.deliveryFee,
          address: orden.deliveryAddress,
          deliveryMapLink: orden.deliveryMapLink,
          deliveryLocation: orden.deliveryLocation,
          referencePoint: orden.deliveryInstructions,
          locationText: orden.punto,
          notes: orden.observaciones,
          comanda: orden.items.map((item) => ({
            id: item.id,
            productId: item.product_id,
            name: item.product_name,
            qty: item.quantity,
            price: item.unit_price,
            initPrice: item.init_price,
            notes: item.notes,
            options: item.options,
            selectedOptions: item.options,
          })),
        },
      },
    });
  };

  const handleOpenMap = (orden) => {
    const openCoordinates = (latitude, longitude) => {
      const mapsUrl = new URL("https://www.google.com/maps/search/");
      mapsUrl.searchParams.set("api", "1");
      mapsUrl.searchParams.set(
        "query",
        `${Number(latitude)},${Number(longitude)}`,
      );
      window.open(mapsUrl.href, "_blank", "noopener,noreferrer");
    };

    const savedLocation = orden.deliveryLocation || {};
    const lat =
      savedLocation.latitude ??
      orden.latitude ??
      orden.lat ??
      orden.location_lat ??
      null;
    const lng =
      savedLocation.longitude ??
      orden.longitude ??
      orden.lng ??
      orden.location_lng ??
      null;
    if (
      lat !== null &&
      lng !== null &&
      Number.isFinite(Number(lat)) &&
      Number.isFinite(Number(lng))
    ) {
      openCoordinates(lat, lng);
      return;
    }

    const savedMapLink = String(orden.deliveryMapLink || "").trim();
    if (savedMapLink) {
      try {
        const parsedLink = new URL(savedMapLink);
        const isGoogleMapsLink =
          parsedLink.protocol === "https:" &&
          [
            "google.com",
            "www.google.com",
            "maps.google.com",
            "maps.app.goo.gl",
          ].includes(parsedLink.hostname.toLowerCase());
        if (isGoogleMapsLink) {
          const linkCoordinates =
            parsedLink.href.match(
              /@(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/,
            ) ||
            parsedLink.href.match(
              /!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/i,
            );
          if (linkCoordinates) {
            openCoordinates(linkCoordinates[1], linkCoordinates[2]);
            return;
          }
          window.open(parsedLink.href, "_blank", "noopener,noreferrer");
          return;
        }
      } catch {
        // Use stored coordinates or address when the saved link is invalid.
      }
    }

    if (orden.delivery_address) {
      const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(orden.delivery_address)}`;
      window.open(mapsUrl, "_blank", "noopener,noreferrer");
      return;
    }

    alert("Aún no hay coordenadas o dirección válida para este domicilio.");
  };

  return (
    <div className="min-h-screen bg-background text-white p-4 font-sans">
      <header className="mx-auto mb-6 max-w-7xl space-y-5">
        {/* Título y Buscador Dinámico */}
        <div className="mb-3 flex flex-col justify-between gap-4">
          <div className="flex items-center justify-between gap-3">
            <h1 className="font-sans text-2xl font-black tracking-tighter text-white">
              Órdenes
            </h1>
            <div className="flex items-center gap-2">
              {lastUpdated && (
                <span className="text-xs text-neutral-400">
                  Actualizado {lastUpdated.toLocaleTimeString("es-CO")}
                </span>
              )}
              <button
                type="button"
                onClick={loadBusinessOrders}
                disabled={refreshing}
                title={
                  refreshing ? "Actualizando órdenes" : "Actualizar órdenes"
                }
                aria-label="Actualizar órdenes"
                className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-xl text-violet-300 transition-colors hover:bg-violet-500/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RefreshCcw
                  size={14}
                  className={refreshing ? "animate-spin" : ""}
                />
              </button>
            </div>
          </div>
          <div className="relative w-full">
            <Search
              className="absolute left-3 top-1/2 -translate-y-1/2 text-violet-400/70"
              size={16}
            />
            <input
              type="text"
              placeholder="Buscar por nombre o número de pedido..."
              value={searchTerm}
              onChange={(e) => {
                setSearchTerm(e.target.value);
              }}
              aria-label="Buscar por nombre o número de pedido"
              className="min-h-12 w-full rounded-xl bg-neutral-900 py-3 pl-10 pr-10 text-sm text-neutral-100 outline-none transition-shadow placeholder:text-neutral-500 focus:ring-2 focus:ring-violet-500/40"
            />
            <div className="absolute right-3 top-1/2 -translate-y-1/2 flex items-center justify-center">
              <AnimatePresence mode="wait">
                {searchTerm ? (
                  <motion.button
                    key="clear"
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    transition={{ duration: 0.12 }}
                    onClick={() => {
                      setSearchTerm("");
                    }}
                    type="button"
                    aria-label="Borrar búsqueda"
                    className="rounded p-1 text-neutral-400 transition-colors hover:text-red-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-400/60"
                    title="Borrar búsqueda"
                  >
                    <X size={14} />
                  </motion.button>
                ) : (
                  <motion.button
                    key="paste"
                    initial={{ opacity: 0, scale: 0.8 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.8 }}
                    transition={{ duration: 0.12 }}
                    onClick={async () => {
                      try {
                        const text = await navigator.clipboard.readText();
                        setSearchTerm(text);
                      } catch (err) {
                        console.error(
                          "Error al acceder al portapapeles: ",
                          err,
                        );
                      }
                    }}
                    type="button"
                    aria-label="Pegar búsqueda desde el portapapeles"
                    className="rounded p-1 text-neutral-400 transition-colors hover:text-violet-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
                    title="Pegar desde el portapapeles"
                  >
                    <Clipboard size={14} />
                  </motion.button>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

        {/* Filtros */}
        <div className="flex flex-wrap gap-3 rounded-2xl bg-neutral-900/30 p-4">
          <TerminalSelect
            label="Ordenar Por"
            value={sortBy}
            options={[
              { id: "reciente", label: "Más Reciente" },
              { id: "antiguo", label: "Más Antiguo" },
              { id: "mayor_precio", label: "Mayor Precio" },
              { id: "menor_precio", label: "Menor Precio" },
              { id: "cliente", label: "Por Cliente" },
            ]}
            onChange={setSortBy}
            onClear={() => setSortBy("reciente")}
            icon={ArrowUpDown}
          />
          <TerminalSelect
            label="Método de Entrega"
            value={deliveryFilter}
            options={METODOS_ENTREGA}
            onChange={(v) => {
              setDeliveryFilter(v);
            }}
            onClear={() => setDeliveryFilter("")}
            icon={Filter}
          />
          <TerminalSelect
            label="Fecha"
            value={dateFilter}
            options={PERIODOS_FECHA}
            onChange={(v) => {
              setDateFilter(v);
            }}
            onClear={() => setDateFilter("")}
            icon={CalendarIcon}
          />

          {dateFilter === "personalizado" && (
            <motion.div
              initial={{ opacity: 0, x: -20 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -20 }}
              className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2"
            >
              <div className="flex flex-col gap-1.5">
                <label className="ml-1 text-[9px] font-black uppercase tracking-widest text-neutral-400">
                  Desde
                </label>
                <input
                  type="date"
                  value={customDateRange.start}
                  onChange={(e) =>
                    setCustomDateRange({
                      ...customDateRange,
                      start: e.target.value,
                    })
                  }
                  className="min-h-10 rounded-xl bg-neutral-900 px-3 py-2.5 text-sm text-neutral-200 outline-none focus:ring-2 focus:ring-violet-500/40"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="ml-1 text-[9px] font-black uppercase tracking-widest text-neutral-400">
                  Hasta
                </label>
                <input
                  type="date"
                  value={customDateRange.end}
                  onChange={(e) =>
                    setCustomDateRange({
                      ...customDateRange,
                      end: e.target.value,
                    })
                  }
                  className="min-h-10 rounded-xl bg-neutral-900 px-3 py-2.5 text-sm text-neutral-200 outline-none focus:ring-2 focus:ring-violet-500/40"
                />
              </div>
            </motion.div>
          )}
        </div>
      </header>

      {/* Listado de Órdenes organizado por año y mes */}
      <main className="mx-auto max-w-7xl space-y-4 pb-20">
        {loadingOrders ? (
          <SubLoading
            label="Cargando órdenes"
            className="py-20"
            dotClassName="bg-violet-400"
          />
        ) : ordersError ? (
          <div className="rounded-2xl bg-amber-500/5 px-6 py-10 text-center">
            <p className="text-sm font-bold text-amber-200">
              No se pudieron cargar las órdenes
            </p>
            <p className="mx-auto mt-2 max-w-xl text-xs text-neutral-400">
              {ordersError}
            </p>
            <button
              type="button"
              onClick={loadBusinessOrders}
              disabled={refreshing}
              className="mt-5 rounded-xl bg-amber-500/10 px-4 py-2.5 text-xs font-bold text-amber-200 transition-colors hover:bg-amber-500/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/60 disabled:cursor-wait disabled:opacity-50"
            >
              {refreshing ? "Reintentando..." : "Reintentar"}
            </button>
          </div>
        ) : filteredOrdenes.length === 0 ? (
          <div className="rounded-2xl bg-neutral-900/30 px-5 py-14 text-center">
            <p className="text-base font-semibold text-neutral-300">
              {searchTerm || deliveryFilter
                ? "No hay órdenes que coincidan"
                : "Sin órdenes"}
            </p>
          </div>
        ) : (
          <>
            {Object.keys(groupedOrdersByYear)
              .sort((a, b) => Number(b) - Number(a))
              .map((yearKey, yearIndex) => {
                const months = groupedOrdersByYear[yearKey];
                const monthKeys = Object.keys(months).sort().reverse();

                return (
                  <section key={yearKey} className="space-y-3">
                    {monthKeys.map((monthKey, monthIndex) => {
                      const isDefaultOpen = yearIndex === 0 && monthIndex === 0;
                      const isOpen = openMonths[monthKey] ?? isDefaultOpen;
                      const monthOrders = months[monthKey];
                      const firstOrderIndexByDate = new Map();
                      monthOrders.forEach((orden, index) => {
                        const dateKey = orden.fechaLocal || orden.fecha;
                        if (!firstOrderIndexByDate.has(dateKey)) {
                          firstOrderIndexByDate.set(dateKey, index);
                        }
                      });

                      return (
                        <div key={monthKey} className="space-y-3">
                          <button
                            type="button"
                            onClick={() => toggleMonthAccordion(monthKey)}
                            className="flex w-full items-center justify-between rounded-xl bg-neutral-900/40 px-4 py-3 text-left transition-colors hover:bg-neutral-900/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
                          >
                            <span className="flex items-center gap-3">
                              <span className="rounded-md bg-violet-500/10 px-2.5 py-1 text-[10px] font-black tracking-widest text-violet-300">
                                {formatMonthSpan(monthKey)}
                              </span>
                              <span className="text-[10px] font-mono text-neutral-400">
                                {monthOrders.length}{" "}
                                {monthOrders.length === 1
                                  ? "REGISTRO"
                                  : "REGISTROS"}
                              </span>
                            </span>
                            <motion.span
                              animate={{ rotate: isOpen ? 180 : 0 }}
                              className="text-neutral-500"
                            >
                              <ChevronDown size={14} />
                            </motion.span>
                          </button>

                          <AnimatePresence initial={false}>
                            {isOpen && (
                              <motion.div
                                initial={{ height: 0, opacity: 0 }}
                                animate={{ height: "auto", opacity: 1 }}
                                exit={{ height: 0, opacity: 0 }}
                                transition={{
                                  duration: 0.25,
                                  ease: "easeInOut",
                                }}
                                className="space-y-3 overflow-hidden pl-1"
                              >
                                {monthOrders.map((orden, orderIndex) => {
                                  const orderDateKey =
                                    orden.fechaLocal || orden.fecha;
                                  const dayLabel =
                                    orderDateKey === todayKey
                                      ? "Hoy"
                                      : orderDateKey === yesterdayKey
                                        ? "Ayer"
                                        : "";
                                  const isFirstOfDay =
                                    dayLabel &&
                                    firstOrderIndexByDate.get(orderDateKey) ===
                                      orderIndex;

                                  return (
                                    <React.Fragment key={orden.id}>
                                      {isDefaultOpen &&
                                        isFirstOfDay &&
                                        dayLabel && (
                                          <div className="flex items-center gap-3 py-1">
                                            <div className="h-px flex-1 bg-white/10" />
                                            <span className="text-[10px] font-black uppercase tracking-widest text-violet-300">
                                              {dayLabel}
                                            </span>
                                            <div className="h-px flex-1 bg-white/10" />
                                          </div>
                                        )}
                                      <OrderCard
                                        orden={orden}
                                        publicCourierEnabled={
                                          publicCourierEnabled
                                        }
                                        autoOpen={
                                          String(orden.id) ===
                                          String(notificationOrderId)
                                        }
                                        onDelete={handleDelete}
                                        onInvoice={handleInvoice}
                                        onPrint={handlePrint}
                                        onSavePdf={handleSavePdf}
                                        onShare={handleShare}
                                        onOpenTracking={handleOpenTracking}
                                        onShareTracking={handleShareTracking}
                                        onEdit={handleEdit}
                                        onOpenMap={handleOpenMap}
                                        onStatusChange={handleStatusChange}
                                        onStatusBlocked={setBlockedEditOrder}
                                        canDelete={canDelete}
                                      />
                                    </React.Fragment>
                                  );
                                })}
                              </motion.div>
                            )}
                          </AnimatePresence>
                        </div>
                      );
                    })}
                  </section>
                );
              })}

            <div className="flex min-h-16 items-center justify-center pt-4">
              {hasMoreOrders ? (
                <button
                  type="button"
                  onClick={loadMoreOrders}
                  disabled={loadingMoreOrders || refreshing}
                  className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-white/5 px-4 py-2.5 text-xs font-bold text-neutral-200 transition-colors hover:bg-violet-500/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60 disabled:cursor-wait disabled:opacity-50"
                >
                  {loadingMoreOrders ? (
                    <LoaderCircle size={14} className="animate-spin" />
                  ) : (
                    <ChevronDown size={14} />
                  )}
                  {loadingMoreOrders
                    ? "Cargando órdenes..."
                    : "Cargar más órdenes"}
                </button>
              ) : (
                <span className="text-[10px] font-mono uppercase tracking-widest text-neutral-500">
                  No hay más órdenes
                </span>
              )}
            </div>
          </>
        )}
      </main>
      <OrderInvoice
        order={invoiceOrder}
        business={invoiceBusiness}
        onClose={() => setInvoiceOrder(null)}
        onPrint={handlePrint}
      />
      {trackingOrder && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-black/80 p-2 backdrop-blur-sm sm:p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) setTrackingOrder(null);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="order-tracking-title"
            className="flex h-[95dvh] max-h-[95dvh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-white/10 bg-neutral-950 shadow-2xl"
          >
            <header className="flex shrink-0 items-center justify-between border-b border-white/10 px-4 py-3 sm:px-5">
              <div>
                <h2
                  id="order-tracking-title"
                  className="text-sm font-black uppercase tracking-widest text-white"
                >
                  Seguimiento del pedido
                </h2>
                <p className="mt-1 text-xs text-neutral-400">
                  Orden {trackingOrder.numeroFactura}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setTrackingOrder(null)}
                aria-label="Cerrar seguimiento"
                className="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X size={18} />
              </button>
            </header>
            <iframe
              key={trackingOrder.trackingUrl}
              title={`Seguimiento del pedido ${trackingOrder.numeroFactura}`}
              src={trackingOrder.trackingUrl}
              className="min-h-0 w-full flex-1 border-0 bg-neutral-950"
            />
          </section>
        </div>
      )}
      {blockedEditOrder && (
        <div
          className="fixed inset-0 z-[80] flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={(event) => {
            if (event.target === event.currentTarget) setBlockedEditOrder(null);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="blocked-order-edit-title"
            className="w-full max-w-md rounded-2xl border border-amber-300/20 bg-neutral-900 p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="blocked-order-edit-title"
                  className="text-lg font-black text-white"
                >
                  No se puede modificar este pedido
                </h2>
                <p className="mt-2 text-sm leading-6 text-neutral-300">
                  El pedido ya está asignado al domiciliario. Para evitar
                  cambios mientras se realiza la entrega, no puedes editarlo ni
                  cambiar su estado desde el POS.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBlockedEditOrder(null)}
                aria-label="Cerrar"
                className="rounded-lg p-2 text-neutral-400 transition-colors hover:bg-white/10 hover:text-white"
              >
                <X size={18} />
              </button>
            </div>
            <div className="mt-5 rounded-xl border border-white/10 bg-black/20 p-4">
              <p className="text-[10px] font-black uppercase tracking-widest text-neutral-400">
                Pedido {blockedEditOrder.numeroFactura}
              </p>
              <p className="mt-2 text-sm font-bold text-amber-200">
                Estado del domicilio:{" "}
                {DELIVERY_STATUS_LABELS[blockedEditOrder.deliveryStatus] ||
                  blockedEditOrder.deliveryStatus}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setBlockedEditOrder(null)}
              className="mt-5 min-h-11 w-full rounded-xl bg-amber-300/10 px-4 py-2.5 text-sm font-bold text-amber-100 transition-colors hover:bg-amber-300/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/60"
            >
              Entendido
            </button>
          </section>
        </div>
      )}
      {orderPendingDeletion && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm">
          <form
            onSubmit={confirmDeleteOrder}
            className="w-full max-w-md rounded-2xl border border-red-500/20 bg-neutral-900 p-6 shadow-2xl"
          >
            <h2 className="text-lg font-black text-white">
              ¿Confirmas que deseas eliminar esta orden?
            </h2>
            <p className="mt-2 text-sm text-neutral-400">
              Esta acción no se puede deshacer. Para confirmar, escribe
              exactamente el número de la orden:
            </p>
            <p className="mt-3 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-center font-mono font-bold text-red-300">
              {orderPendingDeletion.numeroFactura || orderPendingDeletion.id}
            </p>
            <label className="mt-4 block text-sm font-bold text-neutral-200">
              Motivo de eliminación
              <select
                value={deleteReasonCode}
                onChange={(event) => setDeleteReasonCode(event.target.value)}
                className="mt-2 w-full rounded-lg border border-white/10 bg-neutral-950 px-3 py-2 text-sm text-white outline-none focus:border-red-500/50"
                required
              >
                <option value="">Selecciona un motivo</option>
                {ORDER_DELETE_REASONS.map((reason) => (
                  <option key={reason.value} value={reason.value}>
                    {reason.label}
                  </option>
                ))}
              </select>
            </label>
            {deleteReasonCode === "other" && (
              <label className="mt-3 block text-sm font-bold text-neutral-200">
                Describe el motivo
                <textarea
                  value={deleteReasonDetails}
                  onChange={(event) =>
                    setDeleteReasonDetails(event.target.value)
                  }
                  className="mt-2 w-full rounded-lg border border-white/10 bg-neutral-950 px-3 py-2 text-sm text-white outline-none focus:border-red-500/50"
                  rows={3}
                  required
                />
              </label>
            )}
            <input
              autoFocus
              type="text"
              value={deleteConfirmationNumber}
              onChange={(event) =>
                setDeleteConfirmationNumber(event.target.value)
              }
              placeholder="Escribe el número de la orden"
              aria-label="Escribe el número de la orden para confirmar la eliminación"
              className="mt-4 w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-sm text-white outline-none focus:border-red-500/50"
            />
            {deleteOrderError && (
              <p role="alert" className="mt-2 text-sm text-red-300">
                {deleteOrderError}
              </p>
            )}
            <div className="mt-5 flex justify-end gap-3">
              <button
                type="button"
                disabled={isDeletingOrder}
                onClick={() => {
                  setOrderPendingDeletion(null);
                  setDeleteConfirmationNumber("");
                  setDeleteReasonCode("");
                  setDeleteReasonDetails("");
                  setDeleteOrderError("");
                }}
                className="rounded-lg border border-white/10 px-4 py-2 text-sm font-bold text-neutral-300 hover:bg-white/10 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={
                  isDeletingOrder ||
                  deleteConfirmationNumber !==
                    String(
                      orderPendingDeletion.numeroFactura ||
                        orderPendingDeletion.id,
                    ) ||
                  !deleteReasonCode ||
                  (deleteReasonCode === "other" && !deleteReasonDetails.trim())
                }
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-black text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {isDeletingOrder ? "Eliminando..." : "Eliminar orden"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};

// --- COMPONENTE KPI CARD ---
const KPICard = memo(({ label, value, color }) => (
  <div className="bg-neutral-900/40 border border-white/5 rounded-2xl p-4 hover:border-white/10 transition-all">
    <p className="text-[8px] text-neutral-600 font-black uppercase tracking-widest mb-2">
      {label}
    </p>
    <p className={`text-2xl font-black ${color}`}>{value}</p>
  </div>
));

export default Ordenes;
