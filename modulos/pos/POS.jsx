import { useCallback, useMemo, useState, useRef, useEffect } from "react";
import {
  useLocation,
  useNavigate,
  useOutletContext,
} from "react-router-dom";
import {
  Trash2,
  Pencil,
  Check,
  X,
  Maximize2,
  ChevronDown,
  ChevronUp,
  Plus,
  LayoutGrid,
  List,
  MoreVertical,
} from "lucide-react";
import SplitPaymentModal from "./SplitPaymentModal";
import { printOrderInvoice } from "./OrderInvoice";
import {
  downloadOrderInvoicePdf,
  shareOrderInvoicePdf,
} from "./OrderInvoicePdf";
import { supabase } from "../../src/lib/supabaseClient";
import { reverseGeocodePlaceCoordinates } from "../../src/lib/reverseGeocode";
import {
  addressContainsDeliveryPlace,
  filterDeliveryPlaceCatalog,
  getDeliveryPlaceFromFeature,
  loadDeliveryPlaceCatalog,
  resolveDeliveryPlaceCoordinates,
} from "../../src/lib/deliveryPlaceCatalog";
import {
  searchPosOrderCustomers,
  isPosConsumerFinal,
  normalizePosCustomerPhone,
  normalizePosCustomerSearch,
} from "../../src/lib/posOrderCustomers";
import {
  buildProductOptionGroups,
  clearDependentProductOptionSelections,
  getMissingProductOptionGroups,
  getProductOptionsExtraPrice,
  getSelectedOptionsExtraPrice,
  getSelectedProductOptions,
} from "../../src/lib/productOptions";
import { getEnabledDeliveryMethods } from "../../src/lib/deliveryMethods";
import { getEnabledPaymentMethods } from "../../src/lib/paymentMethods";
import {
  calculateDeliveryPricing,
  calculateTipAmount,
} from "../../src/lib/deliveryPricing";
import { useAuth } from "../../src/components/AuthContext";
import DeliveryMap from "./DeliveryMap";

const pasteToField = async (setter, onPasteValue) => {
  if (!navigator?.clipboard) return;
  try {
    const text = await navigator.clipboard.readText();
    if (text) {
      if (onPasteValue) onPasteValue(text);
      else setter(text);
    }
  } catch {}
};

const parseMapCoordinates = (value) => {
  let text = String(value ?? "").trim();
  try {
    text = decodeURIComponent(text);
  } catch {}

  const match =
    text.match(/@(-?\d{1,2}(?:\.\d+)?),\s*(-?\d{1,3}(?:\.\d+)?)/) ||
    text.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/i) ||
    text.match(/(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/);
  if (!match) return null;

  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (
    !Number.isFinite(latitude) ||
    latitude < -90 ||
    latitude > 90 ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  )
    return null;

  return { latitude, longitude };
};

const formatMapCoordinates = ({ latitude, longitude }) =>
  [latitude, longitude]
    .map((coordinate) =>
      Number(coordinate)
        .toFixed(7)
        .replace(/\.?0+$/, ""),
    )
    .join(", ");

const formatDeliveryPlace = (place) =>
  place ? `${place.neighborhood}, ${place.city}` : "";

const createGoogleMapsLink = ({ latitude, longitude }) =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude},${longitude}`)}`;

const getProductUnitLabel = (product) =>
  String(product?.unit?.name || product?.unit_name || "UNIDAD").trim();

const getProductUnitAbbreviation = (product) => {
  const unitName = getProductUnitLabel(product);
  const normalizedName = unitName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toUpperCase();
  const abbreviations = {
    UNIDAD: "und",
    UNIDADES: "und",
    KILOGRAMO: "kg",
    KILOGRAMOS: "kg",
    KILO: "kg",
    KILOS: "kg",
    GRAMO: "g",
    GRAMOS: "g",
    LIBRA: "lb",
    LIBRAS: "lb",
    LITRO: "L",
    LITROS: "L",
    MILILITRO: "ml",
    MILILITROS: "ml",
    METRO: "m",
    METROS: "m",
    CENTIMETRO: "cm",
    CENTIMETROS: "cm",
    PAQUETE: "paq",
    PAQUETES: "paq",
    CAJA: "cja",
    CAJAS: "cja",
    DOCENA: "doc",
    DOCENAS: "doc",
    PORCION: "porc",
    PORCIONES: "porc",
    PAR: "par",
    PARES: "par",
  };
  return abbreviations[normalizedName] || unitName;
};

const formatStockQuantity = (stock) =>
  new Intl.NumberFormat("es-CO", { maximumFractionDigits: 3 }).format(
    Number(stock) || 0,
  );

const PRODUCT_RENDER_BATCH_SIZE = 40;
const POS_ORDER_DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

const getDeliveryPlaceLabel = (properties = {}) => {
  const streetAddress = [properties.street, properties.housenumber]
    .filter(Boolean)
    .join(" ");
  const primary = streetAddress || properties.name;
  const locality = [
    properties.neighbourhood,
    properties.district,
    properties.suburb,
    properties.quarter,
    properties.city,
    properties.state,
    properties.country,
  ].filter(Boolean);
  return [primary, ...locality]
    .filter(
      (part, index, values) =>
        part &&
        values.findIndex(
          (value) => String(value).toLowerCase() === String(part).toLowerCase(),
        ) === index,
    )
    .join(", ");
};

const normalizeDeliveryPlaceQuery = (value = "") =>
  String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(
      (word) =>
        word &&
        !["el", "la", "los", "las", "de", "del", "barrio", "sector"].includes(
          word,
        ),
    );

const normalizeDeliveryPlaceLabel = (value = "") =>
  String(value)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const getDeliveryPlaceQueryScore = (properties = {}, query = "") => {
  const queryWords = normalizeDeliveryPlaceQuery(query);
  if (!queryWords.length) return 0;

  const nameWords = normalizeDeliveryPlaceQuery(properties.name || "");
  const placeWords = normalizeDeliveryPlaceQuery(
    [
      properties.name,
      properties.neighbourhood,
      properties.suburb,
      properties.quarter,
      properties.district,
    ]
      .filter(Boolean)
      .join(" "),
  );
  const matchesPlace = queryWords.every((queryWord) =>
    placeWords.some((placeWord) => placeWord.startsWith(queryWord)),
  );
  if (!matchesPlace) return 0;

  const queryText = queryWords.join(" ");
  const nameText = nameWords.join(" ");
  if (nameText === queryText) return 3;
  if (nameText.startsWith(queryText)) return 2;
  return 1;
};

const getCoordinateDistanceKm = (first, second) => {
  const toRadians = (degrees) => (degrees * Math.PI) / 180;
  const latitudeDelta = toRadians(second.latitude - first.latitude);
  const longitudeDelta = toRadians(second.longitude - first.longitude);
  const value =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(toRadians(first.latitude)) *
      Math.cos(toRadians(second.latitude)) *
      Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
};

const TextField = ({
  label,
  value,
  setValue,
  placeholder,
  type = "text",
  inputRef,
  onChange,
  onKeyDown,
  onBlur,
  onPaste,
  onPasteValue,
  onClear,
  size = "sm",
  hideLabel = false,
  isSuggested = false,
  loading = false,
}) => (
  <div>
    <label
      className={`${hideLabel ? "sr-only" : "block text-[10px] font-bold uppercase tracking-widest text-on-surface-variant"} ${size === "compact" ? "mb-0.5" : "mb-1"}`}
    >
      {label}
    </label>
    <div className="relative">
      <input
        ref={inputRef}
        aria-label={hideLabel ? label : undefined}
        type={type}
        value={value}
        inputMode={type === "number" ? "numeric" : undefined}
        pattern={type === "number" ? "\\d*" : undefined}
        onChange={
          onChange ??
          ((e) => {
            const v = e.target.value;
            if (type === "number") {
              const cleaned = v.replace(/\D/g, "");
              setValue(cleaned);
            } else {
              setValue(v);
            }
          })
        }
        onKeyDown={onKeyDown}
        onBlur={onBlur}
        onPaste={onPaste}
        placeholder={placeholder}
        aria-busy={loading || undefined}
        className={`w-full rounded-lg bg-surface ${
          loading ? "pr-16" : "pr-10"
        } text-on-surface border-outline focus:outline-none focus:border-primary ${
          size === "md"
            ? "p-2 text-base"
            : size === "compact"
              ? "p-1.5 text-base"
              : "p-2 text-xs"
        } ${
          isSuggested
            ? "!border-amber-400/70 !bg-amber-400/10 focus:!border-amber-300"
            : ""
        }`}
      />
      {loading && (
        <span
          role="status"
          aria-label="Buscando el barrio"
          className="absolute right-10 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center text-primary"
        >
          <span
            aria-hidden="true"
            className="material-symbols-outlined animate-spin !text-base !leading-none"
          >
            progress_activity
          </span>
        </span>
      )}
      <span
        role="button"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => {
          if (value) {
            setValue("");
            onClear?.();
          } else pasteToField(setValue, onPasteValue);
        }}
        onFocus={() => {
          if (!value) pasteToField(setValue, onPasteValue);
        }}
        className="absolute right-3 top-1/2 flex h-6 w-6 -translate-y-1/2 cursor-pointer items-center justify-center text-on-surface-variant opacity-80 transition-opacity hover:opacity-100"
      >
        <span className="material-symbols-outlined !text-base !leading-none">
          {value ? "close" : "content_paste"}
        </span>
      </span>
    </div>
  </div>
);

const formatPrice = (price) => {
  return Math.round(price)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".");
};

const formatInteger = (value) => {
  const digits = String(value);
  return /^\d+$/.test(digits)
    ? digits.replace(/\B(?=(\d{3})+(?!\d))/g, ".")
    : digits;
};

const parseDecimalQuantity = (value) => {
  const normalized = String(value ?? "").replace(",", ".");
  if (!/^\d*(\.\d{0,3})?$/.test(normalized)) return null;
  if (!normalized || normalized === ".") return null;
  const quantity = Number(normalized);
  return Number.isFinite(quantity) ? quantity : null;
};

const getOptionIdsKey = (selectedOptions) =>
  selectedOptions
    .map((opt) => opt.id)
    .filter(Boolean)
    .sort()
    .join("__") || null;

const getOptionNames = (selectedOptions) =>
  selectedOptions.map((opt) => opt.nombre).filter(Boolean);

const getOptionExtraPrice = getSelectedOptionsExtraPrice;

const normalizeStoredCartOption = (option, fallbackId = null) => {
  const value = typeof option === "string" ? { nombre: option } : option || {};
  const nombre =
    value.nombre || value.name || value.label || value.title || "";

  return {
    ...value,
    id: value.id ?? fallbackId,
    nombre,
    precio_extra: Number(
      value.precio_extra ??
        value.precioExtra ??
        value.price_extra ??
        value.extra_price ??
        value.extraPrice ??
        value.price ??
        0,
    ),
    grupoId: value.grupoId ?? value.grupo_id ?? null,
    grupoNombre: value.grupoNombre ?? value.grupo ?? null,
    priceMode: value.priceMode ?? value.price_mode ?? "sum",
    maxExtraPrice: value.maxExtraPrice ?? value.max_extra_price ?? null,
  };
};

const resolveStoredCartOptions = (item, product) => {
  const catalogOptions = [];
  const collectOptions = (groups = []) => {
    groups.forEach((group) => {
      (group.opciones || []).forEach((option) => {
        catalogOptions.push(option);
        collectOptions(option.grupos || []);
      });
    });
  };
  collectOptions(product?.optionGroups || []);

  const rawOptions = Array.isArray(item.selectedOptions)
    ? item.selectedOptions
    : Array.isArray(item.options)
      ? item.options
      : Array.isArray(item.optionNames)
        ? item.optionNames
        : [];

  return rawOptions.map((option, index) => {
    const storedOption = normalizeStoredCartOption(option, `stored-option-${index}`);
    const catalogOption = catalogOptions.find(
      (candidate) =>
        String(candidate.id) === String(storedOption.id) ||
        String(candidate.nombre || candidate.name || "").toLowerCase() ===
          String(storedOption.nombre || "").toLowerCase(),
    );
    return normalizeStoredCartOption(
      {
        ...(catalogOption || {}),
        ...(storedOption.nombre ? { nombre: storedOption.nombre } : {}),
        precio_extra:
          Number(storedOption.precio_extra || 0) > 0
            ? storedOption.precio_extra
            : catalogOption?.precio_extra,
        grupoId: storedOption.grupoId ?? catalogOption?.grupoId ?? null,
        grupoNombre:
          storedOption.grupoNombre ?? catalogOption?.grupoNombre ?? null,
        priceMode:
          storedOption.priceMode ?? catalogOption?.priceMode ?? "sum",
        maxExtraPrice:
          storedOption.maxExtraPrice ?? catalogOption?.maxExtraPrice ?? null,
      },
      storedOption.id,
    );
  });
};

const getInitialCartPrice = (item) => {
  const storedInitialPrice = Number(item?.initPrice || 0);
  if (storedInitialPrice > 0) return storedInitialPrice;

  const finalPrice = Number(item?.price || 0);
  const extraPrice = getOptionExtraPrice(
    Array.isArray(item?.selectedOptions) ? item.selectedOptions : [],
  );
  const derivedInitialPrice = finalPrice - extraPrice;

  if (
    Number(item?.initPrice || 0) === 0 &&
    extraPrice > 0 &&
    derivedInitialPrice === 0
  ) {
    return finalPrice;
  }

  return Math.max(0, derivedInitialPrice);
};

const getCartItemUnitPrice = (item) => {
  const initialPrice = Number(item?.initPrice ?? item?.init_price ?? 0);
  const storedPrice = Number(item?.price ?? item?.precio ?? 0);
  const extraPrice = getOptionExtraPrice(
    Array.isArray(item?.selectedOptions) ? item.selectedOptions : [],
  );

  if (initialPrice > 0) {
    return initialPrice + extraPrice;
  }

  if (extraPrice > 0) {
    return storedPrice >= extraPrice ? storedPrice : extraPrice;
  }

  return storedPrice;
};

const createCartItemFromSelection = (
  product,
  selectedOptions,
  note,
  qty = 1,
  extraPrice = getOptionExtraPrice(selectedOptions),
) => {
  const optionIdsKey = getOptionIdsKey(selectedOptions);
  const optionNames = getOptionNames(selectedOptions);
  const cartId = Date.now();

  return {
    ...product,
    id: product.id,
    productId: product.id,
    cartId,
    qty,
    note: note?.trim() || "",
    optionIdsKey,
    optionNames,
    selectedOptions,
    initPrice: Number(product.price || 0),
    price: Number(product.price || 0) + extraPrice,
    name: product.name,
    image_url: product.image_url || product.image || product.imageUrl || "",
  };
};

const ProductOptionGroup = ({
  group,
  selections,
  setSelections,
  depth = 0,
}) => {
  const isNested = depth > 0;
  const selected = selections[group.id];
  const selectedIds =
    group.selectionType === "multiple"
      ? Array.isArray(selected)
        ? selected
        : []
      : selected
        ? [selected]
        : [];
  const maxSelections = group.maxSelections;

  return (
    <div
      data-option-group-id={group.id}
      className={
        isNested
          ? "rounded-lg border-l-2 border-violet-400/60 bg-violet-400/[0.04] p-2.5"
          : "border-b border-white/10 pb-3 pt-3 last:border-b-0 last:pb-0"
      }
    >
      <div className="flex flex-col gap-1.5">
        {isNested ? (
          <span className="text-[8px] font-bold uppercase tracking-[0.16em] text-violet-300">
            Personaliza esta opción
          </span>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <p
            className={
              isNested
                ? "text-xs font-semibold text-on-surface"
                : "text-sm font-semibold text-on-surface"
            }
          >
            {group.nombre}
          </p>
          {group.minSelections > 0 ? (
            <span className="rounded-full bg-red-500/10 px-2 py-0.5 text-[9px] uppercase tracking-wide text-red-300">
              Obligatorio
            </span>
          ) : null}
          <span className="rounded-full bg-white/5 px-2 py-0.5 text-[9px] text-on-surface-variant">
            {group.selectionType === "multiple"
              ? `${group.minSelections ? `Mín. ${group.minSelections} · ` : ""}${maxSelections ? `Hasta ${maxSelections}` : "Elige varias"}`
              : "Elige una"}
          </span>
        </div>
        {group.descripcion ? (
          <p className="text-[10px] leading-4 text-on-surface-variant">
            {group.descripcion}
          </p>
        ) : null}
      </div>
      <div
        className={`mt-2 grid gap-1.5 ${
          isNested ? "grid-cols-2 sm:grid-cols-3" : ""
        }`}
      >
        {group.opciones.map((option) => {
          const isSelected = selectedIds.includes(option.id);
          const reachedMax =
            group.selectionType === "multiple" &&
            maxSelections !== null &&
            selectedIds.length >= maxSelections &&
            !isSelected;

          return (
            <div key={option.id}>
              <button
                type="button"
                disabled={reachedMax}
                aria-pressed={isSelected}
                onClick={() =>
                  setSelections((previous) => {
                    const next = { ...previous };
                    const current =
                      group.selectionType === "multiple"
                        ? Array.isArray(previous[group.id])
                          ? previous[group.id]
                          : []
                        : previous[group.id]
                          ? [previous[group.id]]
                          : [];
                    if (group.selectionType === "multiple") {
                      const isRemoving = current.includes(option.id);
                      const cleared = isRemoving
                        ? clearDependentProductOptionSelections(next, [option])
                        : next;
                      cleared[group.id] = isRemoving
                        ? current.filter((id) => id !== option.id)
                        : [...current, option.id];
                      return cleared;
                    } else {
                      const isRemoving = current.includes(option.id);
                      const optionsToClear = current
                        .map((id) =>
                          group.opciones.find((item) => item.id === id),
                        )
                        .filter(
                          (item) =>
                            item && (isRemoving || item.id !== option.id),
                        );
                      const cleared = clearDependentProductOptionSelections(
                        next,
                        optionsToClear,
                      );
                      cleared[group.id] = isRemoving ? null : option.id;
                      return cleared;
                    }
                  })
                }
                className={`w-full text-left transition ${
                  isNested
                    ? "flex h-full min-h-14 flex-col items-start justify-center gap-1 rounded-lg border px-2.5 py-2"
                    : "rounded-2xl px-3.5 py-3"
                } ${
                  isSelected
                    ? isNested
                      ? "border-violet-400/60 bg-violet-400/15 text-white"
                      : "border border-primary-container/40 text-on-surface bg-primary-container/50"
                    : reachedMax
                      ? "cursor-not-allowed border-white/5 bg-white/[0.02] text-on-surface-variant/40"
                      : isNested
                        ? "border-white/5 bg-black/20 text-on-surface-variant hover:border-violet-400/30 hover:bg-violet-400/[0.07]"
                        : "bg-white/5 text-on-surface-variant hover:bg-white/10"
                }`}
              >
                <div
                  className={`flex w-full ${
                    isNested
                      ? "items-start justify-between gap-1"
                      : "items-center justify-between gap-4"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {!isNested ? (
                      <span
                        className={`inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full border text-[10px] transition-colors ${
                          isSelected
                            ? "border-primary-container bg-primary-container text-white"
                            : "border-white/20 bg-white/5 text-transparent"
                        }`}
                      >
                        {isSelected ? "✓" : ""}
                      </span>
                    ) : null}
                    <p
                      className={
                        isNested
                          ? "text-[11px] font-medium line-clamp-1"
                          : "text-sm font-medium line-clamp-1"
                      }
                    >
                      {option.nombre}
                    </p>
                  </div>
                  {option.precio_extra ? (
                    <p
                      className={
                        isNested
                          ? "text-[9px] text-violet-200"
                          : "text-xs text-on-surface-variant"
                      }
                    >
                      +$ {formatPrice(option.precio_extra)}
                    </p>
                  ) : !isNested ? (
                    <span className="rounded-full bg-white/5 px-2 py-0.5 text-[9px] uppercase tracking-wide text-on-surface-variant">
                      Incluido
                    </span>
                  ) : null}
                </div>
              </button>
              {isSelected
                ? (option.grupos || []).map((childGroup) => (
                    <div
                      key={childGroup.id}
                      className="ml-2 mt-1.5 border-l border-white/10 pl-2"
                    >
                      <ProductOptionGroup
                        group={childGroup}
                        selections={selections}
                        setSelections={setSelections}
                        depth={depth + 1}
                      />
                    </div>
                  ))
                : null}
            </div>
          );
        })}
      </div>
    </div>
  );
};

const numeroALetras = (num) => {
  if (num === 0) return "CERO PESOS";

  const unidades = [
    "",
    "UN",
    "DOS",
    "TRES",
    "CUATRO",
    "CINCO",
    "SEIS",
    "SIETE",
    "OCHO",
    "NUEVE",
  ];
  const decenas = [
    "",
    "DIEZ",
    "VEINTE",
    "TREINTA",
    "CUARENTA",
    "CINCUENTA",
    "SESENTA",
    "SETENTA",
    "OCHENTA",
    "NOVENTA",
  ];
  const especiales = [
    "DIEZ",
    "ONCE",
    "DOCE",
    "TRECE",
    "CATORCE",
    "QUINCE",
    "DIECISEIS",
    "DIECISIETE",
    "DIECIOCHO",
    "DIECINUEVE",
  ];
  const centenas = [
    "",
    "CIENTO",
    "DOSCIENTOS",
    "TRESCIENTOS",
    "CUATROCIENTOS",
    "QUINIENTOS",
    "SEISCIENTOS",
    "SETECIENTOS",
    "OCHOCIENTOS",
    "NOVECIENTOS",
  ];

  const convertirSeccion = (n) => {
    let output = "";
    if (n >= 100) {
      output += (n === 100 ? "CIEN" : centenas[Math.floor(n / 100)]) + " ";
      n %= 100;
    }
    if (n >= 10 && n <= 19) {
      output += especiales[n - 10];
    } else if (n >= 20) {
      const d = Math.floor(n / 10);
      const u = n % 10;
      if (n === 20) output += "VEINTE";
      else if (d === 2) output += "VEINTI" + unidades[u];
      else output += decenas[d] + (u > 0 ? " Y " + unidades[u] : "");
    } else if (n > 0) {
      output += unidades[n];
    }
    return output.trim();
  };

  let n = Math.floor(num);
  let letras = "";

  // Manejo de MILES DE MILLONES (Para el 1.000.000.000)
  if (n >= 1000000000) {
    const milMillones = Math.floor(n / 1000000000);
    letras +=
      milMillones === 1 ? "MIL " : convertirSeccion(milMillones) + " MIL ";
    n %= 1000000000;
  }

  // Manejo de MILLONES
  if (n >= 1000000) {
    const millones = Math.floor(n / 1000000);
    letras +=
      millones === 1 && letras === ""
        ? "UN MILLÓN "
        : convertirSeccion(millones) + " MILLONES ";
    n %= 1000000;
  } else if (letras.includes("MIL") && !letras.includes("MILLONES")) {
    // Si veníamos de miles de millones pero el residuo de millones es 0
    letras += "MILLONES ";
  }

  // Manejo de MILES
  if (n >= 1000) {
    const miles = Math.floor(n / 1000);
    letras += miles === 1 ? "MIL " : convertirSeccion(miles) + " MIL ";
    n %= 1000;
  }

  // Unidades finales
  letras += convertirSeccion(n);

  return `${letras.trim()} PESOS`.replace(/\s+/g, " ");
};

const generarUuid = () =>
  typeof crypto !== "undefined" && crypto.randomUUID
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        const v = c === "x" ? r : (r & 0x3) | 0x8;
        return v.toString(16);
      });

const generarNumeroPedido = (telefono = "") => {
  const ahora = new Date();
  const pad = (value, length = 2) => String(value).padStart(length, "0");

  const year = pad(ahora.getFullYear() % 100);
  const month = pad(ahora.getMonth() + 1);
  const day = pad(ahora.getDate());
  const hours = pad(ahora.getHours());
  const minutes = pad(ahora.getMinutes());
  const seconds = pad(ahora.getSeconds());

  const telefonoSoloNumeros = String(telefono).replace(/\D/g, "");
  const ultimosTres = telefonoSoloNumeros.slice(-3).padStart(3, "0");

  return `${year}${month}${day}${hours}${minutes}${seconds}${ultimosTres}`;
};

const getLocalDateKey = (date = new Date()) => {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

const normalizeWhatsappNumber = (value) => {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return "";
  if (digits.startsWith("57")) return digits;
  return `57${digits.replace(/^0+/, "")}`;
};

const normalizePaymentMethod = (value) => {
  const method = String(value || "")
    .trim()
    .toLowerCase();
  const aliases = {
    cash: "efectivo",
    efectivo: "efectivo",
    card: "tarjeta",
    tarjeta: "tarjeta",
    credit_card: "tarjeta",
    transfer: "transferencia",
    transferencia: "transferencia",
    bank_transfer: "transferencia",
    split: "dividir",
    dividido: "dividir",
    dividir: "dividir",
  };
  return aliases[method] || method;
};

const hasUsableProductImage = (value) => {
  const imageUrl = String(value ?? "").trim();
  return imageUrl !== "" && !imageUrl.includes("placehold.co");
};

const FLOOR_TABLE_STATUS_STYLES = {
  available: {
    label: "Libre",
    className: "border-emerald-400/70 bg-neutral-900/90 text-emerald-50",
    indicatorClassName: "bg-emerald-400",
  },
  occupied: {
    label: "Ocupada",
    className: "border-orange-400/80 bg-neutral-900/95 text-orange-50",
    indicatorClassName: "bg-orange-400",
  },
  reserved: {
    label: "Reserva",
    className: "border-blue-400/80 bg-neutral-900/95 text-blue-50",
    indicatorClassName: "bg-blue-400",
  },
  dirty: {
    label: "Por limpiar",
    className: "border-red-400/80 bg-neutral-900/95 text-red-50",
    indicatorClassName: "bg-red-400",
  },
  unknown: {
    label: "Sin estado",
    className: "border-outline bg-neutral-900/90 text-on-surface-variant",
    indicatorClassName: "bg-neutral-400",
  },
};

const fitFloorTablesToCanvas = (tables) => {
  if (!tables.length) return {};

  const coordinates = tables.map((table) => ({
    id: table.id,
    x: (Number(table.positionX) / 100) * 1600,
    y: (Number(table.positionY) / 100) * 1000,
  }));
  const minX = Math.min(...coordinates.map((point) => point.x));
  const maxX = Math.max(...coordinates.map((point) => point.x));
  const minY = Math.min(...coordinates.map((point) => point.y));
  const maxY = Math.max(...coordinates.map((point) => point.y));
  const spanX = maxX - minX;
  const spanY = maxY - minY;
  const zoom = Math.min(
    spanX > 0 ? 1280 / spanX : Infinity,
    spanY > 0 ? 640 / spanY : Infinity,
  );
  const scale = Number.isFinite(zoom) ? zoom : 1;
  const centerX = (minX + maxX) / 2;
  const centerY = (minY + maxY) / 2;

  return coordinates.reduce((positions, point) => {
    positions[point.id] = {
      x: 50 + ((point.x - centerX) * scale) / 16,
      y: 50 + ((point.y - centerY) * scale) / 10,
    };
    return positions;
  }, {});
};

const POS = () => {
  const { user } = useAuth();
  const location = useLocation();
  const navigate = useNavigate();
  const { setHasUnsavedPOSData } = useOutletContext();
  const [cart, setCart] = useState([]);
  const [orderDrafts, setOrderDrafts] = useState([]);
  const [isLoadingOrderDrafts, setIsLoadingOrderDrafts] = useState(false);
  const [orderDraftsError, setOrderDraftsError] = useState("");
  const [isSavingOrderDraft, setIsSavingOrderDraft] = useState(false);
  const [isRestoringOrderDraft, setIsRestoringOrderDraft] = useState(false);
  const [isCartActionsMenuOpen, setIsCartActionsMenuOpen] = useState(false);
  const [isOrderDraftListOpen, setIsOrderDraftListOpen] = useState(false);
  const [pendingDraftRestore, setPendingDraftRestore] = useState(null);
  const [pendingDraftDeletion, setPendingDraftDeletion] = useState(null);
  const [deletingDraftId, setDeletingDraftId] = useState(null);
  const [checkoutFooterCollapsed, setCheckoutFooterCollapsed] = useState(false);
  const [posColumnRatios, setPosColumnRatios] = useState([40, 30, 30]);
  const posLayoutRef = useRef(null);
  const columnResizeRef = useRef(null);
  const [categoryColumnWidth, setCategoryColumnWidth] = useState(160);
  const categoryResizeRef = useRef(null);
  const [quantityDrafts, setQuantityDrafts] = useState({});
  const [selectedCategory, setSelectedCategory] = useState("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [productViewMode, setProductViewMode] = useState("grid");
  const [removingItems, setRemovingItems] = useState(new Set());
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [showOutOfStockWarning, setShowOutOfStockWarning] = useState(false);
  const [productStockToEdit, setProductStockToEdit] = useState(null);
  const [outOfStockProduct, setOutOfStockProduct] = useState(null);
  const [outOfStockMessage, setOutOfStockMessage] = useState("");
  const [outOfStockCartId, setOutOfStockCartId] = useState(null);
  const [pendingOutOfStockQuantity, setPendingOutOfStockQuantity] =
    useState(null);
  const [showOrderSentModal, setShowOrderSentModal] = useState(false);
  const [showTicketLimitNotice, setShowTicketLimitNotice] = useState(false);
  const [showUpdateSuccessModal, setShowUpdateSuccessModal] = useState(false);
  const [showReservationSuccessModal, setShowReservationSuccessModal] =
    useState(false);
  const [createdReservation, setCreatedReservation] = useState(null);
  const [sentOrder, setSentOrder] = useState(null);
  const [sentOrderActionLoading, setSentOrderActionLoading] = useState(null);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [optionModalOpen, setOptionModalOpen] = useState(false);
  const [focusOptionNote, setFocusOptionNote] = useState(false);
  const [activeProduct, setActiveProduct] = useState(null);
  const [optionSelections, setOptionSelections] = useState({});
  const [optionNote, setOptionNote] = useState("");
  const [optionQuantity, setOptionQuantity] = useState(1);
  const [optionValidationError, setOptionValidationError] = useState("");
  const optionGroupsContainerRef = useRef(null);
  const [instruction, setInstruction] = useState("");
  const [showInfo, setShowInfo] = useState(null);
  const [productImageZoomPosition, setProductImageZoomPosition] = useState({
    x: 50,
    y: 50,
  });
  const [searchQuery, setSearchQuery] = useState("");
  const [mobilePanel, setMobilePanel] = useState("products");
  const [isMobileViewport, setIsMobileViewport] = useState(
    () =>
      typeof window !== "undefined" &&
      window.matchMedia("(max-width: 1023px)").matches,
  );
  const [toastItems, setToastItems] = useState([]);
  const [products, setProducts] = useState([]);
  const [visibleProductCount, setVisibleProductCount] = useState(
    PRODUCT_RENDER_BATCH_SIZE,
  );
  const productListScrollRef = useRef(null);
  const productListSentinelRef = useRef(null);
  const [categories, setCategories] = useState([{ id: "all", name: "Todo" }]);
  const [categoryMap, setCategoryMap] = useState({});
  const [isLoadingCategories, setIsLoadingCategories] = useState(true);
  const [isLoadingProducts, setIsLoadingProducts] = useState(true);
  const [isProductCatalogReady, setIsProductCatalogReady] = useState(false);
  const [businessId, setBusinessId] = useState(null);
  const [floorAreas, setFloorAreas] = useState([]);
  const [configuredTables, setConfiguredTables] = useState([]);
  const [floorTableStatuses, setFloorTableStatuses] = useState(null);
  const [floorTableOrderIds, setFloorTableOrderIds] = useState({});
  const [openFloorTableMenuId, setOpenFloorTableMenuId] = useState(null);
  const [floorTableToClose, setFloorTableToClose] = useState(null);
  const [closingFloorTableId, setClosingFloorTableId] = useState(null);
  const [floorTableStatusError, setFloorTableStatusError] = useState("");
  const [isLoadingConfiguredTables, setIsLoadingConfiguredTables] =
    useState(false);
  const [configuredTablesError, setConfiguredTablesError] = useState("");
  const [selectedTableAreaId, setSelectedTableAreaId] = useState("");
  const [isAddingConfiguredTable, setIsAddingConfiguredTable] = useState(false);
  const [newConfiguredTableLabel, setNewConfiguredTableLabel] = useState("");
  const [isSavingConfiguredTable, setIsSavingConfiguredTable] = useState(false);
  const [inventoryEnabled, setInventoryEnabled] = useState(false);
  const [deliverySettings, setDeliverySettings] = useState(null);
  const [deliveryClock, setDeliveryClock] = useState(() => new Date());
  const [deliveryBusinessLogoUrl, setDeliveryBusinessLogoUrl] = useState("");
  const [deliveryBusinessDetails, setDeliveryBusinessDetails] = useState({
    name: "",
    address: "",
    phone: "",
  });
  const [isLoadingDeliverySettings, setIsLoadingDeliverySettings] =
    useState(true);
  const [deliverySettingsError, setDeliverySettingsError] = useState("");
  const toastTimers = useRef({});
  const submittingOrderRef = useRef(false);
  const cartScrollRef = useRef(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const mobileViewport = window.matchMedia("(max-width: 1023px)");
    const updateMobileViewport = (event) =>
      setIsMobileViewport(event.matches);

    if (mobileViewport.addEventListener) {
      mobileViewport.addEventListener("change", updateMobileViewport);
    } else {
      mobileViewport.addListener(updateMobileViewport);
    }

    return () => {
      if (mobileViewport.removeEventListener) {
        mobileViewport.removeEventListener("change", updateMobileViewport);
      } else {
        mobileViewport.removeListener(updateMobileViewport);
      }
    };
  }, []);

  useEffect(() => {
    if (!isCartActionsMenuOpen && !isOrderDraftListOpen) return undefined;

    const closeMenus = (event) => {
      if (event.type === "keydown") {
        if (event.key === "Escape") {
          setIsCartActionsMenuOpen(false);
          setIsOrderDraftListOpen(false);
        }
        return;
      }

      if (
        !(event.target instanceof Element) ||
        !event.target.closest("[data-pos-cart-menu]")
      ) {
        setIsCartActionsMenuOpen(false);
        setIsOrderDraftListOpen(false);
      }
    };

    document.addEventListener("pointerdown", closeMenus);
    document.addEventListener("keydown", closeMenus);
    return () => {
      document.removeEventListener("pointerdown", closeMenus);
      document.removeEventListener("keydown", closeMenus);
    };
  }, [isCartActionsMenuOpen, isOrderDraftListOpen]);

  useEffect(() => {
    if (!openFloorTableMenuId) return undefined;

    const closeFloorTableMenu = (event) => {
      if (event.type === "keydown") {
        if (event.key === "Escape") setOpenFloorTableMenuId(null);
        return;
      }

      const menu = event.target instanceof Element
        ? event.target.closest("[data-floor-table-menu]")
        : null;
      if (menu?.getAttribute("data-floor-table-menu") !== openFloorTableMenuId) {
        setOpenFloorTableMenuId(null);
      }
    };

    document.addEventListener("pointerdown", closeFloorTableMenu);
    document.addEventListener("keydown", closeFloorTableMenu);
    return () => {
      document.removeEventListener("pointerdown", closeFloorTableMenu);
      document.removeEventListener("keydown", closeFloorTableMenu);
    };
  }, [openFloorTableMenuId]);

  useEffect(() => {
    if (orderDrafts.length === 0) setIsOrderDraftListOpen(false);
  }, [orderDrafts.length]);
  const cartScrollRefMobile = useRef(null);
  const optionQuantityInputRef = useRef(null);
  const optionNoteInputRef = useRef(null);
  const modalOverlayRef = useRef(null);
  const prevActiveElRef = useRef(null);
  const instructionTextareaRef = useRef(null);

  useEffect(() => {
    if (!isModalOpen) return;
    prevActiveElRef.current = document.activeElement;
    const onKey = (e) => {
      if (e.key === "Escape") {
        setIsModalOpen(false);
        setActiveProduct(null);
      }
    };
    document.addEventListener("keydown", onKey);
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    requestAnimationFrame(() => {
      instructionTextareaRef.current?.focus();
    });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      try {
        prevActiveElRef.current?.focus?.();
      } catch {}
    };
  }, [isModalOpen]);

  useEffect(() => {
    if (!optionModalOpen || !focusOptionNote) return;

    requestAnimationFrame(() => {
      optionNoteInputRef.current?.focus();
      setFocusOptionNote(false);
    });
  }, [optionModalOpen, focusOptionNote]);

  const fetchCategoriesForBusiness = async (businessId) => {
    setIsLoadingCategories(true);

    if (!businessId) {
      setCategories([{ id: "all", name: "Todo" }]);
      setCategoryMap({});
      setIsLoadingCategories(false);
      return {
        categories: [{ id: "all", name: "Todo" }],
        categoryMap: {},
        hiddenPosCategoryIds: [],
      };
    }

    try {
      const { data, error } = await supabase
        .from("categories_shop")
        .select("id,name,order_index,created_at,is_visible_in_pos")
        .eq("business_id", businessId)
        .order("order_index", { ascending: true })
        .order("created_at", { ascending: true });

      if (error) {
        console.error("Error cargando categorías:", error);
        return {
          categories: [{ id: "all", name: "Todo" }],
          categoryMap: {},
          hiddenPosCategoryIds: [],
        };
      }

      const hiddenPosCategoryIds = (data || [])
        .filter((item) => item.is_visible_in_pos === false)
        .map((item) => item.id);
      const categoryOptions = [
        { id: "all", name: "Todo" },
        ...(data || [])
          .filter((item) => item.is_visible_in_pos !== false)
          .map((item) => ({ id: item.id, name: item.name })),
      ];
      const categoryMapResult = (data || []).reduce((acc, item) => {
        acc[item.id] = item.name;
        return acc;
      }, {});

      setCategories(categoryOptions);
      setCategoryMap(categoryMapResult);
      return {
        categories: categoryOptions,
        categoryMap: categoryMapResult,
        hiddenPosCategoryIds,
      };
    } catch (error) {
      console.error("Error cargando categorías:", error);
      return {
        categories: [{ id: "all", name: "Todo" }],
        categoryMap: {},
        hiddenPosCategoryIds: [],
      };
    } finally {
      setIsLoadingCategories(false);
    }
  };

  const getProductCacheKey = (businessIdKey) =>
    `pos-products-cache-${businessIdKey}`;

  const getDeliverySettingsCacheKey = (businessIdKey) =>
    `pos-delivery-settings-cache-${businessIdKey}`;

  const getDeliveryLogoCacheKey = (businessIdKey) =>
    `pos-delivery-logo-cache-${businessIdKey}`;

  const readDeliveryLogoCache = (businessIdKey) => {
    try {
      return localStorage.getItem(getDeliveryLogoCacheKey(businessIdKey)) || "";
    } catch (error) {
      console.warn("No se pudo leer el logo guardado de la tienda:", error);
      return "";
    }
  };

  const writeDeliveryLogoCache = (businessIdKey, logoUrl) => {
    try {
      if (logoUrl) {
        localStorage.setItem(getDeliveryLogoCacheKey(businessIdKey), logoUrl);
      } else {
        localStorage.removeItem(getDeliveryLogoCacheKey(businessIdKey));
      }
    } catch (error) {
      console.warn("No se pudo guardar el logo de la tienda:", error);
    }
  };

  const readDeliverySettingsCache = (businessIdKey) => {
    try {
      const cached = localStorage.getItem(
        getDeliverySettingsCacheKey(businessIdKey),
      );
      if (!cached) return null;
      const parsed = JSON.parse(cached);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (error) {
      console.warn(
        "No se pudo leer la ubicación guardada de la tienda:",
        error,
      );
      return null;
    }
  };

  const writeDeliverySettingsCache = (businessIdKey, settings) => {
    try {
      localStorage.setItem(
        getDeliverySettingsCacheKey(businessIdKey),
        JSON.stringify(settings),
      );
    } catch (error) {
      console.warn("No se pudo guardar la ubicación de la tienda:", error);
    }
  };

  const readProductCache = (businessIdKey) => {
    try {
      const cached = localStorage.getItem(getProductCacheKey(businessIdKey));
      if (!cached) return [];
      const parsed = JSON.parse(cached);
      return Array.isArray(parsed) ? parsed : [];
    } catch (error) {
      console.warn("No se pudo leer el caché de productos:", error);
      return [];
    }
  };

  const writeProductCache = (businessIdKey, nextProducts) => {
    try {
      localStorage.setItem(
        getProductCacheKey(businessIdKey),
        JSON.stringify(nextProducts),
      );
    } catch (error) {
      console.warn("No se pudo guardar el caché de productos:", error);
    }
  };

  const fetchProductsForBusiness = async (
    businessId,
    categoryMap = {},
    hiddenPosCategoryIds = [],
  ) => {
    if (!businessId) {
      setProducts([]);
      setIsLoadingProducts(false);
      setIsProductCatalogReady(false);
      return;
    }

    const hiddenCategoryIds = new Set(hiddenPosCategoryIds);
    const cachedProducts = readProductCache(businessId).filter(
      (product) => !hiddenCategoryIds.has(product.category),
    );
    setIsProductCatalogReady(false);
    if (cachedProducts.length > 0) {
      setProducts(cachedProducts);
    } else {
      setProducts([]);
    }
    setIsLoadingProducts(true);

    try {
      const { data, error } = await supabase
        .from("products")
        .select(
          "id,name,description,price,stock,image_url,is_active,is_sold_out,category_id,order_index,created_at,unit_id,unit:units(id,name,allows_fraction)",
        )
        .eq("business_id", businessId)
        .eq("is_active", true)
        .order("order_index", { ascending: true })
        .order("created_at", { ascending: true });

      if (error) {
        console.error("Error cargando productos:", error);
        if (cachedProducts.length > 0) {
          setProducts(cachedProducts);
          setIsProductCatalogReady(
            cachedProducts.every(
              (product) =>
                Array.isArray(product.optionGroups) &&
                typeof product.hasOptionGroups === "boolean",
            ),
          );
        } else {
          setProducts([]);
          setIsProductCatalogReady(false);
        }
        return;
      }

      const visibleProducts = (data || []).filter(
        (product) => !hiddenCategoryIds.has(product.category_id),
      );
      let optionGroupsByProduct = {};
      if (visibleProducts.length > 0) {
        const productIds = visibleProducts.map((item) => item.id);
        const fetchRelatedRows = async (table) => {
          const rows = [];
          for (let offset = 0; offset < productIds.length; offset += 100) {
            const productIdBatch = productIds.slice(offset, offset + 100);
            let pageOffset = 0;
            while (true) {
              const { data: rowsPage, error } = await supabase
                .from(table)
                .select("*")
                .in("product_id", productIdBatch)
                .order("product_id", { ascending: true })
                .order("order_index", { ascending: true })
                .order("id", { ascending: true })
                .range(pageOffset, pageOffset + 999);

              if (error) throw error;
              rows.push(...(rowsPage || []));
              if ((rowsPage || []).length < 1000) break;
              pageOffset += 1000;
            }
          }
          return rows;
        };
        const [groupRows, itemRows] = await Promise.all([
          fetchRelatedRows("product_option_groups"),
          fetchRelatedRows("products_items"),
        ]);

        const groupsByProduct = {};
        groupRows.forEach((group) => {
          const productId = group.product_id;
          groupsByProduct[productId] = groupsByProduct[productId] || [];
          groupsByProduct[productId].push(group);
        });

        optionGroupsByProduct = Object.fromEntries(
          visibleProducts.map((product) => [
            product.id,
            buildProductOptionGroups(
              groupsByProduct[product.id] || [],
              itemRows.filter(
                (option) => option.product_id === product.id,
              ),
            ),
          ]),
        );
      }

      const normalizedProducts = visibleProducts.map((item) => {
        const groups = optionGroupsByProduct[item.id] || [];
        const productDescription = item.description || item.desc || "";
        return {
          id: item.id,
          productId: item.id,
          name: item.name,
          category: item.category_id || "otros",
          categoryName: categoryMap[item.category_id] || "Otros",
          price: Number(item.price || 0),
          description: productDescription,
          desc: productDescription,
          image_url: item.image_url || item.image || item.imageUrl || "",
          optionGroups: groups,
          hasOptionGroups: groups.length > 0,
          stock: Number(item.stock || 0),
          unit: item.unit || {
            id: item.unit_id,
            name: "UNIDAD",
            allows_fraction: false,
          },
          soldOut: item.is_sold_out || item.is_soldout || false,
          orderIndex: Number(item.order_index || 0),
        };
      });

      setProducts(normalizedProducts);
      writeProductCache(businessId, normalizedProducts);
      setIsProductCatalogReady(true);
    } catch (error) {
      console.error("Error cargando productos:", error);
      if (cachedProducts.length > 0) {
        setProducts(cachedProducts);
        setIsProductCatalogReady(
          cachedProducts.every(
            (product) =>
              Array.isArray(product.optionGroups) &&
              typeof product.hasOptionGroups === "boolean",
          ),
        );
      } else {
        setProducts([]);
        setIsProductCatalogReady(false);
      }
    } finally {
      setIsLoadingProducts(false);
    }
  };

  useEffect(() => {
    const loadProfile = async () => {
      if (!user?.id) {
        setBusinessId(null);
        setInventoryEnabled(false);
        setDeliverySettings(null);
        setDeliveryBusinessLogoUrl("");
        setIsLoadingDeliverySettings(false);
        setProducts([]);
        setIsProductCatalogReady(false);
        setCategories([{ id: "all", name: "Todo" }]);
        setCategoryMap({});
        setIsLoadingCategories(false);
        setIsLoadingProducts(false);
        return;
      }

      const { data: profile, error } = await supabase
        .from("profiles")
        .select("business_id")
        .eq("id", user.id)
        .maybeSingle();

      if (error) {
        console.error("Error cargando perfil:", error);
        setBusinessId(null);
        setInventoryEnabled(false);
        setDeliverySettings(null);
        setDeliveryBusinessLogoUrl("");
        setIsLoadingDeliverySettings(false);
        setProducts([]);
        setIsProductCatalogReady(false);
        setIsLoadingCategories(false);
        setIsLoadingProducts(false);
        return;
      }

      if (!profile?.business_id) {
        setBusinessId(null);
        setInventoryEnabled(false);
        setDeliverySettings(null);
        setDeliveryBusinessLogoUrl("");
        setIsLoadingDeliverySettings(false);
        setProducts([]);
        setIsProductCatalogReady(false);
        setCategories([{ id: "all", name: "Todo" }]);
        setCategoryMap({});
        setIsLoadingCategories(false);
        setIsLoadingProducts(false);
        return;
      }

      const cachedDeliverySettings = readDeliverySettingsCache(
        profile.business_id,
      );
      setDeliverySettings(cachedDeliverySettings);
      setDeliveryBusinessLogoUrl(readDeliveryLogoCache(profile.business_id));
      setDeliverySettingsError("");
      setIsLoadingDeliverySettings(!cachedDeliverySettings);
      setBusinessId(profile.business_id);
      const {
        categoryMap: fetchedCategoryMap,
        hiddenPosCategoryIds,
      } =
        await fetchCategoriesForBusiness(profile.business_id);
      await fetchProductsForBusiness(
        profile.business_id,
        fetchedCategoryMap,
        hiddenPosCategoryIds,
      );
    };

    loadProfile();
  }, [user]);

  useEffect(() => {
    if (!businessId) {
      setOrderDrafts([]);
      setOrderDraftsError("");
      setIsLoadingOrderDrafts(false);
      return undefined;
    }

    let active = true;
    let expiryTimer = null;
    const loadOrderDrafts = async () => {
      if (expiryTimer) {
        window.clearTimeout(expiryTimer);
        expiryTimer = null;
      }
      setIsLoadingOrderDrafts(true);
      try {
        const now = Date.now();
        const cutoff = new Date(now - POS_ORDER_DRAFT_TTL_MS).toISOString();
        const { error: cleanupError } = await supabase
          .from("pos_order_drafts")
          .delete()
          .eq("business_id", businessId)
          .lt("created_at", cutoff);

        if (!active) return;
        if (cleanupError) {
          console.error(
            "Error eliminando órdenes congeladas vencidas:",
            cleanupError,
          );
          setOrderDrafts((drafts) =>
            drafts.filter(
              (draft) =>
                Date.parse(draft.created_at) >= now - POS_ORDER_DRAFT_TTL_MS,
            ),
          );
          setOrderDraftsError(
            "No se pudieron eliminar las órdenes congeladas vencidas.",
          );
          return;
        }

        const { data, error } = await supabase
          .from("pos_order_drafts")
          .select("id, draft_data, created_at, updated_at")
          .eq("business_id", businessId)
          .gte("created_at", cutoff)
          .order("updated_at", { ascending: false });

        if (!active) return;
        if (error) {
          console.error("Error cargando órdenes congeladas:", error);
          setOrderDrafts((drafts) =>
            drafts.filter(
              (draft) =>
                Date.parse(draft.created_at) >= now - POS_ORDER_DRAFT_TTL_MS,
            ),
          );
          setOrderDraftsError("No se pudieron cargar las órdenes congeladas.");
          return;
        }

        setOrderDrafts(data || []);
        setOrderDraftsError("");

        const nextExpiry = (data || []).reduce((earliest, draft) => {
          const expiresAt =
            Date.parse(draft.created_at) + POS_ORDER_DRAFT_TTL_MS;
          return Number.isFinite(expiresAt)
            ? Math.min(earliest, expiresAt)
            : earliest;
        }, Infinity);
        if (Number.isFinite(nextExpiry)) {
          expiryTimer = window.setTimeout(
            () => void loadOrderDrafts(),
            Math.max(1000, nextExpiry - Date.now()),
          );
        }
      } catch (error) {
        if (!active) return;
        console.error("Error cargando órdenes congeladas:", error);
        setOrderDraftsError("No se pudieron cargar las órdenes congeladas.");
      } finally {
        if (active) setIsLoadingOrderDrafts(false);
      }
    };

    void loadOrderDrafts();

    const channel = supabase
      .channel(`pos-order-drafts-${businessId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "pos_order_drafts",
          filter: `business_id=eq.${businessId}`,
        },
        () => {
          void loadOrderDrafts();
        },
      )
      .subscribe();

    return () => {
      active = false;
      if (expiryTimer) window.clearTimeout(expiryTimer);
      supabase.removeChannel(channel);
    };
  }, [businessId]);

  useEffect(() => {
    if (!businessId) {
      setFloorAreas([]);
      setConfiguredTables([]);
      setFloorTableStatuses(null);
      setFloorTableOrderIds({});
      setFloorTableStatusError("");
      setConfiguredTablesError("");
      return undefined;
    }

    let cancelled = false;
    const loadFloorTableStatuses = async () => {
      const { data, error } = await supabase
        .from("orders")
        .select(
          "id, mesa, status, table_status, is_reservation, fecha_reserva, created_at",
        )
        .eq("business_id", businessId)
        .eq("order_type", "table")
        .order("created_at", { ascending: false })
        .limit(300);

      if (cancelled) return;
      if (error) {
        console.error("Error cargando estados de mesas:", error);
        setFloorTableStatusError("No se pudieron actualizar los estados.");
        return;
      }

      const activeStatuses = [
        "pending",
        "confirmed",
        "preparing",
        "ready",
        "complete",
      ];
      const today = getLocalDateKey();
      const statuses = {};
      const orderIds = {};
      (data || []).forEach((order) => {
        const label = String(order.mesa ?? "").trim();
        if (!label || Object.prototype.hasOwnProperty.call(statuses, label)) {
          return;
        }

        const tableStatus = String(order.table_status ?? "")
          .trim()
          .toLowerCase();
        const orderStatus = String(order.status ?? "")
          .trim()
          .toLowerCase();
        if (tableStatus === "cerrada") {
          statuses[label] = "available";
          return;
        }

        if (Boolean(order.is_reservation) || tableStatus === "reserva") {
          if (!order.fecha_reserva || order.fecha_reserva === today) {
            statuses[label] = "reserved";
          }
          return;
        }

        if (order.table_status == null) {
          if (activeStatuses.includes(orderStatus)) {
            statuses[label] = "occupied";
            orderIds[label] = order.id;
          }
          return;
        }

        if (["", "clean", "limpia"].includes(tableStatus)) {
          statuses[label] = "available";
        } else if (tableStatus === "sucio") {
          statuses[label] = "dirty";
        } else {
          statuses[label] = "occupied";
          orderIds[label] = order.id;
        }
      });
      setFloorTableStatuses(statuses);
      setFloorTableOrderIds(orderIds);
      setFloorTableStatusError("");
    };

    const loadConfiguredTables = async () => {
      setIsLoadingConfiguredTables(true);
      const [areasResult, tablesResult] = await Promise.all([
        supabase
          .from("restaurant_floor_areas")
          .select("id, name")
          .eq("business_id", businessId)
          .order("created_at", { ascending: true }),
        supabase
          .from("restaurant_floor_tables")
          .select("id, area_id, label, position_x, position_y, shape")
          .eq("business_id", businessId),
      ]);

      if (cancelled) return;
      if (areasResult.error || tablesResult.error) {
        console.error(
          "Error cargando áreas y mesas configuradas:",
          areasResult.error || tablesResult.error,
        );
        setFloorAreas([]);
        setConfiguredTables([]);
        setConfiguredTablesError("No se pudieron cargar las áreas y mesas.");
      } else {
        const areas = areasResult.data || [];
        setConfiguredTables(
          (tablesResult.data || [])
            .map((table, index) => {
              const positionX = Number(table.position_x);
              const positionY = Number(table.position_y);
              return {
                id: table.id,
                areaId: table.area_id,
                label: table.label,
                positionX:
                  table.position_x != null && Number.isFinite(positionX)
                    ? positionX
                    : 12 + (index % 5) * 19,
                positionY:
                  table.position_y != null && Number.isFinite(positionY)
                    ? positionY
                    : Math.min(90, 20 + Math.floor(index / 5) * 24),
                shape: ["round", "square", "rectangle"].includes(table.shape)
                  ? table.shape
                  : "round",
              };
            })
            .sort((first, second) =>
              first.label.localeCompare(second.label, "es", { numeric: true }),
            ),
        );
        setFloorAreas(areas);
        setSelectedTableAreaId((current) =>
          areas.some((area) => area.id === current)
            ? current
            : areas[0]?.id || "",
        );
        setConfiguredTablesError("");
      }
      setIsLoadingConfiguredTables(false);
    };

    loadConfiguredTables();
    loadFloorTableStatuses();
    const channel = supabase
      .channel(`pos-floor-layout-${businessId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "restaurant_floor_tables",
          filter: `business_id=eq.${businessId}`,
        },
        loadConfiguredTables,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "restaurant_floor_areas",
          filter: `business_id=eq.${businessId}`,
        },
        loadConfiguredTables,
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "orders",
          filter: `business_id=eq.${businessId}`,
        },
        loadFloorTableStatuses,
      )
      .subscribe();

    return () => {
      cancelled = true;
      supabase.removeChannel(channel);
    };
  }, [businessId]);

  const addConfiguredTable = async () => {
    const label = newConfiguredTableLabel.trim();
    if (!businessId || !selectedTableAreaId || !label) {
      addToast("Ingresa el número y el área de la mesa.", "error");
      return;
    }
    if (!/^\d+$/.test(label) || Number(label) < 1) {
      addToast("El número de mesa debe ser un entero mayor que cero.", "error");
      return;
    }
    if (
      configuredTables.some(
        (table) => table.label.toLowerCase() === label.toLowerCase(),
      )
    ) {
      addToast("Ya existe una mesa con ese nombre.", "error");
      return;
    }

    setIsSavingConfiguredTable(true);
    const tablesInArea = configuredTables.filter(
      (table) => table.areaId === selectedTableAreaId,
    );
    const index = tablesInArea.length;
    const { data, error } = await supabase
      .from("restaurant_floor_tables")
      .insert({
        business_id: businessId,
        area_id: selectedTableAreaId,
        label,
        position_x: 12 + (index % 5) * 19,
        position_y: Math.min(90, 20 + Math.floor(index / 5) * 24),
        shape: "round",
      })
      .select("id, area_id, label")
      .single();

    if (error) {
      console.error("Error creando mesa desde el POS:", error);
      addToast(
        error.code === "23505"
          ? "Ya existe una mesa con ese número."
          : "No se pudo agregar la mesa.",
        "error",
      );
      setIsSavingConfiguredTable(false);
      return;
    }

    setConfiguredTables((current) =>
      [
        ...current,
        { id: data.id, areaId: data.area_id, label: data.label },
      ].sort((first, second) =>
        first.label.localeCompare(second.label, "es", { numeric: true }),
      ),
    );
    setSelectedTable(data.label);
    setNewConfiguredTableLabel("");
    setIsAddingConfiguredTable(false);
    setIsSavingConfiguredTable(false);
    addToast(`Mesa ${data.label} agregada al área seleccionada.`, "success");
  };

  useEffect(() => {
    if (!businessId) return undefined;

    let cancelled = false;
    const loadPlanAccess = async () => {
      const { data, error } = await supabase.rpc("get_business_plan_access");
      if (cancelled) return;
      if (error) {
        console.error("Error consultando acceso al inventario:", error);
        setInventoryEnabled(true);
        return;
      }
      setInventoryEnabled(Boolean(data?.inventory_enabled));
    };

    loadPlanAccess();
    return () => {
      cancelled = true;
    };
  }, [businessId]);

  useEffect(() => {
    if (!businessId) return undefined;

    let cancelled = false;

    const loadDeliverySettings = async () => {
      try {
        const { data, error } = await supabase
          .from("business_info")
          .select(
            "latitude,longitude,address,whatsapp_phone,delivery_fee_per_km,min_delivery_fee,max_delivery_fee,delivery_methods,payment_methods,night_delivery_surcharge_enabled,night_delivery_surcharge_start,night_delivery_surcharge_end,night_delivery_surcharge_percent,tip_percent",
          )
          .eq("business_id", businessId)
          .maybeSingle();

        if (cancelled) return;
        if (error) {
          console.error("Error cargando tarifas de domicilio:", error);
          setDeliverySettingsError(
            "No se pudo cargar la configuración de domicilio.",
          );
          setDeliverySettings(
            (current) => current || readDeliverySettingsCache(businessId),
          );
        } else {
          setDeliverySettings(data || null);
          if (data) writeDeliverySettingsCache(businessId, data);
        }
      } catch (error) {
        if (cancelled) return;
        console.error("Error cargando tarifas de domicilio:", error);
        setDeliverySettingsError(
          "No se pudo cargar la configuración de domicilio.",
        );
        setDeliverySettings(
          (current) => current || readDeliverySettingsCache(businessId),
        );
      } finally {
        if (!cancelled) setIsLoadingDeliverySettings(false);
      }
    };

    loadDeliverySettings();
    return () => {
      cancelled = true;
    };
  }, [businessId]);

  useEffect(() => {
    if (!deliverySettings?.night_delivery_surcharge_enabled) return undefined;
    const timer = window.setInterval(() => setDeliveryClock(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, [deliverySettings?.night_delivery_surcharge_enabled]);

  useEffect(() => {
    if (!businessId) return undefined;

    let cancelled = false;
    Promise.all([
      supabase
        .from("businesses")
        .select("name,logo_url")
        .eq("id", businessId)
        .maybeSingle(),
      supabase
        .from("business_info")
        .select("address,whatsapp_phone")
        .eq("business_id", businessId)
        .maybeSingle(),
    ])
      .then(([{ data, error }, { data: businessInfo, error: infoError }]) => {
        if (cancelled) return;
        if (error || infoError) {
          console.warn(
            "No se pudieron cargar los datos del negocio para la factura:",
            error || infoError,
          );
        }
        if (error) {
          return;
        }
        const logoUrl = data?.logo_url || "";
        setDeliveryBusinessLogoUrl(logoUrl);
        setDeliveryBusinessDetails({
          name: data?.name || "",
          address: businessInfo?.address || "",
          phone: businessInfo?.whatsapp_phone || "",
        });
        writeDeliveryLogoCache(businessId, logoUrl);
      })
      .catch((error) => {
        if (cancelled) return;
        console.warn("No se pudieron cargar los datos del negocio:", error);
      });

    return () => {
      cancelled = true;
    };
  }, [businessId]);

  useEffect(() => {
    if (!businessId) return undefined;

    const channel = supabase
      .channel(`pos-products-${businessId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "products",
          filter: `business_id=eq.${businessId}`,
        },
        (payload) => {
          const productId = payload.new?.id || payload.old?.id;
          if (!productId) return;

          if (payload.eventType === "DELETE" || !payload.new?.is_active) {
            setProducts((current) =>
              current.filter((product) => product.id !== productId),
            );
            return;
          }

          const nextProduct = payload.new;
          setProducts((current) => {
            const exists = current.some((product) => product.id === productId);
            if (!exists) return current;

            return current.map((product) =>
              product.id === productId
                ? {
                    ...product,
                    name: nextProduct.name,
                    description: nextProduct.description || "",
                    desc: nextProduct.description || "",
                    price: Number(nextProduct.price || 0),
                    stock: Number(nextProduct.stock || 0),
                    image_url: nextProduct.image_url || "",
                    soldOut: Boolean(nextProduct.is_sold_out),
                    orderIndex: Number(nextProduct.order_index || 0),
                  }
                : product,
            );
          });
        },
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [businessId]);

  // Estado para el item que cambia de color
  const [highlightItem, setHighlightItem] = useState(null);
  const [deliveryMethod, setDeliveryMethod] = useState("");
  const [paymentMethod, setPaymentMethod] = useState("");
  const [address, setAddress] = useState("");
  const [deliveryCoordinatesInput, setDeliveryCoordinatesInput] = useState("");
  const [deliveryPlaceSuggestions, setDeliveryPlaceSuggestions] = useState([]);
  const [deliveryPlaceCatalog, setDeliveryPlaceCatalog] = useState([]);
  const [deliveryPlaceCatalogError, setDeliveryPlaceCatalogError] =
    useState(false);
  const [selectedDeliveryPlace, setSelectedDeliveryPlace] = useState(null);
  const sharedDeliveryPlaceSuggestions = useMemo(
    () => filterDeliveryPlaceCatalog(deliveryPlaceCatalog, address),
    [address, deliveryPlaceCatalog],
  );
  const [isSearchingDeliveryPlaces, setIsSearchingDeliveryPlaces] =
    useState(false);
  const [deliveryPlaceSearchError, setDeliveryPlaceSearchError] = useState("");
  const [isResolvingDeliveryAddress, setIsResolvingDeliveryAddress] =
    useState(false);
  const [deliveryAddressResolveError, setDeliveryAddressResolveError] =
    useState("");
  const [deliveryDestination, setDeliveryDestination] = useState(null);
  const deliveryDestinationRef = useRef(null);
  const deliveryPlaceSearchControllerRef = useRef(null);
  const deliveryPlaceSearchDebounceRef = useRef(null);
  const skipReverseGeocodeRef = useRef("");

  useEffect(() => {
    let active = true;
    const refreshCatalog = () => {
      loadDeliveryPlaceCatalog(supabase)
        .then((catalog) => {
          if (active) {
            setDeliveryPlaceCatalog(catalog);
            setDeliveryPlaceCatalogError(false);
          }
        })
        .catch((error) => {
          console.error("No se pudo cargar el catálogo de direcciones:", error);
          if (active) setDeliveryPlaceCatalogError(true);
        });
    };
    refreshCatalog();
    const intervalId = window.setInterval(
      refreshCatalog,
      15 * 60 * 1000 + 5000,
    );

    return () => {
      active = false;
      window.clearInterval(intervalId);
    };
  }, []);
  const [deliveryRouteDistanceMeters, setDeliveryRouteDistanceMeters] =
    useState(null);
  const [deliveryFeeOverride, setDeliveryFeeOverride] = useState(null);
  const [isEditingDeliveryFee, setIsEditingDeliveryFee] = useState(false);
  const [isCalculatingDeliveryRoute, setIsCalculatingDeliveryRoute] =
    useState(false);
  const [deliveryRouteError, setDeliveryRouteError] = useState("");
  const [isDeliveryMapFullscreen, setIsDeliveryMapFullscreen] = useState(false);
  const [customerName, setCustomerName] = useState("");
  const [customerNumber, setCustomerNumber] = useState("");
  const [suggestedCustomerValues, setSuggestedCustomerValues] = useState(null);
  const [customerSuggestionsOpen, setCustomerSuggestionsOpen] = useState(false);
  const customerSuggestionDismissTimerRef = useRef(null);
  const [orderCustomerSearchState, setOrderCustomerSearchState] = useState({
    businessId: null,
    query: "",
    customers: [],
    error: "",
  });
  const orderCustomerSearchQuery = customerName.trim();
  const orderCustomerSearchKey =
    normalizePosCustomerSearch(orderCustomerSearchQuery);
  const shouldSearchOrderCustomers =
    Boolean(businessId) &&
    customerSuggestionsOpen &&
    orderCustomerSearchKey.length >= 2 &&
    !isPosConsumerFinal(orderCustomerSearchQuery);
  const hasCurrentOrderCustomerSearch =
    orderCustomerSearchState.businessId === businessId &&
    orderCustomerSearchState.query === orderCustomerSearchKey;
  const orderCustomerSuggestions = hasCurrentOrderCustomerSearch
    ? orderCustomerSearchState.customers
    : [];
  const orderCustomerSearchError = hasCurrentOrderCustomerSearch
    ? orderCustomerSearchState.error
    : "";
  const isSearchingOrderCustomers =
    shouldSearchOrderCustomers && !hasCurrentOrderCustomerSearch;
  const [selectedTable, setSelectedTable] = useState("");
  const customerSuggestions = useMemo(() => {
    const query = normalizePosCustomerSearch(customerName.trim());
    const phoneQuery = normalizePosCustomerPhone(customerName);
    if (!query) return [];

    return orderCustomerSuggestions
      .filter((customer) => {
        const name = normalizePosCustomerSearch(customer.customer_name);
        const phone = normalizePosCustomerPhone(customer.customer_phone);
        return (
          !isPosConsumerFinal(customer.customer_name) &&
          (name.includes(query) ||
            (phoneQuery.length > 0 && phone.includes(phoneQuery)))
        );
      })
      .slice(0, 4);
  }, [customerName, orderCustomerSuggestions]);
  useEffect(() => {
    if (!shouldSearchOrderCustomers) {
      return undefined;
    }

    let active = true;
    const timeoutId = window.setTimeout(() => {
      searchPosOrderCustomers(businessId, orderCustomerSearchQuery)
        .then((customers) => {
          if (!active) return;
          setOrderCustomerSearchState({
            businessId,
            query: orderCustomerSearchKey,
            customers,
            error: "",
          });
        })
        .catch((error) => {
          if (!active) return;
          console.error("Error buscando clientes en órdenes anteriores:", error);
          setOrderCustomerSearchState({
            businessId,
            query: orderCustomerSearchKey,
            customers: [],
            error: "No se pudieron buscar coincidencias.",
          });
        });
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timeoutId);
    };
  }, [
    businessId,
    customerSuggestionsOpen,
    orderCustomerSearchKey,
    orderCustomerSearchQuery,
    shouldSearchOrderCustomers,
  ]);
  useEffect(
    () => () => {
      if (customerSuggestionDismissTimerRef.current !== null) {
        window.clearTimeout(customerSuggestionDismissTimerRef.current);
      }
    },
    [],
  );
  const selectedAreaTables = useMemo(
    () =>
      configuredTables.filter((table) => table.areaId === selectedTableAreaId),
    [configuredTables, selectedTableAreaId],
  );
  const fittedFloorTablePositions = useMemo(
    () => fitFloorTablesToCanvas(selectedAreaTables),
    [selectedAreaTables],
  );
  const selectedFloorTable = selectedAreaTables.find(
    (table) => table.label === selectedTable,
  );
  const selectedFloorTableStatus = selectedFloorTable
    ? floorTableStatuses
      ? floorTableStatuses[selectedFloorTable.label] || "available"
      : "unknown"
    : null;
  const selectedFloorTableAppearance = selectedFloorTableStatus
    ? FLOOR_TABLE_STATUS_STYLES[selectedFloorTableStatus] ||
      FLOOR_TABLE_STATUS_STYLES.unknown
    : null;
  const [tableOccupancyWarning, setTableOccupancyWarning] = useState(null);
  const [showReservationModal, setShowReservationModal] = useState(false);
  const [reservationData, setReservationData] = useState({
    nombre: "",
    telefono: "",
    fecha: "",
    hora: "",
    personas: "1",
    notas: "",
    mesa: "",
  });
  const [referencePoint, setReferencePoint] = useState("");
  const [locationText, setLocationText] = useState("");
  const [moneyPaid, setMoneyPaid] = useState("");
  const [orderNotes, setOrderNotes] = useState("");
  const [editingOrder, setEditingOrder] = useState(null);
  const [editingSnapshot, setEditingSnapshot] = useState(null);

  useEffect(() => {
    const editMesa = location.state?.mesaEdit;
    const newMesa = location.state?.mesaNueva;
    if (!editMesa) {
      if (newMesa) {
        setDeliveryMethod("table");
        setSelectedTable(String(newMesa));
        setMobilePanel("resumen");
      }
      return;
    }
    setMobilePanel("resumen");

    const nextTable = String(editMesa.mesa || editMesa.numero || "");
    const nextCustomerName = editMesa.customerName || editMesa.nombre || "";
    const nextCustomerPhone = editMesa.customerPhone || editMesa.telefono || "";
    const nextCustomerNumber = editMesa.customerNumber || nextCustomerPhone;
    const orderNotesValue = editMesa.notes || editMesa.nota || "";
    const storedDeliveryMethod = normalizeDeliveryMethod(
      editMesa.deliveryMethod ||
        editMesa.metodoEntrega ||
        editMesa.orderType ||
        editMesa.order_type ||
        "table",
    );
    const storedAddress = editMesa.address || editMesa.delivery_address || "";
    const storedDeliveryLocation = editMesa.deliveryLocation;
    const storedDeliveryDestination =
      (storedDeliveryLocation &&
        parseMapCoordinates(
          `${storedDeliveryLocation.latitude},${storedDeliveryLocation.longitude}`,
        )) ||
      parseMapCoordinates(editMesa.deliveryMapLink) ||
      parseMapCoordinates(storedAddress);
    const editAddress = parseMapCoordinates(storedAddress) ? "" : storedAddress;
    const storedReferencePoint =
      editMesa.referencePoint || editMesa.delivery_instructions || "";
    const storedLocationText = editMesa.locationText || editMesa.punto || "";

    let existingPaymentMethods = editMesa.paymentMethods;
    if (typeof existingPaymentMethods === "string") {
      try {
        existingPaymentMethods = JSON.parse(existingPaymentMethods);
      } catch {
        existingPaymentMethods = [];
      }
    }
    existingPaymentMethods = Array.isArray(existingPaymentMethods)
      ? existingPaymentMethods
      : [];
    const metadataPaymentMethods = existingPaymentMethods
      .map((item) => ({
        method: normalizePaymentMethod(item.metodo || item.method),
        amount: Number(item.monto ?? item.amount ?? 0),
      }))
      .filter((item) => item.method);
    const normalizedStoredPaymentMethod = normalizePaymentMethod(
      editMesa.paymentMethod,
    );
    const existingPaymentMethod =
      metadataPaymentMethods.length > 1
        ? "dividir"
        : normalizedStoredPaymentMethod;
    const normalizedExistingPaymentMethods =
      existingPaymentMethod === "dividir"
        ? metadataPaymentMethods
        : existingPaymentMethod
          ? [
              {
                method: existingPaymentMethod,
                amount:
                  metadataPaymentMethods[0]?.amount ||
                  Number(editMesa.total) ||
                  0,
              },
            ]
          : metadataPaymentMethods;
    if (
      existingPaymentMethod === "efectivo" &&
      normalizedExistingPaymentMethods.every((item) => !item.amount)
    ) {
      normalizedExistingPaymentMethods[0] = {
        method: "efectivo",
        amount: Number(editMesa.total) || 0,
      };
    }

    setEditingOrder(editMesa);
    setEditingSnapshot({
      cart: (editMesa.comanda || []).map((item) => ({
        productId: item.productId || item.id,
        qty: Number(item.qty || 1),
        price: Number(item.price || item.precio || 0),
        name: item.name || item.item || "Producto",
        note: item.note || item.notes || "",
        options: item.optionNames || item.options || [],
      })),
      deliveryMethod: storedDeliveryMethod,
      deliveryFee: Number(editMesa.deliveryFee ?? editMesa.delivery_fee ?? 0),
      address: editAddress,
      deliveryDestination:
        storedDeliveryMethod === "delivery" ? storedDeliveryDestination : null,
      referencePoint: storedReferencePoint,
      locationText: storedLocationText,
      paymentMethod: existingPaymentMethod,
      moneyPaid:
        existingPaymentMethod === "efectivo"
          ? Number(normalizedExistingPaymentMethods[0]?.amount) || 0
          : 0,
      splitPayments:
        existingPaymentMethod === "dividir"
          ? normalizedExistingPaymentMethods.map((item) => ({
              method: item.method || "",
              amount: Number(item.amount) || 0,
            }))
          : [],
      orderNotes: orderNotesValue,
      customerName: nextCustomerName,
      customerNumber: nextCustomerNumber,
      selectedTable: storedDeliveryMethod === "table" ? nextTable : "",
    });
    setDeliveryMethod(storedDeliveryMethod);
    setDeliveryFeeOverride(
      storedDeliveryMethod === "delivery"
        ? String(
            Number(editMesa.deliveryFee ?? editMesa.delivery_fee ?? 0) || 0,
          )
        : null,
    );
    skipReverseGeocodeRef.current =
      storedDeliveryDestination && editAddress.trim()
      ? `${storedDeliveryDestination.latitude.toFixed(6)},${storedDeliveryDestination.longitude.toFixed(6)}`
      : "";
    deliveryDestinationRef.current =
      storedDeliveryMethod === "delivery" ? storedDeliveryDestination : null;
    setDeliveryDestination(
      storedDeliveryMethod === "delivery" ? storedDeliveryDestination : null,
    );
    setDeliveryAddressResolveError("");
    setIsResolvingDeliveryAddress(
      Boolean(
        storedDeliveryMethod === "delivery" &&
          storedDeliveryDestination &&
          !editAddress.trim(),
      ),
    );
    setDeliveryRouteDistanceMeters(null);
    setIsCalculatingDeliveryRoute(
      storedDeliveryMethod === "delivery" && Boolean(storedDeliveryDestination),
    );
    setDeliveryRouteError("");
    setPaymentMethod(existingPaymentMethod);
    setMoneyPaid(
      existingPaymentMethod === "efectivo"
        ? String(normalizedExistingPaymentMethods[0]?.amount || "")
        : "",
    );
    if (existingPaymentMethod === "dividir") {
      setSplitPayments(
        (normalizedExistingPaymentMethods.length
          ? normalizedExistingPaymentMethods
          : [{ method: "", amount: "" }]
        ).map((item) => ({
          method: item.method,
          amount: String(item.amount),
        })),
      );
    }
    setSelectedTable(storedDeliveryMethod === "table" ? nextTable : "");
    setAddress(editAddress);
    setSelectedDeliveryPlace(null);
    setDeliveryCoordinatesInput(
      storedDeliveryDestination
        ? formatMapCoordinates(storedDeliveryDestination)
        : "",
    );
    setReferencePoint(storedReferencePoint);
    setLocationText(storedLocationText);
    setCustomerName(nextCustomerName);
    setCustomerNumber(nextCustomerNumber);
    setOrderNotes(orderNotesValue);
    setReservationData({
      nombre: nextCustomerName,
      telefono: nextCustomerPhone,
      fecha: editMesa.fechaReserva || "",
      hora: editMesa.horaReserva || "",
      personas: String(editMesa.personas || 1),
      notas: orderNotesValue,
      mesa: nextTable,
    });

    if (Array.isArray(editMesa.comanda) && editMesa.comanda.length > 0) {
      setCart(
        editMesa.comanda.map((item, index) => ({
          cartId: item.cartId || item.id || `${item.name || "item"}-${index}`,
          orderItemId: item.orderItemId || item.id || null,
          orderBatchId: item.orderBatchId || null,
          productId: item.productId || item.id || index,
          id: item.productId || item.id || index,
          qty: Number(item.qty || 1),
          pendingQty: 0,
          name: item.name || item.item || "Producto",
          price: Number(item.price || item.precio || 0),
          initPrice: Number(item.initPrice || item.precioInicial || 0),
          note: item.note || item.notes || "",
          notas: item.note || item.notes || "",
          optionNames: item.optionNames || item.options || [],
          selectedOptions: resolveStoredCartOptions(item),
          options: resolveStoredCartOptions(item),
          unit: item.unit || {
            name: item.unit_name || "UNIDAD",
            allows_fraction: false,
          },
          unit_name: item.unit_name || "UNIDAD",
          image_url: item.image_url || item.image || item.imageUrl || "",
        })),
      );
    }
  }, [location.state]);

  // Las órdenes guardan el product_id; la imagen y la unidad se completan
  // desde el catálogo cuando este termina de cargar.
  useEffect(() => {
    if (!location.state?.mesaEdit || products.length === 0) return;

    setCart((currentCart) =>
      currentCart.map((item) => {
        const product = products.find(
          (catalogProduct) => catalogProduct.id === item.productId,
        );
        const imageUrl =
          product?.image_url || product?.image || product?.imageUrl || "";

        return {
          ...item,
          unit: product?.unit || item.unit,
          unit_name: product?.unit?.name || item.unit_name || "UNIDAD",
          image_url: item.image_url || imageUrl,
          selectedOptions: resolveStoredCartOptions(item, product),
          options: resolveStoredCartOptions(item, product),
          optionNames: resolveStoredCartOptions(item, product).map(
            (option) => option.nombre,
          ),
        };
      }),
    );
  }, [location.state, products]);

  useEffect(() => {
    if (!location.state?.mesaEdit || products.length === 0) return;

    setCart((currentCart) =>
      currentCart.map((item) => {
        const product = products.find(
          (catalogProduct) => catalogProduct.id === item.productId,
        );
        const basePrice = Number(product?.price || 0);
        const storedPrice = Number(item.price || 0);
        const extraPrice = getOptionExtraPrice(
          Array.isArray(item.selectedOptions) ? item.selectedOptions : [],
        );
        const storedInitialPrice = Number(item.initPrice || 0);

        if (basePrice > 0 && storedPrice === basePrice && extraPrice > 0) {
          return { ...item, price: storedPrice + extraPrice };
        }
        if (basePrice === 0 && storedPrice === 0 && extraPrice > 0) {
          return {
            ...item,
            initPrice: storedInitialPrice,
            price: extraPrice,
          };
        }

        return item;
      }),
    );
  }, [location.state, products]);

  const cancelEditingOrder = () => {
    resetAllPOSState(false);
    setEditingOrder(null);
    setEditingSnapshot(null);
    navigate("/pos", { replace: true, state: null });
  };

  const normalizePhoneNumber = (value) => {
    if (!value) return "";
    const cleaned = String(value).replace(/\D/g, "");
    return cleaned;
  };

  const formatCustomerName = (value) =>
    String(value ?? "")
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(
        (word) =>
          word.charAt(0).toLocaleUpperCase("es-CO") +
          word.slice(1).toLocaleLowerCase("es-CO"),
      )
      .join(" ");
  const isCustomerFieldSuggested = (field, value) =>
    Boolean(value && suggestedCustomerValues?.[field] === value);
  const clearCustomerSuggestionDismissTimer = () => {
    if (customerSuggestionDismissTimerRef.current !== null) {
      window.clearTimeout(customerSuggestionDismissTimerRef.current);
      customerSuggestionDismissTimerRef.current = null;
    }
  };
  const scheduleCustomerSuggestionDismiss = () => {
    clearCustomerSuggestionDismissTimer();
    customerSuggestionDismissTimerRef.current = window.setTimeout(() => {
      customerSuggestionDismissTimerRef.current = null;
      setCustomerSuggestionsOpen(false);
    }, 8000);
  };
  const closeCustomerSuggestions = () => {
    clearCustomerSuggestionDismissTimer();
    setCustomerSuggestionsOpen(false);
  };

  const normalizeDeliveryMethod = (value) => {
    const method = String(value ?? "")
      .trim()
      .toLowerCase();

    if (["pickup", "recoger", "takeaway"].includes(method)) return "pickup";
    if (["delivery", "domicilio", "entrega", "envio"].includes(method))
      return "delivery";
    if (["point", "punto", "retiro", "pickup_point"].includes(method))
      return "point";
    if (["table", "mesa"].includes(method)) return "table";

    return "table";
  };

  // Verificar si una mesa está ocupada o reservada en la ventana de bloqueo
  const checkTableOccupancy = async (tableNumber) => {
    if (!tableNumber || !businessId) {
      setTableOccupancyWarning(null);
      return;
    }

    try {
      const { data, error } = await supabase
        .from("orders")
        .select(
          "id, status, table_status, is_reservation, customer_name, fecha_reserva, hora_reserva, personas, created_at",
        )
        .eq("business_id", businessId)
        .eq("order_type", "table")
        .eq("mesa", Number(tableNumber))
        .order("created_at", { ascending: false })
        .limit(20);

      if (error) {
        console.error("Error verificando mesa:", error);
        setTableOccupancyWarning(null);
        return;
      }

      const activeStatuses = ["pending", "confirmed", "preparing", "ready"];
      const today = getLocalDateKey();
      const activeOrder = (data || []).find((order) => {
        const hasExplicitTableStatus =
          order.table_status !== null && order.table_status !== undefined;
        const tableStatus = String(order.table_status ?? "")
          .trim()
          .toLowerCase();
        const orderStatus = String(order.status || "")
          .trim()
          .toLowerCase();

        return (
          (Boolean(order.is_reservation) &&
            tableStatus === "reserva" &&
            (!order.fecha_reserva || order.fecha_reserva === today)) ||
          (!order.is_reservation &&
            (tableStatus === "ocupada" ||
              (!hasExplicitTableStatus &&
                activeStatuses.includes(orderStatus))))
        );
      });

      if (!activeOrder) {
        setTableOccupancyWarning(null);
        return;
      }

      if (!activeOrder.is_reservation) {
        const nombre = activeOrder.customer_name || "cliente";
        setTableOccupancyWarning({
          occupied: true,
          message: `⚠️ La mesa está ocupada por ${nombre}. Selecciona otra mesa.`,
        });
        return;
      }

      const fechaReserva = activeOrder.fecha_reserva;
      const horaReserva = activeOrder.hora_reserva;
      const nombre = activeOrder.customer_name || "cliente";

      if (!fechaReserva || !horaReserva) {
        setTableOccupancyWarning({
          occupied: true,
          message: `⚠️ La mesa está reservada para ${nombre}. Selecciona otra mesa.`,
        });
        return;
      }

      const personas = activeOrder.personas || 1;
      const fechaMostrar = new Date(
        `${fechaReserva}T${horaReserva}`,
      ).toLocaleString("es-CO", {
        day: "2-digit",
        month: "2-digit",
        year: "numeric",
        hour: "numeric",
        minute: "2-digit",
        hour12: true,
      });

      setTableOccupancyWarning({
        occupied: true,
        message: `⚠️ Mesa reservada para ${nombre} el ${fechaMostrar} (${personas} personas). Selecciona otra mesa.`,
      });
    } catch (err) {
      console.error("Error en checkTableOccupancy:", err);
      setTableOccupancyWarning(null);
    }
  };

  const isEditingTableOrder = Boolean(location.state?.mesaEdit);

  // Cuando cambia selectedTable, verificar ocupancia
  useEffect(() => {
    if (selectedTable && deliveryMethod === "table" && !isEditingTableOrder) {
      checkTableOccupancy(selectedTable);
    } else {
      setTableOccupancyWarning(null);
    }
  }, [selectedTable, deliveryMethod, businessId, isEditingTableOrder]);

  // Función para autorellenar campos de entrega
  const autoFillDeliveryFields = () => {
    setSuggestedCustomerValues(null);
    setCustomerName("Consumidor Final");
    setCustomerNumber("2222222222");
  };

  const [splitPayments, setSplitPayments] = useState([
    { method: "", amount: "" },
  ]);
  const [showSplitModal, setShowSplitModal] = useState(false);
  const [numSplits, setNumSplits] = useState(2);
  const hasUnsavedPOSData = Boolean(
    cart.length ||
      deliveryMethod ||
      paymentMethod ||
      address.trim() ||
      deliveryCoordinatesInput.trim() ||
      deliveryDestination ||
      customerName.trim() ||
      customerNumber.trim() ||
      selectedTable.trim() ||
      referencePoint.trim() ||
      locationText.trim() ||
      moneyPaid.trim() ||
      orderNotes.trim() ||
      splitPayments.some((payment) => Number(payment.amount) > 0) ||
      (showReservationModal &&
        (reservationData.nombre.trim() ||
          reservationData.telefono.trim() ||
          reservationData.fecha.trim() ||
          reservationData.hora.trim() ||
          reservationData.notas.trim())),
  );

  useEffect(() => {
    setHasUnsavedPOSData(hasUnsavedPOSData);
  }, [hasUnsavedPOSData, setHasUnsavedPOSData]);

  useEffect(
    () => () => setHasUnsavedPOSData(false),
    [setHasUnsavedPOSData],
  );

  // Función para inicializar divisiones - Mantiene valores existentes
  const initializeSplits = (count) => {
    setSplitPayments((prevPayments) => {
      if (count > prevPayments.length) {
        // Si aumenta el número, agrega nuevos splits vacíos
        const newSplits = [...prevPayments];
        for (let i = prevPayments.length; i < count; i++) {
          newSplits.push({
            method: "",
            amount: "",
          });
        }
        return newSplits;
      } else if (count < prevPayments.length) {
        // Si disminuye el número, remove los últimos splits
        return prevPayments.slice(0, count);
      }
      // Si el número es igual, no hace nada
      return prevPayments;
    });
    setNumSplits(count);
  };

  // Opciones de pago por método de entrega
  const paymentOptions = {
    pickup: ["efectivo", "tarjeta", "transferencia"],
    table: ["efectivo", "tarjeta", "transferencia"],
    delivery: ["efectivo", "tarjeta", "transferencia"],
    point: ["efectivo", "tarjeta", "transferencia"],
  };

  const deliveryLabels = {
    pickup: { label: "Recoger", icon: "flag" },
    table: { label: "Mesa", icon: "table_bar" },
    delivery: { label: "Domicilio", icon: "delivery_dining" },
    point: { label: "En Punto", icon: "location_on" },
  };
  const enabledDeliveryMethods = useMemo(
    () => getEnabledDeliveryMethods(deliverySettings?.delivery_methods),
    [deliverySettings?.delivery_methods],
  );
  const enabledPaymentMethods = useMemo(
    () =>
      getEnabledPaymentMethods(deliverySettings?.payment_methods).map(
        (method) =>
          ({
            Efectivo: "efectivo",
            Tarjeta: "tarjeta",
            Transferencia: "transferencia",
          })[method],
      ),
    [deliverySettings?.payment_methods],
  );

  useEffect(() => {
    if (
      paymentMethod &&
      ["efectivo", "tarjeta", "transferencia"].includes(paymentMethod) &&
      !enabledPaymentMethods.includes(paymentMethod)
    ) {
      setPaymentMethod("");
      setMoneyPaid("");
    }
    if (paymentMethod === "dividir") {
      setSplitPayments((payments) =>
        payments.map((payment) =>
          payment.method && !enabledPaymentMethods.includes(payment.method)
            ? { ...payment, method: "" }
            : payment,
        ),
      );
    }
  }, [enabledPaymentMethods.join("|"), paymentMethod]);

  const paymentLabels = {
    efectivo: { label: "Efectivo", icon: "payments" },
    tarjeta: { label: "Tarjeta", icon: "credit_card" },
    transferencia: { label: "Transferencia", icon: "account_balance" },
    dividir: { label: "Dividir", icon: "call_split" }, // El nuevo método
    variado: { label: "Variado", icon: "more_horiz" },
  };

  const categoryOrder = useMemo(
    () => new Map(categories.map((category, index) => [category.id, index])),
    [categories],
  );
  const filteredProducts = products
    .filter((p) => {
      const matchesSearch =
        searchTerm === "" ||
        p.name.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesCategory =
        selectedCategory === "all" || p.category === selectedCategory;
      return matchesSearch && matchesCategory;
    })
    .sort((first, second) => {
      const firstCategoryOrder =
        categoryOrder.get(first.category) ?? Number.MAX_SAFE_INTEGER;
      const secondCategoryOrder =
        categoryOrder.get(second.category) ?? Number.MAX_SAFE_INTEGER;
      return (
        firstCategoryOrder - secondCategoryOrder ||
        (first.orderIndex || 0) - (second.orderIndex || 0)
      );
    });

  const visibleProducts = filteredProducts.slice(0, visibleProductCount);

  useEffect(() => {
    setVisibleProductCount(PRODUCT_RENDER_BATCH_SIZE);
    if (productListScrollRef.current) {
      productListScrollRef.current.scrollTop = 0;
    }
  }, [searchTerm, selectedCategory]);

  useEffect(() => {
    const sentinel = productListSentinelRef.current;
    if (!sentinel || visibleProductCount >= filteredProducts.length) return;

    if (typeof IntersectionObserver === "undefined") {
      setVisibleProductCount(filteredProducts.length);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setVisibleProductCount((current) =>
            Math.min(
              current + PRODUCT_RENDER_BATCH_SIZE,
              filteredProducts.length,
            ),
          );
        }
      },
      {
        root: productListScrollRef.current,
        rootMargin: "400px",
      },
    );

    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [filteredProducts.length, visibleProductCount]);

  const addToast = (name, type = "success") => {
    const id = Date.now() + Math.random(); // ID único para cada burbuja

    setToastItems((prev) => [...prev, { id, name, type, exiting: false }]);

    setTimeout(() => {
      setToastItems((prev) =>
        prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)),
      );

      setTimeout(() => {
        setToastItems((prev) => prev.filter((t) => t.id !== id));
      }, 400);
    }, 2200);
  };

  const closeFloorTable = async () => {
    if (!floorTableToClose?.orderId || !businessId || closingFloorTableId) {
      return;
    }

    setClosingFloorTableId(floorTableToClose.id);
    try {
      const { error } = await supabase.rpc("close_table_order", {
        p_order_id: floorTableToClose.orderId,
        p_business_id: businessId,
      });

      if (error) {
        console.error("Error cerrando mesa desde POS:", error);
        addToast("No se pudo cerrar la mesa.", "error");
        return;
      }

      setFloorTableStatuses((current) => ({
        ...(current || {}),
        [floorTableToClose.label]: "available",
      }));
      setFloorTableOrderIds((current) => {
        const next = { ...current };
        delete next[floorTableToClose.label];
        return next;
      });
      addToast(`Mesa ${floorTableToClose.label} cerrada.`, "success");
      setFloorTableToClose(null);
    } catch (error) {
      console.error("Error inesperado cerrando mesa desde POS:", error);
      addToast("No se pudo cerrar la mesa.", "error");
    } finally {
      setClosingFloorTableId(null);
    }
  };

  const addProductToast = (name) => {
    addToast(name, "success");
  };

  const addToCart = (product, skipStockWarning = false) => {
    if (!isProductCatalogReady) {
      addToast("Cargando...", "error");
      return;
    }

    const quantityInCart = cart.reduce(
      (sum, item) =>
        item.productId === product?.id ? sum + Number(item.qty || 0) : sum,
      0,
    );
    const originalQuantityInEdit =
      editingSnapshot?.cart.reduce(
        (sum, item) =>
          item.productId === product?.id ? sum + Number(item.qty || 0) : sum,
        0,
      ) || 0;
    const numericStock = Number(product?.stock);
    const hasFiniteStock = inventoryEnabled && Number.isFinite(numericStock);
    const editQuantityLimit =
      isEditingTableOrder && originalQuantityInEdit > 0 && hasFiniteStock
        ? Math.max(0, numericStock + originalQuantityInEdit)
        : null;
    const isOutOfStock =
      product?.soldOut || (hasFiniteStock && numericStock <= 0);

    if (
      editQuantityLimit !== null &&
      quantityInCart >= editQuantityLimit &&
      !isOutOfStock &&
      !skipStockWarning
    ) {
      addToast(
        `Máximo disponible para esta mesa: ${editQuantityLimit} ${product.name}`,
        "error",
      );
      return;
    }

    const exceedsAvailableStock =
      !isEditingTableOrder &&
      hasFiniteStock &&
      quantityInCart >= Math.max(0, numericStock);

    if ((isOutOfStock || exceedsAvailableStock) && !skipStockWarning) {
      setOutOfStockProduct(product);
      setOutOfStockMessage(
        isOutOfStock
          ? inventoryEnabled
            ? "El sistema marca este producto como AGOTADO por su inventario. Aun así, puedes continuar la venta; el faltante quedará registrado en el inventario."
            : "Este producto está marcado manualmente como agotado. Aun así, puedes continuar esta venta desde el POS."
          : `El sistema indica que solo hay ${numericStock} ${getProductUnitLabel(product)} disponibles. Puedes continuar la venta; el excedente quedará registrado como faltante en el inventario.`,
      );
      setOutOfStockCartId(null);
      setPendingOutOfStockQuantity(null);
      setShowOutOfStockWarning(true);
      return;
    }

    if (product?.hasOptionGroups || product?.unit?.allows_fraction) {
      setActiveProduct(product);
      setOptionSelections({});
      setOptionNote("");
      setOptionQuantity("1");
      setOptionValidationError("");
      setFocusOptionNote(false);
      setOptionModalOpen(true);
      return;
    }

    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      addProductToast(product.name);
    }

    setCart((prevCart) => {
      const existingItem = prevCart.find(
        (item) =>
          item.productId === product.id && !item.optionIdsKey && !item.note,
      );

      if (existingItem) {
        // Efectos visuales de resaltado
        setHighlightItem(existingItem.cartId);
        // Scroll automático al item
        setTimeout(() => {
          const element = document.querySelector(
            `[data-cart-id="${existingItem.cartId}"]`,
          );
          if (element && cartScrollRef.current) {
            cartScrollRef.current.scrollTop = element.offsetTop - 100;
          }
          if (element && cartScrollRefMobile.current) {
            cartScrollRefMobile.current.scrollTop = element.offsetTop - 100;
          }
        }, 0);
        setTimeout(() => setHighlightItem(null), 500);

        return prevCart.map((item) =>
          item.cartId === existingItem.cartId
            ? {
                ...item,
                qty: item.qty + 1,
                pendingQty: item.orderItemId
                  ? (item.pendingQty || 0) + 1
                  : item.pendingQty || 0,
              }
            : item,
        );
      }

      // Si es un producto nuevo
      const cartId = Date.now();
      setHighlightItem(cartId);
      // Scroll automático al item nuevo (al final del carrito)
      setTimeout(() => {
        const element = document.querySelector(`[data-cart-id="${cartId}"]`);
        if (element && cartScrollRef.current) {
          cartScrollRef.current.scrollTop = cartScrollRef.current.scrollHeight;
        }
        if (element && cartScrollRefMobile.current) {
          cartScrollRefMobile.current.scrollTop =
            cartScrollRefMobile.current.scrollHeight;
        }
      }, 0);
      setTimeout(() => setHighlightItem(null), 500);

      return [
        ...prevCart,
        {
          ...product,
          productId: product.id,
          cartId,
          qty: 1,
          pendingQty: 0,
          note: "",
          initPrice: Number(product.price || 0),
          image_url:
            product.image_url || product.image || product.imageUrl || "",
        },
      ];
    });
  };

  const continueWithOutOfStockProduct = () => {
    const product = outOfStockProduct;
    const cartId = outOfStockCartId;
    const pendingQuantity = pendingOutOfStockQuantity;
    setShowOutOfStockWarning(false);
    setOutOfStockProduct(null);
    setOutOfStockMessage("");
    setOutOfStockCartId(null);
    setPendingOutOfStockQuantity(null);
    if (cartId) {
      const item = cart.find((currentItem) => currentItem.cartId === cartId);
      if (item) updateQty(cartId, pendingQuantity || item.qty + 1);
    } else if (product) {
      addToCart(product, true);
    }
  };

  const clearCart = () => {
    if (cart.length > 0) {
      setShowConfirmModal(true);
    }
  };

  const openNoteModal = (e, product, existingNote = "") => {
    e.stopPropagation();
    if (product?.cartId) {
      setActiveProduct(product);
      setInstruction(existingNote);
      setIsModalOpen(true);
      return;
    }
    if (product?.hasOptionGroups) {
      setActiveProduct(product);
      setOptionSelections({});
      setOptionNote(existingNote);
      setOptionValidationError("");
      setFocusOptionNote(true);
      setOptionModalOpen(true);
      return;
    }
    setActiveProduct(product);
    setInstruction(existingNote);
    setIsModalOpen(true);
  };

  const confirmOptionSelection = () => {
    if (!activeProduct) return;
    const requestedQuantity = activeProduct.unit?.allows_fraction
      ? parseDecimalQuantity(optionQuantity)
      : Number(optionQuantity);
    if (!requestedQuantity || requestedQuantity <= 0) {
      setOptionValidationError("Ingresa una cantidad válida.");
      return;
    }
    const existingQuantity = cart.reduce(
      (sum, item) =>
        item.productId === activeProduct.id ? sum + Number(item.qty || 0) : sum,
      0,
    );
    const availableStock = Number(activeProduct.stock);
    if (
      inventoryEnabled &&
      Number.isFinite(availableStock) &&
      existingQuantity + requestedQuantity > availableStock
    ) {
      addToast("Stock insuficiente. Se registrará el faltante.", "warning");
    }
    const selectedOptions = getSelectedProductOptions(
      activeProduct.optionGroups || [],
      optionSelections,
    );

    const missingRequiredGroups = getMissingProductOptionGroups(
      activeProduct.optionGroups || [],
      optionSelections,
    );

    if (missingRequiredGroups.length > 0) {
      const missingGroupIds = new Set(
        missingRequiredGroups.map((group) => String(group.id)),
      );
      optionGroupsContainerRef.current
        ?.querySelectorAll("[data-option-group-id]")
        .forEach((element) => {
          if (!missingGroupIds.has(element.dataset.optionGroupId)) return;
          element.getAnimations().forEach((animation) => animation.cancel());
          element.animate(
            [
              { transform: "translateX(0)" },
              { transform: "translateX(-14px)" },
              { transform: "translateX(14px)" },
              { transform: "translateX(-11px)" },
              { transform: "translateX(11px)" },
              { transform: "translateX(-6px)" },
              { transform: "translateX(6px)" },
              { transform: "translateX(0)" },
            ],
            { duration: 650, easing: "ease-in-out" },
          );
        });
      return;
    }

    const extraPrice = getProductOptionsExtraPrice(
      activeProduct.optionGroups || [],
      optionSelections,
    );
    const newItem = createCartItemFromSelection(
      activeProduct,
      selectedOptions,
      optionNote,
      requestedQuantity,
      extraPrice,
    );

    if (typeof window !== "undefined" && window.innerWidth < 1024) {
      addProductToast(newItem.name);
    }

    setCart((prevCart) => {
      const existingItem = prevCart.find(
        (item) =>
          item.productId === newItem.productId &&
          JSON.stringify(item.optionNames || item.options || []) ===
            JSON.stringify(newItem.optionNames || []) &&
          item.note === newItem.note,
      );

      if (existingItem) {
        setHighlightItem(existingItem.cartId);
        setTimeout(() => {
          const element = document.querySelector(
            `[data-cart-id="${existingItem.cartId}"]`,
          );
          if (element && cartScrollRef.current) {
            cartScrollRef.current.scrollTop = element.offsetTop - 100;
          }
          if (element && cartScrollRefMobile.current) {
            cartScrollRefMobile.current.scrollTop = element.offsetTop - 100;
          }
        }, 0);
        setTimeout(() => setHighlightItem(null), 500);

        return prevCart.map((item) =>
          item.cartId === existingItem.cartId
            ? {
                ...item,
                qty: Number(item.qty) + requestedQuantity,
                pendingQty: item.orderItemId
                  ? (item.pendingQty || 0) + requestedQuantity
                  : item.pendingQty || 0,
              }
            : item,
        );
      }

      setHighlightItem(newItem.cartId);
      setTimeout(() => {
        const element = document.querySelector(
          `[data-cart-id="${newItem.cartId}"]`,
        );
        if (element && cartScrollRef.current) {
          cartScrollRef.current.scrollTop = cartScrollRef.current.scrollHeight;
        }
        if (element && cartScrollRefMobile.current) {
          cartScrollRefMobile.current.scrollTop =
            cartScrollRefMobile.current.scrollHeight;
        }
      }, 0);
      setTimeout(() => setHighlightItem(null), 500);

      return [...prevCart, newItem];
    });

    setOptionModalOpen(false);
    setActiveProduct(null);
    setOptionSelections({});
    setOptionNote("");
    setOptionValidationError("");
  };

  const confirmWithNote = () => {
    if (activeProduct.cartId) {
      setCart(
        cart.map((item) =>
          item.cartId === activeProduct.cartId
            ? { ...item, note: instruction }
            : item,
        ),
      );
    } else {
      const cartId = Date.now();
      setCart([
        ...cart,
        { ...activeProduct, cartId, qty: 1, note: instruction },
      ]);
    }
    setIsModalOpen(false);
    setActiveProduct(null);
  };

  const removeFromCart = (cartId) => {
    setRemovingItems((prev) => new Set(prev).add(cartId));
    setTimeout(() => {
      setCart(cart.filter((item) => item.cartId !== cartId));
      setRemovingItems((prev) => {
        const newSet = new Set(prev);
        newSet.delete(cartId);
        return newSet;
      });
    }, 300);
  };

  const updateQty = (cartId, qty) => {
    if (qty === 0) {
      removeFromCart(cartId);
    } else {
      if (qty > cart.find((i) => i.cartId === cartId).qty) {
        setHighlightItem(cartId);
        setTimeout(() => setHighlightItem(null), 500);
      }
      setCart(
        cart.map((item) => {
          if (item.cartId !== cartId) return item;
          if (isEditingTableOrder && item.orderItemId) {
            const historicalQuantity = Math.max(
              0,
              Number(item.qty || 0) - Number(item.pendingQty || 0),
            );
            return {
              ...item,
              qty,
              pendingQty: Math.max(0, qty - historicalQuantity),
            };
          }
          return { ...item, qty };
        }),
      );
    }
  };

  const incrementCartItem = (cartItem) => {
    const quantityStep = cartItem.unit?.allows_fraction ? 0.1 : 1;
    const product = products.find((item) => item.id === cartItem.productId);
    if (!product) {
      if (isEditingTableOrder && cartItem.orderItemId) {
        setCart((prevCart) =>
          prevCart.map((item) =>
            item.cartId === cartItem.cartId
              ? {
                  ...item,
                  qty: Number((Number(item.qty) + quantityStep).toFixed(3)),
                  pendingQty: (item.pendingQty || 0) + quantityStep,
                }
              : item,
          ),
        );
        return;
      }
      updateQty(
        cartItem.cartId,
        Number((Number(cartItem.qty) + quantityStep).toFixed(3)),
      );
      return;
    }

    const originalQuantityInEdit =
      editingSnapshot?.cart.reduce(
        (sum, item) =>
          item.productId === cartItem.productId
            ? sum + Number(item.qty || 0)
            : sum,
        0,
      ) || 0;
    const numericStock = Number(product.stock);
    const isOutOfStock =
      product.soldOut ||
      (inventoryEnabled && Number.isFinite(numericStock) && numericStock <= 0);

    if (isOutOfStock) {
      setOutOfStockProduct(product);
      setOutOfStockCartId(cartItem.cartId);
      setPendingOutOfStockQuantity(null);
      setOutOfStockMessage(
        inventoryEnabled
          ? "El sistema marca este producto como AGOTADO por su inventario. Aun así, puedes continuar la venta; el faltante quedará registrado en el inventario."
          : "Este producto está marcado manualmente como agotado. Aun así, puedes continuar esta venta desde el POS.",
      );
      setShowOutOfStockWarning(true);
      return;
    }

    if (
      inventoryEnabled &&
      isEditingTableOrder &&
      originalQuantityInEdit > 0 &&
      Number.isFinite(numericStock)
    ) {
      const editQuantityLimit = Math.max(
        0,
        numericStock + originalQuantityInEdit,
      );
      if (cartItem.qty >= editQuantityLimit) {
        addToast(
          `Máximo disponible para esta mesa: ${editQuantityLimit} ${product.name}`,
          "error",
        );
        return;
      }
    }

    const exceedsAvailableStock =
      inventoryEnabled &&
      !isEditingTableOrder &&
      Number.isFinite(numericStock) &&
      Number(cartItem.qty) + quantityStep > Math.max(0, numericStock);

    if (isOutOfStock || exceedsAvailableStock) {
      setOutOfStockProduct(product);
      setOutOfStockCartId(cartItem.cartId);
      setPendingOutOfStockQuantity(null);
      setOutOfStockMessage(
        isOutOfStock
          ? "El sistema marca este producto como AGOTADO porque su inventario está en cero o en negativo. Aun así, puedes continuar la venta; el faltante quedará registrado en el inventario."
          : `El sistema indica que solo hay ${numericStock} ${getProductUnitLabel(product)} disponibles. Puedes continuar la venta; el excedente quedará registrado como faltante en el inventario.`,
      );
      setShowOutOfStockWarning(true);
      return;
    }

    // En una edicion, un renglón histórico no debe absorber unidades nuevas:
    // el incremento debe crear otro order_item con kitchen_dispatched=false.
    if (isEditingTableOrder && cartItem.orderItemId) {
      setCart((prevCart) =>
        prevCart.map((item) =>
          item.cartId === cartItem.cartId
            ? {
                ...item,
                qty: Number(item.qty) + quantityStep,
                pendingQty: (item.pendingQty || 0) + quantityStep,
              }
            : item,
        ),
      );
      return;
    }

    updateQty(
      cartItem.cartId,
      Number((Number(cartItem.qty) + quantityStep).toFixed(3)),
    );
  };

  const handleQtyInputChange = (cartId, value) => {
    const currentItem = cart.find((item) => item.cartId === cartId);
    const product = products.find((item) => item.id === currentItem?.productId);
    let qty;
    if (product?.unit?.allows_fraction) {
      const parsedQuantity = parseDecimalQuantity(value);
      if (parsedQuantity === null) return;
      qty = parsedQuantity;
    } else {
      const digits = String(value).replace(/\D/g, "");
      qty = digits ? Math.max(1, Number(digits)) : 1;
    }
    const originalQuantityInEdit =
      editingSnapshot?.cart.reduce(
        (sum, item) =>
          item.productId === currentItem?.productId
            ? sum + Number(item.qty || 0)
            : sum,
        0,
      ) || 0;
    const numericStock = Number(product?.stock);

    if (
      inventoryEnabled &&
      isEditingTableOrder &&
      originalQuantityInEdit > 0 &&
      Number.isFinite(numericStock)
    ) {
      const editQuantityLimit = Math.max(
        0,
        numericStock + originalQuantityInEdit,
      );
      if (qty > editQuantityLimit) {
        setOutOfStockProduct(product);
        setOutOfStockCartId(cartId);
        setPendingOutOfStockQuantity(qty);
        setOutOfStockMessage(
          `La cantidad escrita supera las ${editQuantityLimit} ${getProductUnitLabel(product)} disponibles para esta mesa. El sistema considera agotado el excedente, pero puedes continuar la venta y registrar el faltante en el inventario.`,
        );
        setShowOutOfStockWarning(true);
        return;
      }
    }

    if (isEditingTableOrder && currentItem?.orderItemId) {
      const historicalQuantity = Math.max(
        0,
        Number(currentItem.qty || 0) - Number(currentItem.pendingQty || 0),
      );
      setCart((prevCart) =>
        prevCart.map((item) =>
          item.cartId === cartId
            ? {
                ...item,
                qty,
                pendingQty: Math.max(0, qty - historicalQuantity),
              }
            : item,
        ),
      );
      return;
    }

    updateQty(cartId, product?.unit?.allows_fraction ? qty : Math.max(1, qty));
  };

  const commitQuantityDraft = (cartId) => {
    if (!Object.prototype.hasOwnProperty.call(quantityDrafts, cartId)) return;
    handleQtyInputChange(cartId, quantityDrafts[cartId]);
    setQuantityDrafts((current) => {
      const next = { ...current };
      delete next[cartId];
      return next;
    });
  };

  const handleDeliveryDestinationChange = useCallback((destination) => {
    deliveryPlaceSearchControllerRef.current?.abort();
    setDeliveryPlaceSuggestions([]);
    setDeliveryPlaceSearchError("");
    setSelectedDeliveryPlace(null);
    setIsSearchingDeliveryPlaces(false);
    const currentDestination = deliveryDestinationRef.current;
    const unchanged =
      destination &&
      currentDestination &&
      Math.abs(destination.latitude - currentDestination.latitude) <
        0.0000001 &&
      Math.abs(destination.longitude - currentDestination.longitude) <
        0.0000001;
    const destinationKey = destination
      ? `${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`
      : "";
    const skipReverseGeocode =
      destination && skipReverseGeocodeRef.current === destinationKey;

    if (unchanged) {
      setDeliveryCoordinatesInput(formatMapCoordinates(destination));
      if (skipReverseGeocode) {
        setIsResolvingDeliveryAddress(false);
        setDeliveryAddressResolveError("");
      } else {
        setAddress("");
        setDeliveryAddressResolveError("");
        setIsResolvingDeliveryAddress(true);
        setDeliveryDestination({ ...destination });
      }
      return;
    }

    deliveryDestinationRef.current = destination;
    setDeliveryDestination(destination);
    setIsResolvingDeliveryAddress(Boolean(destination && !skipReverseGeocode));
    setDeliveryAddressResolveError("");
    if (destination && !skipReverseGeocode) setAddress("");
    setDeliveryFeeOverride(null);
    setDeliveryCoordinatesInput(
      destination ? formatMapCoordinates(destination) : "",
    );
    setDeliveryRouteDistanceMeters(null);
    setDeliveryRouteError("");
    setIsCalculatingDeliveryRoute(Boolean(destination));
  }, []);

  const handleManualDeliveryDestinationChange = useCallback(
    (destination) => {
      skipReverseGeocodeRef.current = "";
      handleDeliveryDestinationChange(destination);
    },
    [handleDeliveryDestinationChange],
  );

  const selectPosCustomer = (customer) => {
    const shouldLoadOrderDetails = Boolean(customer.customer_phone);
    const latitude =
      !shouldLoadOrderDetails ||
      customer.latitude == null ||
      customer.latitude === ""
        ? Number.NaN
        : Number(customer.latitude);
    const longitude =
      !shouldLoadOrderDetails ||
      customer.longitude == null ||
      customer.longitude === ""
        ? Number.NaN
        : Number(customer.longitude);
    const destination =
      Number.isFinite(latitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      Number.isFinite(longitude) &&
      longitude >= -180 &&
      longitude <= 180
        ? { latitude, longitude }
        : null;
    const suggestedValues = {
      customerName: formatCustomerName(customer.customer_name || ""),
      customerNumber: customer.customer_phone || "",
      address: shouldLoadOrderDetails ? customer.address || "" : "",
      referencePoint: shouldLoadOrderDetails
        ? customer.reference_point || ""
        : "",
      locationText: shouldLoadOrderDetails ? customer.location_text || "" : "",
      coordinates: destination ? formatMapCoordinates(destination) : "",
    };
    setCustomerName(suggestedValues.customerName);
    setCustomerNumber(suggestedValues.customerNumber);
    setAddress(suggestedValues.address);
    setReferencePoint(suggestedValues.referencePoint);
    setLocationText(suggestedValues.locationText);
    setSuggestedCustomerValues(suggestedValues);
    closeCustomerSuggestions();
    skipReverseGeocodeRef.current =
      destination && suggestedValues.address.trim()
        ? `${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`
        : "";
    handleDeliveryDestinationChange(destination);
  };

  const handleDeliveryChange = (method) => {
    if (deliveryMethod === method) {
      setDeliveryMethod("");
      setDeliveryFeeOverride(null);
      setIsDeliveryMapFullscreen(false);
      setSelectedTable("");
      setAddress("");
      setSelectedDeliveryPlace(null);
      handleDeliveryDestinationChange(null);
      setReferencePoint("");
      setLocationText("");
      handlePaymentMethodChange("");
      return;
    }

    setDeliveryMethod(method);
    setDeliveryFeeOverride(null);
    if (method !== "delivery") setIsDeliveryMapFullscreen(false);

    if (method !== "table") {
      setSelectedTable("");
    } else if (!selectedTable && editingOrder?.mesa) {
      setSelectedTable(String(editingOrder.mesa || editingOrder.numero || ""));
    }

    if (method !== "delivery") {
      setAddress("");
      setSelectedDeliveryPlace(null);
      handleDeliveryDestinationChange(null);
    }

    if (method !== "point") {
      setReferencePoint("");
      setLocationText("");
    }
  };

  const handlePaymentMethodChange = (newMethod) => {
    if (paymentMethod === newMethod) {
      setPaymentMethod("");
      setMoneyPaid("");
      setSplitPayments([{ method: "efectivo", amount: "" }]);
    } else {
      // Clear previous payment inputs when switching methods
      if (paymentMethod === "efectivo" && newMethod !== "efectivo") {
        setMoneyPaid("");
      }
      if (paymentMethod === "dividir" && newMethod !== "dividir") {
        setSplitPayments([{ method: "efectivo", amount: "" }]);
      }
      // If switching to dividir, show modal
      if (newMethod === "dividir") {
        initializeSplits(2);
        setShowSplitModal(true);
      }
      setPaymentMethod(newMethod);
    }
  };

  const addPaymentRow = () => {
    setSplitPayments([...splitPayments, { method: "tarjeta", amount: "" }]);
  };

  const updateSplitPayment = (index, field, value) => {
    const newPayments = [...splitPayments];
    newPayments[index][field] = value;
    setSplitPayments(newPayments);
  };

  const removePaymentRow = (index) => {
    setSplitPayments(splitPayments.filter((_, i) => i !== index));
  };

  const closeSplitPaymentModal = () => {
    setShowSplitModal(false);
    if (!splitPayments.some((payment) => Number(payment.amount) > 0)) {
      setPaymentMethod("");
      setSplitPayments([{ method: "", amount: "" }]);
    }
  };

  const deliveryOrigin = useMemo(() => {
    const latitudeText = String(deliverySettings?.latitude ?? "").trim();
    const longitudeText = String(deliverySettings?.longitude ?? "").trim();
    if (!latitudeText || !longitudeText) return null;

    const latitude = Number(latitudeText);
    const longitude = Number(longitudeText);
    if (
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    )
      return null;

    return { latitude, longitude };
  }, [deliverySettings?.latitude, deliverySettings?.longitude]);

  const searchDeliveryPlaces = useCallback(async () => {
    if (deliveryPlaceSearchDebounceRef.current) {
      window.clearTimeout(deliveryPlaceSearchDebounceRef.current);
      deliveryPlaceSearchDebounceRef.current = null;
    }
    const query = address.trim();
    if (deliveryDestination) {
      setDeliveryPlaceSuggestions([]);
      setDeliveryPlaceSearchError("");
      setIsSearchingDeliveryPlaces(false);
      return;
    }
    if (query.length < 3) {
      setDeliveryPlaceSuggestions([]);
      setDeliveryPlaceSearchError(
        "Escribe al menos 3 caracteres de la dirección.",
      );
      setIsSearchingDeliveryPlaces(false);
      return;
    }
    if (isLoadingDeliverySettings) {
      setDeliveryPlaceSearchError("Espera a que cargue la ubicación de la tienda.");
      setIsSearchingDeliveryPlaces(false);
      return;
    }

    deliveryPlaceSearchControllerRef.current?.abort();
    const controller = new AbortController();
    deliveryPlaceSearchControllerRef.current = controller;
    setDeliveryPlaceSuggestions([]);
    setDeliveryPlaceSearchError("");
    setIsSearchingDeliveryPlaces(true);
    try {
      const params = new URLSearchParams({
        q: query,
        limit: "10",
        mode: "explicit",
      });
      if (deliveryOrigin) {
        params.set("lat", String(deliveryOrigin.latitude));
        params.set("lon", String(deliveryOrigin.longitude));
      }

      const response = await fetch(`/api/address-search?${params}`, {
        signal: controller.signal,
      });
      if (!response.ok) {
        throw new Error(
          `La búsqueda de direcciones respondió ${response.status}.`,
        );
      }
      const result = await response.json();
      const seenLabels = new Set();
      const suggestions = (result.features || [])
        .map((feature) => {
          const [longitude, latitude] = feature.geometry?.coordinates || [];
          const label = getDeliveryPlaceLabel(feature.properties);
          if (
            !label ||
            !Number.isFinite(latitude) ||
            !Number.isFinite(longitude)
          ) {
            return null;
          }
          return {
            id: feature.properties?.osm_id
              ? `${feature.properties.osm_type || "osm"}-${feature.properties.osm_id}`
              : `${latitude},${longitude},${label}`,
            label,
            latitude,
            longitude,
            deliveryPlace: getDeliveryPlaceFromFeature(
              feature.properties,
            ),
            relevance: getDeliveryPlaceQueryScore(feature.properties, query),
            isNeighborhood:
              feature.properties?.osm_key === "place" &&
              ["neighbourhood", "suburb", "quarter"].includes(
                feature.properties?.osm_value,
              ),
            distance: deliveryOrigin
              ? getCoordinateDistanceKm(deliveryOrigin, {
                  latitude,
                  longitude,
                })
              : Number.POSITIVE_INFINITY,
          };
        })
        .filter(Boolean)
        .filter((suggestion) => suggestion.relevance > 0)
        .sort(
          (first, second) =>
            second.relevance - first.relevance ||
            Number(second.isNeighborhood) - Number(first.isNeighborhood) ||
            first.distance - second.distance,
        )
        .filter((suggestion) => {
          const normalizedLabel = normalizeDeliveryPlaceLabel(
            suggestion.label,
          );
          if (seenLabels.has(normalizedLabel)) return false;
          seenLabels.add(normalizedLabel);
          return true;
        })
        .slice(0, 5)
        .map(({ id, label, latitude, longitude, deliveryPlace }) => ({
          id,
          label,
          latitude,
          longitude,
          deliveryPlace,
        }));

      setDeliveryPlaceSuggestions(suggestions);
      if (suggestions.length === 0) {
        setDeliveryPlaceSearchError(
          "No encontramos esa dirección cerca. Escribe otra parte o marca el punto en el mapa.",
        );
      }
    } catch (error) {
      if (error.name !== "AbortError") {
        console.error("Error buscando direcciones de domicilio:", error);
        setDeliveryPlaceSuggestions([]);
        setDeliveryPlaceSearchError(
          "No se pudo buscar el lugar. Puedes escribir la dirección o marcar el punto en el mapa.",
        );
      }
    } finally {
      if (!controller.signal.aborted) {
        setIsSearchingDeliveryPlaces(false);
      }
    }
  }, [address, deliveryDestination, deliveryOrigin, isLoadingDeliverySettings]);

  useEffect(() => {
    const query = address.trim();
    if (
      query.length < 3 ||
      deliveryDestination ||
      isLoadingDeliverySettings ||
      isSearchingDeliveryPlaces ||
      deliveryPlaceSuggestions.length > 0 ||
      deliveryPlaceSearchError
    ) {
      return undefined;
    }

    deliveryPlaceSearchDebounceRef.current = window.setTimeout(() => {
      deliveryPlaceSearchDebounceRef.current = null;
      void searchDeliveryPlaces();
    }, 350);

    return () => {
      if (deliveryPlaceSearchDebounceRef.current) {
        window.clearTimeout(deliveryPlaceSearchDebounceRef.current);
        deliveryPlaceSearchDebounceRef.current = null;
      }
    };
  }, [
    address,
    deliveryDestination,
    deliveryPlaceSearchError,
    deliveryPlaceSuggestions.length,
    isLoadingDeliverySettings,
    isSearchingDeliveryPlaces,
    searchDeliveryPlaces,
  ]);

  const selectSharedDeliveryPlace = useCallback(
    async (place) => {
      const label =
        place.label || `${place.neighborhood}, ${place.city}`;
      const controller = new AbortController();
      deliveryPlaceSearchControllerRef.current?.abort();
      deliveryPlaceSearchControllerRef.current = controller;
      setAddress(label);
      setDeliveryAddressResolveError("");
      setSelectedDeliveryPlace(place);
      setDeliveryPlaceSuggestions([]);
      setDeliveryPlaceSearchError("");
      setIsSearchingDeliveryPlaces(true);

      try {
        const feature = await resolveDeliveryPlaceCoordinates(
          place,
          deliveryOrigin,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        const [longitude, latitude] = feature?.geometry?.coordinates || [];
        if (
          !Number.isFinite(Number(latitude)) ||
          !Number.isFinite(Number(longitude))
        ) {
          setDeliveryPlaceSearchError(
            "La dirección quedó escrita. Marca el punto exacto en el mapa para continuar.",
          );
          return;
        }

        skipReverseGeocodeRef.current = `${Number(latitude).toFixed(6)},${Number(longitude).toFixed(6)}`;
        handleDeliveryDestinationChange({
          latitude: Number(latitude),
          longitude: Number(longitude),
        });
        setAddress(label);
        setSelectedDeliveryPlace(place);
      } catch (error) {
        if (error.name !== "AbortError") {
          console.error("No se pudo ubicar la dirección guardada:", error);
          setDeliveryPlaceSearchError(
            "La dirección quedó escrita. Marca el punto exacto en el mapa para continuar.",
          );
        }
      } finally {
        if (!controller.signal.aborted) setIsSearchingDeliveryPlaces(false);
      }
    },
    [deliveryOrigin, handleDeliveryDestinationChange],
  );

  useEffect(
    () => () => deliveryPlaceSearchControllerRef.current?.abort(),
    [],
  );

  useEffect(() => {
    if (!deliveryDestination) return undefined;

    const destinationKey = `${deliveryDestination.latitude.toFixed(6)},${deliveryDestination.longitude.toFixed(6)}`;
    if (skipReverseGeocodeRef.current === destinationKey) {
      skipReverseGeocodeRef.current = "";
      return undefined;
    }

    const controller = new AbortController();
    const timeoutId = window.setTimeout(async () => {
      try {
        const result = await reverseGeocodePlaceCoordinates(
          deliveryDestination,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        if (!result.label) {
          throw new Error("No se encontró un nombre para estas coordenadas.");
        }

        setAddress(
          result.deliveryPlace
            ? formatDeliveryPlace(result.deliveryPlace)
            : result.label,
        );
        setSelectedDeliveryPlace(result.deliveryPlace);
        setDeliveryAddressResolveError("");
      } catch (error) {
        if (controller.signal.aborted) return;
        console.warn(
          "No se pudo encontrar un barrio cercano para el punto:",
          error,
        );
        setDeliveryAddressResolveError(
          "No se pudo encontrar el barrio. Puedes escribir la dirección manualmente.",
        );
      } finally {
        if (!controller.signal.aborted) {
          setIsResolvingDeliveryAddress(false);
        }
      }
    }, 500);

    return () => {
      window.clearTimeout(timeoutId);
      controller.abort();
    };
  }, [deliveryDestination]);

  const {
    configured: deliveryPricingConfigured,
    baseDeliveryFee,
    nightSurcharge: calculatedNightDeliverySurcharge,
    nightSurchargePercent,
    deliveryFee: calculatedDeliveryFee,
  } = calculateDeliveryPricing(
    deliverySettings,
    deliveryRouteDistanceMeters,
    deliveryClock,
  );
  const deliveryBaseFee =
    deliveryMethod === "delivery" ? baseDeliveryFee : null;
  const nightDeliverySurcharge =
    deliveryMethod === "delivery" ? calculatedNightDeliverySurcharge : 0;
  const deliveryDistanceKm =
    deliveryRouteDistanceMeters === null
      ? null
      : Number(deliveryRouteDistanceMeters) / 1000;
  const itemsSubtotal = cart.reduce(
    (sum, item) => sum + getCartItemUnitPrice(item) * item.qty,
    0,
  );
  const deliveryFee =
    deliveryMethod === "delivery"
      ? deliveryFeeOverride === null || deliveryFeeOverride === ""
        ? calculatedDeliveryFee
        : Math.max(0, Number(deliveryFeeOverride) || 0)
      : 0;
  const tipPercent = Math.max(
    0,
    Math.min(100, Number(deliverySettings?.tip_percent) || 0),
  );
  const totalWithoutTip = itemsSubtotal + deliveryFee;
  const tipAmount = calculateTipAmount(itemsSubtotal, deliveryFee, tipPercent);
  const total = totalWithoutTip + tipAmount;
  const assignedTotal = splitPayments.reduce(
    (acc, curr) => acc + (parseFloat(curr.amount) || 0),
    0,
  );
  const paidAmount =
    paymentMethod === "efectivo" ? parseFloat(moneyPaid) || 0 : 0;
  const cashPaidWithoutTip =
    paymentMethod === "efectivo" &&
    paidAmount >= totalWithoutTip &&
    paidAmount < total;
  const orderTotal = cashPaidWithoutTip ? totalWithoutTip : total;
  const orderTipAmount = cashPaidWithoutTip ? 0 : tipAmount;
  const isCashPaymentBelowTotal =
    paymentMethod === "efectivo" &&
    inventoryEnabled &&
    !isEditingTableOrder &&
    totalWithoutTip > 0 &&
    paidAmount < totalWithoutTip;
  const remaining =
    paidAmount > 0
      ? orderTotal - paidAmount
      : (paymentMethod === "dividir" ? totalWithoutTip : total) -
        assignedTotal;
  const remainingLabel = remaining > 0 ? "Faltante" : "Cambio";
  const remainingDisplay = formatPrice(Math.abs(remaining));
  const totalItems = cart.reduce((sum, item) => sum + item.qty, 0);

  const currentEditSnapshot = editingSnapshot
    ? {
        cart: cart.map((item) => ({
          productId: item.productId || item.id,
          qty: Number(item.qty || 1),
          price: Number(item.price || 0),
          name: item.name || "Producto",
          note: item.note || "",
          options: item.optionNames || item.options || [],
        })),
        deliveryMethod,
        deliveryFee: Number(deliveryFee) || 0,
        address,
        deliveryDestination,
        referencePoint,
        locationText,
        paymentMethod,
        moneyPaid: paymentMethod === "efectivo" ? Number(moneyPaid) || 0 : 0,
        splitPayments:
          paymentMethod === "dividir"
            ? splitPayments.map((item) => ({
                method: item.method || "",
                amount: Number(item.amount) || 0,
              }))
            : [],
        orderNotes,
        customerName,
        customerNumber,
        selectedTable,
      }
    : null;
  const hasEditChanges =
    Boolean(editingSnapshot) &&
    JSON.stringify(currentEditSnapshot) !== JSON.stringify(editingSnapshot);

  const getOrderValidationErrors = () => {
    const errors = [];
    if (cart.length === 0) {
      errors.push("Agregar al menos un producto");
    }
    if (!deliveryMethod) {
      errors.push("Seleccionar método de entrega");
    } else if (!enabledDeliveryMethods.includes(deliveryMethod)) {
      errors.push("Seleccionar un método de entrega habilitado para la tienda");
    }
    if (!customerName.trim()) {
      errors.push("Ingresar nombre del cliente");
    }
    if (!customerNumber.trim()) {
      errors.push("Ingresar número de cliente");
    }
    if (
      deliveryMethod === "delivery" &&
      !address.trim() &&
      !deliveryDestination
    ) {
      errors.push("Ingresar dirección de entrega");
    }
    if (deliveryMethod === "delivery" && !deliveryOrigin) {
      errors.push(
        "Configurar la ubicación del negocio para calcular el domicilio",
      );
    }
    if (deliveryMethod === "delivery" && !deliveryPricingConfigured) {
      errors.push(
        "Configurar tarifa, mínimo y máximo de domicilio en la tienda",
      );
    }
    if (
      deliveryMethod === "delivery" &&
      deliveryFeeOverride !== null &&
      deliveryFeeOverride !== "" &&
      (!Number.isFinite(Number(deliveryFeeOverride)) ||
        Number(deliveryFeeOverride) < 0)
    ) {
      errors.push("Ingresar un costo de domicilio válido");
    }
    if (deliveryMethod === "delivery" && !deliveryDestination) {
      errors.push("Seleccionar el destino en el mapa");
    }
    if (deliveryMethod === "delivery" && isCalculatingDeliveryRoute) {
      errors.push("Esperar a que termine el cálculo de la ruta");
    } else if (deliveryMethod === "delivery" && deliveryRouteError) {
      errors.push("No se pudo calcular la ruta del domicilio");
    } else if (
      deliveryMethod === "delivery" &&
      deliveryDestination &&
      deliveryRouteDistanceMeters === null
    ) {
      errors.push("Seleccionar un destino con ruta disponible");
    }
    if (deliveryMethod === "table" && !selectedTable.trim()) {
      errors.push("Seleccionar número de mesa");
    }
    if (deliveryMethod === "table" && tableOccupancyWarning?.occupied) {
      errors.push("Mesa ocupada - Selecciona otra mesa");
    }
    if (
      deliveryMethod === "point" &&
      !(referencePoint?.trim() || locationText?.trim())
    ) {
      errors.push("Ingresar ubicación de retiro");
    }
    if (!paymentMethod && !isEditingTableOrder) {
      errors.push("Seleccionar método de pago");
    }
    if (
      paymentMethod === "efectivo" &&
      !isEditingTableOrder &&
      totalWithoutTip > 0 &&
      paidAmount < totalWithoutTip
    ) {
      errors.push(
        paidAmount <= 0
          ? "Ingresar monto recibido para efectivo"
          : "El monto recibido debe ser igual o mayor al total de la orden",
      );
    }
    if (paymentMethod === "dividir" && !splitPayments.some((p) => p.amount)) {
      errors.push("Agregar al menos una división de pago");
    }
    return errors;
  };

  const canSubmitReservation =
    reservationData.nombre.trim() &&
    reservationData.telefono.trim() &&
    reservationData.fecha.trim() &&
    reservationData.hora.trim() &&
    reservationData.personas &&
    Number(reservationData.personas) >= 1;

  // Crear reserva con datos del modal
  const crearReserva = async () => {
    if (!reservationData.nombre.trim()) {
      addToast("Ingresar nombre del cliente", "error");
      return;
    }
    if (!reservationData.telefono.trim()) {
      addToast("Ingresar número del cliente", "error");
      return;
    }
    if (!reservationData.fecha.trim()) {
      addToast("Seleccionar fecha de la reserva", "error");
      return;
    }
    if (!reservationData.hora.trim()) {
      addToast("Seleccionar hora de la reserva", "error");
      return;
    }
    if (!reservationData.personas || Number(reservationData.personas) < 1) {
      addToast("Ingresar cantidad de personas", "error");
      return;
    }
    if (tableOccupancyWarning?.occupied) {
      addToast("Mesa ocupada - Selecciona otra mesa", "error");
      return;
    }

    if (!businessId) return;

    const fechaReserva = reservationData.fecha; // "2026-04-02"
    const horaReserva = reservationData.hora || "00:00"; // "11:33"

    const orderNumber = generarNumeroPedido(reservationData.telefono);
    const trackingToken = generarUuid();

    const orderPayload = {
      business_id: businessId,
      status: "pending",
      total: 0,
      order_number: orderNumber,
      updated_at: new Date().toISOString(),
      scheduled_at: null,
      delivery_address: null,
      delivery_instructions: null,
      delivery_fee: 0,
      tax_amount: 0,
      discount_amount: 0,
      tip_amount: 0,
      payment_method: null,
      payment_status: "pending",
      order_type: "table",
      customer_name: reservationData.nombre || null,
      customer_phone: reservationData.telefono || null,
      currency: "COP",
      mesa: Number(reservationData.mesa),
      table_status: "reserva",
      is_reservation: true,
      punto: null,
      personas: Number(reservationData.personas),
      fecha_reserva: fechaReserva,
      hora_reserva: horaReserva,
      notes: reservationData.notas?.trim() || null,
      metadata: {
        tiendaSlug: null,
        canal: "pos",
        createdFrom: "pos_app",
        metodoEntrega: "mesa",
        tracking_token: trackingToken,
        business_whatsapp: normalizeWhatsappNumber("") || null,
        payment_methods: [],
        cliente: {
          nombre: reservationData.nombre || null,
          telefono: reservationData.telefono || null,
          direccion: null,
          referencia: null,
        },
        puntoRetiro: null,
        reserva_type: "desde_pos",
      },
    };

    try {
      console.log("DEBUG crearReserva - orderPayload:", orderPayload);
      const { error } = await supabase.rpc("create_order", {
        p_order: orderPayload,
        p_items: [],
      });

      if (error) {
        console.error("Error creando reserva:", error);
        addToast("Error al crear la reserva", "error");
        return;
      }

      const reservationInfo = {
        customerName: reservationData.nombre,
        customerPhone: reservationData.telefono,
        table: reservationData.mesa,
        date: fechaReserva,
        time: horaReserva,
        people: reservationData.personas,
        notes: reservationData.notas?.trim() || "",
        orderNumber,
      };

      setCreatedReservation(reservationInfo);
      setShowReservationSuccessModal(true);
      setShowReservationModal(false);
      resetAllPOSState(false);
      setReservationData({
        nombre: "",
        telefono: "",
        fecha: "",
        hora: "",
        personas: "1",
        notas: "",
        mesa: "",
      });
    } catch (err) {
      console.error("Error en crearReserva:", err);
      addToast("Error al crear la reserva", "error");
    }
  };

  // Crear reserva (antigua - se reemplaza por modal)
  const crearReservaOld = async () => {
    if (!selectedTable.trim()) {
      addToast("Seleccionar número de mesa", "error");
      return;
    }
    if (!customerName.trim()) {
      addToast("Ingresar nombre del cliente", "error");
      return;
    }
    if (!customerNumber.trim()) {
      addToast("Ingresar número del cliente", "error");
      return;
    }
    if (tableOccupancyWarning?.occupied) {
      addToast("Mesa ocupada - Selecciona otra mesa", "error");
      return;
    }

    if (!businessId) return;

    const orderNumber = generarNumeroPedido(customerNumber);
    const trackingToken = generarUuid();

    const orderPayload = {
      business_id: businessId,
      status: "pending",
      total: 0, // Reserva sin total
      order_number: orderNumber,
      updated_at: new Date().toISOString(),
      scheduled_at: null,
      delivery_address: null,
      delivery_instructions: null,
      delivery_fee: 0,
      tax_amount: 0,
      discount_amount: 0,
      tip_amount: 0,
      payment_method: null,
      payment_status: "pending",
      order_type: "table",
      customer_name: customerName || null,
      customer_phone: customerNumber || null,
      currency: "COP",
      mesa: Number(selectedTable),
      table_status: "reserva", // ← Estado de RESERVA
      is_reservation: true,
      punto: null,
      notes: orderNotes?.trim() || null,
      metadata: {
        tiendaSlug: null,
        canal: "pos",
        createdFrom: "pos_app",
        metodoEntrega: "mesa",
        tracking_token: trackingToken,
        business_whatsapp: normalizeWhatsappNumber("") || null,
        payment_methods: [],
        cliente: {
          nombre: customerName || null,
          telefono: customerNumber || null,
          direccion: null,
          referencia: null,
        },
        puntoRetiro: null,
        reserva_type: "desde_pos",
      },
    };

    try {
      console.log("DEBUG crearReserva - orderPayload:", orderPayload);
      const { error } = await supabase.rpc("create_order", {
        p_order: orderPayload,
        p_items: [], // Sin items, es solo una reserva
      });

      if (error) {
        console.error("Error creando reserva:", error);
        addToast("Error al crear la reserva", "error");
        return;
      }

      addToast(`✓ Reserva creada para mesa ${selectedTable}`, "success");

      // Limpiar campos de reserva pero mantener mesa seleccionada
      setCart([]);
      setOrderNotes("");
      setCustomerName("");
      setCustomerNumber("");
      setPaymentMethod("");
      setSplitPayments([{ method: "", amount: "" }]);
    } catch (err) {
      console.error("Error en crearReserva:", err);
      addToast("Error al crear la reserva", "error");
    }
  };

  const crearPedidoPOS = async () => {
    if (submittingOrderRef.current) return;
    const validationErrors = getOrderValidationErrors();
    if (validationErrors.length > 0) {
      addToast(validationErrors.join(" · "), "error");
      return;
    }
    if (!businessId || cart.length === 0) return;

    const items = cart.flatMap((item) => {
      const baseItem = {
        id: item.cartId,
        productId: item.productId || item.id,
        nombre: item.name || "Producto",
        precio: getCartItemUnitPrice(item),
        initPrice: Number(item.initPrice || 0),
        unit_name: item.unit?.name || item.unit_name || "UNIDAD",
        notas: item.note || "",
        varianteNombre: item.optionNames?.length
          ? item.optionNames.join(" · ")
          : null,
        opciones: Array.isArray(item.selectedOptions)
          ? item.selectedOptions.map((option) => ({
              id: option.id || null,
              nombre: option.nombre || option.name || option.label || "Opción",
              precio_extra: Number(option.precio_extra || 0),
              grupo_id: option.grupoId || null,
              grupo: option.grupoNombre || null,
              price_mode: option.priceMode || "sum",
              max_extra_price: option.maxExtraPrice ?? null,
            }))
          : Array.isArray(item.optionNames)
            ? item.optionNames.map((nombre) => ({ nombre, precio_extra: 0 }))
            : [],
      };
      const pendingQty = Number(item.pendingQty || 0);
      const historicalQty = Math.max(0, Number(item.qty || 1) - pendingQty);

      if (item.orderItemId && pendingQty > 0 && historicalQty > 0) {
        return [
          {
            ...baseItem,
            orderItemId: item.orderItemId,
            orderBatchId: item.orderBatchId || null,
            cantidad: historicalQty,
          },
          {
            ...baseItem,
            id: `${item.cartId}-pending`,
            orderItemId: null,
            orderBatchId: null,
            cantidad: pendingQty,
          },
        ];
      }

      return [
        {
          ...baseItem,
          orderItemId: item.orderItemId || null,
          orderBatchId: item.orderBatchId || null,
          cantidad: Number(item.qty || 1),
        },
      ];
    });

    const orderNumber = generarNumeroPedido(customerNumber);
    const trackingToken =
      (isEditingTableOrder && editingOrder?.trackingToken) || generarUuid();
    const deliveryMethodKey =
      deliveryMethod === "delivery"
        ? "domicilio"
        : deliveryMethod === "pickup"
          ? "recoger"
          : deliveryMethod === "table"
            ? "mesa"
            : deliveryMethod === "point"
              ? "punto"
              : null;

    const orderTypeMap = {
      delivery: "delivery",
      pickup: "pickup",
      table: "table",
      point: "dine_in",
    };

    const paymentMethodText =
      paymentMethod === "dividir"
        ? splitPayments
            .filter(
              (item) =>
                (item.method && String(item.method).trim()) ||
                Number(item.amount) > 0,
            )
            .map((item) =>
              (item.method || "desconocido").toString().trim().toLowerCase(),
            )
            .join(", ")
        : paymentMethod
          ? String(paymentMethod).toLowerCase()
          : null;

    const paymentMethodsPayload =
      paymentMethod === "dividir"
        ? splitPayments
            .filter(
              (item) =>
                (item.method && String(item.method).trim()) ||
                Number(item.amount) > 0,
            )
            .map((item) => ({
              metodo: (item.method || "desconocido")
                .toString()
                .trim()
                .toLowerCase(),
              monto: Number(item.amount) || 0,
            }))
        : paymentMethod
          ? [
              {
                metodo: String(paymentMethod).toLowerCase(),
                monto:
                  paymentMethod === "efectivo"
                    ? Number(moneyPaid) || 0
                    : Number(total) || 0,
              },
            ]
          : [];

    const totalPagado =
      paymentMethod === "efectivo"
        ? Number(moneyPaid) || 0
        : paymentMethod === "variado"
          ? Number(total) || 0
          : paymentMethod === "dividir"
            ? splitPayments.reduce(
                (sum, item) => sum + (Number(item.amount) || 0),
                0,
              )
            : 0;

    const submittedTotal = paymentMethod === "efectivo" ? orderTotal : total;
    const submittedTipAmount =
      paymentMethod === "efectivo" ? orderTipAmount : tipAmount;
    const paymentStatus =
      totalPagado >=
      (paymentMethod === "dividir" ? totalWithoutTip : submittedTotal)
        ? "paid"
        : "pending";
    const orderStatus = paymentStatus === "paid" ? "confirmed" : "pending";
    const deliveryMapLink =
      deliveryMethod === "delivery" && deliveryDestination
        ? createGoogleMapsLink(deliveryDestination)
        : null;

    const orderPayload = {
      business_id: businessId,
      status: orderStatus,
      total: Number(submittedTotal) || 0,
      order_number: orderNumber,
      updated_at: new Date().toISOString(),
      scheduled_at: null,
      delivery_address: deliveryMethod === "delivery" ? address || null : null,
      delivery_instructions:
        deliveryMethod === "delivery" ? referencePoint || null : null,
      delivery_fee: deliveryFee,
      tax_amount: 0,
      discount_amount: 0,
      tip_amount: submittedTipAmount,
      payment_method: paymentMethodText || null,
      payment_status: paymentStatus,
      order_type: orderTypeMap[deliveryMethod] || "pickup",
      is_reservation: false,
      customer_name: customerName || null,
      customer_phone: customerNumber || null,
      currency: "COP",
      mesa:
        deliveryMethod === "table"
          ? selectedTable
            ? Number(selectedTable)
            : null
          : null,
      table_status: deliveryMethod === "table" ? "ocupada" : null,
      punto:
        deliveryMethod === "point"
          ? referencePoint?.trim() || locationText?.trim() || null
          : null,
      notes: orderNotes?.trim() || null,
      metadata: {
        tiendaSlug: null,
        canal: "pos",
        createdFrom: "pos_app",
        tip_percent: tipPercent,
        metodoEntrega: deliveryMethodKey,
        tracking_token: trackingToken,
        business_whatsapp: normalizeWhatsappNumber("") || null,
        payment_methods: paymentMethodsPayload,
        cliente: {
          nombre: customerName || null,
          telefono: customerNumber || null,
          direccion: deliveryMethod === "delivery" ? address || null : null,
          referencia: referencePoint || null,
        },
        delivery_location:
          deliveryMethod === "delivery" && deliveryDestination
            ? {
                latitude: deliveryDestination.latitude,
                longitude: deliveryDestination.longitude,
                distance_meters: deliveryRouteDistanceMeters,
              }
            : null,
        delivery_place:
          deliveryMethod === "delivery" ? selectedDeliveryPlace : null,
        linkmaps: deliveryMapLink,
        puntoRetiro: deliveryMethod === "point" ? referencePoint || null : null,
      },
    };

    if (isEditingTableOrder && editingOrder?.orderId) {
      orderPayload.order_number = editingOrder.orderNumber || orderNumber;
      orderPayload.status = editingOrder.orderStatus || orderStatus;
      orderPayload.table_status = deliveryMethod === "table" ? "ocupada" : null;
      orderPayload.is_reservation = false;
      if (Boolean(editingOrder.isReservation)) {
        orderPayload.created_at = new Date().toISOString();
        orderPayload.fecha_reserva = null;
        orderPayload.hora_reserva = null;
      }
    }

    const orderItemsPayload = items.map((item) => ({
      order_item_id:
        item.orderItemId && /^[0-9a-f-]{36}$/i.test(item.orderItemId)
          ? item.orderItemId
          : null,
      kitchen_dispatched: false,
      order_batch_id: item.orderBatchId || null,
      product_id: item.productId,
      category_id:
        item.category_id ||
        item.category ||
        products.find((product) => product.id === item.productId)?.category ||
        null,
      quantity: item.cantidad,
      unit_price: item.precio,
      init_price: item.initPrice || null,
      subtotal: item.precio * item.cantidad,
      product_name: item.nombre,
      product_sku: item.product_sku || null,
      unit_name: item.unit?.name || item.unit_name || "UNIDAD",
      options: item.opciones || [],
      notes: item.notas || null,
    }));

    submittingOrderRef.current = true;
    setIsSubmittingOrder(true);
    try {
      if (isEditingTableOrder && editingOrder?.orderId) {
        const { error: replaceOrderError } = await supabase.rpc(
          "replace_pos_order_items_with_inventory_and_kitchen_state",
          {
            p_order_id: editingOrder.orderId,
            p_order: orderPayload,
            p_items: orderItemsPayload,
          },
        );

        if (replaceOrderError) throw replaceOrderError;

        if (Boolean(editingOrder.isReservation)) {
          const activatedAt = new Date().toISOString();
          const { error: activationError } = await supabase
            .from("orders")
            .update({
              created_at: activatedAt,
              fecha_reserva: null,
              hora_reserva: null,
              updated_at: activatedAt,
            })
            .eq("id", editingOrder.orderId);

          if (activationError) throw activationError;
        }

        const updatedOrderForInvoice = {
          ...orderPayload,
          items,
          orderNumber: orderPayload.order_number,
          trackingToken,
          total: orderPayload.total,
          paymentMethods: paymentMethodsPayload,
        };
        cancelEditingOrder();
        setSentOrder(updatedOrderForInvoice);
        setShowUpdateSuccessModal(true);
        return;
      }

      // DEBUG: confirmar que `mesa` y `punto` se están incluyendo en el payload
      // Abre la consola del navegador y revisa este log al crear el pedido.
      console.log(
        "DEBUG createOrder - orderPayload.mesa / punto:",
        orderPayload.mesa,
        orderPayload.punto,
        orderPayload,
      );
      const { error } = await supabase.rpc("create_order_with_inventory", {
        p_order: orderPayload,
        p_items: orderItemsPayload,
        p_channel: "pos",
      });

      if (error) {
        console.error("Error guardando orden desde POS:", error);
        if (
          error.message?.includes("TICKET_LIMIT_REACHED") ||
          error.message?.includes("ACTIVE_PLAN_REQUIRED")
        ) {
          setShowTicketLimitNotice(true);
        }
        return;
      }

      const sentOrderPayload = {
        ...orderPayload,
        items,
        orderNumber,
        trackingToken,
        total: orderPayload.total,
        paymentMethods: paymentMethodsPayload,
      };

      setSentOrder(sentOrderPayload);
      setShowOrderSentModal(true);

      // Clear all input state immediately but preserve the sentOrder and modal
      resetAllPOSState(true);
    } catch (error) {
      console.error("Error guardando orden desde POS:", error);
      if (
        error.message?.includes("TICKET_LIMIT_REACHED") ||
        error.message?.includes("ACTIVE_PLAN_REQUIRED")
      ) {
        setShowTicketLimitNotice(true);
      }
    } finally {
      submittingOrderRef.current = false;
      setIsSubmittingOrder(false);
    }
  };

  const getSentOrderInvoice = (order) => {
    if (!order) return;
    const metadata = order.metadata || {};
    const customer = metadata.cliente || {};
    return {
      numeroFactura: order.orderNumber || order.order_number || "Pedido",
      trackingToken: order.trackingToken || metadata.tracking_token || "",
      horaIngreso: new Date(
        order.updated_at || order.created_at || Date.now(),
      ).toLocaleString("es-CO"),
      metodoEntrega: metadata.metodoEntrega || order.order_type,
      cliente: order.customer_name || customer.nombre || "Consumidor final",
      telefono: order.customer_phone || customer.telefono || "",
      deliveryAddress: order.delivery_address || customer.direccion || "",
      deliveryInstructions:
        order.delivery_instructions || customer.referencia || "",
      punto: order.punto || metadata.puntoRetiro || "",
      mesa: order.mesa || "",
      deliveryMapLink: metadata.linkmaps || "",
      deliveryLocation: metadata.delivery_location || null,
      deliveryFee: Number(order.delivery_fee || 0),
      tipAmount: Number(order.tip_amount || 0),
      tipPercent: Number(metadata.tip_percent || 0),
      total: Number(order.total || 0),
      metodoPago: order.payment_method || "",
      paymentMethods: order.paymentMethods || metadata.payment_methods || [],
      observaciones: order.notes || "",
      items: (order.items || []).map((item) => {
        const quantity = Number(
          item.qty ?? item.cantidad ?? item.quantity ?? 0,
        );
        const finalUnitPrice = Number(
          item.price ?? item.precio ?? item.unit_price ?? 0,
        );
        const options =
          item.opciones?.length > 0
            ? item.opciones
            : item.selectedOptions?.length > 0
              ? item.selectedOptions
              : item.options?.length > 0
                ? item.options
                : item.optionNames || [];
        const initialUnitPrice =
          item.init_price ?? item.initPrice ?? item.precioInicial;
        const optionTotal = options.reduce(
          (sum, option) =>
            sum +
            (typeof option === "object" && option
              ? Number(
                  option.precio_extra ??
                    option.precioExtra ??
                    option.price ??
                    option.price_extra ??
                    option.extra_price ??
                    option.extraPrice ??
                    0,
                ) || 0
              : 0),
          0,
        );
        const productUnitPrice =
          initialUnitPrice != null
            ? Number(initialUnitPrice)
            : Math.max(0, finalUnitPrice - optionTotal);
        const totalUnitPrice = productUnitPrice + optionTotal;
        return {
          product_name:
            item.name || item.nombre || item.product_name || "Producto",
          quantity,
          init_price: productUnitPrice,
          unit_price: totalUnitPrice,
          subtotal: totalUnitPrice * quantity,
          unit_name: item.unit?.name || item.unit_name || "",
          options,
          notes: item.note || item.notas || item.notes || "",
        };
      }),
    };
  };

  const sentOrderInvoiceBusiness = () => ({
    ...deliveryBusinessDetails,
    logoUrl: deliveryBusinessLogoUrl,
  });

  const prepareSentOrderAction = (order) => {
    const invoiceOrder = getSentOrderInvoice(order);
    if (!invoiceOrder) return;
    if (!invoiceOrder.items.length) {
      alert("No se puede generar la factura porque el pedido no tiene productos.");
      return;
    }
    const invalidItem = invoiceOrder.items.find(
      (item) =>
        !item.product_name ||
        !Number.isFinite(item.quantity) ||
        item.quantity <= 0 ||
        !Number.isFinite(item.unit_price) ||
        item.unit_price < 0,
    );
    if (invalidItem) {
      alert(
        "No se puede generar la factura porque faltan datos de producto, cantidad o precio.",
      );
      return;
    }
    return invoiceOrder;
  };

  const handlePrintSentOrder = async (order) => {
    const invoiceOrder = prepareSentOrderAction(order);
    if (!invoiceOrder || sentOrderActionLoading) return;
    setSentOrderActionLoading("print");
    await new Promise((resolve) => window.requestAnimationFrame(resolve));
    printOrderInvoice(invoiceOrder, sentOrderInvoiceBusiness());
    setSentOrderActionLoading(null);
  };

  const handleSavePdfSentOrder = async (order) => {
    const invoiceOrder = prepareSentOrderAction(order);
    if (!invoiceOrder || sentOrderActionLoading) return;
    setSentOrderActionLoading("pdf");
    try {
      await downloadOrderInvoicePdf(invoiceOrder, sentOrderInvoiceBusiness());
    } catch (error) {
      console.error("Error generando el PDF de la factura:", error);
      alert("No se pudo generar el PDF de la factura.");
    } finally {
      setSentOrderActionLoading(null);
    }
  };

  const handleShareSentOrder = async (order) => {
    const invoiceOrder = prepareSentOrderAction(order);
    if (!invoiceOrder || sentOrderActionLoading) return;
    setSentOrderActionLoading("share");
    try {
      const result = await shareOrderInvoicePdf(
        invoiceOrder,
        sentOrderInvoiceBusiness(),
      );
      if (result === "downloaded") {
        alert("El PDF quedó descargado y listo para compartir.");
      }
    } catch (error) {
      if (error?.name === "AbortError") return;
      console.error("Error compartiendo el PDF de la factura:", error);
      alert("No se pudo generar o compartir el PDF de la factura.");
    } finally {
      setSentOrderActionLoading(null);
    }
  };

  const buildReservationText = (reservation) => {
    if (!reservation) return "";
    return [
      "Reserva confirmada",
      `Cliente: ${reservation.customerName}`,
      `Mesa: ${reservation.table}`,
      `Fecha: ${reservation.date}`,
      `Hora: ${reservation.time}`,
      `Personas: ${reservation.people}`,
      reservation.notes ? `Notas: ${reservation.notes}` : "",
      `Referencia: ${reservation.orderNumber}`,
    ]
      .filter(Boolean)
      .join("\n");
  };

  const handleShareReservation = async () => {
    if (!createdReservation) return;
    const text = buildReservationText(createdReservation);

    if (navigator.share) {
      try {
        await navigator.share({ title: "Reserva confirmada", text });
      } catch (error) {
        if (error?.name !== "AbortError") {
          console.error("Error compartiendo reserva:", error);
        }
      }
      return;
    }

    try {
      await navigator.clipboard.writeText(text);
      addToast("Información de reserva copiada", "success");
    } catch (error) {
      console.error("Error copiando reserva:", error);
      addToast("No se pudo compartir la reserva", "error");
    }
  };

  const handleCopyReservation = async () => {
    if (!createdReservation) return;
    try {
      await navigator.clipboard.writeText(
        buildReservationText(createdReservation),
      );
      addToast("Información de reserva copiada", "success");
    } catch (error) {
      console.error("Error copiando reserva:", error);
      addToast("No se pudo copiar la reserva", "error");
    }
  };

  const handleWhatsAppReservation = () => {
    if (!createdReservation) return;
    const phone = normalizeWhatsappNumber(createdReservation.customerPhone);
    if (!phone) {
      addToast("La reserva no tiene un teléfono válido", "error");
      return;
    }

    const url = `https://wa.me/${phone}?text=${encodeURIComponent(
      buildReservationText(createdReservation),
    )}`;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleCloseSentOrderModal = () => {
    // Reset all order-related state to ensure no data persists between orders
    resetAllPOSState(false);
  };

  const resetAllPOSState = (preserveSentOrder = false) => {
    if (!preserveSentOrder) {
      setShowOrderSentModal(false);
      setSentOrder(null);
    }
    setCart([]);
    setQuantityDrafts({});
    setRemovingItems(new Set());
    setShowConfirmModal(false);
    setIsModalOpen(false);
    setOptionModalOpen(false);
    setActiveProduct(null);
    setOptionSelections({});
    setOptionNote("");
    setOptionQuantity(1);
    setOptionValidationError("");
    setInstruction("");
    setShowInfo(null);
    setSearchQuery("");
    setMobilePanel("products");
    setToastItems([]);
    setDeliveryMethod("");
    setDeliveryFeeOverride(null);
    setIsDeliveryMapFullscreen(false);
    setDeliveryCoordinatesInput("");
    setDeliveryRouteDistanceMeters(null);
    setIsCalculatingDeliveryRoute(false);
    setDeliveryRouteError("");
    skipReverseGeocodeRef.current = "";
    setPaymentMethod("");
    setMoneyPaid("");
    setAddress("");
    handleDeliveryDestinationChange(null);
    setCustomerName("");
    setCustomerNumber("");
    setSelectedTable("");
    setReferencePoint("");
    setLocationText("");
    setOrderNotes("");
    setSplitPayments([{ method: "efectivo", amount: "" }]);
    setHighlightItem(null);
  };

  const freezeCurrentOrder = async () => {
    if (!businessId || cart.length === 0 || isEditingTableOrder) return;

    const draftData = {
      version: 1,
      cart: cart.map((item) => ({ ...item })),
      deliveryMethod,
      paymentMethod,
      address,
      deliveryPlace: selectedDeliveryPlace,
      deliveryCoordinatesInput,
      deliveryDestination,
      deliveryFeeOverride,
      deliveryRouteDistanceMeters,
      customerName,
      customerNumber,
      selectedTable,
      referencePoint,
      locationText,
      moneyPaid,
      orderNotes,
      splitPayments: splitPayments.map((payment) => ({ ...payment })),
      subtotal: itemsSubtotal,
      total,
    };

    setIsSavingOrderDraft(true);
    try {
      const { data, error } = await supabase
        .from("pos_order_drafts")
        .insert({ business_id: businessId, draft_data: draftData })
        .select("id, draft_data, created_at, updated_at")
        .single();

      if (error) {
        console.error("Error congelando orden:", error);
        addToast("No se pudo congelar la orden", "error");
        return;
      }

      resetAllPOSState(false);
      setOrderDrafts((drafts) => [
        data,
        ...drafts.filter((draft) => draft.id !== data.id),
      ]);
      addToast(
        "Orden congelada; se eliminará automáticamente en 24 horas",
        "success",
      );
    } catch (error) {
      console.error("Error congelando orden:", error);
      addToast("No se pudo congelar la orden", "error");
    } finally {
      setIsSavingOrderDraft(false);
    }
  };

  const restoreOrderDraft = async (draft) => {
    if (isRestoringOrderDraft) return;
    const draftData = draft?.draft_data;
    const restoredCart = Array.isArray(draftData?.cart)
      ? draftData.cart
          .filter((item) => item && typeof item === "object")
          .map((item) => ({ ...item }))
      : [];
    if (restoredCart.length === 0) {
      console.error("La orden congelada no tiene un carrito válido:", draft);
      addToast("No se pudo abrir la orden congelada", "error");
      setPendingDraftRestore(null);
      return;
    }

    const candidateDestination = draftData.deliveryDestination;
    const latitude = Number(candidateDestination?.latitude);
    const longitude = Number(candidateDestination?.longitude);
    const destination =
      Number.isFinite(latitude) &&
      latitude >= -90 &&
      latitude <= 90 &&
      Number.isFinite(longitude) &&
      longitude >= -180 &&
      longitude <= 180
        ? { latitude, longitude }
        : null;
    const destinationKey = destination
      ? `${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`
      : "";
    const routeDistance =
      draftData.deliveryRouteDistanceMeters == null
        ? null
        : Number(draftData.deliveryRouteDistanceMeters);

    setIsRestoringOrderDraft(true);
    try {
      setCart(restoredCart);
      setQuantityDrafts({});
      setRemovingItems(new Set());
      setHighlightItem(null);
      setDeliveryMethod(draftData.deliveryMethod || "");
      setPaymentMethod(draftData.paymentMethod || "");
      setAddress(draftData.address || "");
      setSelectedDeliveryPlace(draftData.deliveryPlace || null);
      setDeliveryCoordinatesInput(
        draftData.deliveryCoordinatesInput ||
          (destination ? formatMapCoordinates(destination) : ""),
      );
      setDeliveryDestination(destination);
      deliveryDestinationRef.current = destination;
      skipReverseGeocodeRef.current = draftData.address?.trim()
        ? destinationKey
        : "";
      setDeliveryAddressResolveError("");
      setIsResolvingDeliveryAddress(
        Boolean(destination && !draftData.address?.trim()),
      );
      setDeliveryFeeOverride(draftData.deliveryFeeOverride ?? null);
      setDeliveryRouteDistanceMeters(
        routeDistance !== null && Number.isFinite(routeDistance)
          ? routeDistance
          : null,
      );
      setIsCalculatingDeliveryRoute(false);
      setDeliveryRouteError("");
      setCustomerName(draftData.customerName || "");
      setCustomerNumber(draftData.customerNumber || "");
      setSelectedTable(draftData.selectedTable || "");
      setReferencePoint(draftData.referencePoint || "");
      setLocationText(draftData.locationText || "");
      setMoneyPaid(draftData.moneyPaid || "");
      setOrderNotes(draftData.orderNotes || "");
      setSplitPayments(
        Array.isArray(draftData.splitPayments)
          ? draftData.splitPayments
              .filter((payment) => payment && typeof payment === "object")
              .map((payment) => ({ ...payment }))
          : [{ method: "efectivo", amount: "" }],
      );
      setIsDeliveryMapFullscreen(false);
      setIsOrderDraftListOpen(false);
      setPendingDraftRestore(null);
      setMobilePanel("resumen");
      setEditingOrder(null);
      setEditingSnapshot(null);
      navigate("/pos", { replace: true, state: null });

      const { error } = await supabase
        .from("pos_order_drafts")
        .delete()
        .eq("id", draft.id)
        .eq("business_id", businessId);

      if (error) {
        console.error("Error retirando la orden congelada:", error);
        addToast(
          "Orden retomada; no se pudo retirar de la lista de congeladas",
          "error",
        );
        return;
      }

      setOrderDrafts((drafts) => drafts.filter((item) => item.id !== draft.id));
      addToast("Orden retomada", "success");
    } catch (error) {
      console.error("Error retirando la orden congelada:", error);
      addToast(
        "Orden retomada; no se pudo retirar de la lista de congeladas",
        "error",
      );
    } finally {
      setIsRestoringOrderDraft(false);
    }
  };

  const requestRestoreOrderDraft = (draft) => {
    setIsOrderDraftListOpen(false);
    if (hasUnsavedPOSData) {
      setPendingDraftRestore(draft);
      return;
    }
    void restoreOrderDraft(draft);
  };

  const deleteOrderDraft = async (draft) => {
    if (!draft?.id || !businessId || deletingDraftId) {
      addToast("No se pudo eliminar la orden congelada", "error");
      return;
    }

    setDeletingDraftId(draft.id);
    try {
      const { error } = await supabase
        .from("pos_order_drafts")
        .delete()
        .eq("id", draft.id)
        .eq("business_id", businessId);

      if (error) {
        console.error("Error eliminando orden congelada:", error);
        addToast("No se pudo eliminar la orden congelada", "error");
        return;
      }

      setOrderDrafts((drafts) => drafts.filter((item) => item.id !== draft.id));
      setPendingDraftDeletion(null);
      addToast("Orden congelada eliminada", "success");
    } catch (error) {
      console.error("Error eliminando orden congelada:", error);
      addToast("No se pudo eliminar la orden congelada", "error");
    } finally {
      setDeletingDraftId(null);
    }
  };

  const activeProductSelectedPrice =
    Number(activeProduct?.price || 0) +
    getProductOptionsExtraPrice(
      activeProduct?.optionGroups || [],
      optionSelections,
    );

  {
    /* Componente único de "División de Pago" reutilizable */
  }
  const splitPaymentPreview =
    paymentMethod === "dividir" && splitPayments.some((p) => p.amount) ? (
      <div className="mt-2 animate-in fade-in slide-in-from-top-2 duration-300">
        <div className="rounded-xl  bg-surface-variant/20 px-3.5 py-2.5 my-2">
          <div className="space-y-1.5">
            {/* Header con flex justify-between para colocar el título y el lápiz alineados */}
            <div className="flex justify-between items-center">
              <span className="text-[10px] font-semibold text-on-surface-variant/70 tracking-wide uppercase">
                División de Pago
              </span>
              <button
                onClick={() => setShowSplitModal(true)}
                className="text-on-surface-variant/60 hover:text-primary transition-colors p-1 flex-shrink-0 flex items-center justify-center"
                title="Editar división"
              >
                <Pencil className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Lista de montos */}
            <div className="space-y-1">
              {splitPayments.map(
                (pay, index) =>
                  pay.amount && (
                    <div
                      key={index}
                      className="flex justify-between items-center text-[10px]"
                    >
                      <span className="text-on-surface-variant font-medium">
                        {pay.method.toUpperCase()}
                      </span>
                      <span className="font-semibold text-on-surface">
                        ${formatPrice(parseFloat(pay.amount) || 0)}
                      </span>
                    </div>
                  ),
              )}
            </div>
          </div>
        </div>
      </div>
    ) : null;

  // Sección única de "Métodos de Pago" reutilizable para desktop y mobile
  const paymentMethodsSection = (
    <div className="mb-2">
      <div className="flex justify-between items-center mb-1">
        <label className="text-[9px] font-black text-neutral-500 uppercase tracking-widest">
          Método de Pago
        </label>
      </div>

      <div
        className="grid gap-1.5"
        style={{
          gridTemplateColumns: `repeat(${enabledPaymentMethods.length + (enabledPaymentMethods.length > 1 ? 2 : 1)}, minmax(0, 1fr))`,
        }}
      >
        {[...enabledPaymentMethods, ...(enabledPaymentMethods.length > 1 ? ["dividir"] : []), "variado"].map(
          (method) => (
            <button
              key={method}
              onClick={() => handlePaymentMethodChange(method)}
              className={`py-1.5 lg:py-2 rounded-xl flex flex-col items-center gap-0.5 transition-all ${
                paymentMethod === method
                  ? "bg-primary-container border-primary shadow-lg shadow-primary-container/40 text-on-surface"
                  : "bg-background border-outline text-on-surface-variant hover:border-outline"
              }`}
            >
              <span className="material-symbols-outlined text-sm lg:text-base">
                {paymentLabels[method].icon}
              </span>
              <span
                title={paymentLabels[method].label}
                className="w-full truncate px-1 text-center text-[7px] font-black uppercase"
              >
                {paymentLabels[method].label}
              </span>
            </button>
          ),
        )}
      </div>
      {paymentMethod === "variado" && (
        <p className="mt-1 text-center text-[9px] font-semibold text-amber-300">
          El pago se registrará como variado en Caja.
        </p>
      )}
      {paymentMethod === "efectivo" && (
        <div className="mt-1 animate-in fade-in slide-in-from-top-2 duration-300">
          <div className="rounded-xl border border-white/5 bg-white/[0.03] px-2 py-1.5">
            <div className="flex flex-col gap-1">
              <label
                htmlFor="cash-amount-received"
                className="text-[10px] font-semibold text-neutral-300"
              >
                Monto recibido
              </label>
              <div
                className={`flex w-full min-w-0 items-center gap-2 rounded-lg border bg-neutral-950 px-2 transition-colors ${
                  isCashPaymentBelowTotal
                    ? "border-red-400/60 focus-within:border-red-400"
                    : "border-white/10 focus-within:border-violet-400/70"
                }`}
              >
                <span className="text-xs font-medium text-neutral-500">$</span>
                <input
                  id="cash-amount-received"
                  type="text"
                  inputMode={isMobileViewport ? "none" : "numeric"}
                  readOnly={isMobileViewport}
                  aria-invalid={isCashPaymentBelowTotal}
                  value={
                    moneyPaid ? Number(moneyPaid).toLocaleString("es-CO") : ""
                  }
                  onChange={(e) => {
                    const val = e.target.value.replace(/\D/g, "");
                    setMoneyPaid(val);
                  }}
                  placeholder="0"
                  className={`min-w-0 w-full bg-transparent py-1.5 text-right text-sm font-bold outline-none placeholder:text-neutral-600 ${
                    isCashPaymentBelowTotal ? "text-red-300" : "text-white"
                  }`}
                />
              </div>
            </div>
            <div
              role="group"
              aria-label="Teclado numérico para el monto recibido"
              className="mt-2 grid grid-cols-3 gap-1"
            >
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(
                (digit) => (
                  <button
                    key={digit}
                    type="button"
                    onClick={() =>
                      setMoneyPaid((currentAmount) => currentAmount + digit)
                    }
                    className="h-7 rounded-md border border-white/5 bg-white/[0.04] text-xs font-bold text-neutral-200 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
                  >
                    {digit}
                  </button>
                ),
              )}
              <button
                type="button"
                onClick={() => setMoneyPaid("")}
                aria-label="Limpiar monto recibido"
                className="h-7 rounded-md border border-white/5 bg-white/[0.04] text-[10px] font-bold text-neutral-400 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
              >
                C
              </button>
              <button
                type="button"
                onClick={() =>
                  setMoneyPaid((currentAmount) => `${currentAmount}0`)
                }
                className="h-7 rounded-md border border-white/5 bg-white/[0.04] text-xs font-bold text-neutral-200 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
              >
                0
              </button>
              <button
                type="button"
                onClick={() =>
                  setMoneyPaid((currentAmount) => currentAmount.slice(0, -1))
                }
                aria-label="Borrar último dígito"
                className="h-7 rounded-md border border-white/5 bg-white/[0.04] text-xs font-bold text-neutral-400 transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-400/60"
              >
                ⌫
              </button>
            </div>
            {isCashPaymentBelowTotal && paidAmount > 0 && (
              <p className="mt-1.5 text-right text-[10px] font-medium text-red-300">
                Faltan $ {remainingDisplay} para completar el total
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );

  const renderCustomerNameField = () => (
    <div className="relative z-40" data-customer-suggestion-field>
      <TextField
        label="Nombre"
        value={customerName}
        setValue={setCustomerName}
        placeholder="Ingresa el nombre"
        size="compact"
        hideLabel
        isSuggested={isCustomerFieldSuggested("customerName", customerName)}
        onChange={(event) => {
          setCustomerName(event.target.value);
          setCustomerSuggestionsOpen(true);
          scheduleCustomerSuggestionDismiss();
        }}
        onBlur={(event) => {
          setCustomerName(formatCustomerName(event.target.value));
          const suggestionField = event.currentTarget.closest(
            "[data-customer-suggestion-field]",
          );
          if (
            !(event.relatedTarget instanceof Node) ||
            !suggestionField?.contains(event.relatedTarget)
          ) {
            closeCustomerSuggestions();
          }
        }}
      />
      {customerSuggestionsOpen &&
        customerName.trim() &&
        (customerSuggestions.length > 0 ||
          isSearchingOrderCustomers ||
          Boolean(orderCustomerSearchError)) && (
          <div
            className="absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden rounded-xl border border-outline bg-surface shadow-lg shadow-black/20"
            role="region"
            aria-label="Clientes"
            onPointerEnter={clearCustomerSuggestionDismissTimer}
            onPointerLeave={scheduleCustomerSuggestionDismiss}
            onFocusCapture={clearCustomerSuggestionDismissTimer}
            onBlurCapture={(event) => {
              if (
                !(event.relatedTarget instanceof Node) ||
                !event.currentTarget.contains(event.relatedTarget)
              ) {
                scheduleCustomerSuggestionDismiss();
              }
            }}
          >
            <div className="flex h-8 items-center justify-between border-b border-outline/60 px-3">
              <span className="text-[9px] font-bold uppercase tracking-wider text-on-surface-variant">
                Clientes
              </span>
              <button
                type="button"
                aria-label="Cerrar sugerencias"
                title="Cerrar sugerencias"
                onMouseDown={(event) => event.preventDefault()}
                onClick={closeCustomerSuggestions}
                className="flex h-6 w-6 items-center justify-center rounded-md text-on-surface-variant transition-colors hover:bg-surface-hover hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                <span className="material-symbols-outlined text-base">
                  close
                </span>
              </button>
            </div>
            <div className="max-h-52 overflow-y-auto">
              {isSearchingOrderCustomers && (
                <p className="px-3 py-2 text-xs text-on-surface-variant">
                  Buscando...
                </p>
              )}
              {orderCustomerSearchError && (
                <p role="alert" className="px-3 py-2 text-xs text-red-300">
                  {orderCustomerSearchError}
                </p>
              )}
              {customerSuggestions.length > 0 && (
                <div role="listbox" aria-label="Clientes">
                  {customerSuggestions.map((customer) => (
                    <button
                      key={customer.id}
                      type="button"
                      role="option"
                      aria-selected="false"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => selectPosCustomer(customer)}
                      className="block w-full border-b border-outline/50 px-3 py-2 text-left text-xs font-medium text-on-surface last:border-b-0 hover:bg-surface-hover focus-visible:outline-none focus-visible:bg-surface-hover"
                    >
                      <span className="block truncate">
                        {customer.customer_name}
                        {customer.customer_phone &&
                          ` - ${customer.customer_phone}`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
    </div>
  );

  const deliveryAddressField = (
    <div className="relative z-30">
      <TextField
        label="Dirección"
        value={address}
        setValue={setAddress}
        placeholder="Escribe la dirección"
        size={isDeliveryMapFullscreen ? "md" : "compact"}
        hideLabel
        loading={isResolvingDeliveryAddress}
        isSuggested={isCustomerFieldSuggested("address", address)}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          if (sharedDeliveryPlaceSuggestions.length) {
            void selectSharedDeliveryPlace(
              sharedDeliveryPlaceSuggestions[0],
            );
          } else if (deliveryPlaceSuggestions.length) {
            const suggestion = deliveryPlaceSuggestions[0];
            skipReverseGeocodeRef.current = `${suggestion.latitude.toFixed(6)},${suggestion.longitude.toFixed(6)}`;
            setDeliveryPlaceSuggestions([]);
            setDeliveryPlaceSearchError("");
            handleDeliveryDestinationChange({
              latitude: suggestion.latitude,
              longitude: suggestion.longitude,
            });
            setAddress(suggestion.label);
            setSelectedDeliveryPlace(suggestion.deliveryPlace);
          } else {
            void searchDeliveryPlaces();
          }
        }}
        onChange={(event) => {
          const value = event.target.value;
          deliveryPlaceSearchControllerRef.current?.abort();
          setDeliveryPlaceSuggestions([]);
          setDeliveryPlaceSearchError("");
          setDeliveryAddressResolveError("");
          setIsSearchingDeliveryPlaces(false);
          setSelectedDeliveryPlace(
            addressContainsDeliveryPlace(value, selectedDeliveryPlace)
              ? selectedDeliveryPlace
              : null,
          );
          setAddress(value);
          if (deliveryDestinationRef.current) {
            handleDeliveryDestinationChange(null);
          }
        }}
        onClear={() => {
          deliveryPlaceSearchControllerRef.current?.abort();
          setDeliveryPlaceSuggestions([]);
          setDeliveryPlaceSearchError("");
          setDeliveryAddressResolveError("");
          setIsSearchingDeliveryPlaces(false);
          setSelectedDeliveryPlace(null);
          setSuggestedCustomerValues((current) =>
            current ? { ...current, address: "" } : current,
          );
          handleDeliveryDestinationChange(null);
        }}
      />
      {deliveryAddressResolveError && (
        <p role="alert" className="mt-1 text-xs text-red-300">
          {deliveryAddressResolveError}
        </p>
      )}
      {!deliveryDestination &&
        (address.trim().length > 0 ||
          deliveryPlaceSuggestions.length > 0 ||
          isSearchingDeliveryPlaces ||
          deliveryPlaceSearchError) && (
          <div
            className="absolute left-0 right-0 top-full z-50 mt-1 max-h-52 overflow-y-auto rounded-lg border border-outline bg-surface shadow-xl"
            role="listbox"
            aria-label="Sugerencias de direcciones"
          >
            {isSearchingDeliveryPlaces && (
              <p className="px-3 py-2 text-xs text-on-surface-variant">
                {isLoadingDeliverySettings
                  ? "Cargando ubicación de la tienda..."
                  : "Buscando direcciones cercanas..."}
              </p>
            )}
            {address.trim().length > 0 &&
              address.trim().length < 2 &&
              sharedDeliveryPlaceSuggestions.length === 0 &&
              !isSearchingDeliveryPlaces &&
              !deliveryPlaceSearchError && (
                <p className="px-3 py-2 text-xs text-on-surface-variant">
                  Escribe dos caracteres para ver direcciones guardadas.
                </p>
              )}
            {!isSearchingDeliveryPlaces &&
              address.trim().length >= 3 &&
              deliveryPlaceSuggestions.length === 0 && (
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void searchDeliveryPlaces()}
                  className="block w-full border-b border-outline/40 px-3 py-2 text-left text-xs font-medium text-primary hover:bg-surface-hover"
                >
                  {deliveryPlaceSearchError
                    ? "Buscar de nuevo"
                    : sharedDeliveryPlaceSuggestions.length
                      ? "Buscar otros lugares"
                      : "Buscar lugares"}
                </button>
              )}
            {deliveryPlaceSearchError && (
              <p className="px-3 py-2 text-xs text-red-300">
                {deliveryPlaceSearchError}
              </p>
            )}
            {sharedDeliveryPlaceSuggestions.map((place) => (
              <button
                key={`${place.addressHint}-${place.neighborhood}-${place.city}`}
                type="button"
                role="option"
                aria-selected="false"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void selectSharedDeliveryPlace(place)}
                className="block w-full border-b border-outline/40 px-3 py-2 text-left text-xs text-on-surface transition last:border-b-0 hover:bg-surface-hover"
              >
                <span className="block truncate font-semibold">
                  {place.addressHint || place.neighborhood}
                </span>
                <span className="mt-0.5 block truncate text-on-surface-variant">
                  {place.addressHint
                    ? `${place.neighborhood}, ${place.city}`
                    : place.city}
                </span>
              </button>
            ))}
            {deliveryPlaceCatalogError &&
              sharedDeliveryPlaceSuggestions.length === 0 && (
                <p className="px-3 py-2 text-xs text-on-surface-variant">
                  No se pudo cargar el catálogo local. Puedes escribir la
                  dirección manualmente.
                </p>
              )}
            {!isSearchingDeliveryPlaces &&
              deliveryPlaceSuggestions.map((suggestion) => (
                <button
                  key={suggestion.id}
                  type="button"
                  role="option"
                  aria-selected="false"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => {
                    skipReverseGeocodeRef.current = `${suggestion.latitude.toFixed(6)},${suggestion.longitude.toFixed(6)}`;
                    setDeliveryPlaceSuggestions([]);
                    setDeliveryPlaceSearchError("");
                    handleDeliveryDestinationChange({
                      latitude: suggestion.latitude,
                      longitude: suggestion.longitude,
                    });
                    setAddress(suggestion.label);
                    setSelectedDeliveryPlace(suggestion.deliveryPlace);
                  }}
                  className="block w-full border-b border-outline/40 px-3 py-2 text-left text-xs text-on-surface transition last:border-b-0 hover:bg-surface-hover"
                >
                  {suggestion.label}
                </button>
              ))}
            {deliveryPlaceSuggestions.length > 0 && (
              <p className="px-3 py-1.5 text-[10px] text-on-surface-variant">
                © OpenStreetMap contributors
              </p>
            )}
          </div>
        )}
    </div>
  );

  const deliveryCoordinatesField = (
    <TextField
      label="Coordenadas o enlace de Google Maps"
      value={deliveryCoordinatesInput}
      setValue={setDeliveryCoordinatesInput}
      placeholder="Pega el enlace o escribe latitud, longitud"
      size={isDeliveryMapFullscreen ? "md" : "compact"}
      hideLabel
      isSuggested={isCustomerFieldSuggested(
        "coordinates",
        deliveryCoordinatesInput,
      )}
      onChange={(event) => {
        const value = event.target.value;
        setDeliveryCoordinatesInput(value);
        const coordinates = parseMapCoordinates(value);
        if (coordinates) {
          handleManualDeliveryDestinationChange(coordinates);
        } else if (deliveryDestinationRef.current) {
          handleDeliveryDestinationChange(null);
          setDeliveryCoordinatesInput(value);
        }
      }}
      onPaste={(event) => {
        const pastedText = event.clipboardData.getData("text");
        const coordinates = parseMapCoordinates(pastedText);
        if (coordinates) {
          event.preventDefault();
          handleManualDeliveryDestinationChange(coordinates);
        }
      }}
      onPasteValue={(pastedText) => {
        setDeliveryCoordinatesInput(pastedText);
        const coordinates = parseMapCoordinates(pastedText);
        if (coordinates)
          handleManualDeliveryDestinationChange(coordinates);
      }}
      onBlur={() => {
        const coordinates = parseMapCoordinates(deliveryCoordinatesInput);
        if (coordinates)
          handleManualDeliveryDestinationChange(coordinates);
      }}
      onClear={() => {
        setDeliveryCoordinatesInput("");
        handleDeliveryDestinationChange(null);
      }}
    />
  );

  const deliveryMapContent = (
    <DeliveryMap
      origin={deliveryOrigin}
      destination={deliveryDestination}
      originLogoUrl={deliveryBusinessLogoUrl}
      onDestinationChange={handleManualDeliveryDestinationChange}
      onRouteChange={setDeliveryRouteDistanceMeters}
      onRoutingChange={setIsCalculatingDeliveryRoute}
      onRouteErrorChange={setDeliveryRouteError}
      fullHeight={isDeliveryMapFullscreen}
      compact={!isDeliveryMapFullscreen}
    />
  );

  const deliveryMapStatus = (
    <>
      {isCalculatingDeliveryRoute && (
        <p className="text-center text-[10px] text-neutral-400">
          Calculando ruta por carretera...
        </p>
      )}
      {deliveryRouteError && (
        <p className="text-center text-[10px] text-red-300">
          {deliveryRouteError}
        </p>
      )}
    </>
  );

  const deliveryFeeEditControl = (
    <div className="flex items-center gap-1.5 text-sm font-bold">
      {isEditingDeliveryFee ? (
        <>
          <label className="flex items-center gap-1">
            <span>$</span>
            <input
              autoFocus
              type="number"
              min="0"
              step="1"
              inputMode="numeric"
              aria-label="Costo de domicilio a cobrar"
              value={
                deliveryFeeOverride === null
                  ? (calculatedDeliveryFee ?? "")
                  : deliveryFeeOverride
              }
              onChange={(event) => setDeliveryFeeOverride(event.target.value)}
              className="w-28 rounded-md border border-primary-container/40 bg-background px-2 py-1 text-right text-sm font-bold text-primary outline-none focus:border-primary"
            />
          </label>
          <button
            type="button"
            onClick={() => setIsEditingDeliveryFee(false)}
            className="rounded-md p-1 text-emerald-400 transition-colors hover:bg-emerald-400/10"
            aria-label="Confirmar costo de domicilio"
            title="Listo"
          >
            <Check className="h-4 w-4" />
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={() => setIsEditingDeliveryFee(true)}
            className="rounded-md p-1 text-on-surface-variant transition-colors hover:bg-primary-container/20 hover:text-primary"
            aria-label="Editar costo de domicilio"
            title="Editar costo de domicilio"
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
          <span>$ {formatPrice(deliveryFee)}</span>
        </>
      )}
    </div>
  );

  const deliveryCostSummary = (
    <div className="w-full space-y-1 rounded-lg border border-primary-container/30 bg-primary-container/10 p-2">
      <div className="flex items-center justify-between">
        <span className="text-xs font-bold text-on-surface-variant">
          COSTO A COBRAR
        </span>
        <span className="text-sm font-black text-primary">
          $ {formatPrice(deliveryFee)}
        </span>
      </div>
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-bold text-on-surface-variant">
          COSTO BASE
        </span>
        <span className="text-[10px] font-black text-on-surface">
          {deliveryBaseFee === null ? "—" : `$ ${formatPrice(deliveryBaseFee)}`}
        </span>
      </div>
      {nightDeliverySurcharge > 0 && (
        <div className="flex items-center justify-between">
          <span className="text-[10px] font-bold text-amber-200">
            RECARGO NOCTURNO ({nightSurchargePercent}%)
          </span>
          <span className="text-[10px] font-black text-amber-100">
            + $ {formatPrice(nightDeliverySurcharge)}
          </span>
        </div>
      )}
      <div className="h-px bg-primary-container/20" />
      <div className="grid grid-cols-2 gap-3">
        <div>
          <p className="text-[10px] font-bold uppercase text-on-surface-variant">
            Distancia
          </p>
          <p className="text-xs font-black text-on-surface">
            {deliveryRouteDistanceMeters === null
              ? "—"
              : `${Math.round(deliveryRouteDistanceMeters).toLocaleString("es-CO")} m`}
          </p>
        </div>
        <div>
          <p className="text-right text-[10px] font-bold uppercase text-on-surface-variant">
            Kilómetros
          </p>
          <p className="text-right text-xs font-black text-on-surface">
            {deliveryDistanceKm === null
              ? "—"
              : `${deliveryDistanceKm.toFixed(2)} km`}
          </p>
        </div>
      </div>
      {!isLoadingDeliverySettings && !deliveryPricingConfigured && (
        <p className="pt-1 text-[9px] text-amber-200">
          Configura tarifa por kilómetro y límites de domicilio en la tienda.
        </p>
      )}
    </div>
  );

  const handleColumnResizeStart = (boundary, event) => {
    if (window.innerWidth < 1024) return;
    event.preventDefault();
    columnResizeRef.current = { boundary, pointerId: event.pointerId };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleColumnResizeMove = (event) => {
    const drag = columnResizeRef.current;
    const layout = posLayoutRef.current;
    if (!drag || drag.pointerId !== event.pointerId || !layout) return;

    const bounds = layout.getBoundingClientRect();
    const totalWidth = bounds.width;
    const columnWidths = posColumnRatios.map(
      (ratio) => (ratio / 100) * totalWidth,
    );
    const leftColumn = drag.boundary;
    const rightColumn = leftColumn + 1;
    const pairWidth = columnWidths[leftColumn] + columnWidths[rightColumn];
    const pairOffset = leftColumn === 0 ? 0 : columnWidths[0];
    const minimumWidths = [320, 260, 300];
    const nextLeftWidth = Math.min(
      pairWidth - minimumWidths[rightColumn],
      Math.max(
        minimumWidths[leftColumn],
        event.clientX - bounds.left - pairOffset,
      ),
    );
    const nextRatios = [...posColumnRatios];
    nextRatios[leftColumn] = (nextLeftWidth / totalWidth) * 100;
    nextRatios[rightColumn] = ((pairWidth - nextLeftWidth) / totalWidth) * 100;
    setPosColumnRatios(nextRatios);
  };

  const handleColumnResizeEnd = (event) => {
    if (columnResizeRef.current?.pointerId !== event.pointerId) return;
    columnResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleCategoryResizeStart = (event) => {
    if (window.innerWidth < 1024) return;
    event.preventDefault();
    categoryResizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startWidth: categoryColumnWidth,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handleCategoryResizeMove = (event) => {
    const drag = categoryResizeRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;

    const nextWidth = Math.min(
      320,
      Math.max(96, drag.startWidth + event.clientX - drag.startX),
    );
    setCategoryColumnWidth(nextWidth);
  };

  const handleCategoryResizeEnd = (event) => {
    if (categoryResizeRef.current?.pointerId !== event.pointerId) return;
    categoryResizeRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const getOrderDraftTitle = (draft) => {
    const data = draft.draft_data || {};
    const customerName = String(data.customerName || "").trim();
    const selectedTable = String(data.selectedTable || "").trim();
    if (customerName) return customerName;
    if (selectedTable) return `Mesa ${selectedTable}`;
    return `Orden ${new Date(draft.created_at).toLocaleString("es-CO", {
      dateStyle: "short",
      timeStyle: "short",
    })}`;
  };

  const cartHeaderActions = (
    <div className="flex items-center gap-1">
      {orderDrafts.length > 0 && (
        <div className="relative" data-pos-cart-menu>
          <button
            type="button"
            onClick={() => {
              setIsOrderDraftListOpen((open) => !open);
              setIsCartActionsMenuOpen(false);
            }}
            aria-expanded={isOrderDraftListOpen}
            aria-label={`Órdenes congeladas: ${orderDrafts.length}`}
            className="relative flex h-8 w-8 items-center justify-center rounded-lg text-amber-400 transition-colors hover:text-amber-300"
          >
            <span className="material-symbols-outlined text-xl">
              inventory_2
            </span>
            <span className="absolute right-0 top-0 flex h-4 min-w-4 items-center justify-center rounded-full border-2 border-background bg-amber-400 px-1 text-[9px] font-black leading-none text-neutral-950">
              {orderDrafts.length}
            </span>
          </button>
          {isOrderDraftListOpen && (
            <div className="absolute right-0 top-full z-40 mt-2 max-h-[60vh] w-72 overflow-y-auto rounded-xl border border-outline bg-surface p-2 shadow-2xl">
              <p className="px-2 py-1 text-[10px] font-black uppercase tracking-widest text-on-surface-variant">
                Órdenes congeladas
              </p>
              <p className="px-2 pb-2 text-[10px] leading-relaxed text-error/70">
                Se eliminan automáticamente 24 horas después de congelarse.
              </p>
              {isLoadingOrderDrafts ? (
                <p className="px-2 py-3 text-xs text-on-surface-variant">
                  Cargando...
                </p>
              ) : orderDraftsError ? (
                <p className="px-2 py-3 text-xs text-error">
                  {orderDraftsError}
                </p>
              ) : (
                <div className="space-y-1">
                  {orderDrafts.map((draft) => {
                    const draftCart = Array.isArray(draft.draft_data?.cart)
                      ? draft.draft_data.cart.filter(
                          (item) => item && typeof item === "object",
                        )
                      : [];
                    const itemCount = draftCart.reduce(
                      (sum, item) => sum + Number(item.qty || 0),
                      0,
                    );

                    return (
                      <div
                        key={draft.id}
                        className="flex items-center gap-1 rounded-lg hover:bg-surface-hover"
                      >
                        <button
                          type="button"
                          onClick={() => requestRestoreOrderDraft(draft)}
                          disabled={
                            isRestoringOrderDraft || Boolean(deletingDraftId)
                          }
                          className="flex min-w-0 flex-1 items-center justify-between gap-3 px-2 py-2 text-left disabled:opacity-50"
                        >
                          <span className="min-w-0">
                            <span className="block truncate text-xs font-bold text-on-surface">
                              {getOrderDraftTitle(draft)}
                            </span>
                            <span className="block text-[10px] text-on-surface-variant">
                              {itemCount} productos
                            </span>
                          </span>
                          <span className="shrink-0 text-xs font-bold text-on-surface">
                            ${formatPrice(Number(draft.draft_data?.total) || 0)}
                          </span>
                        </button>
                        <button
                          type="button"
                          aria-label={`Eliminar ${getOrderDraftTitle(draft)}`}
                          title="Eliminar orden congelada"
                          onClick={() => setPendingDraftDeletion(draft)}
                          disabled={Boolean(deletingDraftId)}
                          className="mr-1 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-error/10 hover:text-error disabled:opacity-50"
                        >
                          <span className="material-symbols-outlined text-base">
                            delete
                          </span>
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      <div className="relative" data-pos-cart-menu>
        <button
          type="button"
          onClick={() => {
            setIsCartActionsMenuOpen((open) => !open);
            setIsOrderDraftListOpen(false);
          }}
          aria-label="Más opciones del carrito"
          aria-expanded={isCartActionsMenuOpen}
          className="flex h-8 w-8 items-center justify-center rounded-lg text-neutral-500 transition-colors hover:bg-surface-hover hover:text-on-surface"
        >
          <span className="material-symbols-outlined text-xl">more_vert</span>
        </button>
        {isCartActionsMenuOpen && (
          <div className="absolute right-0 top-full z-40 mt-2 w-44 rounded-xl border border-outline bg-surface p-1.5 shadow-2xl">
            <button
              type="button"
              onClick={() => {
                setIsCartActionsMenuOpen(false);
                clearCart();
              }}
              disabled={cart.length === 0}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-bold text-on-surface transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="material-symbols-outlined text-base">
                delete_sweep
              </span>
              Vaciar
            </button>
            <button
              type="button"
              onClick={() => {
                setIsCartActionsMenuOpen(false);
                void freezeCurrentOrder();
              }}
              disabled={
                !businessId ||
                cart.length === 0 ||
                isEditingTableOrder ||
                isSubmittingOrder ||
                isSavingOrderDraft
              }
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-xs font-bold text-on-surface transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-40"
            >
              <span className="material-symbols-outlined text-base">
                {isSavingOrderDraft ? "progress_activity" : "pause_circle"}
              </span>
              <span className="flex flex-col items-start">
                <span>Congelar</span>
                <span className="text-[9px] font-medium text-error/70">
                  Se elimina automáticamente en 24 horas
                </span>
              </span>
            </button>
          </div>
        )}
      </div>
    </div>
  );

  return (
    <>
      <div
        ref={posLayoutRef}
        className="relative grid grid-cols-1 lg:grid-cols-[minmax(0,var(--pos-products-column))_minmax(0,var(--pos-delivery-column))_minmax(0,var(--pos-cart-column))] h-screen bg-background font-sans selection:bg-primary-container/30 pb-20 lg:pb-0"
        style={{
          "--pos-products-column": `${posColumnRatios[0]}fr`,
          "--pos-delivery-column": `${posColumnRatios[1]}fr`,
          "--pos-cart-column": `${posColumnRatios[2]}fr`,
        }}
      >
        {[posColumnRatios[0], posColumnRatios[0] + posColumnRatios[1]].map(
          (position, index) => (
            <div
              key={`column-resizer-${index}`}
              aria-hidden="true"
              className="absolute bottom-0 top-0 z-30 hidden w-3 -translate-x-1/2 touch-none cursor-col-resize lg:block"
              style={{ left: `${position}%` }}
              onPointerDown={(event) => handleColumnResizeStart(index, event)}
              onPointerMove={handleColumnResizeMove}
              onPointerUp={handleColumnResizeEnd}
              onPointerCancel={handleColumnResizeEnd}
            />
          ),
        )}
        {isDeliveryMapFullscreen && deliveryMethod === "delivery" && (
          <div className="fixed inset-0 z-[100] flex flex-col gap-3 bg-background p-3 sm:p-5">
            <header className="flex shrink-0 items-center justify-between gap-3 border-b border-white/10 pb-3">
              <div>
                <p className="text-[9px] font-black uppercase tracking-widest text-primary">
                  Domicilio
                </p>
                <h2 className="text-base font-black text-white">
                  Seleccionar dirección
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsDeliveryMapFullscreen(false)}
                className="flex items-center gap-2 rounded-lg border border-white/10 px-3 py-2 text-[9px] font-black uppercase text-neutral-300 transition hover:bg-white/10"
                aria-label="Cerrar mapa en pantalla completa"
              >
                <X size={15} /> Cerrar
              </button>
            </header>
            <div className="flex min-h-0 flex-1 flex-col gap-3 md:flex-row">
              <div className="flex min-h-[220px] flex-[3] md:min-h-0 md:flex-1">
                {deliveryMapContent}
              </div>
              <aside className="flex min-h-0 w-full flex-[2] flex-col gap-3 overflow-y-auto pr-1 md:w-[340px] md:flex-none">
                {deliveryAddressField}
                {deliveryCoordinatesField}
                <TextField
                  label="Punto de Referencia"
                  value={referencePoint}
                  setValue={setReferencePoint}
                  placeholder="Ingresa el punto de referencia"
                  size="md"
                  hideLabel
                  isSuggested={isCustomerFieldSuggested(
                    "referencePoint",
                    referencePoint,
                  )}
                />
                {deliveryMapStatus}
                {deliveryCostSummary}
              </aside>
            </div>
          </div>
        )}
        {isEditingTableOrder && (
          <div className="fixed top-0 left-20 right-0 z-40 flex items-center justify-between gap-3 border-b border-amber-400/20 bg-amber-500/10 px-4 py-2 backdrop-blur-md">
            <button
              type="button"
              onClick={() => setMobilePanel("resumen")}
              className="min-w-0 truncate text-left text-[10px] font-black uppercase tracking-widest text-amber-300"
            >
              Editando mesa {editingOrder?.numero || selectedTable} -{" "}
              {editingOrder?.orderNumber || ""}
            </button>
            <button
              type="button"
              onClick={cancelEditingOrder}
              className="flex flex-shrink-0 items-center gap-1 rounded-lg border border-amber-400/30 px-2 py-1 text-[9px] font-black uppercase tracking-wider text-amber-200 hover:bg-amber-400/10"
            >
              <X className="h-3 w-3" /> Cancelar
            </button>
          </div>
        )}
        {/* Stacked product toasts - mobile only */}
        {/* Contenedor de Toasts con Orden Invertido - Mobile */}
        <div className="fixed top-6 left-0 right-0 z-50 flex flex-col-reverse items-center gap-2 pointer-events-none px-6">
          {toastItems.map((toast) => (
            <div
              key={toast.id}
              className={`flex items-center gap-3 rounded-3xl border px-5 py-3 text-on-surface shadow-xl transition-all duration-400 pointer-events-auto ${
                toast.exiting
                  ? "opacity-0 -translate-y-4 scale-90"
                  : "opacity-100 translate-y-0 scale-100"
              } ${
                toast.type === "warning"
                  ? "border-orange-300/30 bg-orange-500/95 text-white"
                  : toast.type === "error"
                    ? "border-error/20 bg-error/95"
                    : "border-success/20 bg-success/90"
              }`}
              style={{
                animation: !toast.exiting
                  ? "slideInFromTop 0.3s cubic-bezier(0.34,1.56,0.64,1) both"
                  : "",
              }}
            >
              <span className="text-[11px] font-black uppercase tracking-wider">
                {toast.name}
              </span>
              <span className="material-symbols-outlined text-base text-on-surface">
                {toast.type === "warning"
                  ? "warning"
                  : toast.type === "error"
                    ? "error"
                    : "check_circle"}
              </span>
            </div>
          ))}
        </div>
        <style>{`
          @keyframes slideInFromTop {
            from { opacity: 0; transform: translateY(-16px) scale(0.92); }
            to   { opacity: 1; transform: translateY(0) scale(1); }
          }
          @media (max-width: 359px) {
            .pos-category-sidebar { width: 76px !important; padding-inline: 5px !important; }
            .pos-category-sidebar button { padding: 6px 4px; font-size: 9px; }
          }
          @media (min-width: 360px) and (max-width: 419px) {
            .pos-category-sidebar { width: 88px !important; padding-inline: 6px !important; }
            .pos-category-sidebar button { padding: 6px 5px; font-size: 9px; }
          }
          @media (min-width: 420px) and (max-width: 639px) {
            .pos-category-sidebar { width: 100px !important; padding-inline: 6px !important; }
            .pos-category-sidebar button { padding: 7px 6px; font-size: 9px; }
          }
          @media (min-width: 640px) and (max-width: 1023px) {
            .pos-category-sidebar { width: 128px !important; }
          }
        `}</style>
        {/* Listado de Productos */}
        <div
          className={`${mobilePanel !== "products" ? "hidden" : "flex"} lg:flex h-full min-h-0 flex-col overflow-hidden`}
        >
          {/* Buscador Inteligente */}
          <div className="z-20 shrink-0 bg-background/90 p-4 pb-0 backdrop-blur-md">
            <div className="mb-2 ml-2 flex items-center justify-between gap-2">
              <h2 className="text-base font-black uppercase tracking-tighter text-on-surface">
                Productos
              </h2>
              <div className="flex items-center gap-2">
                {(!isLoadingProducts || filteredProducts.length > 0) && (
                  <span className="rounded-full bg-surface px-2.5 py-1 text-[10px] font-bold text-on-surface-variant">
                    {filteredProducts.length}{" "}
                    {filteredProducts.length === 1
                      ? "resultado"
                      : "resultados"}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() =>
                    setProductViewMode((current) =>
                      current === "grid" ? "list" : "grid",
                    )
                  }
                  aria-label={
                    productViewMode === "grid"
                      ? "Cambiar a vista de lista"
                      : "Cambiar a vista de cuadrícula"
                  }
                  aria-pressed={productViewMode === "list"}
                  title={
                    productViewMode === "grid"
                      ? "Cambiar a vista de lista"
                      : "Cambiar a vista de cuadrícula"
                  }
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-outline bg-surface text-on-surface-variant transition-colors hover:bg-surface-hover hover:text-on-surface"
                >
                  {productViewMode === "grid" ? (
                    <List size={16} aria-hidden="true" />
                  ) : (
                    <LayoutGrid size={16} aria-hidden="true" />
                  )}
                </button>
              </div>
            </div>
            <div className="relative group">
              <span className="material-symbols-outlined absolute left-4 top-1/2 -translate-y-1/2 text-on-surface-variant group-focus-within:text-primary transition-colors">
                search
              </span>
              <input
                type="text"
                placeholder="Buscar producto..."
                value={searchTerm}
                onChange={(e) => {
                  setSearchTerm(e.target.value);
                  setSelectedCategory("all");
                }}
                className="w-full bg-surface rounded-2xl py-2 pl-12 pr-4 text-sm text-on-surface placeholder:text-on-surface-variant outline-none focus:border-primary/50 focus:ring-1 focus:ring-primary/50 transition-all "
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm("")}
                  className="absolute right-4 top-1/2 -translate-y-1/2 text-on-surface-variant hover:text-on-surface"
                >
                  <span className="material-symbols-outlined text-sm mt-2">
                    close
                  </span>
                </button>
              )}
            </div>
          </div>

          <div className="relative flex min-h-0 min-w-0 flex-1 items-stretch">
            <aside
              aria-label="Categorías de productos"
              className="pos-category-sidebar relative flex h-full min-h-0 min-w-0 shrink-0 flex-col gap-1.5 overflow-y-auto border-r border-outline/50 px-2 pt-3 pb-8 custom-sidebar lg:px-2 lg:py-4"
              style={{ width: categoryColumnWidth }}
            >
              {isLoadingCategories
                ? [...Array(4)].map((_, idx) => (
                    <div
                      key={idx}
                      className="h-9 w-full flex-shrink-0 animate-pulse rounded-lg bg-surface"
                    />
                  ))
                : categories.map((cat) => (
                    <button
                      key={cat.id}
                      type="button"
                      title={cat.name}
                      onClick={() => {
                        setSelectedCategory(cat.id);
                        setSearchTerm("");
                      }}
                      className={`w-full flex-shrink-0 truncate rounded-lg px-2 py-2 text-left text-[9px] font-bold uppercase tracking-wide transition-colors lg:px-3 lg:py-2.5 lg:text-[10px] ${
                        selectedCategory === cat.id
                          ? "bg-primary-container text-on-surface"
                          : "text-on-surface-variant hover:bg-surface hover:text-on-surface"
                      }`}
                    >
                      {cat.name}
                    </button>
                  ))}
            </aside>
            <div
              aria-hidden="true"
              className="absolute bottom-0 top-0 z-20 hidden w-px touch-none cursor-col-resize bg-transparent transition-colors hover:bg-outline lg:block"
              style={{ left: categoryColumnWidth }}
              onPointerDown={handleCategoryResizeStart}
              onPointerMove={handleCategoryResizeMove}
              onPointerUp={handleCategoryResizeEnd}
              onPointerCancel={handleCategoryResizeEnd}
            />
            <div
              ref={productListScrollRef}
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto p-2 custom-sidebar min-[420px]:p-3 lg:p-4"
            >
              {isLoadingProducts && filteredProducts.length === 0 ? (
                <div
                  className={
                    productViewMode === "list"
                      ? "flex flex-col gap-2"
                      : "grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-3"
                  }
                >
                  {[...Array(8)].map((_, idx) => (
                    <div
                      key={idx}
                      className={`group relative animate-pulse rounded-[1.25rem] bg-surface p-2 ${
                        productViewMode === "list"
                          ? "flex min-h-[72px] items-center gap-3"
                          : "flex flex-col"
                      }`}
                    >
                      <div
                        className={`border border-outline/[0.03] bg-surface-hover/50 ${
                          productViewMode === "list"
                            ? "h-14 w-14 shrink-0 rounded-xl"
                            : "mb-3 h-24 rounded-[1rem]"
                        }`}
                      />
                      <div
                        className={`flex-1 ${
                          productViewMode === "list" ? "space-y-2" : "px-1"
                        }`}
                      >
                        <div className="h-4 bg-white/10 rounded-full w-3/4 mb-3" />
                        <div className="h-5 bg-white/10 rounded-full w-1/2" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : filteredProducts.length === 0 ? (
                <div className="flex-1 flex flex-col items-center justify-center gap-3">
                  <span className="material-symbols-outlined text-5xl text-on-surface-variant/40">
                    search_off
                  </span>
                  <div className="text-center">
                    <p className="text-on-surface-variant font-bold text-sm uppercase tracking-wide">
                      No se encontraron productos
                    </p>
                    <p className="text-on-surface-variant/60 text-xs mt-1">
                      Intenta con otra búsqueda o categoría
                    </p>
                  </div>
                </div>
              ) : (
                <div
                  className={
                    productViewMode === "list"
                      ? "flex flex-col gap-2"
                      : "grid grid-cols-1 gap-2 min-[480px]:grid-cols-2 sm:grid-cols-[repeat(auto-fill,minmax(150px,1fr))] sm:gap-3"
                  }
                >
                  {visibleProducts.map((product) => (
                    <div
                      key={product.id}
                      onClick={() => addToCart(product)}
                      aria-disabled={!isProductCatalogReady}
                      className={`group relative rounded-[1.25rem] bg-surface transition-all duration-500 hover:bg-surface-hover/50 hover:border-primary-container/40 active:scale-[0.97] ${
                        productViewMode === "list"
                          ? "flex min-h-[76px] items-center gap-3 border-b border-outline/50 px-2 py-2"
                          : "flex flex-col"
                      } ${
                        isProductCatalogReady
                          ? "cursor-pointer"
                          : "cursor-wait opacity-80"
                      }`}
                    >
                      {productViewMode !== "list" &&
                        (inventoryEnabled || product.soldOut) && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            setProductStockToEdit(product);
                          }}
                          title="Editar stock del producto"
                          aria-label={`Confirmar edición de stock de ${product.name}`}
                          className={`absolute left-2 top-2 z-10 rounded-full px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white ${
                            product.soldOut ||
                            (inventoryEnabled && Number(product.stock) <= 0)
                              ? "bg-red-600"
                              : "bg-green-600"
                          } cursor-pointer`}
                        >
                          {product.soldOut
                            ? "Agotado"
                            : inventoryEnabled
                              ? `Stock: ${formatStockQuantity(product.stock)} ${getProductUnitAbbreviation(product)}`
                              : "Disponible"}
                        </button>
                        )}
                      {productViewMode !== "list" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setShowInfo(
                              showInfo === product.id ? null : product.id,
                            );
                          }}
                          aria-label={`Ver información de ${product.name}`}
                          className="absolute top-2 right-2 z-10 flex h-6 w-6 items-center justify-center rounded-full border-primary/30 bg-primary-container/50 text-primary transition-all duration-300 hover:bg-primary-container hover:text-on-surface"
                        >
                          <span className="material-symbols-outlined text-sm">
                            info
                          </span>
                        </button>
                      )}

                      {/* Contenedor del icono image */}
                      <div
                        className={`relative flex items-center justify-center overflow-hidden border border-outline/[0.03] bg-surface-hover/50 ${
                          productViewMode === "list"
                            ? "ml-1 h-14 w-14 shrink-0 rounded-xl"
                            : "h-24 rounded-t-[1rem]"
                        }`}
                      >
                        {hasUsableProductImage(product.image_url) ? (
                          <>
                            <div className="absolute inset-0 bg-gradient-to-br from-primary-container/10 to-transparent opacity-0 group-hover:opacity-100 transition-opacity duration-500" />
                            <img
                              src={product.image_url}
                              alt={product.name}
                              loading="lazy"
                              decoding="async"
                              className="h-full w-full object-cover"
                            />
                          </>
                        ) : (
                          <div
                            className="flex h-full w-full items-center justify-center bg-neutral-200 px-3"
                            aria-label={product.name}
                          >
                            <span
                              className={`truncate text-center text-neutral-500 ${
                                productViewMode === "list"
                                  ? "text-xs"
                                  : "text-lg"
                              }`}
                            >
                              {product.name}
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Información de Producto */}
                      {productViewMode === "list" ? (
                        <div className="flex min-w-0 flex-1 items-center gap-3 py-1">
                          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                            <p className="line-clamp-1 min-w-0 break-words text-sm font-bold text-on-surface transition-colors group-hover:text-primary">
                              {product.name}
                            </p>
                            <p className="text-sm font-black tracking-tight text-primary">
                              $ {formatPrice(product.price)}{" "}
                              <span className="text-[10px] font-bold text-on-surface-variant">
                                {product.unit?.name || "UNIDAD"}
                              </span>
                            </p>
                            {(inventoryEnabled || product.soldOut) && (
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setProductStockToEdit(product);
                                }}
                                title="Editar stock del producto"
                                aria-label={`Confirmar edición de stock de ${product.name}`}
                                className={`w-fit rounded-full px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wider text-white ${
                                  product.soldOut ||
                                  (inventoryEnabled &&
                                    Number(product.stock) <= 0)
                                    ? "bg-red-600"
                                    : "bg-green-600"
                                }`}
                              >
                                {product.soldOut
                                  ? "Agotado"
                                  : inventoryEnabled
                                    ? `Stock: ${formatStockQuantity(product.stock)} ${getProductUnitAbbreviation(product)}`
                                    : "Disponible"}
                              </button>
                            )}
                          </div>
                          <div className="flex shrink-0 flex-col items-center gap-1">
                            <button
                              type="button"
                              onClick={(e) => openNoteModal(e, product)}
                              className="flex h-7 w-7 items-center justify-center text-on-surface-variant transition-colors hover:text-primary-container"
                              title="Agregar instrucciones especiales"
                              aria-label={`Agregar instrucciones especiales a ${product.name}`}
                            >
                              <span className="material-symbols-outlined text-xl">
                                add_notes
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setShowInfo(
                                  showInfo === product.id ? null : product.id,
                                );
                              }}
                              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-md text-on-surface-variant transition-colors hover:bg-primary-container/15 hover:text-primary-container"
                              title="Ver información del producto"
                              aria-label={`Ver información de ${product.name}`}
                            >
                              <span className="material-symbols-outlined text-xl">
                                info
                              </span>
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="px-2 pt-1">
                          <p className="line-clamp-2 min-w-0 break-words font-bold text-on-surface text-sm transition-colors group-hover:text-primary">
                            {product.name}
                          </p>

                          <div className="flex items-center justify-between gap-1 pb-2">
                            <p className="text-primary font-black text-sm tracking-tight">
                              $ {formatPrice(product.price)}{" "}
                              <span className="text-[10px] font-bold text-on-surface-variant">
                                {product.unit?.name || "UNIDAD"}
                              </span>
                            </p>
                            <button
                              type="button"
                              onClick={(e) => openNoteModal(e, product)}
                              className="w-5 h-5 flex items-center justify-center text-on-surface-variant hover:text-primary-container transition-colors"
                              title="Agregar instrucciones especiales"
                              aria-label={`Agregar instrucciones especiales a ${product.name}`}
                            >
                              <span className="material-symbols-outlined text-xl">
                                add_notes
                              </span>
                            </button>
                          </div>
                        </div>
                      )}

                      {/* Info button only (modal rendered globally) */}
                    </div>
                  ))}
                  {visibleProductCount < filteredProducts.length && (
                    <div
                      ref={productListSentinelRef}
                      aria-hidden="true"
                      className={
                        productViewMode === "list"
                          ? "h-1 w-full"
                          : "col-span-full h-1"
                      }
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
        {/* Modal centrado para descripción de producto */}
        {showInfo &&
          (() => {
            const prod =
              products.find((p) => p.id === showInfo) ||
              filteredProducts.find((p) => p.id === showInfo) ||
              null;

            if (!prod) return null;

            return (
              <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
                <div
                  className="absolute inset-0 bg-black/60"
                  onClick={() => setShowInfo(null)}
                />

                <div
                  onClick={(e) => e.stopPropagation()}
                  className="relative z-10 w-full max-w-3xl bg-surface/95 backdrop-blur-md rounded-2xl p-6 overflow-auto max-h-[80vh]"
                >
                  <button
                    onClick={() => setShowInfo(null)}
                    className="absolute top-3 right-3 w-8 h-8 flex items-center justify-center text-on-surface-variant hover:text-on-surface bg-background/20 hover:bg-background/40 rounded-full transition-all"
                    aria-label="Cerrar"
                  >
                    <X className="h-5 w-5" />
                  </button>

                  <div className="grid grid-cols-1 gap-5 pr-8 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-center">
                    {hasUsableProductImage(prod.image_url) && (
                      <div
                        className="group/image flex max-h-[45vh] cursor-zoom-in items-center justify-center overflow-hidden rounded-2xl bg-background"
                        onMouseMove={(event) => {
                          const bounds =
                            event.currentTarget.getBoundingClientRect();
                          const x = Math.min(
                            100,
                            Math.max(
                              0,
                              ((event.clientX - bounds.left) / bounds.width) *
                                100,
                            ),
                          );
                          const y = Math.min(
                            100,
                            Math.max(
                              0,
                              ((event.clientY - bounds.top) / bounds.height) *
                                100,
                            ),
                          );
                          setProductImageZoomPosition({ x, y });
                        }}
                        onMouseLeave={() =>
                          setProductImageZoomPosition({ x: 50, y: 50 })
                        }
                      >
                        <img
                          src={prod.image_url}
                          alt={prod.name}
                          className="max-h-[45vh] w-full scale-100 object-contain transition-transform duration-200 ease-out group-hover/image:scale-[2]"
                          style={{
                            transformOrigin: `${productImageZoomPosition.x}% ${productImageZoomPosition.y}%`,
                          }}
                        />
                      </div>
                    )}

                    <div>
                      <h2 className="break-words text-xl font-black text-on-surface sm:text-2xl">
                        {prod.name}
                      </h2>

                      <p className="mt-1 text-xs text-on-surface-variant">
                        Categoría:{" "}
                        <span className="font-semibold text-on-surface">
                          {prod.categoryName || "Otros"}
                        </span>
                      </p>

                      <p className="mb-2 mt-4 text-xs font-bold uppercase tracking-widest text-primary">
                        Descripción
                      </p>
                      <p className="whitespace-pre-line text-sm leading-relaxed text-on-surface-variant sm:text-base">
                        {prod.desc || "Este producto no tiene descripción."}
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            );
          })()}

        {/* Panel de Entrega */}
        <div
          className={`${mobilePanel !== "datos" ? "hidden" : "block"} lg:block bg-background border-l border-outline p-3 w-full h-full overflow-y-auto custom-sidebar`}
        >
          <div className="mb-3 ml-1">
            <h2 className="text-base font-black uppercase tracking-tighter text-on-surface">
              Entrega
            </h2>
          </div>

          {/* Botones en Grid Indestructible */}
          <div
            className="grid gap-1 w-full sm:gap-1.5"
            style={{
              gridTemplateColumns: `repeat(${enabledDeliveryMethods.length}, minmax(0, 1fr))`,
            }}
          >
            {Object.entries(deliveryLabels)
              .filter(([key]) => enabledDeliveryMethods.includes(key))
              .map(([key, { label, icon }]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => handleDeliveryChange(key)}
                  className={`group relative min-h-10 w-full overflow-hidden rounded-lg p-1 text-[8px] font-bold uppercase tracking-wide transition-all duration-300 flex flex-col items-center justify-center gap-0.5 sm:min-h-11 sm:p-1.5 sm:text-[10px] sm:tracking-wider ${
                    deliveryMethod === key
                      ? "bg-primary-container text-on-surface border-primary shadow-lg shadow-primary-container/20"
                      : "bg-surface/100 border-outline text-on-surface-variant hover:border-outline hover:text-on-surface"
                  }`}
                >
                  {/* Brillo táctico */}
                  {deliveryMethod === key && (
                    <div className="absolute inset-0  to-transparent pointer-events-none" />
                  )}

                  {/* Icono */}
                  <span
                    className={`material-symbols-outlined text-sm transition-transform duration-300 flex-shrink-0 sm:text-base ${
                      deliveryMethod === key
                        ? "scale-110"
                        : "group-hover:scale-110"
                    }`}
                  >
                    {icon}
                  </span>

                  {/* Texto - Quitamos flex-1 y text-left para que el justify-center del padre mande */}
                  <span className="max-w-full truncate leading-none">
                    {label}
                  </span>
                </button>
              ))}
          </div>

          {/* Inputs adicionales según método de entrega */}
          {deliveryMethod === "pickup" && (
            <div className="mt-2 space-y-1.5">
              <button
                onClick={autoFillDeliveryFields}
                className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-primary/50 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-primary transition-all hover:border-primary hover:bg-primary/10"
              >
                <span className="material-symbols-outlined text-xs">
                  auto_fix_high
                </span>
                Autorellenar
              </button>
              {renderCustomerNameField()}
              <TextField
                label="Número"
                value={customerNumber}
                setValue={setCustomerNumber}
                placeholder="Ingresa el número"
                type="number"
                size="compact"
                hideLabel
                isSuggested={isCustomerFieldSuggested(
                  "customerNumber",
                  customerNumber,
                )}
                onChange={(e) =>
                  setCustomerNumber(normalizePhoneNumber(e.target.value))
                }
              />
            </div>
          )}

          {deliveryMethod === "table" && (
            <div className="mt-2 space-y-1.5">
              <button
                onClick={autoFillDeliveryFields}
                className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-primary/50 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-primary transition-all hover:border-primary hover:bg-primary/10"
              >
                <span className="material-symbols-outlined text-xs">
                  auto_fix_high
                </span>
                Autorellenar
              </button>
              {renderCustomerNameField()}
              <TextField
                label="Número"
                value={customerNumber}
                setValue={setCustomerNumber}
                placeholder="Ingresa el número"
                type="number"
                size="compact"
                hideLabel
                isSuggested={isCustomerFieldSuggested(
                  "customerNumber",
                  customerNumber,
                )}
                onChange={(e) =>
                  setCustomerNumber(normalizePhoneNumber(e.target.value))
                }
              />
              <div>
                <label className="block text-[9px] font-black text-neutral-500 uppercase tracking-widest">
                  Mesa
                </label>
                {tableOccupancyWarning?.occupied && (
                  <div className="mt-2 p-3 rounded-lg bg-red-500/15 border border-red-500/50 animate-in fade-in slide-in-from-top-2 duration-300">
                    <p className="text-xs font-bold text-red-600 leading-relaxed">
                      {tableOccupancyWarning.message}
                    </p>
                  </div>
                )}
                {!isLoadingConfiguredTables &&
                  !configuredTablesError &&
                  floorAreas.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1">
                      {floorAreas.map((area) => (
                        <button
                          key={area.id}
                          type="button"
                          onClick={() => setSelectedTableAreaId(area.id)}
                          className={`rounded-full border px-3 py-1 text-[9px] font-bold transition-all ${
                            selectedTableAreaId === area.id
                              ? "border-violet-400/40 bg-violet-500/15 text-violet-100"
                              : "border-white/10 bg-white/[0.03] text-on-surface-variant hover:border-white/20 hover:text-on-surface"
                          }`}
                        >
                          {area.name}
                        </button>
                      ))}
                    </div>
                  )}
                {isLoadingConfiguredTables ? (
                  <p className="mt-2 text-[10px] text-on-surface-variant">
                    Cargando áreas y mesas...
                  </p>
                ) : configuredTablesError ? (
                  <p role="alert" className="mt-2 text-[10px] text-red-400">
                    {configuredTablesError}
                  </p>
                ) : floorAreas.length === 0 ? (
                  <p className="mt-2 text-[10px] text-on-surface-variant">
                    Crea primero un área desde el plano de mesas.
                  </p>
                ) : (
                  <>
                    <div className="relative mt-2 aspect-[8/5] overflow-hidden rounded-2xl border border-white/10 bg-[#111315] shadow-inner">
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-0 opacity-80"
                        style={{
                          backgroundImage:
                            "radial-gradient(ellipse at center, rgba(124,58,237,0.08), transparent 72%), linear-gradient(rgba(255,255,255,0.035) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.035) 1px, transparent 1px)",
                          backgroundSize: "100% 100%, 24px 24px, 24px 24px",
                        }}
                      />
                      <div
                        aria-hidden="true"
                        className="pointer-events-none absolute inset-2 rounded-xl border border-dashed border-white/[0.08]"
                      />
                      <div className="absolute left-4 right-4 top-3 flex items-center justify-between text-[8px] font-bold uppercase tracking-[0.16em] text-neutral-500">
                        <span>
                          {floorAreas.find(
                            (area) => area.id === selectedTableAreaId,
                          )?.name || "Plano del salón"}
                        </span>
                        <span>
                          {selectedAreaTables.length}{" "}
                          {selectedAreaTables.length === 1 ? "mesa" : "mesas"}
                        </span>
                      </div>
                      {selectedAreaTables.map((table) => {
                        const status = floorTableStatuses
                          ? floorTableStatuses[table.label] || "available"
                          : "unknown";
                        const appearance =
                          FLOOR_TABLE_STATUS_STYLES[status] ||
                          FLOOR_TABLE_STATUS_STYLES.unknown;
                        const shapeClass =
                          table.shape === "rectangle"
                            ? "h-10 w-16 rounded-xl"
                            : table.shape === "square"
                              ? "h-12 w-12 rounded-2xl"
                              : "h-12 w-12 rounded-full";
                        const selected = selectedTable === table.label;
                        const position = fittedFloorTablePositions[table.id] || {
                          x: table.positionX,
                          y: table.positionY,
                        };

                        const menuOpen = openFloorTableMenuId === table.id;
                        const tableOrderId = floorTableOrderIds[table.label];
                        const canCloseTable =
                          status === "occupied" && Boolean(tableOrderId);

                        return (
                          <div
                            key={table.id}
                            className={`absolute ${menuOpen ? "z-40" : "z-10"}`}
                            style={{
                              left: `${position.x}%`,
                              top: `${position.y}%`,
                            }}
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedTable(table.label)}
                              onContextMenu={(event) => {
                                event.preventDefault();
                                setOpenFloorTableMenuId(table.id);
                              }}
                              aria-label={`Mesa ${table.label}, ${appearance.label}`}
                              aria-pressed={selected}
                              title={`Mesa ${table.label} · ${appearance.label}`}
                              className={`absolute left-0 top-0 grid -translate-x-1/2 -translate-y-1/2 place-items-center border-2 font-extrabold shadow-lg transition-[transform,box-shadow] hover:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-300 ${shapeClass} ${appearance.className} ${
                                selected
                                  ? "z-20 scale-110 ring-2 ring-violet-400 ring-offset-2 ring-offset-[#111315]"
                                  : ""
                              }`}
                            >
                              <span className="text-sm leading-none">
                                {table.label}
                              </span>
                              <span
                                aria-hidden="true"
                                className={`absolute -right-1 -top-1 h-3 w-3 rounded-full border-2 border-[#111315] ${appearance.indicatorClassName}`}
                              />
                            </button>
                            <div
                              className="absolute left-5 top-[-1.75rem] z-30"
                              data-floor-table-menu={table.id}
                            >
                              <button
                                type="button"
                                onClick={(event) => {
                                  event.stopPropagation();
                                  setOpenFloorTableMenuId((current) =>
                                    current === table.id ? null : table.id,
                                  );
                                }}
                                aria-label={`Acciones para mesa ${table.label}`}
                                aria-haspopup="menu"
                                aria-expanded={menuOpen}
                                title={`Acciones para mesa ${table.label}`}
                                className="flex h-6 w-6 items-center justify-center rounded-full text-slate-200 shadow-lg transition-colors hover:text-white"
                              >
                                <MoreVertical size={13} />
                              </button>
                              {menuOpen && (
                                <div
                                  role="menu"
                                  aria-label={`Acciones para mesa ${table.label}`}
                                  className={`absolute z-50 w-36 rounded-xl border border-white/10 bg-[#111315] p-1.5 shadow-2xl ${
                                    position.x > 65 ? "right-0" : "left-0"
                                  } ${
                                    position.y > 65
                                      ? "bottom-12 mb-1"
                                      : "top-12 mt-1"
                                  }`}
                                >
                                  <button
                                    type="button"
                                    role="menuitem"
                                    disabled={
                                      !canCloseTable ||
                                      Boolean(closingFloorTableId)
                                    }
                                    onClick={() => {
                                      setOpenFloorTableMenuId(null);
                                      setFloorTableToClose({
                                        id: table.id,
                                        label: table.label,
                                        orderId: tableOrderId,
                                      });
                                    }}
                                    title={
                                      canCloseTable
                                        ? "Cerrar la orden y liberar la mesa"
                                        : "No hay una orden activa para cerrar"
                                    }
                                    className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-semibold text-red-300 transition-colors hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40"
                                  >
                                    <X size={14} />
                                    Cerrar mesa
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        );
                      })}
                      {selectedAreaTables.length === 0 && (
                        <p className="absolute inset-0 flex items-center justify-center px-3 text-center text-[10px] text-on-surface-variant">
                          No hay mesas en esta área todavía.
                        </p>
                      )}
                    </div>
                    <div className="mt-2 flex min-h-8 items-center justify-between gap-2">
                      {selectedFloorTable ? (
                        <span
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[9px] font-semibold ${selectedFloorTableAppearance.className}`}
                        >
                          <span
                            aria-hidden="true"
                            className={`h-1.5 w-1.5 rounded-full ${selectedFloorTableAppearance.indicatorClassName}`}
                          />
                          Mesa {selectedFloorTable.label} ·{" "}
                          {selectedFloorTableAppearance.label}
                        </span>
                      ) : (
                        <span className="text-[9px] text-on-surface-variant">
                          Selecciona una mesa en el plano
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const numericLabels = configuredTables
                            .map((table) => Number(table.label))
                            .filter(
                              (number) =>
                                Number.isInteger(number) && number > 0,
                            );
                          setNewConfiguredTableLabel(
                            String(Math.max(0, ...numericLabels) + 1),
                          );
                          setIsAddingConfiguredTable(true);
                        }}
                        disabled={isAddingConfiguredTable}
                        className="flex shrink-0 items-center justify-center gap-1 rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1.5 text-primary transition-all hover:border-violet-400/30 hover:bg-violet-500/10 disabled:opacity-40"
                        title="Agregar mesa"
                        aria-label="Agregar mesa"
                      >
                        <Plus size={13} />
                        <span className="text-[9px] font-bold">Agregar</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap gap-1">
                      {[
                        "available",
                        "occupied",
                        "reserved",
                        "dirty",
                      ].map((status) => {
                        const appearance = FLOOR_TABLE_STATUS_STYLES[status];
                        return (
                          <span
                            key={status}
                            className="flex items-center gap-1 rounded-full border border-white/[0.06] bg-white/[0.025] px-2 py-1 text-[9px] text-on-surface-variant"
                          >
                            <span
                              aria-hidden="true"
                              className={`h-1.5 w-1.5 rounded-full ${appearance.indicatorClassName}`}
                            />
                            {appearance.label}
                          </span>
                        );
                      })}
                    </div>
                    {floorTableStatusError && (
                      <p role="alert" className="mt-1 text-[9px] text-red-400">
                        {floorTableStatusError}
                      </p>
                    )}
                    {isAddingConfiguredTable && (
                      <div className="mt-2 space-y-2 rounded-lg border border-outline p-2">
                        <label className="block text-[9px] font-bold text-on-surface-variant">
                          Nueva mesa
                        </label>
                        <input
                          autoFocus
                          type="number"
                          min="1"
                          step="1"
                          value={newConfiguredTableLabel}
                          onChange={(event) =>
                            setNewConfiguredTableLabel(event.target.value)
                          }
                          placeholder="Número de mesa"
                          maxLength={40}
                          className="w-full rounded-lg border border-outline bg-surface px-2 py-1.5 text-xs text-on-surface outline-none focus:border-primary"
                        />
                        <select
                          value={selectedTableAreaId}
                          onChange={(event) =>
                            setSelectedTableAreaId(event.target.value)
                          }
                          className="w-full rounded-lg border border-outline bg-surface px-2 py-1.5 text-xs text-on-surface outline-none focus:border-primary"
                        >
                          {floorAreas.map((area) => (
                            <option key={area.id} value={area.id}>
                              {area.name}
                            </option>
                          ))}
                        </select>
                        <div className="flex gap-2">
                          <button
                            type="button"
                            onClick={addConfiguredTable}
                            disabled={isSavingConfiguredTable}
                            className="flex-1 rounded-lg bg-primary-container px-2 py-1.5 text-[10px] font-bold text-on-surface disabled:opacity-50"
                          >
                            {isSavingConfiguredTable
                              ? "Guardando..."
                              : "Guardar"}
                          </button>
                          <button
                            type="button"
                            onClick={() => setIsAddingConfiguredTable(false)}
                            disabled={isSavingConfiguredTable}
                            className="rounded-lg border border-outline px-2 py-1.5 text-[10px] font-bold text-on-surface-variant"
                          >
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>
          )}

          {deliveryMethod === "delivery" && (
            <div className="mt-2 space-y-1.5">
              <button
                onClick={autoFillDeliveryFields}
                className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-primary/50 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-primary transition-all hover:border-primary hover:bg-primary/10"
              >
                <span className="material-symbols-outlined text-xs">
                  auto_fix_high
                </span>
                Autorellenar
              </button>
              {renderCustomerNameField()}
              <TextField
                label="Número"
                value={customerNumber}
                setValue={setCustomerNumber}
                placeholder="Ingresa el número"
                type="number"
                size="compact"
                hideLabel
                isSuggested={isCustomerFieldSuggested(
                  "customerNumber",
                  customerNumber,
                )}
                onChange={(e) =>
                  setCustomerNumber(normalizePhoneNumber(e.target.value))
                }
              />
              {deliveryAddressField}
              {deliveryCoordinatesField}
              <TextField
                label="Punto de Referencia"
                value={referencePoint}
                setValue={setReferencePoint}
                placeholder="Ingresa el punto de referencia"
                size={isDeliveryMapFullscreen ? "md" : "compact"}
                hideLabel
                isSuggested={isCustomerFieldSuggested(
                  "referencePoint",
                  referencePoint,
                )}
              />

              {!isDeliveryMapFullscreen && (
                <div className="relative">
                  {deliveryMapContent}
                  <button
                    type="button"
                    onClick={() => setIsDeliveryMapFullscreen(true)}
                    className="absolute bottom-2 right-2 z-20 flex h-9 w-9 items-center justify-center rounded-lg border border-white/20 bg-neutral-950/90 text-white shadow-lg transition hover:bg-neutral-800"
                    aria-label="Mostrar mapa en pantalla completa"
                    title="Mostrar mapa en pantalla completa"
                  >
                    <Maximize2 size={15} />
                  </button>
                </div>
              )}
              {!isDeliveryMapFullscreen && deliveryMapStatus}
              {!isDeliveryMapFullscreen && deliveryCostSummary}
            </div>
          )}

          {deliveryMethod === "point" && (
            <div className="mt-2 space-y-1.5">
              <button
                onClick={autoFillDeliveryFields}
                className="flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-primary/50 px-2 py-1 text-[9px] font-bold uppercase tracking-wider text-primary transition-all hover:border-primary hover:bg-primary/10"
              >
                <span className="material-symbols-outlined text-xs">
                  auto_fix_high
                </span>
                Autorellenar
              </button>
              {renderCustomerNameField()}
              <TextField
                label="Número"
                value={customerNumber}
                setValue={setCustomerNumber}
                placeholder="Ingresa el número"
                type="number"
                size="compact"
                hideLabel
                isSuggested={isCustomerFieldSuggested(
                  "customerNumber",
                  customerNumber,
                )}
                onChange={(e) =>
                  setCustomerNumber(normalizePhoneNumber(e.target.value))
                }
              />
              <TextField
                label="Ubicación"
                value={locationText}
                setValue={setLocationText}
                placeholder="Ingresa la ubicación"
                size="compact"
                hideLabel
                isSuggested={isCustomerFieldSuggested(
                  "locationText",
                  locationText,
                )}
              />
            </div>
          )}
        </div>

        {/* Carrito Lateral - Contenedor Principal (DESKTOP) */}
        <div className="bg-background border-l border-outline hidden lg:flex flex-col h-screen overflow-hidden">
          {/* Header: Título y acciones del carrito */}
          <div className="p-4 pb-2 flex justify-between items-center flex-shrink-0">
            <h2 className="text-base font-black uppercase tracking-tighter text-on-surface">
              Resumen
            </h2>
            {cartHeaderActions}
          </div>

          {/* Lista de Productos - Scrollable */}
          <div
            ref={cartScrollRef}
            className="flex-1 min-h-0 overflow-y-auto px-4 custom-sidebar py-4"
          >
            {cart.map((item, index) => (
              <div
                key={item.cartId}
                data-cart-id={item.cartId}
                className={`relative border transition-all duration-300 rounded-2xl p-2 mb-2 ${
                  removingItems.has(item.cartId)
                    ? "opacity-0 scale-95 -translate-x-4"
                    : highlightItem === item.cartId
                      ? "bg-violet-600 border-violet-400 shadow-[0_8px_20px_rgba(139,92,246,0.15)] scale-[1.02] z-20"
                      : "bg-neutral-900/40 border-white/5 z-10 hover:border-white/10"
                }`}
              >
                <span className="absolute -left-1 -top-1 z-20 flex h-4 w-4 items-center justify-center rounded-full bg-neutral-700 text-[9px] font-bold text-neutral-300">
                  {index + 1}
                </span>
                <div className="flex gap-3  min-w-0">
                  {/* Miniatura / Imagen real del producto */}
                  <div
                    className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden ${
                      highlightItem === item.cartId
                        ? "bg-white/20 border-white/20"
                        : "bg-neutral-800 border-white/5"
                    }`}
                  >
                    {(item.image_url || item.image || item.imageUrl)?.trim() ? (
                      <img
                        src={item.image_url || item.image || item.imageUrl}
                        alt={item.name}
                        className="w-full h-full object-cover"
                        loading="lazy"
                      />
                    ) : (
                      <div
                        className="flex h-full w-full items-center justify-center bg-neutral-700/70 px-1"
                        aria-label={item.name}
                      >
                        <span className="truncate text-center text-[8px] font-black text-neutral-400/80">
                          {item.name}
                        </span>
                      </div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-[12px] uppercase tracking-tight text-white leading-tight truncate">
                          {item.name}
                        </p>
                        <p className="font-black text-[12px] text-white">
                          $ {formatPrice(getInitialCartPrice(item))}
                        </p>
                      </div>

                      <button
                        onClick={() => removeFromCart(item.cartId)}
                        className="opacity-40 hover:opacity-100 hover:text-red-500 transition-all flex-shrink-0 flex"
                        aria-label="Eliminar producto"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                </div>

                {item.selectedOptions && item.selectedOptions.length > 0 && (
                  <div className="flex flex-wrap gap-1 mt-2">
                    {item.selectedOptions.map((opt, idx) => (
                      <span
                        key={idx}
                        className="text-[10px] font-bold text-violet-300 bg-violet-500/10 px-2 py-0.5 rounded-full"
                      >
                        {opt.nombre}
                        {opt.precio_extra > 0
                          ? ` (+$${formatPrice(opt.precio_extra)})`
                          : ""}
                      </span>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 mt-2">
                  <div
                    className={`flex items-center gap-2 rounded-full px-4 py-1 flex-shrink-0 ${
                      highlightItem === item.cartId
                        ? "bg-background/20"
                        : "bg-neutral-800/80"
                    }`}
                  >
                    <button
                      onClick={() =>
                        updateQty(
                          item.cartId,
                          Math.max(
                            0,
                            Number(
                              (
                                Number(item.qty) -
                                (item.unit?.allows_fraction ? 0.1 : 1)
                              ).toFixed(3),
                            ),
                          ),
                        )
                      }
                      className="opacity-60 hover:opacity-100 transition-opacity w-2 h-2 flex items-center justify-center rounded-full hover:text-primary-container"
                      aria-label="Disminuir cantidad"
                    >
                      <span className="material-symbols-outlined text-[12px]">
                        remove
                      </span>
                    </button>
                    <input
                      type="text"
                      inputMode={
                        item.unit?.allows_fraction ? "decimal" : "numeric"
                      }
                      value={
                        quantityDrafts[item.cartId] ?? formatInteger(item.qty)
                      }
                      onFocus={() =>
                        item.unit?.allows_fraction &&
                        setQuantityDrafts((current) => ({
                          ...current,
                          [item.cartId]: String(item.qty),
                        }))
                      }
                      onChange={(e) =>
                        item.unit?.allows_fraction
                          ? setQuantityDrafts((current) => ({
                              ...current,
                              [item.cartId]: e.target.value,
                            }))
                          : handleQtyInputChange(item.cartId, e.target.value)
                      }
                      onBlur={() => commitQuantityDraft(item.cartId)}
                      className="w-16 bg-transparent text-center text-[11px] font-black text-on-surface outline-none appearance-none"
                      aria-label="Cantidad del producto"
                    />
                    <span className="text-[9px] font-bold text-neutral-400">
                      {item.unit?.name || "UNIDAD"}
                    </span>
                    <button
                      onClick={() => incrementCartItem(item)}
                      className="opacity-60 hover:opacity-100 transition-opacity w-2 h-2 flex items-center justify-center rounded-full hover:text-primary-container"
                      aria-label="Aumentar cantidad"
                    >
                      <span className="material-symbols-outlined text-[12px]">
                        add
                      </span>
                    </button>
                  </div>

                  <p className="font-black text-[12px] text-white">
                    $ {formatPrice(getCartItemUnitPrice(item) * item.qty)}
                  </p>
                </div>

                {/* Nota del Ítem */}
                <button
                  onClick={(e) => openNoteModal(e, item, item.note)}
                  className={`w-full mt-3 text-left p-1.5 rounded-lg border border-dashed transition-all ${
                    item.note
                      ? "bg-violet-500/10 border-violet-500/30"
                      : "border-white/5 hover:bg-white/5"
                  }`}
                >
                  <p
                    className={`text-[9px] font-medium truncate ${item.note ? "text-violet-300 italic" : "text-neutral-500"}`}
                  >
                    {item.note
                      ? `"${item.note}"`
                      : "+ Agregar instrucción especial"}
                  </p>
                </button>
              </div>
            ))}
          </div>

          {/* Footer: Totales y Pago */}
          <div
            className={`relative bg-surface border-t border-outline mt-auto flex-shrink-0 shadow-[0_-15px_30px_rgba(0,0,0,0.5)] ${
              checkoutFooterCollapsed ? "px-2 py-1" : "p-3"
            }`}
          >
            <button
              type="button"
              onClick={() =>
                setCheckoutFooterCollapsed((collapsed) => !collapsed)
              }
              aria-label={
                checkoutFooterCollapsed
                  ? "Mostrar panel de pago"
                  : "Ocultar panel de pago"
              }
              aria-expanded={!checkoutFooterCollapsed}
              title={
                checkoutFooterCollapsed
                  ? "Mostrar panel de pago"
                  : "Ocultar panel de pago"
              }
              className="absolute -top-5 left-3 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-outline bg-surface text-on-surface-variant shadow-md transition-colors hover:text-on-surface"
            >
              {checkoutFooterCollapsed ? (
                <ChevronUp size={20} />
              ) : (
                <ChevronDown size={20} />
              )}
            </button>
            {!checkoutFooterCollapsed && (
              <div>
                {/* Resumen Numérico */}
                <div className="space-y-0.5 mb-1.5">
                  <div className="flex justify-between items-center opacity-60 m-0">
                    <span className="text-[10px] font-bold uppercase tracking-widest">
                      Subtotal
                    </span>
                    <span className="text-sm font-bold">
                      $ {formatPrice(itemsSubtotal)}
                    </span>
                  </div>
                  {deliveryMethod === "delivery" &&
                    deliveryBaseFee !== null && (
                      <>
                        <div className="flex justify-between items-center opacity-70">
                          <span className="text-[10px] font-bold uppercase tracking-widest">
                            Domicilio
                          </span>
                          {deliveryFeeEditControl}
                        </div>
                      </>
                    )}

                  {(paymentMethod === "efectivo" ||
                    paymentMethod === "dividir") &&
                    (paidAmount > 0 || assignedTotal > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-neutral-500">
                          {remainingLabel}
                        </span>
                        <span
                          className={`text-lg font-black ${
                            remaining > 0
                              ? "text-red-500"
                              : remaining < 0
                                ? "text-emerald-500"
                                : "text-violet-400"
                          }`}
                        >
                          $ {remainingDisplay}
                        </span>
                      </div>
                    )}

                  <div className="flex justify-between items-center">
                    <span className="text-[10px] font-black uppercase tracking-widest text-violet-500">
                      Total a pagar
                    </span>
                    <span className="text-xl font-black text-on-surface tracking-tighter">
                      $ {formatPrice(totalWithoutTip)}
                    </span>
                  </div>
                  {tipAmount > 0 && (
                    <div className="flex justify-between items-center text-emerald-300">
                      <span className="text-[10px] font-bold uppercase tracking-widest">
                        Propina ({tipPercent}%)
                      </span>
                      <span className="text-sm font-bold">
                        + $ {formatPrice(tipAmount)}
                      </span>
                    </div>
                  )}
                  {tipAmount > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-[10px] font-black uppercase tracking-widest text-violet-500">
                        Total con propina
                      </span>
                      <span className="text-xl font-black text-on-surface tracking-tighter">
                        $ {formatPrice(total)}
                      </span>
                    </div>
                  )}
                  {/* Lectura de número */}
                  {total > 0 && (
                    <p className="text-[9px] leading-tight text-on-surface uppercase tracking-wider">
                      {numeroALetras(total)}
                    </p>
                  )}
                </div>

                {/* Observaciones Generales */}
                <div className="mb-2">
                  <textarea
                    rows={1}
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    placeholder="Observaciones generales..."
                    className="w-full min-h-10 resize-none rounded-xl border border-outline bg-background px-3 py-2 text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:border-primary focus:ring-1 focus:ring-primary/20"
                  />
                </div>

                {/* Métodos de Pago */}
                {paymentMethodsSection}

                {splitPaymentPreview}

                {/* Botón de Acción Principal */}
                <button
                  onClick={crearPedidoPOS}
                  disabled={
                    isSubmittingOrder ||
                    cart.length === 0 ||
                    isCashPaymentBelowTotal ||
                    (isEditingTableOrder && !hasEditChanges)
                  }
                  aria-busy={isSubmittingOrder}
                  className="w-full bg-primary-container hover:bg-success active:scale-[0.98] text-on-surface font-black py-2.5 rounded-xl transition-all uppercase text-[10px] tracking-[0.2em] disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmittingOrder ? (
                    <>
                      <span className="material-symbols-outlined mr-2 animate-spin align-middle">
                        progress_activity
                      </span>
                      Procesando...
                    </>
                  ) : isEditingTableOrder ? (
                    "Actualizar"
                  ) : (
                    "Confirmar"
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Carrito Lateral - Contenedor Principal (MOBILE) */}
        <div
          className={`${mobilePanel !== "resumen" ? "hidden" : "block"} lg:hidden bg-background border-l border-outline flex flex-col h-screen overflow-hidden`}
        >
          {/* Header: Título y acciones del carrito */}
          <div className="p-4 pb-2 flex justify-between items-center flex-shrink-0">
            <h2 className="text-base font-black uppercase tracking-tighter text-on-surface">
              Resumen
            </h2>
            {cartHeaderActions}
          </div>

          {/* Lista de Productos - Scrollable */}
          <div
            ref={cartScrollRefMobile}
            className="flex-1 min-h-0 overflow-y-auto px-4 custom-sidebar py-4"
          >
            {cart.map((item, index) => {
              const isHighlighted = highlightItem === item.cartId;
              const isRemoving = removingItems.has(item.cartId);

              return (
                <div
                  key={item.cartId}
                  data-cart-id={item.cartId}
                  className={`relative border transition-all duration-300 rounded-2xl p-2 mb-2 ${
                    isRemoving
                      ? "opacity-0 scale-95 -translate-x-4"
                      : isHighlighted
                        ? "bg-violet-600 border-violet-400 shadow-[0_8px_20px_rgba(139,92,246,0.15)] scale-[1.02] z-20"
                        : "bg-neutral-900/40 border-white/5 z-10 hover:border-white/10"
                  }`}
                >
                  <span className="absolute -left-1 -top-1 z-20 flex h-4 w-4 items-center justify-center rounded-full bg-neutral-700 text-[9px] font-bold text-neutral-300">
                    {index + 1}
                  </span>
                  <div className="flex gap-3 min-w-0">
                    {/* Miniatura / Imagen real del producto */}
                    <div
                      className={`w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0 overflow-hidden ${
                        isHighlighted
                          ? "bg-white/20 border-white/20"
                          : "bg-neutral-800 border-white/5"
                      }`}
                    >
                      {(
                        item.image_url ||
                        item.image ||
                        item.imageUrl
                      )?.trim() ? (
                        <img
                          src={item.image_url || item.image || item.imageUrl}
                          alt={item.name}
                          className="w-full h-full object-cover"
                          loading="lazy"
                        />
                      ) : (
                        <div
                          className="flex h-full w-full items-center justify-center bg-neutral-700/70 px-1"
                          aria-label={item.name}
                        >
                          <span className="truncate text-center text-[8px] font-black text-neutral-400/80">
                            {item.name}
                          </span>
                        </div>
                      )}
                    </div>

                    <div className="flex-1 min-w-0 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-[12px] uppercase tracking-tight text-white leading-tight truncate">
                            {item.name}
                          </p>
                          <p className="font-black text-[12px] text-white">
                            $ {formatPrice(getInitialCartPrice(item))}
                          </p>
                        </div>

                        <button
                          onClick={() => removeFromCart(item.cartId)}
                          className="opacity-40 hover:opacity-100 hover:text-red-500 transition-all flex-shrink-0 flex"
                          aria-label="Eliminar producto"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  </div>

                  {item.selectedOptions && item.selectedOptions.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {item.selectedOptions.map((opt, idx) => (
                        <span
                          key={idx}
                          className="text-[10px] font-bold text-violet-300 bg-violet-500/10 px-2 py-0.5 rounded-full"
                        >
                          {opt.nombre}
                          {opt.precio_extra > 0
                            ? ` (+$${formatPrice(opt.precio_extra)})`
                            : ""}
                        </span>
                      ))}
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 mt-2">
                    <div
                      className={`flex items-center gap-2 rounded-full px-4 py-1 flex-shrink-0 ${
                        isHighlighted ? "bg-background/20" : "bg-neutral-800/80"
                      }`}
                    >
                      <button
                        onClick={() =>
                          updateQty(
                            item.cartId,
                            Math.max(
                              0,
                              Number(
                                (
                                  Number(item.qty) -
                                  (item.unit?.allows_fraction ? 0.1 : 1)
                                ).toFixed(3),
                              ),
                            ),
                          )
                        }
                        className="opacity-60 hover:opacity-100 transition-opacity w-2 h-2 flex items-center justify-center rounded-full hover:text-primary-container"
                        aria-label="Disminuir cantidad"
                      >
                        <span className="material-symbols-outlined text-[12px]">
                          remove
                        </span>
                      </button>
                      <input
                        type="text"
                        inputMode={
                          item.unit?.allows_fraction ? "decimal" : "numeric"
                        }
                        value={
                          quantityDrafts[item.cartId] ?? formatInteger(item.qty)
                        }
                        onFocus={() =>
                          item.unit?.allows_fraction &&
                          setQuantityDrafts((current) => ({
                            ...current,
                            [item.cartId]: String(item.qty),
                          }))
                        }
                        onChange={(e) =>
                          item.unit?.allows_fraction
                            ? setQuantityDrafts((current) => ({
                                ...current,
                                [item.cartId]: e.target.value,
                              }))
                            : handleQtyInputChange(item.cartId, e.target.value)
                        }
                        onBlur={() => commitQuantityDraft(item.cartId)}
                        className="w-16 bg-transparent text-center text-[11px] font-black text-on-surface outline-none appearance-none"
                        aria-label="Cantidad del producto"
                      />
                      <span className="text-[9px] font-bold text-neutral-400">
                        {item.unit?.name || "UNIDAD"}
                      </span>
                      <button
                        onClick={() => incrementCartItem(item)}
                        className="opacity-60 hover:opacity-100 transition-opacity w-2 h-2 flex items-center justify-center rounded-full hover:text-primary-container"
                        aria-label="Aumentar cantidad"
                      >
                        <span className="material-symbols-outlined text-[12px]">
                          add
                        </span>
                      </button>
                    </div>

                    <p className="font-black text-[12px] text-white">
                      $ {formatPrice(getCartItemUnitPrice(item) * item.qty)}
                    </p>
                  </div>

                  {/* Nota del Ítem */}
                  <button
                    onClick={(e) => openNoteModal(e, item, item.note)}
                    className={`w-full mt-3 text-left p-1.5 rounded-lg border border-dashed transition-all ${
                      item.note
                        ? "bg-violet-500/10 border-violet-500/30"
                        : "border-white/5 hover:bg-white/5"
                    }`}
                  >
                    <p
                      className={`text-[9px] font-medium truncate ${
                        item.note
                          ? "text-violet-300 italic"
                          : "text-neutral-500"
                      }`}
                    >
                      {item.note
                        ? `"${item.note}"`
                        : "+ Agregar instrucción especial"}
                    </p>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Footer: Totales y Pago */}
          <div
            className={`relative bg-surface border-t border-outline mt-auto flex-shrink-0 mb-20 shadow-[0_-15px_30px_rgba(0,0,0,0.5)] ${
              checkoutFooterCollapsed ? "px-2 py-1" : "p-3"
            }`}
          >
            <button
              type="button"
              onClick={() =>
                setCheckoutFooterCollapsed((collapsed) => !collapsed)
              }
              aria-label={
                checkoutFooterCollapsed
                  ? "Mostrar panel de pago"
                  : "Ocultar panel de pago"
              }
              aria-expanded={!checkoutFooterCollapsed}
              title={
                checkoutFooterCollapsed
                  ? "Mostrar panel de pago"
                  : "Ocultar panel de pago"
              }
              className="absolute -top-5 left-3 z-10 flex h-10 w-10 items-center justify-center rounded-full border border-outline bg-surface text-on-surface-variant shadow-md transition-colors hover:text-on-surface"
            >
              {checkoutFooterCollapsed ? (
                <ChevronUp size={20} />
              ) : (
                <ChevronDown size={20} />
              )}
            </button>
            {!checkoutFooterCollapsed && (
              <div className="max-h-[calc(50vh-1.5rem)] overflow-y-auto custom-sidebar lg:max-h-none lg:overflow-visible">
                {/* Resumen Numérico */}
                <div className="space-y-0.5 mb-1.5">
                  <div className="flex justify-between items-center opacity-60 m-0">
                    <span className="text-[10px] font-bold uppercase tracking-widest">
                      Subtotal
                    </span>
                    <span className="text-sm font-bold">
                      $ {formatPrice(itemsSubtotal)}
                    </span>
                  </div>
                  {deliveryMethod === "delivery" &&
                    deliveryBaseFee !== null && (
                      <>
                        <div className="flex justify-between items-center opacity-70">
                          <span className="text-[10px] font-bold uppercase tracking-widest">
                            Domicilio
                          </span>
                          {deliveryFeeEditControl}
                        </div>
                      </>
                    )}

                  {(paymentMethod === "efectivo" ||
                    paymentMethod === "dividir") &&
                    (paidAmount > 0 || assignedTotal > 0) && (
                      <div className="flex justify-between items-center">
                        <span className="text-[10px] font-bold uppercase tracking-widest text-neutral-500">
                          {remainingLabel}
                        </span>
                        <span
                          className={`text-lg font-black ${
                            remaining > 0
                              ? "text-red-500"
                              : remaining < 0
                                ? "text-emerald-500"
                                : "text-violet-400"
                          }`}
                        >
                          $ {remainingDisplay}
                        </span>
                      </div>
                    )}

                  <div className="flex justify-between items-center">
                    <span className="text-[10px] font-black uppercase tracking-widest text-violet-500">
                      Total a pagar
                    </span>
                    <span className="text-xl font-black text-on-surface tracking-tighter">
                      $ {formatPrice(totalWithoutTip)}
                    </span>
                  </div>
                  {tipAmount > 0 && (
                    <div className="flex justify-between items-center text-emerald-300">
                      <span className="text-[10px] font-bold uppercase tracking-widest">
                        Propina ({tipPercent}%)
                      </span>
                      <span className="text-sm font-bold">
                        + $ {formatPrice(tipAmount)}
                      </span>
                    </div>
                  )}
                  {tipAmount > 0 && (
                    <div className="flex justify-between items-center">
                      <span className="text-[10px] font-black uppercase tracking-widest text-violet-500">
                        Total con propina
                      </span>
                      <span className="text-xl font-black text-on-surface tracking-tighter">
                        $ {formatPrice(total)}
                      </span>
                    </div>
                  )}
                  {/* Lectura de número */}
                  {total > 0 && (
                    <p className="text-[9px] leading-tight text-on-surface uppercase tracking-wider">
                      {numeroALetras(total)}
                    </p>
                  )}
                </div>

                {/* Observaciones Generales */}
                <div className="mb-2">
                  <textarea
                    rows={1}
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    placeholder="Observaciones generales..."
                    className="w-full min-h-10 resize-none rounded-xl border border-outline bg-background px-3 py-2 text-sm text-on-surface placeholder:text-on-surface-variant/50 focus:border-primary focus:ring-1 focus:ring-primary/20"
                  />
                </div>

                {/* Métodos de Pago */}
                {paymentMethodsSection}

                {/* Preview de División de Pagos */}
                {splitPaymentPreview}

                {/* Botón de Acción Principal */}
                <button
                  onClick={crearPedidoPOS}
                  disabled={
                    isSubmittingOrder ||
                    cart.length === 0 ||
                    isCashPaymentBelowTotal ||
                    (isEditingTableOrder && !hasEditChanges)
                  }
                  aria-busy={isSubmittingOrder}
                  className="w-full bg-primary-container hover:bg-success active:scale-[0.98] text-on-surface font-black py-2.5 rounded-xl transition-all uppercase text-[10px] tracking-[0.2em] shadow-xl shadow-primary-container/20 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSubmittingOrder ? (
                    <>
                      <span className="material-symbols-outlined mr-2 animate-spin align-middle">
                        progress_activity
                      </span>
                      Procesando...
                    </>
                  ) : isEditingTableOrder ? (
                    "Actualizar"
                  ) : (
                    "Confirmar"
                  )}
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="lg:hidden fixed bottom-0 left-20 right-0 z-40 bg-background/80 backdrop-blur-md border-l border-outline px-4 py-3 shadow-[0_-10px_30px_rgba(0,0,0,0.5)]">
          <div className="grid grid-cols-3 gap-2">
            {[
              { key: "products", icon: "shopping_bag", label: "Productos" },
              { key: "datos", icon: "inventory", label: "Datos" },
              { key: "resumen", icon: "shopping_cart", label: "Resumen" },
            ].map(({ key, icon, label }) => {
              const isActive = mobilePanel === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setMobilePanel(key)}
                  className={`relative flex flex-col items-center justify-center  rounded-xl py-2 transition-all duration-200 active:scale-95 ${
                    isActive
                      ? "bg-primary-container text-on-surface shadow-lg shadow-primary-container/20"
                      : "bg-on-surface/5 text-on-surface-variant hover:bg-on-surface/10"
                  }`}
                >
                  {/* Contenedor del Icono + Badge */}
                  <div className="relative">
                    <span
                      className={`material-symbols-outlined text-[22px] transition-transform ${isActive ? "scale-110" : ""}`}
                    >
                      {icon}
                    </span>

                    {/* Badge Flotante Estilizado */}
                    {key === "resumen" && totalItems > 0 && (
                      <span
                        className="absolute -top-1 -right-2.5 min-w-[18px] h-[18px] rounded-full bg-red-600 text-[9px] font-black text-white flex items-center justify-center leading-none"
                        style={{
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                        }}
                      >
                        <span className="mt-[0.5px] mr-[1px]">
                          {totalItems}
                        </span>
                      </span>
                    )}
                  </div>

                  <span className="text-[9px] font-black uppercase tracking-widest text-on-surface">
                    {label}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {isModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80 backdrop-blur-md animate-in fade-in duration-200">
            <div className="relative isolate bg-surface  rounded-[25px] w-full max-w-md p-6 md:p-7 shadow-2xl shadow-background/60 animate-in zoom-in-95 duration-200 flex flex-col overflow-hidden">
              {/* Header compacto */}
              <div className="flex items-start justify-between gap-3 mb-4">
                <div>
                  <p className="text-primary font-label-caps text-lg font-black uppercase tracking-[0.15em] truncate">
                    {activeProduct?.name || "Producto"}
                  </p>
                  <p className="mt-1 text-base font-black text-primary">
                    $ {formatPrice(Number(activeProduct?.price || 0))}
                  </p>
                  <h3 className="text-on-surface font-h2 font-black text-xs uppercase italic tracking-tight">
                    Instrucciones
                  </h3>
                </div>
                <button
                  onClick={() => {
                    setIsModalOpen(false);
                    setActiveProduct(null);
                  }}
                  className="text-on-surface-variant hover:text-on-surface"
                  aria-label="Cerrar instrucciones"
                >
                  <span className="material-symbols-outlined text-xl">
                    close
                  </span>
                </button>
              </div>

              {/* Textarea */}
              <div className="relative w-full mb-6">
                <textarea
                  ref={instructionTextareaRef}
                  id="instruction-textarea"
                  className="w-full bg-background border border-outline rounded-lg p-4 text-on-surface text-base placeholder:text-on-surface-variant/40 outline-none min-h-[140px] resize-none transition-all duration-300 focus:border-primary focus:ring-1 focus:ring-primary/20"
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  placeholder="Añade una instrucción especial (opcional)"
                />
              </div>

              {/* Footer: acción principal sólo */}
              <div className="mt-auto pt-3 border-t border-white/6">
                <button
                  onClick={confirmWithNote}
                  className="w-full rounded-[1.5rem] bg-primary-container px-4 py-3 text-sm font-semibold uppercase tracking-[0.18em] text-on-primary transition-colors duration-200 hover:bg-success"
                >
                  {activeProduct?.cartId ? "Guardar" : "Añadir"}
                </button>
              </div>
            </div>
          </div>
        )}
        {optionModalOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-0 lg:p-6">
            <div className="relative flex h-full w-full max-w-full flex-col overflow-hidden rounded-none bg-surface text-on-surface shadow-[0_30px_80px_rgba(0,0,0,0.55)] lg:h-auto lg:max-h-[90vh] lg:max-w-2xl lg:rounded-[2rem]">
              <div className="flex items-start justify-between gap-4 px-4 py-4 lg:px-6 lg:py-5">
                <div className="flex items-center gap-4">
                  <div className="flex h-20 w-20 items-center justify-center rounded-3xl bg-white/5 overflow-hidden">
                    {activeProduct?.image_url?.trim() ? (
                      <img
                        src={activeProduct.image_url}
                        alt={activeProduct.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div
                        className="flex h-full w-full items-center justify-center bg-neutral-700/70 px-2"
                        aria-label={activeProduct?.name}
                      >
                        <span className="truncate text-center text-2xl font-black text-neutral-400/80">
                          {activeProduct?.name}
                        </span>
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-lg font-semibold tracking-tight text-on-surface truncate">
                      {activeProduct?.name || "Seleccionar opciones"}
                    </h3>
                    <p className="mt-1 text-base font-black text-primary">
                      $ {formatPrice(Number(activeProduct?.price || 0))}
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => {
                    setOptionModalOpen(false);
                    setFocusOptionNote(false);
                    setActiveProduct(null);
                    setOptionSelections({});
                    setOptionNote("");
                    setOptionValidationError("");
                  }}
                  className="text-on-surface-variant hover:text-on-surface"
                  aria-label="Cerrar opciones"
                >
                  <span className="material-symbols-outlined text-xl">
                    close
                  </span>
                </button>
              </div>

              <div
                ref={optionGroupsContainerRef}
                className="flex-1 overflow-y-auto px-4 py-4 lg:px-6 lg:py-5"
              >
                {(activeProduct?.description ||
                  activeProduct?.desc ||
                  activeProduct?.descripcion) && (
                  <div className="mb-4 text-sm leading-6 text-on-surface-variant">
                    {activeProduct.description ||
                      activeProduct.desc ||
                      activeProduct.descripcion}
                  </div>
                )}
                {(activeProduct?.optionGroups || []).map((group) => (
                  <ProductOptionGroup
                    key={group.id}
                    group={group}
                    selections={optionSelections}
                    setSelections={setOptionSelections}
                  />
                ))}

                <div className="mt-5">
                  <label className="block text-[10px] font-semibold uppercase tracking-[0.22em] text-on-surface-variant mb-2">
                    Nota de producto
                  </label>
                  <textarea
                    ref={optionNoteInputRef}
                    value={optionNote}
                    onChange={(e) => setOptionNote(e.target.value)}
                    className="h-20 w-full rounded-[1.5rem] border border-white/10 bg-background/90 px-4 py-3 text-[17px] leading-6 text-on-surface outline-none resize-none focus:border-primary/50 focus:ring-1 focus:ring-primary/20"
                    placeholder="Añade una instrucción especial (opcional)"
                  />
                </div>
                {optionValidationError ? (
                  <p
                    role="alert"
                    className="mt-3 text-sm font-semibold text-error"
                  >
                    {optionValidationError}
                  </p>
                ) : null}
              </div>

              <div className="border-t border-white/10 bg-surface px-4 py-4 lg:px-6 lg:py-5">
                <div className="flex flex-row flex-wrap items-center justify-between gap-3">
                  <div className="inline-flex items-center justify-between gap-1 rounded-full bg-white/5 px-4 py-2 text-sm font-semibold text-on-surface">
                    <button
                      type="button"
                      onClick={() =>
                        setOptionQuantity((previous) =>
                          String(
                            Math.max(
                              activeProduct?.unit?.allows_fraction ? 0.1 : 1,
                              (parseDecimalQuantity(previous) ??
                                Number(previous) ??
                                0) -
                                (activeProduct?.unit?.allows_fraction
                                  ? 0.1
                                  : 1),
                            ).toFixed(
                              activeProduct?.unit?.allows_fraction ? 1 : 0,
                            ),
                          ),
                        )
                      }
                      className=" rounded-md text-on-surface-variant hover:text-on-surface transition-colors text-2xl font-bold"
                    >
                      -
                    </button>
                    <input
                      ref={optionQuantityInputRef}
                      type="text"
                      inputMode={
                        activeProduct?.unit?.allows_fraction
                          ? "decimal"
                          : "numeric"
                      }
                      value={
                        activeProduct?.unit?.allows_fraction
                          ? optionQuantity
                          : formatInteger(optionQuantity)
                      }
                      onChange={(e) => {
                        const value = e.target.value;
                        if (activeProduct?.unit?.allows_fraction) {
                          if (/^\d*([,.]\d{0,3})?$/.test(value)) {
                            setOptionQuantity(value);
                          }
                        } else {
                          const digits = value.replace(/\D/g, "");
                          setOptionQuantity(digits || "1");
                        }
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          confirmOptionSelection();
                        }
                      }}
                      className="w-16 bg-transparent text-center text-[16px] font-semibold text-on-surface outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const step = activeProduct?.unit?.allows_fraction
                          ? 0.1
                          : 1;
                        const current =
                          parseDecimalQuantity(optionQuantity) ??
                          Number(optionQuantity) ??
                          0;
                        setOptionQuantity(
                          String(Number((current + step).toFixed(3))),
                        );
                      }}
                      className="rounded-md text-on-surface-variant hover:text-on-surface transition-colors text-2xl font-bold"
                    >
                      +
                    </button>
                  </div>
                  <button
                    type="button"
                    onClick={confirmOptionSelection}
                    className="flex-1 rounded-[1.5rem] bg-primary-container px-4 py-3 text-sm font-semibold uppercase  text-on-primary transition-colors duration-200 hover:bg-success"
                  >
                    Agregar • ${" "}
                    {formatPrice(
                      activeProductSelectedPrice *
                        (parseDecimalQuantity(optionQuantity) || 0),
                    )}
                    {activeProduct?.unit?.allows_fraction
                      ? ` · ${activeProduct.unit.name}`
                      : ""}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {showTicketLimitNotice && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ticket-limit-title"
            className="w-full max-w-md rounded-2xl border border-violet-400/30 bg-surface p-6 shadow-2xl"
          >
            <h2
              id="ticket-limit-title"
              className="text-lg font-black uppercase text-on-surface"
            >
              Límite de tickets alcanzado
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-on-surface-variant">
              Tu plan llegó al máximo de tickets del ciclo. Las órdenes y el
              historial siguen disponibles; cambia a un plan superior para
              continuar creando ventas.
            </p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setShowTicketLimitNotice(false)}
                className="flex-1 rounded-xl border border-outline px-4 py-3 text-xs font-black uppercase tracking-widest text-on-surface-variant hover:text-on-surface"
              >
                Volver
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowTicketLimitNotice(false);
                  navigate("/pos/planes");
                }}
                className="flex-1 rounded-xl bg-violet-600 px-4 py-3 text-xs font-black uppercase tracking-widest text-white hover:bg-violet-500"
              >
                Ver planes
              </button>
            </div>
          </section>
        </div>
      )}

      {showOutOfStockWarning && outOfStockProduct && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-orange-400/30 bg-surface p-6 shadow-2xl">
            <div className="mb-4 flex items-start gap-3">
              <span className="material-symbols-outlined text-3xl text-orange-300">
                warning
              </span>
              <div>
                <h3 className="text-lg font-black uppercase text-on-surface">
                  Producto agotado
                </h3>
                <p className="mt-1 text-sm font-bold text-on-surface">
                  {outOfStockProduct.name}
                </p>
              </div>
            </div>
            <p className="mb-6 text-sm leading-relaxed text-on-surface-variant">
              {outOfStockMessage}
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => {
                  setShowOutOfStockWarning(false);
                  setOutOfStockProduct(null);
                  setOutOfStockMessage("");
                  setOutOfStockCartId(null);
                  setPendingOutOfStockQuantity(null);
                }}
                className="flex-1 rounded-xl border border-outline bg-background px-4 py-3 text-xs font-black uppercase tracking-widest text-on-surface-variant hover:text-on-surface"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={continueWithOutOfStockProduct}
                className="flex-1 rounded-xl bg-orange-500 px-4 py-3 text-xs font-black uppercase tracking-widest text-white hover:bg-orange-400"
              >
                Continuar venta
              </button>
            </div>
          </div>
        </div>
      )}

      {productStockToEdit && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="edit-product-stock-title"
            className="w-full max-w-md rounded-2xl border border-violet-400/30 bg-surface p-6 shadow-2xl"
          >
            <h2
              id="edit-product-stock-title"
              className="text-lg font-black uppercase text-on-surface"
            >
              ¿Editar el stock?
            </h2>
            <p className="mt-3 text-sm leading-relaxed text-on-surface-variant">
              Irás a Productos para editar el stock de{" "}
              <strong className="text-on-surface">
                {productStockToEdit.name}
              </strong>
              .
            </p>
            <div className="mt-6 flex gap-3">
              <button
                type="button"
                onClick={() => setProductStockToEdit(null)}
                className="flex-1 rounded-xl border border-outline px-4 py-3 text-xs font-black uppercase tracking-widest text-on-surface-variant hover:text-on-surface"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const product = productStockToEdit;
                  setProductStockToEdit(null);
                  navigate("/pos/productos", {
                    state: { productId: product.id, focusStock: true },
                  });
                }}
                className="flex-1 rounded-xl bg-violet-600 px-4 py-3 text-xs font-black uppercase tracking-widest text-white hover:bg-violet-500"
              >
                Sí, editar
              </button>
            </div>
          </section>
        </div>
      )}

      {pendingDraftDeletion && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-background/70 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="delete-draft-title"
            className="w-full max-w-sm rounded-2xl border border-outline bg-surface p-6 shadow-2xl"
          >
            <h3
              id="delete-draft-title"
              className="mb-3 text-lg font-bold text-on-surface"
            >
              ¿Eliminar orden congelada?
            </h3>
            <p className="mb-6 text-sm text-on-surface-variant">
              Se eliminará “{getOrderDraftTitle(pendingDraftDeletion)}” y no se
              podrá recuperar.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setPendingDraftDeletion(null)}
                disabled={Boolean(deletingDraftId)}
                className="flex-1 rounded-xl bg-surface-hover py-2 text-sm font-bold text-on-surface transition-colors hover:bg-surface disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void deleteOrderDraft(pendingDraftDeletion)}
                disabled={Boolean(deletingDraftId)}
                className="flex-1 rounded-xl bg-error py-2 text-sm font-bold text-on-surface transition-colors hover:bg-error/80 disabled:opacity-50"
              >
                {deletingDraftId ? "Eliminando..." : "Eliminar"}
              </button>
            </div>
          </section>
        </div>
      )}

      {pendingDraftRestore && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="restore-draft-title"
            className="w-full max-w-sm rounded-2xl border border-outline bg-surface p-6 shadow-2xl"
          >
            <h3
              id="restore-draft-title"
              className="mb-3 text-lg font-bold text-on-surface"
            >
              ¿Retomar orden congelada?
            </h3>
            <p className="mb-6 text-sm text-on-surface-variant">
              Ya tienes una orden en curso. Si continúas, se reemplazará por “
              {getOrderDraftTitle(pendingDraftRestore)}”.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setPendingDraftRestore(null)}
                disabled={isRestoringOrderDraft}
                className="flex-1 rounded-xl bg-surface-hover py-2 text-sm font-bold text-on-surface transition-colors hover:bg-surface disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void restoreOrderDraft(pendingDraftRestore)}
                disabled={isRestoringOrderDraft}
                className="flex-1 rounded-xl bg-primary-container py-2 text-sm font-bold text-on-surface transition-colors hover:brightness-110 disabled:opacity-50"
              >
                {isRestoringOrderDraft ? "Abriendo..." : "Retomar orden"}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* Modal de confirmación para limpiar carrito */}
      {showConfirmModal && (
        <div className="fixed inset-0 bg-background bg-opacity-50 flex items-center justify-center z-50">
          <div className="bg-surface border border-outline rounded-lg p-6 max-w-sm w-full mx-4">
            <h3 className="text-on-surface text-lg font-bold mb-4">
              ¿Estas seguro?
            </h3>
            <p className="text-on-surface-variant mb-6">
              ¿Estás seguro de que quieres eliminar todos los productos?
            </p>
            <div className="flex gap-3">
              <button
                onClick={() => {
                  setCart([]);
                  setShowConfirmModal(false);
                }}
                className="flex-1 bg-error hover:bg-error/80 text-on-surface font-bold py-2 rounded-lg transition-colors"
              >
                Sí, limpiar
              </button>
              <button
                onClick={() => setShowConfirmModal(false)}
                className="flex-1 bg-surface-hover hover:bg-surface text-on-surface font-bold py-2 rounded-lg transition-colors"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      )}
      {floorTableToClose && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm">
          <section
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="close-floor-table-title"
            className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#111315] p-5 shadow-2xl"
          >
            <h3
              id="close-floor-table-title"
              className="text-base font-black text-white"
            >
              ¿Cerrar mesa {floorTableToClose.label}?
            </h3>
            <p className="mt-2 text-sm leading-relaxed text-slate-400">
              La mesa se liberará. Seguirás en el POS.
            </p>
            <div className="mt-5 flex gap-2">
              <button
                type="button"
                onClick={() => setFloorTableToClose(null)}
                disabled={Boolean(closingFloorTableId)}
                className="flex-1 rounded-xl border border-white/10 bg-white/5 px-3 py-2.5 text-xs font-bold text-slate-300 transition-colors hover:bg-white/10 disabled:opacity-50"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => void closeFloorTable()}
                disabled={Boolean(closingFloorTableId)}
                className="flex-1 rounded-xl bg-red-600 px-3 py-2.5 text-xs font-black text-white transition-colors hover:bg-red-500 disabled:opacity-50"
              >
                {closingFloorTableId ? "Cerrando..." : "Cerrar mesa"}
              </button>
            </div>
          </section>
        </div>
      )}
      {showOrderSentModal && sentOrder && (
        <div className="fixed inset-0 bg-background bg-opacity-50 flex items-center justify-center z-50 p-4">
          <div className="bg-surface border border-outline rounded-lg p-8 max-w-md w-full mx-4 text-center">
            <div className="flex flex-col items-center gap-4">
              <div className="w-24 h-24 rounded-full bg-success/20 flex items-center justify-center">
                <span className="material-symbols-outlined text-success text-5xl">
                  check
                </span>
              </div>
              <h3 className="text-on-surface text-2xl font-bold">Enviado</h3>
              <p className="text-on-surface-variant">Se envió correctamente.</p>
            </div>

            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-3">
              <button
                onClick={() => handleShareSentOrder(sentOrder)}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 py-3 px-6 bg-surface border border-outline hover:bg-surface-hover text-on-surface font-bold rounded-2xl shadow-sm hover:shadow-md transition-all text-sm sm:text-base ring-1 ring-transparent focus:ring-offset-2 focus:ring-primary/20 disabled:opacity-60"
                aria-label="Compartir pedido"
              >
                <span className={`material-symbols-outlined ${sentOrderActionLoading === "share" ? "animate-spin" : ""}`}>
                  {sentOrderActionLoading === "share" ? "progress_activity" : "share"}
                </span>
                <span>{sentOrderActionLoading === "share" ? "Compartiendo..." : "Compartir"}</span>
              </button>

              <button
                onClick={() => handleSavePdfSentOrder(sentOrder)}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 py-3 px-6 bg-surface border border-outline hover:bg-surface-hover text-on-surface font-bold rounded-2xl shadow-sm hover:shadow-md transition-all text-sm sm:text-base ring-1 ring-transparent focus:ring-offset-2 focus:ring-primary/20 disabled:opacity-60"
                aria-label="Guardar PDF"
              >
                <span className={`material-symbols-outlined ${sentOrderActionLoading === "pdf" ? "animate-spin" : ""}`}>
                  {sentOrderActionLoading === "pdf" ? "progress_activity" : "save"}
                </span>
                <span>{sentOrderActionLoading === "pdf" ? "Generando PDF..." : "Guardar PDF"}</span>
              </button>

              <button
                onClick={() => handlePrintSentOrder(sentOrder)}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 py-3 px-6 bg-primary-container/50 hover:bg-primary-container text-on-primary font-bold rounded-2xl shadow-lg hover:shadow-xl transform hover:transition-all text-sm sm:text-base ring-1 ring-transparent focus:ring-offset-2 focus:ring-primary/40 disabled:opacity-60"
                aria-label="Imprimir pedido"
              >
                <span className={`material-symbols-outlined ${sentOrderActionLoading === "print" ? "animate-spin" : ""}`}>
                  {sentOrderActionLoading === "print" ? "progress_activity" : "print"}
                </span>
                <span>{sentOrderActionLoading === "print" ? "Preparando..." : "Imprimir"}</span>
              </button>

              <button
                onClick={handleCloseSentOrderModal}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 py-3 px-6 bg-primary/20 hover:bg-primary/50 text-on-surface font-bold rounded-2xl shadow-sm hover:shadow-md transition-all text-sm sm:text-base ring-1 ring-transparent focus:ring-offset-2 focus:ring-primary/20"
                aria-label="Cerrar modal"
              >
                <span className="material-symbols-outlined">done</span>
                <span>Listo</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {showUpdateSuccessModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-success/30 bg-surface p-8 shadow-2xl">
            <div className="text-center">
              <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-success/20">
                <span className="material-symbols-outlined text-5xl text-success">
                  check_circle
                </span>
              </div>
              <h3 className="mt-5 text-2xl font-bold text-on-surface">
                Orden actualizada correctamente
              </h3>
              <p className="mt-2 text-on-surface-variant">
                Los cambios de la orden se guardaron correctamente.
              </p>
            </div>
            <div className="mt-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleShareSentOrder(sentOrder)}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 rounded-2xl border border-outline bg-surface px-6 py-3 text-sm font-bold text-on-surface shadow-sm transition-all hover:bg-surface-hover disabled:opacity-60 sm:text-base"
                aria-label="Compartir factura"
              >
                <span className={`material-symbols-outlined ${sentOrderActionLoading === "share" ? "animate-spin" : ""}`}>
                  {sentOrderActionLoading === "share" ? "progress_activity" : "share"}
                </span>
                <span>{sentOrderActionLoading === "share" ? "Compartiendo..." : "Compartir"}</span>
              </button>
              <button
                type="button"
                onClick={() => handleSavePdfSentOrder(sentOrder)}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 rounded-2xl border border-outline bg-surface px-6 py-3 text-sm font-bold text-on-surface shadow-sm transition-all hover:bg-surface-hover disabled:opacity-60 sm:text-base"
                aria-label="Guardar factura en PDF"
              >
                <span className={`material-symbols-outlined ${sentOrderActionLoading === "pdf" ? "animate-spin" : ""}`}>
                  {sentOrderActionLoading === "pdf" ? "progress_activity" : "save"}
                </span>
                <span>{sentOrderActionLoading === "pdf" ? "Generando PDF..." : "Guardar PDF"}</span>
              </button>
              <button
                type="button"
                onClick={() => handlePrintSentOrder(sentOrder)}
                disabled={Boolean(sentOrderActionLoading)}
                className="flex items-center justify-center gap-3 rounded-2xl bg-primary-container/50 px-6 py-3 text-sm font-bold text-on-primary shadow-lg transition-all hover:bg-primary-container disabled:opacity-60 sm:text-base"
                aria-label="Imprimir factura"
              >
                <span className={`material-symbols-outlined ${sentOrderActionLoading === "print" ? "animate-spin" : ""}`}>
                  {sentOrderActionLoading === "print" ? "progress_activity" : "print"}
                </span>
                <span>{sentOrderActionLoading === "print" ? "Preparando..." : "Imprimir"}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setShowUpdateSuccessModal(false);
                  setSentOrder(null);
                }}
                className="flex items-center justify-center gap-3 rounded-2xl bg-primary/20 px-6 py-3 text-sm font-bold text-on-surface shadow-sm transition-all hover:bg-primary/50 sm:text-base"
                aria-label="Continuar"
              >
                <span className="material-symbols-outlined">done</span>
                <span>Continuar</span>
              </button>
            </div>
          </div>
        </div>
      )}
      {showReservationSuccessModal && createdReservation && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm">
          <div className="w-full max-w-md rounded-2xl border border-blue-400/30 bg-surface p-6 shadow-2xl">
            <div className="text-center">
              <div className="mx-auto flex h-20 w-20 items-center justify-center rounded-full bg-blue-500/15">
                <span className="material-symbols-outlined text-5xl text-blue-300">
                  event_available
                </span>
              </div>
              <h3 className="mt-4 text-2xl font-bold text-on-surface">
                Reserva lista
              </h3>
              <p className="mt-2 text-on-surface-variant">
                La reserva se creó correctamente.
              </p>
            </div>

            <div className="mt-5 space-y-2 rounded-xl border border-outline bg-background/50 p-4 text-sm">
              <div className="flex justify-between gap-4">
                <span className="text-on-surface-variant">Cliente</span>
                <strong className="text-right text-on-surface">
                  {createdReservation.customerName}
                </strong>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-on-surface-variant">Teléfono</span>
                <strong className="text-right text-on-surface">
                  {createdReservation.customerPhone}
                </strong>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-on-surface-variant">Mesa</span>
                <strong className="text-right text-on-surface">
                  {createdReservation.table}
                </strong>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-on-surface-variant">Fecha y hora</span>
                <strong className="text-right text-on-surface">
                  {createdReservation.date} · {createdReservation.time}
                </strong>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-on-surface-variant">Personas</span>
                <strong className="text-right text-on-surface">
                  {createdReservation.people}
                </strong>
              </div>
              <div className="flex justify-between gap-4">
                <span className="text-on-surface-variant">Referencia</span>
                <strong className="text-right text-on-surface">
                  {createdReservation.orderNumber}
                </strong>
              </div>
              {createdReservation.notes && (
                <div className="border-t border-outline pt-2 text-on-surface-variant">
                  Notas: {createdReservation.notes}
                </div>
              )}
            </div>

            <div className="mt-5 grid grid-cols-3 gap-3">
              <button
                type="button"
                onClick={handleCopyReservation}
                className="flex items-center justify-center gap-2 rounded-xl border border-outline bg-background px-4 py-3 text-sm font-bold text-on-surface hover:bg-surface-hover"
              >
                <span className="material-symbols-outlined text-base">
                  content_copy
                </span>
                Copiar
              </button>
              <button
                type="button"
                onClick={handleShareReservation}
                className="flex items-center justify-center gap-2 rounded-xl border border-outline bg-background px-4 py-3 text-sm font-bold text-on-surface hover:bg-surface-hover"
              >
                <span className="material-symbols-outlined text-base">
                  share
                </span>
                Compartir
              </button>
              <button
                type="button"
                onClick={handleWhatsAppReservation}
                className="flex items-center justify-center gap-2 rounded-xl bg-green-600 px-4 py-3 text-sm font-bold text-white hover:bg-green-500"
              >
                <span className="material-symbols-outlined text-base">
                  chat
                </span>
                WhatsApp
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowReservationSuccessModal(false);
                setCreatedReservation(null);
              }}
              className="mt-3 w-full rounded-xl px-4 py-2 text-xs font-bold uppercase tracking-widest text-on-surface-variant hover:bg-surface-hover hover:text-on-surface"
            >
              Listo
            </button>
          </div>
        </div>
      )}
      {/* Modal de Reserva */}
      {showReservationModal && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-background border border-outline rounded-2xl max-w-md w-full max-h-[88vh] p-6 flex flex-col animate-in fade-in slide-in-from-bottom-4 duration-300 overflow-hidden">
            <div className="flex items-center justify-between gap-3 mb-4 flex-shrink-0">
              <h2 className="text-xl font-black text-white">Crear Reserva</h2>
              <div className="rounded-full border border-blue-500/50 bg-blue-500/10 px-3 py-1 text-xs font-black uppercase tracking-widest text-blue-300">
                Mesa {reservationData.mesa || selectedTable || "-"}
              </div>
            </div>

            <div className="space-y-4 overflow-y-auto pr-1 flex-1">
              {/* Nombre */}
              <div>
                <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-widest mb-2">
                  Nombre del Cliente
                </label>
                <input
                  type="text"
                  value={reservationData.nombre}
                  onChange={(e) =>
                    setReservationData({
                      ...reservationData,
                      nombre: e.target.value,
                    })
                  }
                  placeholder="Ej: Juan Pérez"
                  className={`w-full bg-surface border rounded-lg p-3 text-on-surface focus:outline-none focus:border-primary transition-all ${
                    !reservationData.nombre.trim()
                      ? "border-red-500/40 bg-red-500/5"
                      : "border-outline"
                  }`}
                />
              </div>

              {/* Teléfono */}
              <div>
                <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-widest mb-2">
                  Teléfono
                </label>
                <input
                  type="tel"
                  value={reservationData.telefono}
                  onChange={(e) =>
                    setReservationData({
                      ...reservationData,
                      telefono: normalizePhoneNumber(e.target.value),
                    })
                  }
                  placeholder="Ej: 3001234567"
                  className={`w-full bg-surface border rounded-lg p-3 text-on-surface focus:outline-none focus:border-primary transition-all ${
                    !reservationData.telefono.trim()
                      ? "border-red-500/40 bg-red-500/5"
                      : "border-outline"
                  }`}
                />
              </div>

              {/* Fecha */}
              <div>
                <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-widest mb-2">
                  Fecha de la Reserva
                </label>
                <input
                  type="date"
                  value={reservationData.fecha}
                  onChange={(e) =>
                    setReservationData({
                      ...reservationData,
                      fecha: e.target.value,
                    })
                  }
                  className={`w-full bg-surface border rounded-lg p-3 text-on-surface focus:outline-none focus:border-primary transition-all ${
                    !reservationData.fecha.trim()
                      ? "border-red-500/40 bg-red-500/5"
                      : "border-outline"
                  }`}
                />
              </div>

              {/* Hora */}
              <div>
                <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-widest mb-2">
                  Hora de la Reserva
                </label>
                <input
                  type="time"
                  value={reservationData.hora}
                  onChange={(e) =>
                    setReservationData({
                      ...reservationData,
                      hora: e.target.value,
                    })
                  }
                  className={`w-full bg-surface border rounded-lg p-3 text-on-surface focus:outline-none focus:border-primary transition-all ${
                    !reservationData.hora.trim()
                      ? "border-red-500/40 bg-red-500/5"
                      : "border-outline"
                  }`}
                />
              </div>

              {/* Cantidad de Personas */}
              <div>
                <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-widest mb-2">
                  Cantidad de Personas
                </label>
                <input
                  type="number"
                  min="1"
                  value={reservationData.personas}
                  onChange={(e) =>
                    setReservationData({
                      ...reservationData,
                      personas: e.target.value,
                    })
                  }
                  placeholder="1"
                  className={`w-full bg-surface border rounded-lg p-3 text-on-surface focus:outline-none focus:border-primary transition-all ${
                    !reservationData.personas ||
                    Number(reservationData.personas) < 1
                      ? "border-red-500/40 bg-red-500/5"
                      : "border-outline"
                  }`}
                />
              </div>

              {/* Notas */}
              <div>
                <label className="block text-xs font-bold text-on-surface-variant uppercase tracking-widest mb-2">
                  Notas
                </label>
                <textarea
                  rows="3"
                  value={reservationData.notas}
                  onChange={(e) =>
                    setReservationData({
                      ...reservationData,
                      notas: e.target.value,
                    })
                  }
                  placeholder="Ej: silla de bebé, cumpleañera, ventana, etc."
                  className="w-full bg-surface border border-outline rounded-lg p-3 text-on-surface focus:outline-none focus:border-primary transition-all resize-none"
                />
              </div>
            </div>

            {/* Botones */}
            <div className="flex gap-3 mt-6 flex-shrink-0">
              <button
                onClick={() => setShowReservationModal(false)}
                className="flex-1 py-2.5 px-4 rounded-lg border border-outline text-on-surface-variant hover:text-on-surface hover:bg-surface-variant transition-all font-bold text-sm uppercase tracking-widest"
              >
                Cancelar
              </button>
              <button
                onClick={crearReserva}
                disabled={!canSubmitReservation}
                className={`flex-1 py-2.5 px-4 rounded-lg font-bold text-sm uppercase tracking-widest transition-all ${
                  canSubmitReservation
                    ? "bg-blue-600 hover:bg-blue-700 text-white"
                    : "bg-slate-500/30 text-slate-300 cursor-not-allowed opacity-70"
                }`}
              >
                Crear Reserva
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Modal de División de Pagos */}
      <SplitPaymentModal
        isOpen={showSplitModal}
        onClose={closeSplitPaymentModal}
        total={totalWithoutTip}
        itemsSubtotal={itemsSubtotal}
        deliveryFee={deliveryFee}
        tipAmount={tipAmount}
        numSplits={numSplits}
        setNumSplits={setNumSplits}
        splitPayments={splitPayments}
        updateSplitPayment={updateSplitPayment}
        initializeSplits={initializeSplits}
        removePaymentRow={removePaymentRow}
        availablePaymentMethods={enabledPaymentMethods}
      />
    </>
  );
};

export default POS;
