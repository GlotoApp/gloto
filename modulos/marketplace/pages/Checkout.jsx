// Checkout.jsx
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase } from "../../../src/lib/supabaseClient";
import { reverseGeocodePlaceCoordinates } from "../../../src/lib/reverseGeocode";
import {
  addressContainsDeliveryPlace,
  filterDeliveryPlaceCatalog,
  getDeliveryPlaceFromFeature,
  loadDeliveryPlaceCatalog,
  resolveDeliveryPlaceCoordinates,
} from "../../../src/lib/deliveryPlaceCatalog";
import {
  ChevronLeft,
  User,
  Phone,
  Armchair,
  MapPin,
  Store,
  Truck,
  Navigation,
  X,
  LocateFixed,
  Maximize2,
  Minimize2,
  LoaderCircle,
} from "lucide-react";
import { useCart } from "./CartContext";
import DeliveryMap from "../../pos/DeliveryMap";
import { getEnabledDeliveryMethods } from "../../../src/lib/deliveryMethods";
import { calculateDeliveryPricing } from "../../../src/lib/deliveryPricing";

const fmt = (n) =>
  new Intl.NumberFormat("es-CO", {
    style: "currency",
    currency: "COP",
    minimumFractionDigits: 0,
  }).format(n);

const getDistanceKm = (first, second) => {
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

const getPlaceLabel = (properties = {}) => {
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

const normalizeNeighborhoodQuery = (value = "") =>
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

const matchesNeighborhoodQuery = (properties = {}, query = "") => {
  const queryWords = normalizeNeighborhoodQuery(query);
  if (!queryWords.length) return false;

  const placeWords = normalizeNeighborhoodQuery(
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
  return queryWords.every((queryWord) =>
    placeWords.some((placeWord) => placeWord.startsWith(queryWord)),
  );
};

// Capitaliza cada palabra: primera letra mayúscula, el resto en minúscula.
// Ej: "jorge puerta" -> "Jorge Puerta"
const capitalizarNombre = (texto) =>
  texto
    .toLowerCase()
    .split(" ")
    .map((palabra) =>
      palabra ? palabra.charAt(0).toUpperCase() + palabra.slice(1) : palabra,
    )
    .join(" ");

const METODOS_ENTREGA = [
  { id: "recoger", settingId: "pickup", label: "Recoger", Icon: Store },
  { id: "mesa", settingId: "table", label: "En mesa" },
  { id: "punto", settingId: "point", label: "En punto", Icon: Navigation },
  { id: "domicilio", settingId: "delivery", label: "Domicilio", Icon: Truck },
];

const clearButtonStyle = {
  position: "absolute",
  right: "14px",
  background: "none",
  border: "none",
  color: "rgba(255,255,255,0.3)",
  cursor: "pointer",
  display: "flex",
  alignItems: "center",
  padding: 0,
};

const inputStyle = {
  width: "100%",
  background: "#131313",
  border: "1px solid rgba(255,255,255,0.08)",
  borderRadius: "14px",
  padding: "12px 14px 12px 42px",
  color: "#fff",
  fontSize: "16px",
  fontFamily: "inherit",
  outline: "none",
  boxSizing: "border-box",
};

const iconWrapStyle = {
  position: "relative",
  display: "flex",
  alignItems: "center",
  marginBottom: "12px",
};

const iconInsideStyle = {
  position: "absolute",
  left: "14px",
  color: "rgba(255,255,255,0.35)",
  pointerEvents: "none",
};

const labelStyle = {
  display: "block",
  fontSize: "12px",
  fontWeight: 700,
  color: "rgba(255,255,255,0.7)",
  marginBottom: "10px",
};

const Checkout = ({ onVolver, onConfirmar }) => {
  const {
    nombreTienda,
    logoTienda,
    totalPrecio,
    businessId,
    metodoEntrega,
    setMetodoEntrega,
    datosCliente,
    actualizarDatoCliente,
    puedeConfirmarEntrega,
    deliverySettings,
  } = useCart();
  const enabledDeliveryMethods = useMemo(
    () => getEnabledDeliveryMethods(deliverySettings?.delivery_methods),
    [deliverySettings?.delivery_methods],
  );
  const availableDeliveryMethods = useMemo(
    () =>
      METODOS_ENTREGA.filter(({ settingId }) =>
        enabledDeliveryMethods.includes(settingId),
      ),
    [enabledDeliveryMethods],
  );
  const [deliveryDistanceMeters, setDeliveryDistanceMeters] = useState(null);
  const [isCalculatingRoute, setIsCalculatingRoute] = useState(false);
  const [floorTables, setFloorTables] = useState([]);
  const [areFloorTablesLoading, setAreFloorTablesLoading] = useState(false);
  const [floorTablesError, setFloorTablesError] = useState("");
  const [selectedTableError, setSelectedTableError] = useState("");
  const selectedMesaRef = useRef(datosCliente.mesa);
  const floorTablesRequestRef = useRef(0);
  const floorTablesRef = useRef(floorTables);
  const [routeError, setRouteError] = useState("");
  const [locationError, setLocationError] = useState("");
  const [showLocationPermissionModal, setShowLocationPermissionModal] =
    useState(false);
  const [addressSuggestions, setAddressSuggestions] = useState([]);
  const [isSearchingAddress, setIsSearchingAddress] = useState(false);
  const [isResolvingAddress, setIsResolvingAddress] = useState(false);
  const [addressSearchError, setAddressSearchError] = useState("");
  const [showAddressSuggestions, setShowAddressSuggestions] = useState(false);
  const addressSearchControllerRef = useRef(null);
  const addressSearchDebounceRef = useRef(null);
  const [isLocating, setIsLocating] = useState(false);
  const [deliveryPlaceCatalog, setDeliveryPlaceCatalog] = useState([]);
  const [deliveryPlaceCatalogError, setDeliveryPlaceCatalogError] =
    useState(false);
  const sharedPlaceSuggestions = useMemo(
    () =>
      filterDeliveryPlaceCatalog(deliveryPlaceCatalog, datosCliente.direccion),
    [datosCliente.direccion, deliveryPlaceCatalog],
  );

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

  useEffect(() => {
    if (
      metodoEntrega &&
      !availableDeliveryMethods.some(({ id }) => id === metodoEntrega)
    ) {
      setMetodoEntrega(null);
    }
  }, [availableDeliveryMethods, metodoEntrega, setMetodoEntrega]);

  useEffect(() => {
    selectedMesaRef.current = datosCliente.mesa;
  }, [datosCliente.mesa]);

  useEffect(() => {
    floorTablesRef.current = floorTables;
  }, [floorTables]);

  const loadFloorTables = useCallback(
    async ({ silent = false } = {}) => {
      if (!businessId) {
        setFloorTables([]);
        setFloorTablesError("No pudimos identificar el negocio.");
        return null;
      }

      const requestId = ++floorTablesRequestRef.current;
      if (!silent) {
        setAreFloorTablesLoading(true);
        setFloorTablesError("");
      }
      try {
        const { data, error } = await supabase.rpc(
          "get_public_restaurant_tables",
          { p_business_id: businessId },
        );
        if (error) throw error;
        if (requestId !== floorTablesRequestRef.current) return null;

        const tables = data || [];
        setFloorTables(tables);
        setFloorTablesError("");
        const selectedMesa = selectedMesaRef.current;
        if (
          selectedMesa &&
          !tables.some(
            (table) => table.label === selectedMesa && table.available,
          )
        ) {
          setSelectedTableError(
            `La mesa ${selectedMesa} acaba de ocuparse. Elige otra mesa para continuar.`,
          );
          actualizarDatoCliente("mesa", "");
        }
        return tables;
      } catch (error) {
        if (requestId !== floorTablesRequestRef.current) return null;
        console.error("Error al cargar las mesas disponibles:", error);
        if (!silent || floorTablesRef.current.length === 0) {
          setFloorTablesError(
            "No pudimos cargar las mesas. Inténtalo de nuevo más tarde.",
          );
        }
        return null;
      } finally {
        if (requestId === floorTablesRequestRef.current) {
          setAreFloorTablesLoading(false);
        }
      }
    },
    [actualizarDatoCliente, businessId],
  );

  useEffect(() => {
    if (metodoEntrega === "mesa") {
      loadFloorTables();
    } else {
      setFloorTablesError("");
    }
  }, [loadFloorTables, metodoEntrega]);

  useEffect(() => {
    if (metodoEntrega !== "mesa" || !businessId) return undefined;

    const refreshAvailability = () => loadFloorTables({ silent: true });
    const channel = supabase
      .channel(`restaurant-table-availability:${businessId}`)
      .on("broadcast", { event: "availability_changed" }, refreshAvailability)
      .subscribe((status) => {
        if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
          console.error(
            `Canal de disponibilidad de mesas: ${status.toLowerCase()}.`,
          );
        }
      });

    return () => {
      floorTablesRequestRef.current += 1;
      supabase.removeChannel(channel);
    };
  }, [businessId, loadFloorTables, metodoEntrega]);

  const [isMapFullscreen, setIsMapFullscreen] = useState(false);
  const [isConfirmingOrder, setIsConfirmingOrder] = useState(false);
  const [orderErrorMessage, setOrderErrorMessage] = useState("");
  const [fullscreenSummaryHeight, setFullscreenSummaryHeight] = useState(0);
  const fullscreenSummaryRef = useRef(null);
  const isConfirmingOrderRef = useRef(false);
  const skipReverseGeocodeRef = useRef("");
  const [currentTime, setCurrentTime] = useState(() => new Date());
  const origin = useMemo(() => {
    const latitude = Number(deliverySettings?.latitude);
    const longitude = Number(deliverySettings?.longitude);
    if (
      deliverySettings?.latitude == null ||
      deliverySettings?.longitude == null ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      return null;
    }
    return { latitude, longitude };
  }, [deliverySettings?.latitude, deliverySettings?.longitude]);
  const destination = useMemo(() => {
    const latitude = Number(datosCliente.latitude);
    const longitude = Number(datosCliente.longitude);
    if (
      datosCliente.latitude == null ||
      datosCliente.longitude == null ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90 ||
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180
    ) {
      return null;
    }
    return { latitude, longitude };
  }, [datosCliente.latitude, datosCliente.longitude]);
  const addressSearchCenterRef = useRef(destination);
  const destinationRef = useRef(destination);
  destinationRef.current = destination;
  const handleDestinationChange = useCallback(
    (point) => {
      addressSearchControllerRef.current?.abort();
      setIsSearchingAddress(false);
      setAddressSuggestions([]);
      setShowAddressSuggestions(false);
      setDeliveryDistanceMeters(null);
      addressSearchCenterRef.current = point;
      actualizarDatoCliente("latitude", point.latitude);
      actualizarDatoCliente("longitude", point.longitude);
      actualizarDatoCliente("direccion", "");
      actualizarDatoCliente("deliveryPlace", null);
      setIsResolvingAddress(true);
      setAddressSearchError("");
      setLocationError("");
    },
    [actualizarDatoCliente],
  );

  useEffect(() => {
    if (!destination) {
      setIsResolvingAddress(false);
      return undefined;
    }

    const coordinateKey = `${destination.latitude.toFixed(6)},${destination.longitude.toFixed(6)}`;
    if (skipReverseGeocodeRef.current === coordinateKey) {
      skipReverseGeocodeRef.current = "";
      setIsResolvingAddress(false);
      return undefined;
    }
    if (datosCliente.direccion.trim()) {
      setIsResolvingAddress(false);
      return undefined;
    }

    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      reverseGeocodePlaceCoordinates(destination, controller.signal)
        .then((result) => {
          const currentDestination = destinationRef.current;
          if (
            controller.signal.aborted ||
            !currentDestination ||
            `${currentDestination.latitude.toFixed(6)},${currentDestination.longitude.toFixed(6)}` !==
              coordinateKey
          ) {
            return;
          }
          if (!result.label) {
            throw new Error("La búsqueda inversa no encontró un nombre.");
          }
          actualizarDatoCliente("direccion", result.label);
          actualizarDatoCliente("deliveryPlace", result.deliveryPlace);
          setAddressSearchError("");
        })
        .catch((error) => {
          if (controller.signal.aborted) return;
          console.error("No se pudo buscar la dirección del punto:", error);
          setAddressSearchError(
            "No se pudo obtener el nombre del lugar. Puedes escribir la dirección.",
          );
        })
        .finally(() => {
          if (!controller.signal.aborted) setIsResolvingAddress(false);
        });
    }, 600);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [destination, datosCliente.direccion, actualizarDatoCliente]);

  const searchAddressSuggestions = useCallback(async () => {
    if (addressSearchDebounceRef.current) {
      window.clearTimeout(addressSearchDebounceRef.current);
      addressSearchDebounceRef.current = null;
    }
    const query = datosCliente.direccion.trim();
    if (metodoEntrega !== "domicilio") return;
    setShowAddressSuggestions(true);
    if (query.length < 3) {
      setAddressSuggestions([]);
      setAddressSearchError("Escribe al menos 3 caracteres de la dirección.");
      return;
    }

    addressSearchControllerRef.current?.abort();
    const controller = new AbortController();
    addressSearchControllerRef.current = controller;
    setAddressSuggestions([]);
    setAddressSearchError("");
    setIsSearchingAddress(true);

    const searchCenter = destination || origin;
    const params = new URLSearchParams({
      q: query,
      limit: "10",
      mode: "explicit",
    });
    if (searchCenter) {
      params.set("lat", String(searchCenter.latitude));
      params.set("lon", String(searchCenter.longitude));
    }

    try {
      const response = await fetch(`/api/address-search?${params}`, {
        signal: controller.signal,
      });
      if (!response.ok) throw new Error("No se pudo buscar el lugar.");
      const result = await response.json();
      const features = result.features || [];
      const orderedFeatures = features
        .map((feature) => {
          const [longitude, latitude] = feature.geometry?.coordinates || [];
          return {
            feature,
            matchesQuery: matchesNeighborhoodQuery(feature.properties, query),
            distance:
              searchCenter &&
              Number.isFinite(latitude) &&
              Number.isFinite(longitude)
                ? getDistanceKm(searchCenter, { latitude, longitude })
                : Number.POSITIVE_INFINITY,
            isNeighborhood:
              feature.properties?.osm_key === "place" &&
              ["neighbourhood", "suburb", "quarter"].includes(
                feature.properties?.osm_value,
              ),
          };
        })
        .sort(
          (first, second) =>
            Number(second.matchesQuery) - Number(first.matchesQuery) ||
            Number(second.isNeighborhood) - Number(first.isNeighborhood) ||
            first.distance - second.distance,
        )
        .map(({ feature }) => feature);
      setAddressSuggestions(orderedFeatures);
      if (!orderedFeatures.length) {
        setAddressSearchError(
          "No encontramos esa dirección cerca. Escribe otra parte o marca el punto en el mapa.",
        );
      }
    } catch (error) {
      if (error.name === "AbortError") return;
      console.error("No se pudieron buscar direcciones:", error);
      setAddressSuggestions([]);
      setAddressSearchError(
        "No se pudo buscar el lugar. Puedes marcar el punto en el mapa.",
      );
    } finally {
      if (!controller.signal.aborted) setIsSearchingAddress(false);
    }
  }, [datosCliente.direccion, destination, metodoEntrega, origin]);

  const updateAddressSearchInput = useCallback(
    (value) => {
      if (addressSearchDebounceRef.current) {
        window.clearTimeout(addressSearchDebounceRef.current);
        addressSearchDebounceRef.current = null;
      }
      addressSearchControllerRef.current?.abort();
      setIsSearchingAddress(false);
      setAddressSuggestions([]);
      setAddressSearchError("");
      setShowAddressSuggestions(value.trim().length > 0);
      setDeliveryDistanceMeters(null);
      actualizarDatoCliente("latitude", null);
      actualizarDatoCliente("longitude", null);
      actualizarDatoCliente("direccion", value);
      if (!addressContainsDeliveryPlace(value, datosCliente.deliveryPlace)) {
        actualizarDatoCliente("deliveryPlace", null);
      }
    },
    [actualizarDatoCliente, datosCliente.deliveryPlace],
  );

  useEffect(() => {
    const query = datosCliente.direccion.trim();
    if (
      !showAddressSuggestions ||
      metodoEntrega !== "domicilio" ||
      query.length < 3 ||
      isLocating ||
      isResolvingAddress ||
      isSearchingAddress ||
      addressSuggestions.length > 0 ||
      addressSearchError
    ) {
      return undefined;
    }

    addressSearchDebounceRef.current = window.setTimeout(() => {
      addressSearchDebounceRef.current = null;
      void searchAddressSuggestions();
    }, 350);

    return () => {
      if (addressSearchDebounceRef.current) {
        window.clearTimeout(addressSearchDebounceRef.current);
        addressSearchDebounceRef.current = null;
      }
    };
  }, [
    addressSearchError,
    addressSuggestions.length,
    datosCliente.direccion,
    isLocating,
    isResolvingAddress,
    isSearchingAddress,
    metodoEntrega,
    searchAddressSuggestions,
    showAddressSuggestions,
  ]);

  useEffect(
    () => () => {
      addressSearchControllerRef.current?.abort();
      if (addressSearchDebounceRef.current) {
        window.clearTimeout(addressSearchDebounceRef.current);
      }
    },
    [],
  );

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(new Date()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (metodoEntrega === "domicilio") return;
    setDeliveryDistanceMeters(null);
    setIsCalculatingRoute(false);
    setRouteError("");
  }, [metodoEntrega]);

  useEffect(() => {
    const originalOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = originalOverflow;
    };
  }, []);

  useEffect(() => {
    if (!isMapFullscreen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === "Escape") setIsMapFullscreen(false);
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isMapFullscreen]);

  useEffect(() => {
    if (!isMapFullscreen || !fullscreenSummaryRef.current) {
      setFullscreenSummaryHeight(0);
      return undefined;
    }
    const summary = fullscreenSummaryRef.current;
    const updateHeight = () =>
      setFullscreenSummaryHeight(summary.getBoundingClientRect().height);
    updateHeight();
    const observer =
      typeof ResizeObserver !== "undefined"
        ? new ResizeObserver(updateHeight)
        : null;
    observer?.observe(summary);
    return () => observer?.disconnect();
  }, [isMapFullscreen]);

  const {
    configured: deliveryPricingConfigured,
    baseDeliveryFee,
    nightSurcharge,
    nightSurchargePercent,
    deliveryFee: calculatedDeliveryFee,
  } = calculateDeliveryPricing(
    deliverySettings,
    deliveryDistanceMeters,
    currentTime,
  );
  const deliveryFee = metodoEntrega === "domicilio" ? calculatedDeliveryFee : 0;
  const distanceKm =
    deliveryDistanceMeters === null
      ? null
      : Number(deliveryDistanceMeters) / 1000;
  const checkoutTotal = totalPrecio + deliveryFee;
  const isDeliveryValueLoading =
    isCalculatingRoute ||
    isLocating ||
    isResolvingAddress ||
    isSearchingAddress;
  const canConfirmDelivery =
    metodoEntrega !== "domicilio" ||
    (Boolean(origin && destination && deliveryDistanceMeters !== null) &&
      !isCalculatingRoute &&
      !routeError &&
      deliveryPricingConfigured &&
      baseDeliveryFee !== null);
  const canConfirmOrder = puedeConfirmarEntrega && canConfirmDelivery;
  const confirmationMessage =
    "Completa la información requerida para continuar.";

  const handleConfirmar = async () => {
    if (!canConfirmOrder || isConfirmingOrderRef.current) return;
    isConfirmingOrderRef.current = true;
    setIsConfirmingOrder(true);
    setOrderErrorMessage("");

    try {
      if (metodoEntrega === "mesa") {
        const tables = await loadFloorTables();
        const selectedTable = tables?.find(
          (table) => table.label === datosCliente.mesa && table.available,
        );
        if (!selectedTable) {
          const message = tables
            ? "Esa mesa ya no está disponible. Elige otra mesa para continuar."
            : "No pudimos verificar la disponibilidad de las mesas.";
          setSelectedTableError(message);
          if (datosCliente.mesa) actualizarDatoCliente("mesa", "");
          setOrderErrorMessage(message);
          return;
        }
      }
      actualizarDatoCliente("deliveryFee", deliveryFee);
      await onConfirmar?.(deliveryFee);
    } catch (error) {
      setOrderErrorMessage(
        error?.code === "PRICE_CHANGED"
          ? error.message
          : "No pudimos completar tu pedido. Inténtalo de nuevo en unos momentos.",
      );
    } finally {
      isConfirmingOrderRef.current = false;
      setIsConfirmingOrder(false);
    }
  };

  useEffect(() => {
    actualizarDatoCliente(
      "deliveryFee",
      metodoEntrega === "domicilio" ? deliveryFee : 0,
    );
  }, [deliveryFee, metodoEntrega, actualizarDatoCliente]);

  const locateCustomer = useCallback(() => {
    if (!navigator.geolocation) {
      setLocationError("Tu navegador no permite obtener la ubicación.");
      return;
    }
    setIsLocating(true);
    setLocationError("");
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        handleDestinationChange({
          latitude: coords.latitude,
          longitude: coords.longitude,
        });
        setIsLocating(false);
      },
      (error) => {
        console.error("No se pudo obtener la ubicación del cliente:", error);
        setLocationError(
          "No se pudo obtener tu ubicación. Revisa los permisos o selecciona el punto en el mapa.",
        );
        setIsLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }, [handleDestinationChange]);

  const selectAddressSuggestion = (
    feature,
    selectedPlace = getDeliveryPlaceFromFeature(feature.properties),
    addressLabel = null,
  ) => {
    const [longitude, latitude] = feature.geometry?.coordinates || [];
    if (
      !Number.isFinite(Number(latitude)) ||
      !Number.isFinite(Number(longitude))
    ) {
      setAddressSearchError("Este resultado no tiene una ubicación válida.");
      return;
    }

    addressSearchControllerRef.current?.abort();
    setIsSearchingAddress(false);
    const label =
      addressLabel ||
      getPlaceLabel(feature.properties) ||
      `${Number(latitude).toFixed(5)}, ${Number(longitude).toFixed(5)}`;
    skipReverseGeocodeRef.current = `${Number(latitude).toFixed(6)},${Number(longitude).toFixed(6)}`;
    addressSearchCenterRef.current = {
      latitude: Number(latitude),
      longitude: Number(longitude),
    };
    setDeliveryDistanceMeters(null);
    setAddressSuggestions([]);
    setShowAddressSuggestions(false);
    setAddressSearchError("");
    setIsResolvingAddress(false);
    actualizarDatoCliente("direccion", label);
    actualizarDatoCliente("deliveryPlace", selectedPlace);
    actualizarDatoCliente("latitude", Number(latitude));
    actualizarDatoCliente("longitude", Number(longitude));
  };

  const selectSharedPlaceSuggestion = async (place) => {
    const label = place.label || `${place.neighborhood}, ${place.city}`;
    const controller = new AbortController();
    addressSearchControllerRef.current?.abort();
    addressSearchControllerRef.current = controller;
    setAddressSuggestions([]);
    setAddressSearchError("");
    setShowAddressSuggestions(false);
    setIsSearchingAddress(true);
    actualizarDatoCliente("direccion", label);
    actualizarDatoCliente("deliveryPlace", place);

    try {
      const feature = await resolveDeliveryPlaceCoordinates(
        place,
        destination || origin,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (feature) {
        selectAddressSuggestion(feature, place, label);
      } else {
        setAddressSearchError(
          "La dirección quedó escrita. Marca el punto exacto en el mapa para continuar.",
        );
      }
    } catch (error) {
      if (error.name !== "AbortError") {
        console.error("No se pudo ubicar la dirección guardada:", error);
        setAddressSearchError(
          "La dirección quedó escrita. Marca el punto exacto en el mapa para continuar.",
        );
      }
    } finally {
      if (!controller.signal.aborted) setIsSearchingAddress(false);
    }
  };

  const renderAddressInput = () => (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: "8px",
        margin: "12px 0",
      }}
    >
      <div
        style={{ ...iconWrapStyle, flex: 1, minWidth: 0, marginBottom: 0 }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) {
            window.setTimeout(() => setShowAddressSuggestions(false), 150);
          }
        }}
      >
        <MapPin size={16} style={iconInsideStyle} />
        <input
          style={{
            ...inputStyle,
            paddingRight: datosCliente.direccion ? 160 : 126,
          }}
          placeholder={
            isLocating || isResolvingAddress
              ? "Buscando dirección..."
              : "Escribe la dirección"
          }
          value={datosCliente.direccion}
          disabled={isLocating || isResolvingAddress}
          aria-autocomplete="none"
          autoComplete="off"
          onFocus={() => {
            if (datosCliente.direccion.trim()) {
              setShowAddressSuggestions(true);
            }
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            if (addressSuggestions.length) {
              selectAddressSuggestion(addressSuggestions[0]);
            } else {
              void searchAddressSuggestions();
            }
          }}
          onChange={(event) => {
            setIsResolvingAddress(false);
            updateAddressSearchInput(event.target.value);
          }}
        />
        {datosCliente.direccion && (
          <button
            type="button"
            style={{ ...clearButtonStyle, right: 116, padding: 8 }}
            disabled={isLocating || isResolvingAddress}
            onClick={() => {
              addressSearchControllerRef.current?.abort();
              setDeliveryDistanceMeters(null);
              setAddressSuggestions([]);
              setShowAddressSuggestions(false);
              setIsSearchingAddress(false);
              setAddressSearchError("");
              actualizarDatoCliente("direccion", "");
              actualizarDatoCliente("latitude", null);
              actualizarDatoCliente("longitude", null);
            }}
            aria-label="Borrar dirección"
          >
            <X size={16} />
            <span
              style={{
                position: "absolute",
                width: 1,
                height: 1,
                padding: 0,
                margin: -1,
                overflow: "hidden",
                clip: "rect(0, 0, 0, 0)",
                whiteSpace: "nowrap",
                border: 0,
              }}
            >
              Borrar
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={locateCustomer}
          disabled={isLocating || isResolvingAddress}
          aria-busy={isLocating || isResolvingAddress}
          aria-label={
            isLocating || isResolvingAddress
              ? "Buscando mi dirección"
              : "Usar mi ubicación"
          }
          title={
            isLocating || isResolvingAddress
              ? "Buscando mi dirección"
              : "Usar mi ubicación"
          }
          style={{
            position: "absolute",
            right: 8,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 6,
            minWidth: 36,
            height: 36,
            padding: "0 9px",
            border: "1px solid rgba(167,139,250,0.35)",
            borderRadius: 10,
            color: "#c4b5fd",
            background: "#222",
            cursor: isLocating || isResolvingAddress ? "wait" : "pointer",
            opacity: isLocating || isResolvingAddress ? 0.7 : 1,
          }}
        >
          {isLocating || isResolvingAddress ? (
            <LoaderCircle size={17} className="animate-spin" />
          ) : (
            <LocateFixed size={17} />
          )}
          <span
            style={{
              fontSize: 11,
              fontWeight: 700,
              whiteSpace: "nowrap",
            }}
          >
            {isLocating || isResolvingAddress ? "Buscando" : "Mi ubicación"}
          </span>
        </button>
        {showAddressSuggestions && (
          <div
            role="listbox"
            aria-label="Lugares sugeridos"
            style={{
              position: "absolute",
              zIndex: 30,
              top: "calc(100% + 4px)",
              left: 0,
              right: 0,
              maxHeight: "240px",
              overflowY: "auto",
              border: "1px solid rgba(255,255,255,0.12)",
              borderRadius: "12px",
              background: "#171717",
              boxShadow: "0 12px 30px rgba(0,0,0,0.45)",
            }}
          >
            {!isSearchingAddress &&
              addressSuggestions.length === 0 &&
              sharedPlaceSuggestions.length === 0 &&
              datosCliente.direccion.trim().length > 0 &&
              datosCliente.direccion.trim().length < 2 &&
              !addressSearchError && (
                <p
                  style={{
                    margin: 0,
                    padding: "12px",
                    color: "rgba(255,255,255,0.65)",
                    fontSize: "12px",
                  }}
                >
                  Escribe dos caracteres para ver direcciones guardadas.
                </p>
              )}
            {!isSearchingAddress &&
              addressSuggestions.length === 0 &&
              datosCliente.direccion.trim().length >= 3 && (
                <button
                  type="button"
                  role="option"
                  aria-selected="false"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => void searchAddressSuggestions()}
                  style={{
                    display: "block",
                    width: "100%",
                    padding: "11px 13px",
                    border: 0,
                    background: "transparent",
                    color: "#c4b5fd",
                    textAlign: "left",
                    cursor: "pointer",
                  }}
                >
                  {addressSearchError ? "Buscar de nuevo" : "Buscar lugares"}
                </button>
              )}
            {isSearchingAddress && (
              <p
                style={{
                  margin: 0,
                  padding: "12px",
                  color: "rgba(255,255,255,0.65)",
                  fontSize: "12px",
                }}
              >
                Buscando lugares...
              </p>
            )}
            {sharedPlaceSuggestions.map((place) => (
              <button
                key={`${place.addressHint}-${place.neighborhood}-${place.city}`}
                type="button"
                role="option"
                aria-selected="false"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => void selectSharedPlaceSuggestion(place)}
                style={{
                  display: "block",
                  width: "100%",
                  padding: "11px 13px",
                  border: 0,
                  borderBottom: "1px solid rgba(255,255,255,0.08)",
                  background: "transparent",
                  color: "#fff",
                  textAlign: "left",
                  cursor: "pointer",
                }}
              >
                <span
                  style={{
                    display: "block",
                    fontSize: "13px",
                    fontWeight: 700,
                  }}
                >
                  {place.addressHint || place.neighborhood}
                </span>
                <span
                  style={{
                    display: "block",
                    marginTop: "3px",
                    color: "rgba(255,255,255,0.55)",
                    fontSize: "11px",
                  }}
                >
                  {place.addressHint
                    ? `${place.neighborhood}, ${place.city}`
                    : place.city}
                </span>
              </button>
            ))}
            {deliveryPlaceCatalogError &&
              sharedPlaceSuggestions.length === 0 && (
                <p
                  style={{
                    margin: 0,
                    padding: "8px 13px",
                    color: "rgba(255,255,255,0.55)",
                    fontSize: "11px",
                  }}
                >
                  No se pudo cargar el catálogo local. Puedes escribir la
                  dirección manualmente.
                </p>
              )}
            {!isSearchingAddress &&
              addressSuggestions.map((feature, index) => {
                const label = getPlaceLabel(feature.properties);
                const [longitude, latitude] =
                  feature.geometry?.coordinates || [];
                const key = `${feature.properties?.osm_type || "place"}-${feature.properties?.osm_id || index}-${latitude}-${longitude}`;
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    onClick={() => selectAddressSuggestion(feature)}
                    style={{
                      display: "block",
                      width: "100%",
                      padding: "11px 13px",
                      borderBottom:
                        index < addressSuggestions.length - 1
                          ? "1px solid rgba(255,255,255,0.08)"
                          : "none",
                      background: "transparent",
                      color: "#fff",
                      textAlign: "left",
                      cursor: "pointer",
                    }}
                  >
                    <span
                      style={{
                        display: "block",
                        fontSize: "13px",
                        fontWeight: 700,
                      }}
                    >
                      {label || "Lugar en el mapa"}
                    </span>
                  </button>
                );
              })}
            {addressSuggestions.length > 0 && (
              <p
                style={{
                  margin: 0,
                  padding: "8px 13px",
                  color: "rgba(255,255,255,0.5)",
                  fontSize: "10px",
                }}
              >
                © OpenStreetMap contributors
              </p>
            )}
            {!isSearchingAddress && addressSearchError && (
              <p
                role="status"
                style={{
                  margin: 0,
                  padding: "12px",
                  color: "rgba(255,255,255,0.65)",
                  fontSize: "12px",
                }}
              >
                {addressSearchError}
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );

  return createPortal(
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "#0a0a0a",
        color: "#fff",
        zIndex: 200,
        display: "flex",
        justifyContent: "center",
        fontFamily: "'Inter', system-ui, sans-serif",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: "1152px",
          height: "100%",
          minHeight: 0,
          display: "flex",
          flexDirection: "column",
          background: "#0a0a0a",
        }}
      >
        {/* Header */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "12px",
            padding: "11px 4px",
            borderBottom: "1px solid #1a1a1a",
            flexShrink: 0,
          }}
        >
          <button
            type="button"
            onClick={onVolver}
            style={{
              width: "36px",
              height: "36px",
              borderRadius: "50%",
              border: "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              cursor: "pointer",
              flexShrink: 0,
            }}
            aria-label="Volver al carrito"
          >
            <ChevronLeft size={20} color="#fff" />
          </button>
          <div
            style={{
              width: "40px",
              height: "40px",
              borderRadius: "12px",
              background: "#131313",
              overflow: "hidden",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
            }}
          >
            {logoTienda ? (
              <img
                src={logoTienda}
                alt={`Logo de ${nombreTienda}`}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
                onError={(event) => {
                  event.currentTarget.onerror = null;
                  event.currentTarget.src = "/default.png";
                }}
              />
            ) : (
              <Store size={24} style={{ color: "rgba(255,255,255,0.3)" }} />
            )}
          </div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h2 style={{ fontSize: "16px", fontWeight: 800, margin: 0 }}>
              Entrega
            </h2>
            <p
              style={{
                fontSize: "12px",
                color: "rgba(255,255,255,0.45)",
                margin: 0,
              }}
            >
              {nombreTienda}
            </p>
          </div>
        </div>

        {/* Cuerpo scrolleable */}
        <div
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: "auto",
            padding: "20px 20px 40px",
          }}
        >
          <p style={labelStyle}>¿Cómo deseas recibir tu pedido?</p>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${availableDeliveryMethods.length}, 1fr)`,
              gap: "10px",
              marginBottom: "24px",
              // Esto asegura que si los botones son más pequeños que su celda, se centren
              justifyItems: "center",
            }}
          >
            {availableDeliveryMethods.map(({ id, label, Icon }) => {
              const activo = metodoEntrega === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    setMetodoEntrega(id);
                    if (
                      id === "domicilio" &&
                      !destination &&
                      !isLocating &&
                      !isResolvingAddress
                    ) {
                      setLocationError("");
                      setShowLocationPermissionModal(true);
                    }
                  }}
                  style={{
                    background: activo ? "rgba(124,58,237,0.15)" : "#131313",
                    color: activo ? "#fff" : "rgba(255,255,255,0.7)",
                    // Ajusté el padding horizontal un poco para que quepan mejor 4 en fila
                    padding: "12px 4px",
                    borderRadius: "12px",
                    cursor: "pointer",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    justifyContent: "center", // Centrado vertical del contenido del botón
                    gap: "6px",
                    fontSize: "11px", // Reducí un poco la fuente para que no se corte
                    fontWeight: 700,
                    width: "100%", // Asegura que ocupen el espacio de la columna
                  }}
                >
                  {id === "mesa" ? (
                    <span
                      className="material-symbols-outlined"
                      aria-hidden="true"
                      style={{
                        fontSize: "24px",
                        lineHeight: 1,
                        color: activo ? "#a78bfa" : "inherit",
                      }}
                    >
                      table_bar
                    </span>
                  ) : (
                    <Icon
                      size={20}
                      style={{ color: activo ? "#a78bfa" : "inherit" }}
                    />
                  )}
                  {label}
                </button>
              );
            })}
          </div>

          {/* Datos comunes: solo se muestran tras elegir un método */}
          {metodoEntrega && (
            <>
              <p style={labelStyle}>Tus datos</p>

              <div style={iconWrapStyle}>
                <User size={16} style={iconInsideStyle} />
                <input
                  style={inputStyle}
                  placeholder="Nombre completo"
                  value={datosCliente.nombre}
                  autoComplete="name"
                  onChange={(e) =>
                    actualizarDatoCliente(
                      "nombre",
                      capitalizarNombre(
                        e.target.value.replace(/[^\p{L}\s]/gu, ""),
                      ),
                    )
                  }
                />
                {/* Botón de borrado rápido */}
                {datosCliente.nombre && (
                  <button
                    type="button"
                    style={clearButtonStyle}
                    onClick={() => actualizarDatoCliente("nombre", "")}
                    aria-label="Borrar nombre"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>

              <div style={iconWrapStyle}>
                <Phone size={16} style={iconInsideStyle} />
                <input
                  style={inputStyle}
                  placeholder="Teléfono de contacto"
                  inputMode="tel"
                  value={datosCliente.telefono}
                  onChange={(e) => {
                    // Expresión regular: permite solo números y el signo +
                    const value = e.target.value.replace(/[^0-9+]/g, "");
                    actualizarDatoCliente("telefono", value);
                  }}
                />
                {/* Botón de borrado rápido */}
                {datosCliente.telefono && (
                  <button
                    type="button"
                    style={clearButtonStyle}
                    onClick={() => actualizarDatoCliente("telefono", "")}
                    aria-label="Borrar teléfono"
                  >
                    <X size={16} />
                  </button>
                )}
              </div>

              {/* Mesa */}
              {metodoEntrega === "mesa" && (
                <section style={{ marginBottom: "20px" }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: "8px",
                      marginBottom: "10px",
                      color: "rgba(255,255,255,0.7)",
                      fontSize: "12px",
                      fontWeight: 700,
                    }}
                  >
                    <Armchair size={16} />
                    Elige una mesa
                  </div>
                  {areFloorTablesLoading ? (
                    <p style={{ ...labelStyle, fontWeight: 400 }}>
                      Cargando mesas disponibles...
                    </p>
                  ) : floorTablesError ? (
                    <p role="alert" style={{ ...labelStyle, color: "#fca5a5" }}>
                      {floorTablesError}
                    </p>
                  ) : floorTables.length === 0 ? (
                    <p style={{ ...labelStyle, fontWeight: 400 }}>
                      Este negocio todavía no ha configurado mesas.
                    </p>
                  ) : (
                    <>
                      {selectedTableError && (
                        <p
                          role="alert"
                          style={{
                            ...labelStyle,
                            color: "#fca5a5",
                            marginBottom: "10px",
                          }}
                        >
                          {selectedTableError}
                        </p>
                      )}
                      <div
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(4, minmax(0, 1fr))",
                          gap: "8px",
                        }}
                      >
                        {floorTables.map((table) => {
                          const selected = datosCliente.mesa === table.label;
                          return (
                            <button
                              key={table.label}
                              type="button"
                              disabled={!table.available}
                              aria-pressed={selected}
                              onClick={() => {
                                setSelectedTableError("");
                                actualizarDatoCliente("mesa", table.label);
                              }}
                              style={{
                                minHeight: "58px",
                                padding: "8px 4px",
                                borderRadius: "12px",
                                border: selected
                                  ? "1px solid #a78bfa"
                                  : "1px solid rgba(255,255,255,0.1)",
                                background: selected
                                  ? "rgba(124,58,237,0.2)"
                                  : table.available
                                    ? "#131313"
                                    : "rgba(255,255,255,0.04)",
                                color: table.available
                                  ? "#fff"
                                  : "rgba(255,255,255,0.35)",
                                cursor: table.available
                                  ? "pointer"
                                  : "not-allowed",
                                display: "flex",
                                flexDirection: "column",
                                alignItems: "center",
                                justifyContent: "center",
                                gap: "3px",
                                fontFamily: "inherit",
                              }}
                            >
                              <span
                                style={{ fontSize: "15px", fontWeight: 800 }}
                              >
                                {table.label}
                              </span>
                              <span style={{ fontSize: "9px" }}>
                                {table.available
                                  ? "Disponible"
                                  : "No disponible"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                      {floorTables.every((table) => !table.available) && (
                        <p
                          style={{
                            ...labelStyle,
                            marginTop: "10px",
                            fontWeight: 400,
                          }}
                        >
                          No hay mesas disponibles en este momento.
                        </p>
                      )}
                    </>
                  )}
                </section>
              )}

              {/* Domicilio */}
              {metodoEntrega === "domicilio" && (
                <>
                  {!isMapFullscreen && renderAddressInput()}
                  {!isMapFullscreen && (
                    <div style={iconWrapStyle}>
                      <Store size={16} style={iconInsideStyle} />
                      <input
                        style={inputStyle}
                        placeholder="Punto de referencia (ej. Casa color azul)"
                        value={datosCliente.referencia || ""}
                        onChange={(event) =>
                          actualizarDatoCliente(
                            "referencia",
                            event.target.value,
                          )
                        }
                      />
                      {datosCliente.referencia && (
                        <button
                          type="button"
                          style={clearButtonStyle}
                          onClick={() =>
                            actualizarDatoCliente("referencia", "")
                          }
                          aria-label="Borrar punto de referencia"
                        >
                          <X size={16} />
                        </button>
                      )}
                    </div>
                  )}

                  <div
                    style={
                      isMapFullscreen
                        ? {
                            position: "fixed",
                            inset: 0,
                            zIndex: 500,
                            margin: 0,
                            background: "#09090b",
                          }
                        : {
                            position: "relative",
                            marginTop: "4px",
                            marginBottom: "12px",
                          }
                    }
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: isMapFullscreen
                          ? "space-between"
                          : "flex-end",
                        gap: "10px",
                        position: "absolute",
                        zIndex: 2,
                        top: isMapFullscreen
                          ? "max(16px, env(safe-area-inset-top))"
                          : "10px",
                        left: isMapFullscreen ? "16px" : "10px",
                        right: isMapFullscreen ? "16px" : "10px",
                      }}
                    >
                      {isMapFullscreen && (
                        <div
                          style={{
                            position: "relative",
                            flex: 1,
                            minWidth: 0,
                          }}
                        >
                          <input
                            style={{
                              ...inputStyle,
                              height: "42px",
                              padding: "8px 38px 8px 12px",
                              borderColor: "rgba(255,255,255,0.18)",
                              background: "rgba(9,9,11,0.96)",
                            }}
                            aria-label="Buscar dirección"
                            aria-autocomplete="none"
                            aria-expanded={showAddressSuggestions}
                            placeholder={
                              isLocating || isResolvingAddress
                                ? "Buscando dirección..."
                                : "Escribe la dirección"
                            }
                            value={datosCliente.direccion}
                            disabled={isLocating || isResolvingAddress}
                            autoComplete="off"
                            onFocus={() => {
                              if (datosCliente.direccion.trim()) {
                                setShowAddressSuggestions(true);
                              }
                            }}
                            onKeyDown={(event) => {
                              if (event.key !== "Enter") return;
                              event.preventDefault();
                              if (addressSuggestions.length) {
                                selectAddressSuggestion(addressSuggestions[0]);
                              } else {
                                void searchAddressSuggestions();
                              }
                            }}
                            onChange={(event) => {
                              setIsResolvingAddress(false);
                              updateAddressSearchInput(event.target.value);
                            }}
                          />
                          {datosCliente.direccion && (
                            <button
                              type="button"
                              onClick={() => {
                                addressSearchControllerRef.current?.abort();
                                setDeliveryDistanceMeters(null);
                                setAddressSuggestions([]);
                                setShowAddressSuggestions(false);
                                setIsSearchingAddress(false);
                                setAddressSearchError("");
                                actualizarDatoCliente("direccion", "");
                                actualizarDatoCliente("latitude", null);
                                actualizarDatoCliente("longitude", null);
                              }}
                              aria-label="Borrar dirección"
                              style={{
                                ...clearButtonStyle,
                                top: "13px",
                                right: "12px",
                              }}
                            >
                              <X size={16} />
                            </button>
                          )}
                          {showAddressSuggestions && (
                            <div
                              role="listbox"
                              aria-label="Lugares sugeridos"
                              style={{
                                position: "absolute",
                                zIndex: 5,
                                top: "calc(100% + 6px)",
                                left: 0,
                                right: 0,
                                maxHeight: "min(40vh, 280px)",
                                overflowY: "auto",
                                border: "1px solid rgba(255,255,255,0.12)",
                                borderRadius: "12px",
                                background: "#171717",
                                boxShadow: "0 12px 30px rgba(0,0,0,0.55)",
                              }}
                            >
                              {!isSearchingAddress &&
                                addressSuggestions.length === 0 &&
                                sharedPlaceSuggestions.length === 0 &&
                                datosCliente.direccion.trim().length > 0 &&
                                datosCliente.direccion.trim().length < 2 &&
                                !addressSearchError && (
                                  <p
                                    style={{
                                      margin: 0,
                                      padding: "12px",
                                      color: "rgba(255,255,255,0.65)",
                                      fontSize: "12px",
                                    }}
                                  >
                                    Escribe dos caracteres para ver direcciones
                                    guardados.
                                  </p>
                                )}
                              {!isSearchingAddress &&
                                addressSuggestions.length === 0 &&
                                datosCliente.direccion.trim().length >= 3 && (
                                  <button
                                    type="button"
                                    role="option"
                                    aria-selected="false"
                                    onMouseDown={(event) =>
                                      event.preventDefault()
                                    }
                                    onClick={() =>
                                      void searchAddressSuggestions()
                                    }
                                    style={{
                                      display: "block",
                                      width: "100%",
                                      padding: "11px 13px",
                                      border: 0,
                                      background: "transparent",
                                      color: "#c4b5fd",
                                      textAlign: "left",
                                      cursor: "pointer",
                                    }}
                                  >
                                    {addressSearchError
                                      ? "Buscar de nuevo"
                                      : "Buscar lugares"}
                                  </button>
                                )}
                              {isSearchingAddress && (
                                <p
                                  style={{
                                    margin: 0,
                                    padding: "12px",
                                    color: "rgba(255,255,255,0.65)",
                                    fontSize: "12px",
                                  }}
                                >
                                  Buscando lugares...
                                </p>
                              )}
                              {sharedPlaceSuggestions.map((place) => (
                                <button
                                  key={`${place.addressHint}-${place.neighborhood}-${place.city}`}
                                  type="button"
                                  role="option"
                                  aria-selected="false"
                                  onMouseDown={(event) =>
                                    event.preventDefault()
                                  }
                                  onClick={() =>
                                    void selectSharedPlaceSuggestion(place)
                                  }
                                  style={{
                                    display: "block",
                                    width: "100%",
                                    padding: "11px 13px",
                                    border: 0,
                                    borderBottom:
                                      "1px solid rgba(255,255,255,0.08)",
                                    background: "transparent",
                                    color: "#fff",
                                    textAlign: "left",
                                    cursor: "pointer",
                                  }}
                                >
                                  <span
                                    style={{
                                      display: "block",
                                      fontSize: "13px",
                                      fontWeight: 700,
                                    }}
                                  >
                                    {place.addressHint || place.neighborhood}
                                  </span>
                                  <span
                                    style={{
                                      display: "block",
                                      marginTop: "3px",
                                      color: "rgba(255,255,255,0.55)",
                                      fontSize: "11px",
                                    }}
                                  >
                                    {place.addressHint
                                      ? `${place.neighborhood}, ${place.city}`
                                      : place.city}
                                  </span>
                                </button>
                              ))}
                              {deliveryPlaceCatalogError &&
                                sharedPlaceSuggestions.length === 0 && (
                                  <p
                                    style={{
                                      margin: 0,
                                      padding: "8px 13px",
                                      color: "rgba(255,255,255,0.55)",
                                      fontSize: "11px",
                                    }}
                                  >
                                    No se pudo cargar el catálogo local. Puedes
                                    escribir la dirección manualmente.
                                  </p>
                                )}
                              {!isSearchingAddress &&
                                addressSuggestions.map((feature, index) => {
                                  const label = getPlaceLabel(
                                    feature.properties,
                                  );
                                  const [longitude, latitude] =
                                    feature.geometry?.coordinates || [];
                                  return (
                                    <button
                                      key={`${feature.properties?.osm_type || "place"}-${feature.properties?.osm_id || index}-${latitude}-${longitude}`}
                                      type="button"
                                      role="option"
                                      onClick={() =>
                                        selectAddressSuggestion(feature)
                                      }
                                      style={{
                                        display: "block",
                                        width: "100%",
                                        padding: "11px 13px",
                                        borderBottom:
                                          index < addressSuggestions.length - 1
                                            ? "1px solid rgba(255,255,255,0.08)"
                                            : "none",
                                        background: "transparent",
                                        color: "#fff",
                                        textAlign: "left",
                                        cursor: "pointer",
                                      }}
                                    >
                                      <span
                                        style={{
                                          display: "block",
                                          fontSize: "13px",
                                          fontWeight: 700,
                                        }}
                                      >
                                        {label || "Lugar en el mapa"}
                                      </span>
                                      <span
                                        style={{
                                          display: "block",
                                          marginTop: "3px",
                                          color: "rgba(255,255,255,0.5)",
                                          fontSize: "10px",
                                        }}
                                      >
                                        Usar esta ubicación en el mapa
                                      </span>
                                    </button>
                                  );
                                })}
                              {addressSuggestions.length > 0 && (
                                <p
                                  style={{
                                    margin: 0,
                                    padding: "8px 13px",
                                    color: "rgba(255,255,255,0.5)",
                                    fontSize: "10px",
                                  }}
                                >
                                  © OpenStreetMap contributors
                                </p>
                              )}
                              {!isSearchingAddress && addressSearchError && (
                                <p
                                  role="status"
                                  style={{
                                    margin: 0,
                                    padding: "12px",
                                    color: "rgba(255,255,255,0.65)",
                                    fontSize: "12px",
                                  }}
                                >
                                  {addressSearchError}
                                </p>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                      <div style={{ display: "flex", gap: "8px" }}>
                        {isMapFullscreen ? (
                          <button
                            type="button"
                            onClick={() => setIsMapFullscreen(false)}
                            aria-label="Cerrar mapa en pantalla completa"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              width: "36px",
                              height: "36px",
                              border: "1px solid rgba(255,255,255,0.2)",
                              borderRadius: "10px",
                              color: "#fff",
                              background: "rgba(9,9,11,0.9)",
                              cursor: "pointer",
                            }}
                          >
                            <Minimize2 size={17} />
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setIsMapFullscreen(true)}
                            aria-label="Abrir mapa en pantalla completa"
                            style={{
                              display: "flex",
                              alignItems: "center",
                              justifyContent: "center",
                              width: "36px",
                              height: "36px",
                              border: "1px solid rgba(167,139,250,0.3)",
                              borderRadius: "10px",
                              color: "#c4b5fd",
                              background: "#131313",
                              cursor: "pointer",
                            }}
                          >
                            <Maximize2 size={17} />
                          </button>
                        )}
                      </div>
                    </div>
                    <div
                      style={
                        isMapFullscreen
                          ? {
                              position: "absolute",
                              inset: 0,
                            }
                          : { position: "relative" }
                      }
                    >
                      <DeliveryMap
                        origin={origin}
                        originLogoUrl={logoTienda}
                        destination={destination}
                        onDestinationChange={handleDestinationChange}
                        onRouteChange={setDeliveryDistanceMeters}
                        onRoutingChange={setIsCalculatingRoute}
                        onRouteErrorChange={setRouteError}
                        fullHeight={isMapFullscreen}
                        showCoordinates={false}
                      />
                      {!isMapFullscreen && (
                        <div
                          role="region"
                          aria-label="Resumen del domicilio"
                          style={{
                            position: "absolute",
                            zIndex: 2,
                            left: "10px",
                            right: "10px",
                            bottom: "10px",
                            display: "flex",
                            flexDirection: "column",
                            gap: "7px",
                            border: "1px solid rgba(255,255,255,0.12)",
                            borderRadius: "14px",
                            background: "rgba(9,9,11,0.72)",
                            backdropFilter: "blur(14px)",
                            WebkitBackdropFilter: "blur(14px)",
                            padding: "10px 12px",
                            color: "#fff",
                            boxShadow: "0 8px 24px rgba(0,0,0,0.35)",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: "8px",
                              fontSize: "11px",
                            }}
                          >
                            <span style={{ color: "rgba(255,255,255,0.65)" }}>
                              Domicilio base
                            </span>
                            <strong>
                              {baseDeliveryFee !== null ? (
                                fmt(baseDeliveryFee)
                              ) : isDeliveryValueLoading ? (
                                <LoaderCircle
                                  size={14}
                                  aria-label="Calculando domicilio"
                                  className="animate-spin"
                                />
                              ) : (
                                "—"
                              )}
                            </strong>
                          </div>
                          {nightSurcharge > 0 && (
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                gap: "8px",
                                color: "#fde68a",
                                fontSize: "11px",
                              }}
                            >
                              <span>
                                Recargo nocturno ({nightSurchargePercent}%)
                              </span>
                              <strong>+ {fmt(nightSurcharge)}</strong>
                            </div>
                          )}
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              gap: "8px",
                              borderTop: "1px solid rgba(255,255,255,0.12)",
                              paddingTop: "6px",
                              fontSize: "12px",
                            }}
                          >
                            <strong>Total domicilio</strong>
                            <strong>
                              {baseDeliveryFee !== null ? (
                                fmt(deliveryFee)
                              ) : isDeliveryValueLoading ? (
                                <LoaderCircle
                                  size={14}
                                  aria-label="Calculando total"
                                  className="animate-spin"
                                />
                              ) : (
                                "—"
                              )}
                            </strong>
                          </div>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => locateCustomer()}
                        disabled={isLocating || isResolvingAddress}
                        aria-busy={isLocating || isResolvingAddress}
                        aria-label={
                          isLocating || isResolvingAddress
                            ? "Buscando mi dirección"
                            : "Usar mi ubicación"
                        }
                        title={
                          isLocating || isResolvingAddress
                            ? "Buscando mi dirección"
                            : "Usar mi ubicación"
                        }
                        style={{
                          position: "absolute",
                          zIndex: 3,
                          right: "12px",
                          bottom: isMapFullscreen
                            ? `calc(${fullscreenSummaryHeight}px + 22px)`
                            : "112px",
                          display: "flex",
                          alignItems: "center",
                          justifyContent: "center",
                          width: "42px",
                          height: "42px",
                          border: "1px solid rgba(167,139,250,0.4)",
                          borderRadius: "50%",
                          color: "#c4b5fd",
                          background: "rgba(9,9,11,0.94)",
                          boxShadow: "0 4px 14px rgba(0,0,0,0.35)",
                          cursor:
                            isLocating || isResolvingAddress
                              ? "wait"
                              : "pointer",
                          opacity: isLocating || isResolvingAddress ? 0.65 : 1,
                        }}
                      >
                        {isLocating || isResolvingAddress ? (
                          <LoaderCircle size={19} className="animate-spin" />
                        ) : (
                          <LocateFixed size={19} />
                        )}
                      </button>
                    </div>
                    {isMapFullscreen && (
                      <div
                        ref={fullscreenSummaryRef}
                        role="region"
                        aria-label="Resumen del domicilio"
                        style={{
                          position: "absolute",
                          zIndex: 2,
                          left: "12px",
                          right: "12px",
                          bottom: "max(12px, env(safe-area-inset-bottom))",
                          maxHeight: "42vh",
                          overflowY: "auto",
                          border: "1px solid rgba(255,255,255,0.12)",
                          borderRadius: "18px",
                          background: "rgba(9,9,11,0.72)",
                          backdropFilter: "blur(14px)",
                          WebkitBackdropFilter: "blur(14px)",
                          padding: "14px",
                          boxShadow: "0 12px 40px rgba(0,0,0,0.4)",
                        }}
                      >
                        <p
                          style={{
                            fontSize: "13px",
                            fontWeight: 800,
                            margin: "0 0 10px",
                          }}
                        >
                          Resumen del domicilio
                        </p>
                        {routeError && (
                          <p
                            role="alert"
                            style={{
                              color: "#fca5a5",
                              fontSize: "12px",
                              margin: "0 0 8px",
                            }}
                          >
                            {routeError}
                          </p>
                        )}
                        {locationError && (
                          <p
                            role="alert"
                            style={{
                              color: "#fca5a5",
                              fontSize: "12px",
                              margin: "0 0 8px",
                            }}
                          >
                            {locationError}
                          </p>
                        )}
                        {!deliveryPricingConfigured && (
                          <p
                            role="alert"
                            style={{
                              color: "#fde68a",
                              fontSize: "12px",
                              margin: "0 0 8px",
                            }}
                          >
                            La tienda todavía no configuró sus tarifas de
                            domicilio.
                          </p>
                        )}
                        {!destination && (
                          <p
                            style={{
                              color: "rgba(255,255,255,0.7)",
                              fontSize: "12px",
                              margin: "0 0 8px",
                            }}
                          >
                            Toca el mapa para marcar el destino o arrastra el
                            marcador de destino.
                          </p>
                        )}
                        <div
                          style={{
                            display: "flex",
                            flexDirection: "column",
                            gap: "7px",
                          }}
                        >
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              fontSize: "12px",
                            }}
                          >
                            <span style={{ color: "rgba(255,255,255,0.65)" }}>
                              Domicilio base
                            </span>
                            <strong>
                              {baseDeliveryFee !== null ? (
                                fmt(baseDeliveryFee)
                              ) : isDeliveryValueLoading ? (
                                <LoaderCircle
                                  size={14}
                                  aria-label="Calculando domicilio"
                                  className="animate-spin"
                                />
                              ) : (
                                "—"
                              )}
                            </strong>
                          </div>
                          {nightSurcharge > 0 && (
                            <div
                              style={{
                                display: "flex",
                                justifyContent: "space-between",
                                color: "#fde68a",
                                fontSize: "12px",
                              }}
                            >
                              <span>
                                Recargo nocturno ({nightSurchargePercent}%)
                              </span>
                              <strong>+ {fmt(nightSurcharge)}</strong>
                            </div>
                          )}
                          <div
                            style={{
                              display: "flex",
                              justifyContent: "space-between",
                              borderTop: "1px solid rgba(255,255,255,0.12)",
                              paddingTop: "8px",
                              fontSize: "13px",
                            }}
                          >
                            <strong>Total domicilio</strong>
                            <strong>
                              {baseDeliveryFee !== null ? (
                                fmt(deliveryFee)
                              ) : isDeliveryValueLoading ? (
                                <LoaderCircle
                                  size={14}
                                  aria-label="Calculando total"
                                  className="animate-spin"
                                />
                              ) : (
                                "—"
                              )}
                            </strong>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => setIsMapFullscreen(false)}
                          style={{
                            width: "100%",
                            marginTop: "12px",
                            padding: "11px",
                            border: "none",
                            borderRadius: "12px",
                            background: "#7c3aed",
                            color: "#fff",
                            fontSize: "13px",
                            fontWeight: 800,
                            cursor: "pointer",
                          }}
                        >
                          Listo
                        </button>
                      </div>
                    )}
                    {!isMapFullscreen && routeError && (
                      <p
                        role="alert"
                        style={{
                          color: "#fca5a5",
                          fontSize: "11px",
                          marginTop: "8px",
                        }}
                      >
                        {routeError}
                      </p>
                    )}
                    {!isMapFullscreen && locationError && (
                      <p
                        role="alert"
                        style={{
                          color: "#fca5a5",
                          fontSize: "11px",
                          marginTop: "8px",
                        }}
                      >
                        {locationError}
                      </p>
                    )}
                    {!deliveryPricingConfigured && origin && (
                      <p
                        style={{
                          color: "#fde68a",
                          fontSize: "11px",
                          marginTop: "8px",
                        }}
                      >
                        La tienda todavía no configuró sus tarifas de domicilio.
                      </p>
                    )}
                  </div>
                </>
              )}

              {/* Punto de encuentro */}
              {metodoEntrega === "punto" && (
                <div style={iconWrapStyle}>
                  <Navigation size={16} style={iconInsideStyle} />
                  <input
                    style={inputStyle}
                    placeholder="¿En qué punto te encuentras?"
                    value={datosCliente.puntoRetiro}
                    onChange={(e) =>
                      actualizarDatoCliente("puntoRetiro", e.target.value)
                    }
                  />
                  {datosCliente.puntoRetiro && (
                    <button
                      type="button"
                      style={clearButtonStyle}
                      onClick={() => actualizarDatoCliente("puntoRetiro", "")}
                      aria-label="Borrar punto de encuentro"
                    >
                      <X size={16} />
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div
          style={{
            padding: "16px 20px",
            paddingBottom: "calc(16px + env(safe-area-inset-bottom))",
            borderTop: "1px solid #1a1a1a",
            flexShrink: 0,
          }}
        >
          {orderErrorMessage && (
            <p
              role="alert"
              style={{
                fontSize: "12px",
                color: "#fca5a5",
                marginBottom: "10px",
                textAlign: "center",
              }}
            >
              {orderErrorMessage}
            </p>
          )}
          {!canConfirmOrder && (
            <p
              role="status"
              aria-live="polite"
              style={{
                fontSize: "11.5px",
                color: "rgba(255,209,102,0.85)",
                marginBottom: "10px",
                textAlign: "center",
              }}
            >
              {confirmationMessage}
            </p>
          )}

          <button
            type="button"
            onClick={handleConfirmar}
            disabled={!canConfirmOrder || isConfirmingOrder}
            aria-busy={isConfirmingOrder}
            style={{
              width: "100%",
              padding: "14px",
              borderRadius: "100px",
              background: canConfirmOrder ? "#7c3aed" : "rgba(124,58,237,0.25)",
              color: canConfirmOrder ? "#fff" : "rgba(255,255,255,0.5)",
              fontWeight: 800,
              fontSize: "14px",
              border: "none",
              cursor: isConfirmingOrder
                ? "wait"
                : canConfirmOrder
                  ? "pointer"
                  : "not-allowed",
              boxShadow: canConfirmOrder
                ? "0 8px 32px rgba(124,58,237,0.45)"
                : "none",
              transition: "all 0.15s",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
            }}
          >
            {isConfirmingOrder ? (
              <>
                <LoaderCircle size={18} className="animate-spin" />
                Confirmando pedido...
              </>
            ) : (
              `Confirmar pedido · ${fmt(checkoutTotal)}`
            )}
          </button>
        </div>
        {showLocationPermissionModal && (
          <div
            role="presentation"
            style={{
              position: "fixed",
              inset: 0,
              zIndex: 300,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              padding: "20px",
              background: "rgba(0,0,0,0.72)",
            }}
          >
            <section
              role="dialog"
              aria-modal="true"
              aria-labelledby="location-permission-title"
              aria-describedby="location-permission-description"
              style={{
                width: "100%",
                maxWidth: "360px",
                padding: "20px",
                border: "1px solid rgba(255,255,255,0.12)",
                borderRadius: "18px",
                background: "#151515",
                boxShadow: "0 18px 50px rgba(0,0,0,0.5)",
              }}
            >
              <div
                aria-hidden="true"
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: "46px",
                  height: "46px",
                  marginBottom: "14px",
                  borderRadius: "14px",
                  background: "rgba(124,58,237,0.16)",
                  color: "#c4b5fd",
                }}
              >
                <LocateFixed size={23} />
              </div>
              <h2
                id="location-permission-title"
                style={{ margin: "0 0 8px", fontSize: "16px", fontWeight: 800 }}
              >
                Ubicación para tu domicilio
              </h2>
              <p
                id="location-permission-description"
                style={{
                  margin: "0 0 12px",
                  color: "rgba(255,255,255,0.7)",
                  fontSize: "13px",
                  lineHeight: 1.5,
                }}
              >
                Completamos tu dirección y calculamos el domicilio. Tu navegador
                te pedirá permiso.
              </p>
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "7px",
                  marginBottom: "18px",
                  color: "rgba(255,255,255,0.55)",
                  fontSize: "11px",
                }}
              >
                <MapPin size={14} aria-hidden="true" />
                <span>También puedes marcar el punto en el mapa.</span>
              </div>
              <div style={{ display: "flex", gap: "10px" }}>
                <button
                  type="button"
                  onClick={() => setShowLocationPermissionModal(false)}
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                    padding: "11px",
                    borderRadius: "10px",
                    background: "#242424",
                    color: "#fff",
                    fontSize: "12px",
                    fontWeight: 700,
                    cursor: "pointer",
                  }}
                >
                  <X size={14} aria-hidden="true" />
                  Ahora no
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowLocationPermissionModal(false);
                    locateCustomer();
                  }}
                  style={{
                    flex: 1,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                    padding: "11px",
                    borderRadius: "10px",
                    background: "#7c3aed",
                    color: "#fff",
                    fontSize: "12px",
                    fontWeight: 800,
                    cursor: "pointer",
                  }}
                >
                  <LocateFixed size={14} aria-hidden="true" />
                  Permitir ubicación
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
};

export default Checkout;
